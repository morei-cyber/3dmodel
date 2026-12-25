import fs from "node:fs";
import path from "node:path";
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { exportCharacterFbx, validateFbxBinary } from "three-js-fbx-exporter";
import { zlibSync } from "fflate";
import sharp from "sharp";

class NodeProgressEvent extends Event {
  constructor(type, init = {}) {
    super(type);
    this.lengthComputable = Boolean(init.lengthComputable);
    this.loaded = Number(init.loaded || 0);
    this.total = Number(init.total || 0);
  }
}
globalThis.self ??= globalThis;
globalThis.ProgressEvent ??= NodeProgressEvent;

// GLTFLoader's Node image path only needs dimensions. Original pixels are attached
// to the THREE.Texture as compressed byte payloads after loading.
globalThis.createImageBitmap ??= async (blob) => {
  const input = Buffer.from(await blob.arrayBuffer());
  const metadata = await sharp(input).metadata();
  return { width: metadata.width || 1, height: metadata.height || 1, close() {} };
};

function parseGlb(buffer) {
  if (buffer.length < 20 || buffer.toString("ascii", 0, 4) !== "glTF") {
    throw new Error("Input is not a GLB file.");
  }
  const version = buffer.readUInt32LE(4);
  if (version !== 2) throw new Error("Unsupported GLB version: " + version);
  let offset = 12, json = null, bin = null;
  while (offset + 8 <= buffer.length) {
    const length = buffer.readUInt32LE(offset);
    const type = buffer.readUInt32LE(offset + 4);
    offset += 8;
    if (offset + length > buffer.length) throw new Error("GLB chunk exceeds file length.");
    const chunk = buffer.subarray(offset, offset + length);
    if (type === 0x4e4f534a) json = JSON.parse(chunk.toString("utf8").trimEnd());
    if (type === 0x004e4942) bin = chunk;
    offset += length;
  }
  if (!json || !bin) throw new Error("GLB is missing JSON or BIN chunk.");
  return { json, bin };
}

function imageBytesFromGlb(parsed, imageDef) {
  if (!Number.isInteger(imageDef?.bufferView)) return null;
  const view = parsed.json.bufferViews?.[imageDef.bufferView];
  if (!view) return null;
  const start = view.byteOffset || 0, end = start + view.byteLength;
  if (start < 0 || end > parsed.bin.length) throw new Error("Invalid GLB image bufferView.");
  return parsed.bin.subarray(start, end);
}

async function optimizeImage(bytes, mimeType) {
  // Preserve the original embedded GLB image bytes and full resolution.
  // Only inspect dimensions; do not resize or recompress the source textures.
  const metadata = await sharp(bytes, { failOn: "error" }).metadata();
  const width = metadata.width || 0, height = metadata.height || 0;
  if (!width || !height) throw new Error("Cannot read source texture dimensions.");
  return {
    bytes: Buffer.from(bytes),
    mimeType: mimeType || (metadata.format === "png" ? "image/png" : "image/jpeg"),
    width,
    height
  };
}

function textureIndexFor(associations, texture) {
  const entry = associations?.get(texture);
  return Number.isInteger(entry?.textures) ? entry.textures : null;
}

