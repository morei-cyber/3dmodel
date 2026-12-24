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
  // Keep the snake half grounded: no leg/foot keyframes are authored.
  // Only a restrained hip/spine sway gives the coil a living, breathing quality.
  Hips:{rot:[2,0,0],posOffset:[0,0,0]},
  Spine:{rot:[-2,0,0]}, Chest:{rot:[0,0,0]}, UpperChest:{rot:[0,0,0]},
  Neck:{rot:[0,0,0]}, Head:{rot:[0,0,0]},
  LeftShoulder:{rot:[0,0,0]}, LeftUpperArm:{rot:[0,-28,-10]},
  LeftLowerArm:{rot:[-28,0,0]}, LeftHand:{rot:[0,0,0]},
  RightShoulder:{rot:[0,0,0]}, RightUpperArm:{rot:[0,28,10]},
  RightLowerArm:{rot:[-28,0,0]}, RightHand:{rot:[0,0,0]}
};
const P = (frame, overrides = {}, snap = false) => ({
  frame, snap, bones:{...castingBase, ...overrides}
});

// Serpent-bodied spellcaster choreography:
// The coiled lower body remains planted. The hips and spine make only a
// restrained serpentine breathing sway while the upper body gathers, shapes,
// compresses and releases magic with deliberate two-hand gestures.
const punchKeys = [
  P(0, {
    Hips:{rot:[2,0,0]}, Spine:{rot:[-2,0,0]}, Neck:{rot:[0,0,0]},
    LeftUpperArm:{rot:[0,-28,-10]}, LeftLowerArm:{rot:[-28,0,0]},
    RightUpperArm:{rot:[0,28,10]}, RightLowerArm:{rot:[-28,0,0]}
  }),
  P(18, {
    Hips:{rot:[4,-2,1]}, Spine:{rot:[-4,-2,1]}, Chest:{rot:[0,-3,0]},
    Neck:{rot:[-3,-2,0]}, Head:{rot:[-2,-3,0]},
    LeftShoulder:{rot:[0,0,-4]}, LeftUpperArm:{rot:[-8,-38,-18]},
    LeftLowerArm:{rot:[-58,0,0]}, LeftHand:{rot:[0,0,-8]},
    RightShoulder:{rot:[0,0,4]}, RightUpperArm:{rot:[-8,38,18]},
    RightLowerArm:{rot:[-58,0,0]}, RightHand:{rot:[0,0,8]}
  }),
  P(38, {
    Hips:{rot:[3,2,-1]}, Spine:{rot:[-2,4,-2]}, Chest:{rot:[2,5,-2]},
    UpperChest:{rot:[1,3,-1]}, Neck:{rot:[-5,4,-2]}, Head:{rot:[-3,6,-2]},
    LeftUpperArm:{rot:[-12,-30,-24]}, LeftLowerArm:{rot:[-88,0,0]},
    LeftHand:{rot:[0,0,-18]},
    RightUpperArm:{rot:[-12,30,24]}, RightLowerArm:{rot:[-88,0,0]},
    RightHand:{rot:[0,0,18]}
  }),
  P(58, {
    Hips:{rot:[5,-3,2]}, Spine:{rot:[-3,-5,3]}, Chest:{rot:[0,-5,3]},
    UpperChest:{rot:[0,-3,2]}, Neck:{rot:[4,-5,3]}, Head:{rot:[2,-7,3]},
    LeftShoulder:{rot:[0,0,-6]}, LeftUpperArm:{rot:[-4,-24,-30]},
    LeftLowerArm:{rot:[-104,0,0]}, LeftHand:{rot:[0,0,-28]},
    RightShoulder:{rot:[0,0,6]}, RightUpperArm:{rot:[-4,24,30]},
    RightLowerArm:{rot:[-104,0,0]}, RightHand:{rot:[0,0,28]}
  }),
  P(78, {
    Hips:{rot:[3,4,-2]}, Spine:{rot:[0,8,-3]}, Chest:{rot:[2,10,-4]},
    UpperChest:{rot:[2,6,-2]}, Neck:{rot:[-3,8,-4]}, Head:{rot:[-2,10,-5]},
    LeftUpperArm:{rot:[10,-52,-12]}, LeftLowerArm:{rot:[-72,0,0]},
    LeftHand:{rot:[0,0,-16]},
    RightUpperArm:{rot:[-18,26,34]}, RightLowerArm:{rot:[-92,0,0]},
    RightHand:{rot:[0,0,22]}
  }),
  P(98, {
    Hips:{rot:[-2,-4,2]}, Spine:{rot:[4,-8,4]}, Chest:{rot:[4,-10,5]},
    UpperChest:{rot:[2,-6,3]}, Neck:{rot:[4,-9,5]}, Head:{rot:[2,-11,6]},
    LeftUpperArm:{rot:[-18,-24,-34]}, LeftLowerArm:{rot:[-98,0,0]},
    LeftHand:{rot:[0,0,-24]},
    RightUpperArm:{rot:[12,48,14]}, RightLowerArm:{rot:[-76,0,0]},
    RightHand:{rot:[0,0,14]}
  }),
  P(116, {
    Hips:{rot:[2,4,-2]}, Spine:{rot:[-8,9,-4]}, Chest:{rot:[-4,12,-5]},
    UpperChest:{rot:[-2,8,-3]}, Neck:{rot:[-8,10,-4]}, Head:{rot:[-5,12,-5]},
    LeftUpperArm:{rot:[-22,-48,-22]}, LeftLowerArm:{rot:[-92,0,0]},
    LeftHand:{rot:[0,0,-16]},
    RightUpperArm:{rot:[-22,48,22]}, RightLowerArm:{rot:[-92,0,0]},
    RightHand:{rot:[0,0,16]}
  }),
  P(132, {
    Hips:{rot:[4,2,-1]}, Spine:{rot:[-5,5,-2]}, Chest:{rot:[-2,8,-2]},
    UpperChest:{rot:[-1,5,-1]}, Neck:{rot:[-6,4,-2]}, Head:{rot:[-3,5,-2]},
    LeftShoulder:{rot:[0,0,-8]}, LeftUpperArm:{rot:[-8,-38,-18]},
    LeftLowerArm:{rot:[-84,0,0]}, LeftHand:{rot:[0,0,-12]},
    RightShoulder:{rot:[0,0,8]}, RightUpperArm:{rot:[-8,60,18]},
    RightLowerArm:{rot:[-22,0,0]}, RightHand:{rot:[0,0,8]}
  }),
  P(143, {
    Hips:{rot:[6,0,0]}, Spine:{rot:[-12,2,0]}, Chest:{rot:[-10,4,0]},
    UpperChest:{rot:[-6,3,0]}, Neck:{rot:[-10,4,0]}, Head:{rot:[-7,6,0]},
    LeftUpperArm:{rot:[-12,-32,-18]}, LeftLowerArm:{rot:[-78,0,0]},
    LeftHand:{rot:[0,0,-12]},
    RightShoulder:{rot:[0,0,10]}, RightUpperArm:{rot:[-4,78,8]},
    RightLowerArm:{rot:[-8,0,0]}, RightHand:{rot:[0,0,4]}
  }, true),
  P(151, {
    Hips:{rot:[4,-1,0]}, Spine:{rot:[-8,0,0]}, Chest:{rot:[-6,2,0]},
    UpperChest:{rot:[-4,1,0]}, Neck:{rot:[-6,2,0]}, Head:{rot:[-4,3,0]},
    LeftUpperArm:{rot:[-10,-30,-16]}, LeftLowerArm:{rot:[-76,0,0]},
    LeftHand:{rot:[0,0,-10]},
    RightUpperArm:{rot:[-2,82,6]}, RightLowerArm:{rot:[-6,0,0]},
    RightHand:{rot:[0,0,2]}
  }, true),
  P(163, {
    Hips:{rot:[1,2,-1]}, Spine:{rot:[-2,4,-2]}, Chest:{rot:[0,4,-2]},
    UpperChest:{rot:[0,2,-1]}, Neck:{rot:[2,3,-1]}, Head:{rot:[1,4,-1]},
    LeftUpperArm:{rot:[-8,-34,-14]}, LeftLowerArm:{rot:[-64,0,0]},
    LeftHand:{rot:[0,0,-8]},
    RightUpperArm:{rot:[-4,52,12]}, RightLowerArm:{rot:[-32,0,0]},
    RightHand:{rot:[0,0,4]}
  }),
  P(179, {
    Hips:{rot:[2,0,0]}, Spine:{rot:[-2,0,0]}, Chest:{rot:[0,0,0]},
    UpperChest:{rot:[0,0,0]}, Neck:{rot:[0,0,0]}, Head:{rot:[0,0,0]},
    LeftUpperArm:{rot:[0,-28,-10]}, LeftLowerArm:{rot:[-28,0,0]},
    LeftHand:{rot:[0,0,0]},
    RightUpperArm:{rot:[0,28,10]}, RightLowerArm:{rot:[-28,0,0]},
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
  return new THREE.AnimationClip("Serpent_Spirit_Cast_6s", frameCount / fps, tracks);
}

async function main() {
  const input = path.resolve(process.argv[2] || "monkey-deity-3d-model-idle.glb");
  const output = path.resolve(process.argv[3] || "Monkey_Deity_Serpent_Spell.fbx");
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

  const clip = makePunchClip(root);
  const warnings = [];
  const bytes = exportCharacterFbx({ object3D: root, animations: [clip], frameRate: 30 }, {
    target: "blender",
    format: "binary",
    version: 7400,
    bakeAnimations: true,
    embedTextures: true,
    textureTransformMode: "blender",
    frameRate: 30,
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
    motionStyle: "Grounded serpent coil, upper-body breathing sway, two-hand mana gathering, controlled orb shaping, focused one-hand spell release, calm recovery. Snake lower body remains planted.",
    durationSeconds: clip.duration,
    fps: 30,
    frames: 180,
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
