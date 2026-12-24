import fs from "node:fs";
import path from "node:path";
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { exportCharacterFbx, validateFbxBinary } from "three-js-fbx-exporter";
import { deflateSync } from "fflate";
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
  const metadata = await sharp(bytes, { failOn: "error" }).metadata();
  const width = metadata.width || 0, height = metadata.height || 0;
  if (!width || !height) throw new Error("Cannot read source texture dimensions.");
  const resized = sharp(bytes).resize({
    width: 2048, height: 2048, fit: "inside",
    withoutEnlargement: true, kernel: "lanczos3"
  });
  if (mimeType === "image/png") {
    const output = await resized.png({ compressionLevel: 9, adaptiveFiltering: true }).toBuffer();
    const m = await sharp(output).metadata();
    return { bytes: output, mimeType: "image/png", width: m.width, height: m.height };
  }
  const output = await resized.jpeg({ quality: 88, mozjpeg: true, chromaSubsampling: "4:2:0" }).toBuffer();
  const m = await sharp(output).metadata();
  return { bytes: output, mimeType: "image/jpeg", width: m.width, height: m.height };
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

const punchKeys = [
  { frame: 0, bones: {
    Hips:{rot:[0,0,0]}, Spine:{rot:[0,0,-4]}, Chest:{rot:[0,0,-2]},
    LeftUpperArm:{rot:[0,-48,-12]}, LeftLowerArm:{rot:[-68,0,0]},
    RightUpperArm:{rot:[0,38,12]}, RightLowerArm:{rot:[-72,0,0]},
    LeftUpperLeg:{rot:[-5,0,5]}, RightUpperLeg:{rot:[8,0,-5]}
  }},
  { frame: 14, bones: {
    Hips:{rot:[0,-16,0]}, Spine:{rot:[0,-12,-6]}, Chest:{rot:[0,-8,-3]},
    RightShoulder:{rot:[0,0,8]}, RightUpperArm:{rot:[0,18,24]}, RightLowerArm:{rot:[-92,0,0]},
    LeftUpperArm:{rot:[0,-50,-10]}, LeftLowerArm:{rot:[-72,0,0]},
    LeftUpperLeg:{rot:[-12,0,8]}, RightUpperLeg:{rot:[12,0,-8]}
  }},
  { frame: 27, bones: {
    Hips:{rot:[0,-26,2]}, Spine:{rot:[0,-18,-8]}, Chest:{rot:[0,-12,-4]},
    UpperChest:{rot:[0,-8,0]}, RightUpperArm:{rot:[0,48,8]}, RightLowerArm:{rot:[-110,0,0]},
    RightHand:{rot:[0,0,8]}, LeftUpperArm:{rot:[0,-52,-12]}, LeftLowerArm:{rot:[-70,0,0]},
    LeftUpperLeg:{rot:[-18,0,10]}, RightUpperLeg:{rot:[15,0,-10]}
  }},
  { frame: 38, bones: {
    Hips:{rot:[0,18,0],posOffset:[0,0,0.055]}, Spine:{rot:[0,18,5]}, Chest:{rot:[0,12,2]},
    UpperChest:{rot:[0,8,0]}, Neck:{rot:[0,4,0]}, Head:{rot:[0,4,0]},
    RightUpperArm:{rot:[0,88,2]}, RightLowerArm:{rot:[-8,0,0]}, RightHand:{rot:[0,0,-4]},
    LeftUpperArm:{rot:[0,-54,-12]}, LeftLowerArm:{rot:[-74,0,0]},
    LeftUpperLeg:{rot:[-12,0,8]}, RightUpperLeg:{rot:[16,0,-10]}
  }},
  { frame: 43, bones: {
    Hips:{rot:[0,18,0],posOffset:[0,0,0.04]}, Spine:{rot:[0,15,4]}, Chest:{rot:[0,9,2]},
    RightUpperArm:{rot:[0,82,3]}, RightLowerArm:{rot:[-10,0,0]}, RightHand:{rot:[0,0,-3]},
    LeftUpperArm:{rot:[0,-52,-12]}, LeftLowerArm:{rot:[-72,0,0]}
  }},
  { frame: 57, bones: {
    Hips:{rot:[0,6,0]}, Spine:{rot:[0,5,0]}, Chest:{rot:[0,3,0]},
    RightUpperArm:{rot:[0,50,10]}, RightLowerArm:{rot:[-60,0,0]},
    LeftUpperArm:{rot:[0,-50,-12]}, LeftLowerArm:{rot:[-70,0,0]}
  }},
  { frame: 72, bones: {
    Hips:{rot:[0,0,0]}, Spine:{rot:[0,0,-3]},
    RightUpperArm:{rot:[0,38,12]}, RightLowerArm:{rot:[-72,0,0]},
    LeftUpperArm:{rot:[0,-48,-12]}, LeftLowerArm:{rot:[-68,0,0]}
  }},
  { frame: 89, bones: {
    Hips:{rot:[0,0,0]}, Spine:{rot:[0,0,-4]}, Chest:{rot:[0,0,-2]},
    LeftUpperArm:{rot:[0,-48,-12]}, LeftLowerArm:{rot:[-68,0,0]},
    RightUpperArm:{rot:[0,38,12]}, RightLowerArm:{rot:[-72,0,0]},
    LeftUpperLeg:{rot:[-5,0,5]}, RightUpperLeg:{rot:[8,0,-5]}
  }}
];

function makePunchClip(root, fps = 30, frameCount = 90) {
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
      const t = Math.max(0, Math.min(1, (frame - a.frame) / Math.max(1, b.frame - a.frame)));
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
  return new THREE.AnimationClip("Fighting_Punch_3s", frameCount / fps, tracks);
}

async function main() {
  const input = path.resolve(process.argv[2] || "monkey-deity-3d-model-idle.glb");
  const output = path.resolve(process.argv[3] || "Monkey_Deity_Fighting.fbx");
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
    compressArrayBytes: (array) => deflateSync(array, { level: 7 }),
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
    durationSeconds: clip.duration,
    fps: 30,
    frames: 90,
    bones: boneNames.length,
    textureBindings: textures.length,
    textures,
    compression: "FBX arrays deflate level 7",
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