async function attachOptimizedTexturePayloads(gltf, parsed) {
  const associations = gltf.parser?.associations;
  if (!associations) throw new Error("GLTFLoader did not expose texture associations.");
  const imageCache = new Map(), seen = new Set(), attached = [];

  const textureJobs = [];
  gltf.scene.traverse((object) => {
    const materials = Array.isArray(object.material) ? object.material : (object.material ? [object.material] : []);
    for (const material of materials) {
      for (const value of Object.values(material || {})) {
        if (!value?.isTexture || seen.has(value)) continue;
        seen.add(value);
        const textureIndex = textureIndexFor(associations, value);
        if (textureIndex === null) continue;
        const textureDef = parsed.json.textures?.[textureIndex];
        const imageIndex = textureDef?.extensions?.KHR_texture_basisu?.source ?? textureDef?.source;
        const imageDef = Number.isInteger(imageIndex) ? parsed.json.images?.[imageIndex] : null;
        if (!imageDef) continue;
        if (!imageCache.has(imageIndex)) {
          const sourceBytes = imageBytesFromGlb(parsed, imageDef);
          if (!sourceBytes) throw new Error("Texture image " + imageIndex + " is not embedded in the GLB.");
          const mime = imageDef.mimeType || "application/octet-stream";
          imageCache.set(imageIndex, optimizeImage(sourceBytes, mime).then((result) => ({
            ...result, sourceBytes: sourceBytes.length, sourceMimeType: mime
          })));
        }
        textureJobs.push({ texture: value, imageIndex, promise: imageCache.get(imageIndex) });
      }
    }
  });

  for (const job of textureJobs) {
    const optimized = await job.promise;
    job.texture.userData = {
      ...(job.texture.userData || {}),
      content: new Uint8Array(optimized.bytes),
      mimeType: optimized.mimeType,
      fileName: "monkey_deity_texture_" + job.imageIndex + (optimized.mimeType === "image/png" ? ".png" : ".jpg"),
      sourceImageIndex: job.imageIndex
    };
    attached.push({
      imageIndex: job.imageIndex,
      sourceBytes: optimized.sourceBytes,
      outputBytes: optimized.bytes.length,
      mimeType: optimized.mimeType,
      width: optimized.width,
      height: optimized.height
    });
  }
  return attached;
}

// Serpent-body spell casting: the lower coil stays grounded throughout.
const castingBase = {
  // Serpent lower body is not a biped: keep the coil rooted.
  // Only a small breath-like motion passes through the upper torso.
  Hips:{rot:[2,0,0],posOffset:[0,0,0]},
  Spine:{rot:[-2,0,0]}, Chest:{rot:[0,0,0]}, UpperChest:{rot:[0,0,0]},
  Neck:{rot:[0,0,0]}, Head:{rot:[0,0,0]},
  LeftShoulder:{rot:[0,0,0]}, LeftUpperArm:{rot:[0,-24,-8]},
  LeftLowerArm:{rot:[-30,0,0]}, LeftHand:{rot:[0,0,0]},
  RightShoulder:{rot:[0,0,0]}, RightUpperArm:{rot:[0,24,8]},
  RightLowerArm:{rot:[-30,0,0]}, RightHand:{rot:[0,0,0]}
};
const P = (frame, overrides = {}, snap = false) => ({
  frame, snap, bones:{...castingBase, ...overrides}
});

// Grand serpent-spirit spell:
// broad shoulder-led sweeps, large overhead arcs, a gathered sphere,
// a dramatic one-arm release, and a wide follow-through.
// The snake coil stays planted: no leg/foot tracks or humanoid kicks.
const punchKeys = [
  P(0, {
    Hips:{rot:[2,0,0]}, Spine:{rot:[-2,0,0]}, Chest:{rot:[0,0,0]},
    LeftUpperArm:{rot:[0,-24,-8]}, LeftLowerArm:{rot:[-30,0,0]},
    RightUpperArm:{rot:[0,24,8]}, RightLowerArm:{rot:[-30,0,0]}
  }),
  P(10, {
    Hips:{rot:[3,-1,0]}, Spine:{rot:[-3,-2,1]}, Chest:{rot:[0,-2,1]},
    Neck:{rot:[-2,-3,0]}, Head:{rot:[-1,-4,0]},
    LeftShoulder:{rot:[0,0,-12]}, LeftUpperArm:{rot:[-12,-55,-34]},
    LeftLowerArm:{rot:[-54,0,-8]}, LeftHand:{rot:[0,0,-12]},
    RightShoulder:{rot:[0,0,12]}, RightUpperArm:{rot:[-12,55,34]},
    RightLowerArm:{rot:[-54,0,8]}, RightHand:{rot:[0,0,12]}
  }),
  P(23, {
    Hips:{rot:[3,1,-1]}, Spine:{rot:[-4,3,-2]}, Chest:{rot:[1,4,-2]},
    UpperChest:{rot:[1,3,-1]}, Neck:{rot:[-4,4,-2]}, Head:{rot:[-2,5,-2]},
    LeftShoulder:{rot:[0,0,-24]}, LeftUpperArm:{rot:[-22,-104,-58]},
    LeftLowerArm:{rot:[-42,0,-18]}, LeftHand:{rot:[0,0,-24]},
    RightShoulder:{rot:[0,0,24]}, RightUpperArm:{rot:[-22,104,58]},
    RightLowerArm:{rot:[-42,0,18]}, RightHand:{rot:[0,0,24]}
  }),
  P(36, {
    Hips:{rot:[4,-2,1]}, Spine:{rot:[-7,-4,3]}, Chest:{rot:[-3,-5,4]},
    UpperChest:{rot:[-2,-4,2]}, Neck:{rot:[4,-6,3]}, Head:{rot:[2,-8,3]},
    LeftShoulder:{rot:[0,0,-30]}, LeftUpperArm:{rot:[-92,-72,-76]},
    LeftLowerArm:{rot:[-28,0,-12]}, LeftHand:{rot:[0,0,-30]},
    RightShoulder:{rot:[0,0,30]}, RightUpperArm:{rot:[-92,72,76]},
    RightLowerArm:{rot:[-28,0,12]}, RightHand:{rot:[0,0,30]}
  }, true),
  P(49, {
    Hips:{rot:[3,2,-1]}, Spine:{rot:[-4,5,-3]}, Chest:{rot:[2,7,-4]},
    UpperChest:{rot:[1,5,-3]}, Neck:{rot:[-3,7,-4]}, Head:{rot:[-2,8,-4]},
    LeftShoulder:{rot:[0,0,-18]}, LeftUpperArm:{rot:[18,-116,-48]},
    LeftLowerArm:{rot:[-96,0,-20]}, LeftHand:{rot:[0,0,-34]},
    RightShoulder:{rot:[0,0,18]}, RightUpperArm:{rot:[18,116,48]},
    RightLowerArm:{rot:[-96,0,20]}, RightHand:{rot:[0,0,34]}
  }),
  P(62, {
    Hips:{rot:[2,3,-1]}, Spine:{rot:[-2,7,-3]}, Chest:{rot:[4,9,-4]},
    UpperChest:{rot:[2,6,-3]}, Neck:{rot:[-4,8,-4]}, Head:{rot:[-2,10,-4]},
    LeftShoulder:{rot:[0,0,-28]}, LeftUpperArm:{rot:[-10,-86,-78]},
    LeftLowerArm:{rot:[-116,0,-30]}, LeftHand:{rot:[0,0,-38]},
    RightShoulder:{rot:[0,0,28]}, RightUpperArm:{rot:[-10,86,78]},
    RightLowerArm:{rot:[-116,0,30]}, RightHand:{rot:[0,0,38]}
  }),
  P(76, {
    Hips:{rot:[4,-3,1]}, Spine:{rot:[-5,-8,4]}, Chest:{rot:[-2,-10,5]},
    UpperChest:{rot:[-1,-7,3]}, Neck:{rot:[5,-10,5]}, Head:{rot:[3,-12,5]},
    LeftShoulder:{rot:[0,0,-20]}, LeftUpperArm:{rot:[-32,-46,-62]},
    LeftLowerArm:{rot:[-120,0,-28]}, LeftHand:{rot:[0,0,-32]},
    RightShoulder:{rot:[0,0,20]}, RightUpperArm:{rot:[-32,46,62]},
    RightLowerArm:{rot:[-120,0,28]}, RightHand:{rot:[0,0,32]}
  }),
  P(90, {
    Hips:{rot:[3,2,-1]}, Spine:{rot:[-3,5,-3]}, Chest:{rot:[2,7,-4]},
    UpperChest:{rot:[1,5,-2]}, Neck:{rot:[-3,6,-3]}, Head:{rot:[-2,7,-3]},
    LeftShoulder:{rot:[0,0,-14]}, LeftUpperArm:{rot:[-40,-30,-40]},
    LeftLowerArm:{rot:[-112,0,-22]}, LeftHand:{rot:[0,0,-28]},
    RightShoulder:{rot:[0,0,14]}, RightUpperArm:{rot:[-40,30,40]},
    RightLowerArm:{rot:[-112,0,22]}, RightHand:{rot:[0,0,28]}
  }),
  P(105, {
    Hips:{rot:[2,-2,1]}, Spine:{rot:[-6,-5,3]}, Chest:{rot:[-4,-8,4]},
    UpperChest:{rot:[-2,-6,3]}, Neck:{rot:[2,-8,4]}, Head:{rot:[1,-9,4]},
    LeftShoulder:{rot:[0,0,-25]}, LeftUpperArm:{rot:[-18,-72,-56]},
    LeftLowerArm:{rot:[-102,0,-24]}, LeftHand:{rot:[0,0,-28]},
    RightShoulder:{rot:[0,0,25]}, RightUpperArm:{rot:[-18,72,56]},
    RightLowerArm:{rot:[-102,0,24]}, RightHand:{rot:[0,0,28]}
  }),
  P(120, {
    Hips:{rot:[3,1,-1]}, Spine:{rot:[-8,4,-2]}, Chest:{rot:[-5,8,-3]},
    UpperChest:{rot:[-3,6,-2]}, Neck:{rot:[-6,8,-3]}, Head:{rot:[-4,10,-3]},
    LeftShoulder:{rot:[0,0,-22]}, LeftUpperArm:{rot:[-22,-90,-42]},
    LeftLowerArm:{rot:[-108,0,-18]}, LeftHand:{rot:[0,0,-22]},
    RightShoulder:{rot:[0,0,32]}, RightUpperArm:{rot:[-18,112,34]},
    RightLowerArm:{rot:[-38,0,12]}, RightHand:{rot:[0,0,18]}
  }),
  P(132, {
    Hips:{rot:[4,0,0]}, Spine:{rot:[-12,2,0]}, Chest:{rot:[-10,4,0]},
    UpperChest:{rot:[-6,3,0]}, Neck:{rot:[-10,4,0]}, Head:{rot:[-7,6,0]},
    LeftShoulder:{rot:[0,0,-18]}, LeftUpperArm:{rot:[-18,-82,-38]},
    LeftLowerArm:{rot:[-100,0,-16]}, LeftHand:{rot:[0,0,-20]},
    RightShoulder:{rot:[0,0,38]}, RightUpperArm:{rot:[-12,132,16]},
    RightLowerArm:{rot:[-8,0,4]}, RightHand:{rot:[0,0,16]}
  }, true),
  P(142, {
    Hips:{rot:[3,-1,0]}, Spine:{rot:[-7,-2,1]}, Chest:{rot:[-5,-3,2]},
    UpperChest:{rot:[-3,-2,1]}, Neck:{rot:[-5,-3,2]}, Head:{rot:[-3,-4,2]},
    LeftShoulder:{rot:[0,0,-24]}, LeftUpperArm:{rot:[-8,-96,-44]},
    LeftLowerArm:{rot:[-92,0,-18]}, LeftHand:{rot:[0,0,-18]},
    RightShoulder:{rot:[0,0,34]}, RightUpperArm:{rot:[-8,118,12]},
    RightLowerArm:{rot:[-4,0,0]}, RightHand:{rot:[0,0,20]}
  }, true),
  P(153, {
    Hips:{rot:[2,2,-1]}, Spine:{rot:[-2,5,-3]}, Chest:{rot:[1,7,-4]},
    UpperChest:{rot:[1,5,-2]}, Neck:{rot:[-2,6,-3]}, Head:{rot:[-1,7,-3]},
    LeftShoulder:{rot:[0,0,-32]}, LeftUpperArm:{rot:[-26,-118,-68]},
    LeftLowerArm:{rot:[-68,0,-30]}, LeftHand:{rot:[0,0,-34]},
    RightShoulder:{rot:[0,0,10]}, RightUpperArm:{rot:[-4,92,40]},
    RightLowerArm:{rot:[-18,0,14]}, RightHand:{rot:[0,0,28]}
  }),
  P(166, {
    Hips:{rot:[2,1,0]}, Spine:{rot:[-2,3,-1]}, Chest:{rot:[0,4,-2]},
    UpperChest:{rot:[0,3,-1]}, Neck:{rot:[0,4,-2]}, Head:{rot:[0,5,-2]},
    LeftShoulder:{rot:[0,0,-18]}, LeftUpperArm:{rot:[-14,-82,-44]},
    LeftLowerArm:{rot:[-84,0,-22]}, LeftHand:{rot:[0,0,-22]},
    RightShoulder:{rot:[0,0,16]}, RightUpperArm:{rot:[-10,76,34]},
    RightLowerArm:{rot:[-56,0,14]}, RightHand:{rot:[0,0,18]}
  }),
  P(179, {
    Hips:{rot:[2,0,0]}, Spine:{rot:[-2,0,0]}, Chest:{rot:[0,0,0]},
    UpperChest:{rot:[0,0,0]}, Neck:{rot:[0,0,0]}, Head:{rot:[0,0,0]},
    LeftUpperArm:{rot:[0,-24,-8]}, LeftLowerArm:{rot:[-30,0,0]},
    LeftHand:{rot:[0,0,0]},
    RightUpperArm:{rot:[0,24,8]}, RightLowerArm:{rot:[-30,0,0]},
    RightHand:{rot:[0,0,0]}
  })
];

function makePunchClip(root, fps = 30, frameCount = 180) {
  const bones = new Map();
  root.traverse((object) => { if (object.isBone) bones.set(object.name, object); });
  if (bones.size !== 22) throw new Error("Expected 22 bones, found " + bones.size + ".");
  const times = Array.from({ length: frameCount }, (_, frame) => frame / fps);
  const tracks = [];

  for (const [name, bone] of bones) {
    const restQ = bone.quaternion.clone(), restP = bone.position.clone();
    const samples = punchKeys.map((key) => {
      const spec = key.bones[name] || {};
      const rot = spec.rot || [0, 0, 0];
      const euler = new THREE.Euler(
        THREE.MathUtils.degToRad(rot[0] || 0),
        THREE.MathUtils.degToRad(rot[1] || 0),
        THREE.MathUtils.degToRad(rot[2] || 0),
        "XYZ"
      );
      return {
        frame: key.frame,
        quaternion: restQ.clone().multiply(new THREE.Quaternion().setFromEuler(euler)),
        position: restP.clone().add(new THREE.Vector3(...(spec.posOffset || [0, 0, 0])))
      };
    });

    const qValues = [], pValues = [];
    let segment = 0;
    for (let frame = 0; frame < frameCount; frame++) {
      while (segment < samples.length - 2 && frame > samples[segment + 1].frame) segment++;
      const a = samples[segment], b = samples[segment + 1];
      const rawT = Math.max(0, Math.min(1, (frame - a.frame) / Math.max(1, b.frame - a.frame)));
      const t = b.snap ? 1 - Math.pow(1 - rawT, 3) : rawT * rawT * (3 - 2 * rawT);
      const q = a.quaternion.clone().slerp(b.quaternion, t);
      qValues.push(q.x, q.y, q.z, q.w);
      pValues.push(
        a.position.x + (b.position.x - a.position.x) * t,
        a.position.y + (b.position.y - a.position.y) * t,
        a.position.z + (b.position.z - a.position.z) * t
      );
    }
    tracks.push(new THREE.QuaternionKeyframeTrack(name + ".quaternion", times, qValues));
    if (punchKeys.some((key) => Array.isArray(key.bones[name]?.posOffset))) {
      tracks.push(new THREE.VectorKeyframeTrack(name + ".position", times, pValues));
    }
  }
  return new THREE.AnimationClip("Serpent_Spirit_Grand_Cast_6s", frameCount / fps, tracks);
}


function makeClipFromJson(root, motionPath) {
  const motion = JSON.parse(fs.readFileSync(motionPath, "utf8"));
  const fps = Number(motion.fps || 30);
  const frameCount = Number(motion.frameCount || 0);
  const sourceFrames = Array.isArray(motion.frames) ? [...motion.frames] : [];

  if (!Number.isFinite(fps) || fps <= 0) throw new Error("Invalid motion FPS.");
  if (!Number.isInteger(frameCount) || frameCount < 2 || frameCount > 1800) throw new Error("Invalid motion frameCount.");
  if (sourceFrames.length < 2) throw new Error("Motion JSON needs at least two keyframes.");

  sourceFrames.sort((a, b) => Number(a.frame) - Number(b.frame));
  if (sourceFrames[0].frame !== 0 || sourceFrames[sourceFrames.length - 1].frame !== frameCount - 1) {
    throw new Error("Motion keyframes must cover frame 0 through frameCount - 1.");
  }
  for (let i = 0; i < sourceFrames.length; i++) {
    const frame = Number(sourceFrames[i].frame);
    if (!Number.isInteger(frame) || frame < 0 || frame >= frameCount) throw new Error("Motion contains an out-of-range frame.");
    if (i && frame <= Number(sourceFrames[i - 1].frame)) throw new Error("Motion keyframe numbers must be unique.");
  }

  const protectedNames = new Set([
    "Hips", "LeftUpperLeg", "LeftLowerLeg", "LeftFoot", "LeftToes",
    "RightUpperLeg", "RightLowerLeg", "RightFoot", "RightToes"
  ]);
  const motionBoneNames = [...new Set(sourceFrames.flatMap((f) => Object.keys(f.bones || {})))].sort();
  const forbidden = motionBoneNames.filter((name) => protectedNames.has(name));
  if (forbidden.length) throw new Error("Motion attempts to move protected snake/hip bones: " + forbidden.join(", "));

  const boneMap = new Map();
  root.traverse((object) => { if (object.isBone) boneMap.set(object.name, object); });
  const missing = motionBoneNames.filter((name) => !boneMap.has(name));
  if (missing.length) throw new Error("Motion refers to bones missing from the source GLB: " + missing.join(", "));

  const times = Array.from({ length: frameCount }, (_, frame) => frame / fps);
  const tracks = [];

  for (const name of motionBoneNames) {
    const bone = boneMap.get(name);
    const restQ = bone.quaternion.clone();
    const restP = bone.position.clone();

    const samples = sourceFrames.map((key) => {
      const spec = key.bones?.[name] || {};
      const rot = spec.rot || [0, 0, 0];
      if (!Array.isArray(rot) || rot.length !== 3 || rot.some((v) => !Number.isFinite(Number(v)))) {
        throw new Error("Invalid rotation vector for " + name + " at frame " + key.frame + ".");
      }
      const euler = new THREE.Euler(
        THREE.MathUtils.degToRad(Number(rot[0])),
        THREE.MathUtils.degToRad(Number(rot[1])),
        THREE.MathUtils.degToRad(Number(rot[2])),
        "XYZ"
      );
      const quaternion = restQ.clone().multiply(new THREE.Quaternion().setFromEuler(euler));

      const offset = spec.posOffset || [0, 0, 0];
      if (!Array.isArray(offset) || offset.length !== 3 || offset.some((v) => !Number.isFinite(Number(v)))) {
        throw new Error("Invalid position offset for " + name + " at frame " + key.frame + ".");
      }
      const position = restP.clone().add(new THREE.Vector3(Number(offset[0]), Number(offset[1]), Number(offset[2])));
      return { frame: Number(key.frame), quaternion, position };
    });

    const quaternionValues = [];
    const positionValues = [];
    let segment = 0;

    for (let frame = 0; frame < frameCount; frame++) {
      while (segment < samples.length - 2 && frame > samples[segment + 1].frame) segment++;
      const a = samples[segment], b = samples[segment + 1];
      const rawT = Math.max(0, Math.min(1, (frame - a.frame) / Math.max(1, b.frame - a.frame)));
      const q = a.quaternion.clone().slerp(b.quaternion, rawT);
      quaternionValues.push(q.x, q.y, q.z, q.w);
      positionValues.push(
        a.position.x + (b.position.x - a.position.x) * rawT,
        a.position.y + (b.position.y - a.position.y) * rawT,
        a.position.z + (b.position.z - a.position.z) * rawT
      );
    }

    tracks.push(new THREE.QuaternionKeyframeTrack(name + ".quaternion", times, quaternionValues));
    if (sourceFrames.some((key) => Array.isArray(key.bones?.[name]?.posOffset))) {
      tracks.push(new THREE.VectorKeyframeTrack(name + ".position", times, positionValues));
    }
  }

  const clip = new THREE.AnimationClip(motion.name || "Serpent_Grand_Cast_v3", frameCount / fps, tracks);
  clip.userData = {
    sourceKeyframes: sourceFrames.length,
    animatedBones: motionBoneNames,
    fps,
    frameCount,
    protectedBonesUntouched: true,
    interpolation: "Linear key-time spacing with quaternion SLERP; local XYZ degree offsets relative to GLB rest pose"
  };
  return clip;
}

async function main() {
  const input = path.resolve(process.argv[2] || "monkey-deity-3d-model-idle.glb");
  const output = path.resolve(process.argv[3] || "Monkey_Deity_Serpent_Grand_Cast_v3.fbx");
  const motionFile = path.resolve(process.argv[4] || path.join(path.dirname(input), "serpent_grand_cast_v3.json"));
  if (!fs.existsSync(input)) throw new Error("Source GLB not found: " + input);
  const sourceBytes = fs.readFileSync(input);
  const parsed = parseGlb(sourceBytes);
  const loader = new GLTFLoader();
  const arrayBuffer = sourceBytes.buffer.slice(sourceBytes.byteOffset, sourceBytes.byteOffset + sourceBytes.byteLength);
  const gltf = await new Promise((resolve, reject) => loader.parse(arrayBuffer, "", resolve, reject));
  const root = gltf.scene || gltf.scenes?.[0];
  if (!root) throw new Error("GLB has no scene root.");
  root.updateMatrixWorld(true);

  const boneNames = [];
  root.traverse((object) => { if (object.isBone) boneNames.push(object.name); });
  if (boneNames.length !== 22) throw new Error("Expected 22 bones but GLTFLoader produced " + boneNames.length + ".");

  const textures = await attachOptimizedTexturePayloads(gltf, parsed);
  if (textures.length < 3) throw new Error("Expected at least three texture bindings; found " + textures.length + ".");

  const clip = makeClipFromJson(root, motionFile);
  const warnings = [];
  const bytes = exportCharacterFbx({ object3D: root, animations: [clip], frameRate: 30 }, {
    target: "blender",
    format: "binary",
    version: 7400,
    bakeAnimations: true,
    embedTextures: true,
    textureTransformMode: "blender",
    frameRate: clip.userData.fps,
    compressArrayBytes: (array) => zlibSync(array, { level: 7 }),
    warnings,
    onWarning: (warning) => console.warn("[FBX warning]", warning)
  });

  const magic = Buffer.from(bytes.subarray(0, 21)).toString("ascii");
  if (!magic.startsWith("Kaydara FBX Binary")) throw new Error("Exporter did not return a binary FBX file.");
  const validation = validateFbxBinary(bytes);
  if (validation?.valid === false || validation?.ok === false) {
    throw new Error("FBX validation failed: " + JSON.stringify(validation));
  }

  fs.writeFileSync(output, Buffer.from(bytes));
  const report = {
    source: path.basename(input),
    output: path.basename(output),
    bytes: bytes.byteLength,
    megabytes: Number((bytes.byteLength / 1024 / 1024).toFixed(2)),
    animation: clip.name,
    motionSource: path.basename(motionFile),
    sourceKeyframes: clip.userData.sourceKeyframes,
    animatedBones: clip.userData.animatedBones,
    protectedBonesUntouched: clip.userData.protectedBonesUntouched,
    interpolation: clip.userData.interpolation,
    motionStyle: "Grounded serpent coil, exaggerated two-arm wide sweeps, broad overhead arcs, large orb-gathering circles, dramatic one-arm forward spell release and wide follow-through. Snake lower body remains planted.",
    durationSeconds: clip.duration,
    fps: clip.userData.fps,
    frames: clip.userData.frameCount,
    bones: boneNames.length,
    textureBindings: textures.length,
    textures,
    compression: "FBX arrays zlib level 7; original full-resolution GLB texture bytes preserved",
    warnings,
    validation
  };
  fs.writeFileSync(path.join(path.dirname(output), "fbx-export-report.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
}

main().catch((error) => {
  console.error(error?.stack || error);
  process.exitCode = 1;
});
