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

const combatBase = {
  Hips:{rot:[18,0,0],posOffset:[0,-0.04,0]},
  Spine:{rot:[-6,0,0]}, Chest:{rot:[0,0,0]}, UpperChest:{rot:[0,0,0]},
  Neck:{rot:[0,0,0]}, Head:{rot:[0,0,0]},
  LeftShoulder:{rot:[0,0,0]}, LeftUpperArm:{rot:[0,-42,-18]},
  LeftLowerArm:{rot:[-78,0,0]}, LeftHand:{rot:[0,0,-10]},
  RightShoulder:{rot:[0,0,0]}, RightUpperArm:{rot:[0,42,18]},
  RightLowerArm:{rot:[-78,0,0]}, RightHand:{rot:[0,0,10]},
  LeftUpperLeg:{rot:[-22,0,9]}, LeftLowerLeg:{rot:[-48,0,0]},
  LeftFoot:{rot:[16,0,0]}, LeftToes:{rot:[0,0,0]},
  RightUpperLeg:{rot:[-22,0,-9]}, RightLowerLeg:{rot:[-48,0,0]},
  RightFoot:{rot:[16,0,0]}, RightToes:{rot:[0,0,0]}
};
const P = (frame, overrides = {}, snap = false) => ({
  frame, snap, bones:{...combatBase, ...overrides}
});

// Monkey–serpent chimera signature combo:
// low quadrupedal coil -> explosive pounce -> serpentine neck/body lash ->
// full aerial spiral with alternating palm sweeps -> heel drop -> one-hand
// landing pivot -> twin-palm ground breaker -> serpentine recovery.
const punchKeys = [
  P(0, {
    Hips:{rot:[22,0,0],posOffset:[0,-0.055,0]},
    Spine:{rot:[-10,0,-3]}, Chest:{rot:[-2,0,0]},
    Neck:{rot:[4,0,0]}, Head:{rot:[-3,0,0]},
    LeftUpperArm:{rot:[-8,-48,-24]}, LeftLowerArm:{rot:[-92,0,0]},
    RightUpperArm:{rot:[-8,48,24]}, RightLowerArm:{rot:[-92,0,0]},
    LeftUpperLeg:{rot:[-32,0,12]}, LeftLowerLeg:{rot:[-72,0,0]},
    RightUpperLeg:{rot:[-32,0,-12]}, RightLowerLeg:{rot:[-72,0,0]}
  }),
  P(8, {
    Hips:{rot:[38,-12,8],posOffset:[0,-0.14,0]},
    Spine:{rot:[22,-18,-12]}, Chest:{rot:[-8,-15,-8]},
    UpperChest:{rot:[-6,-8,-4]}, Neck:{rot:[-24,-22,12]}, Head:{rot:[12,28,-10]},
    LeftShoulder:{rot:[0,0,-12]}, LeftUpperArm:{rot:[-32,-68,-34]}, LeftLowerArm:{rot:[-112,0,0]},
    RightShoulder:{rot:[0,0,12]}, RightUpperArm:{rot:[-34,58,36]}, RightLowerArm:{rot:[-108,0,0]},
    LeftUpperLeg:{rot:[-58,0,20]}, LeftLowerLeg:{rot:[-104,0,0]},
    RightUpperLeg:{rot:[-52,0,-18]}, RightLowerLeg:{rot:[-98,0,0]}
  }),
  P(16, {
    Hips:{rot:[42,-30,10],posOffset:[0,-0.18,0]},
    Spine:{rot:[10,-25,-15]}, Chest:{rot:[-4,-18,-10]},
    UpperChest:{rot:[4,-10,-6]}, Neck:{rot:[10,30,16]}, Head:{rot:[8,30,-14]},
    LeftUpperArm:{rot:[-42,-78,-48]}, LeftLowerArm:{rot:[-68,0,0]},
    RightUpperArm:{rot:[-46,76,48]}, RightLowerArm:{rot:[-70,0,0]},
    LeftUpperLeg:{rot:[-74,0,22]}, LeftLowerLeg:{rot:[-112,0,0]},
    RightUpperLeg:{rot:[-68,0,-20]}, RightLowerLeg:{rot:[-108,0,0]}
  }),
  P(22, {
    Hips:{rot:[-22,0,0],posOffset:[0,0.14,0]}, Spine:{rot:[-30,8,8]},
    Chest:{rot:[-18,18,5]}, UpperChest:{rot:[-10,12,2]},
    Neck:{rot:[14,-15,-4]}, Head:{rot:[6,-12,0]},
    LeftUpperArm:{rot:[24,-82,-22]}, LeftLowerArm:{rot:[-28,0,0]},
    RightUpperArm:{rot:[28,82,22]}, RightLowerArm:{rot:[-28,0,0]},
    LeftUpperLeg:{rot:[40,0,22]}, LeftLowerLeg:{rot:[-25,0,0]},
    RightUpperLeg:{rot:[48,0,-22]}, RightLowerLeg:{rot:[-32,0,0]}
  }, true),
  P(29, {
    Hips:{rot:[8,20,0],posOffset:[0,0.42,0]}, Spine:{rot:[14,26,12]},
    Chest:{rot:[8,20,7]}, UpperChest:{rot:[2,12,3]},
    Neck:{rot:[-10,-12,0]}, Head:{rot:[-4,-18,0]},
    LeftUpperArm:{rot:[16,-62,-42]}, LeftLowerArm:{rot:[-104,0,0]},
    RightUpperArm:{rot:[18,62,42]}, RightLowerArm:{rot:[-100,0,0]},
    LeftUpperLeg:{rot:[-92,0,22]}, LeftLowerLeg:{rot:[-108,0,0]},
    RightUpperLeg:{rot:[-84,0,-22]}, RightLowerLeg:{rot:[-102,0,0]}
  }),
  P(36, {
    Hips:{rot:[4,38,6],posOffset:[0,0.34,0]}, Spine:{rot:[20,32,12]},
    Chest:{rot:[-10,42,10]}, UpperChest:{rot:[-18,30,6]},
    Neck:{rot:[-42,54,22]}, Head:{rot:[-28,66,24]},
    LeftUpperArm:{rot:[22,-72,-42]}, LeftLowerArm:{rot:[-90,0,0]},
    RightUpperArm:{rot:[-2,88,12]}, RightLowerArm:{rot:[-24,0,0]},
    RightHand:{rot:[0,0,24]}, LeftUpperLeg:{rot:[-82,0,24]},
    LeftLowerLeg:{rot:[-100,0,0]}, RightUpperLeg:{rot:[-40,0,-18]},
    RightLowerLeg:{rot:[-72,0,0]}
  }, true),
  P(40, {
    Hips:{rot:[-8,46,4],posOffset:[0,0.30,0]}, Spine:{rot:[6,28,4]},
    Chest:{rot:[-4,26,2]}, UpperChest:{rot:[-8,18,1]},
    Neck:{rot:[22,14,4]}, Head:{rot:[12,6,0]},
    RightShoulder:{rot:[0,0,14]}, RightUpperArm:{rot:[0,112,2]},
    RightLowerArm:{rot:[-5,0,0]}, RightHand:{rot:[0,0,22]},
    LeftUpperArm:{rot:[24,-58,-38]}, LeftLowerArm:{rot:[-100,0,0]},
    LeftUpperLeg:{rot:[-66,0,18]}, LeftLowerLeg:{rot:[-84,0,0]},
    RightUpperLeg:{rot:[-20,0,-18]}, RightLowerLeg:{rot:[-50,0,0]}
  }, true),
  P(45, {
    Hips:{rot:[6,18,-8],posOffset:[0,0.22,0]}, Spine:{rot:[-10,-18,-16]},
    Chest:{rot:[-4,-12,-9]}, UpperChest:{rot:[2,-8,-4]},
    Neck:{rot:[24,-22,-14]}, Head:{rot:[12,-32,-16]},
    RightUpperArm:{rot:[12,68,36]}, RightLowerArm:{rot:[-46,0,0]},
    RightHand:{rot:[0,0,-18]}, LeftUpperArm:{rot:[-8,-78,-52]},
    LeftLowerArm:{rot:[-62,0,0]}, LeftUpperLeg:{rot:[-48,0,18]},
    LeftLowerLeg:{rot:[-92,0,0]}, RightUpperLeg:{rot:[-34,0,-18]},
    RightLowerLeg:{rot:[-72,0,0]}
  }),
  P(51, {
    Hips:{rot:[0,0,0],posOffset:[0,0.28,0]}, Spine:{rot:[0,12,12]},
    Chest:{rot:[0,18,8]}, UpperChest:{rot:[0,8,3]},
    Neck:{rot:[0,-16,-8]}, Head:{rot:[0,-18,-8]},
    LeftUpperArm:{rot:[-16,-70,-58]}, LeftLowerArm:{rot:[-38,0,0]},
    RightUpperArm:{rot:[-12,70,58]}, RightLowerArm:{rot:[-34,0,0]},
    LeftUpperLeg:{rot:[-64,0,22]}, LeftLowerLeg:{rot:[-88,0,0]},
    RightUpperLeg:{rot:[-34,0,-20]}, RightLowerLeg:{rot:[-72,0,0]}
  }),
  P(57, {
    Hips:{rot:[0,90,0],posOffset:[0,0.32,0]}, Spine:{rot:[0,58,12]},
    Chest:{rot:[0,34,8]}, UpperChest:{rot:[0,18,3]},
    Neck:{rot:[0,-18,-10]}, Head:{rot:[0,-24,-10]},
    LeftUpperArm:{rot:[-10,-92,-48]}, LeftLowerArm:{rot:[-24,0,0]},
    RightUpperArm:{rot:[-6,92,48]}, RightLowerArm:{rot:[-22,0,0]},
    LeftUpperLeg:{rot:[-76,0,30]}, LeftLowerLeg:{rot:[-96,0,0]},
    RightUpperLeg:{rot:[-22,0,-28]}, RightLowerLeg:{rot:[-62,0,0]}
  }),
  P(63, {
    Hips:{rot:[0,180,0],posOffset:[0,0.35,0]}, Spine:{rot:[0,82,14]},
    Chest:{rot:[0,46,9]}, UpperChest:{rot:[0,24,4]},
    Neck:{rot:[0,-16,-12]}, Head:{rot:[0,-20,-12]},
    LeftUpperArm:{rot:[-4,-118,-12]}, LeftLowerArm:{rot:[-18,0,0]},
    RightUpperArm:{rot:[-4,118,12]}, RightLowerArm:{rot:[-16,0,0]},
    LeftUpperLeg:{rot:[-38,0,36]}, LeftLowerLeg:{rot:[-70,0,0]},
    RightUpperLeg:{rot:[-78,0,-32]}, RightLowerLeg:{rot:[-102,0,0]}
  }),
  P(69, {
    Hips:{rot:[0,270,0],posOffset:[0,0.32,0]}, Spine:{rot:[0,62,-8]},
    Chest:{rot:[0,30,-8]}, UpperChest:{rot:[0,12,-2]},
    Neck:{rot:[0,16,10]}, Head:{rot:[0,22,12]},
    LeftUpperArm:{rot:[-4,-92,48]}, LeftLowerArm:{rot:[-22,0,0]},
    RightUpperArm:{rot:[-8,92,-48]}, RightLowerArm:{rot:[-24,0,0]},
    LeftUpperLeg:{rot:[-78,0,30]}, LeftLowerLeg:{rot:[-100,0,0]},
    RightUpperLeg:{rot:[-30,0,-28]}, RightLowerLeg:{rot:[-66,0,0]}
  }),
  P(75, {
    Hips:{rot:[0,360,0],posOffset:[0,0.38,0]}, Spine:{rot:[0,24,-12]},
    Chest:{rot:[0,12,-7]}, UpperChest:{rot:[0,4,-2]},
    Neck:{rot:[0,26,16]}, Head:{rot:[0,34,18]},
    LeftUpperArm:{rot:[-12,-58,62]}, LeftLowerArm:{rot:[-44,0,0]},
    RightUpperArm:{rot:[-12,58,-62]}, RightLowerArm:{rot:[-42,0,0]},
    LeftUpperLeg:{rot:[-80,0,24]}, LeftLowerLeg:{rot:[-104,0,0]},
    RightUpperLeg:{rot:[-24,0,-22]}, RightLowerLeg:{rot:[-62,0,0]}
  }),
  P(81, {
    Hips:{rot:[8,-10,8],posOffset:[0,0.32,0]}, Spine:{rot:[0,-22,-12]},
    Chest:{rot:[8,-30,-10]}, UpperChest:{rot:[8,-18,-6]},
    Neck:{rot:[10,18,8]}, Head:{rot:[2,22,10]},
    LeftUpperArm:{rot:[-20,-70,-60]}, LeftLowerArm:{rot:[-28,0,0]},
    RightUpperArm:{rot:[8,82,36]}, RightLowerArm:{rot:[-18,0,0]},
    RightHand:{rot:[-10,0,18]}, LeftUpperLeg:{rot:[-72,0,24]},
    LeftLowerLeg:{rot:[-100,0,0]}, RightUpperLeg:{rot:[72,0,-30]},
    RightLowerLeg:{rot:[-8,0,0]}, RightFoot:{rot:[-34,0,0]}
  }, true),
  P(86, {
    Hips:{rot:[14,-18,10],posOffset:[0,0.18,0]}, Spine:{rot:[16,-30,-14]},
    Chest:{rot:[12,-24,-10]}, UpperChest:{rot:[6,-16,-6]},
    Neck:{rot:[-14,12,8]}, Head:{rot:[-10,18,10]},
    LeftUpperArm:{rot:[-28,-82,-54]}, LeftLowerArm:{rot:[-20,0,0]},
    RightUpperArm:{rot:[18,88,42]}, RightLowerArm:{rot:[-12,0,0]},
    LeftUpperLeg:{rot:[-62,0,25]}, LeftLowerLeg:{rot:[-92,0,0]},
    RightUpperLeg:{rot:[78,0,-36]}, RightLowerLeg:{rot:[-6,0,0]},
    RightFoot:{rot:[-42,0,0]}
  }),
  P(92, {
    Hips:{rot:[20,0,0],posOffset:[0,0.04,0]}, Spine:{rot:[12,0,12]},
    Chest:{rot:[10,0,8]}, UpperChest:{rot:[4,0,4]},
    Neck:{rot:[10,0,-8]}, Head:{rot:[8,0,-8]},
    LeftUpperArm:{rot:[-20,-54,-38]}, LeftLowerArm:{rot:[-96,0,0]},
    RightUpperArm:{rot:[-18,54,38]}, RightLowerArm:{rot:[-94,0,0]},
    LeftUpperLeg:{rot:[-92,0,22]}, LeftLowerLeg:{rot:[-112,0,0]},
    RightUpperLeg:{rot:[-84,0,-22]}, RightLowerLeg:{rot:[-108,0,0]}
  }),
  P(98, {
    Hips:{rot:[44,0,12],posOffset:[0,-0.15,0]}, Spine:{rot:[20,0,12]},
    Chest:{rot:[-8,0,5]}, UpperChest:{rot:[-4,0,2]},
    Neck:{rot:[-14,12,8]}, Head:{rot:[8,-10,8]},
    LeftShoulder:{rot:[0,0,-18]}, LeftUpperArm:{rot:[84,-62,-68]},
    LeftLowerArm:{rot:[-8,0,0]}, LeftHand:{rot:[0,0,-22]},
    RightUpperArm:{rot:[-22,52,42]}, RightLowerArm:{rot:[-72,0,0]},
    LeftUpperLeg:{rot:[-72,0,28]}, LeftLowerLeg:{rot:[-110,0,0]},
    RightUpperLeg:{rot:[-28,0,-18]}, RightLowerLeg:{rot:[-76,0,0]}
  }, true),
  P(104, {
    Hips:{rot:[30,-38,18],posOffset:[0,-0.14,0]}, Spine:{rot:[12,-48,18]},
    Chest:{rot:[0,-26,10]}, UpperChest:{rot:[0,-14,4]},
    Neck:{rot:[-4,22,14]}, Head:{rot:[0,28,12]},
    LeftUpperArm:{rot:[82,-68,-76]}, LeftLowerArm:{rot:[-6,0,0]},
    RightUpperArm:{rot:[26,82,54]}, RightLowerArm:{rot:[-28,0,0]},
    LeftUpperLeg:{rot:[-42,0,38]}, LeftLowerLeg:{rot:[-88,0,0]},
    RightUpperLeg:{rot:[-72,0,-22]}, RightLowerLeg:{rot:[-104,0,0]}
  }),
  P(110, {
    Hips:{rot:[22,0,-8],posOffset:[0,-0.08,0]}, Spine:{rot:[-8,22,-10]},
    Chest:{rot:[-2,12,-6]}, UpperChest:{rot:[0,8,-3]},
    Neck:{rot:[-18,28,-16]}, Head:{rot:[4,34,-14]},
    LeftUpperArm:{rot:[8,-76,-52]}, LeftLowerArm:{rot:[-62,0,0]},
    RightUpperArm:{rot:[-10,74,52]}, RightLowerArm:{rot:[-60,0,0]},
    LeftUpperLeg:{rot:[-50,0,26]}, LeftLowerLeg:{rot:[-84,0,0]},
    RightUpperLeg:{rot:[-54,0,-24]}, RightLowerLeg:{rot:[-86,0,0]}
  }),
  P(116, {
    Hips:{rot:[52,0,0],posOffset:[0,-0.20,0]}, Spine:{rot:[34,0,0]},
    Chest:{rot:[24,0,0]}, UpperChest:{rot:[10,0,0]},
    Neck:{rot:[-28,0,0]}, Head:{rot:[-18,0,0]},
    LeftShoulder:{rot:[0,0,-14]}, LeftUpperArm:{rot:[78,-42,-48]},
    LeftLowerArm:{rot:[-12,0,0]}, LeftHand:{rot:[-24,0,-10]},
    RightShoulder:{rot:[0,0,14]}, RightUpperArm:{rot:[78,42,48]},
    RightLowerArm:{rot:[-12,0,0]}, RightHand:{rot:[-24,0,10]},
    LeftUpperLeg:{rot:[-62,0,32]}, LeftLowerLeg:{rot:[-106,0,0]},
    RightUpperLeg:{rot:[-58,0,-32]}, RightLowerLeg:{rot:[-102,0,0]}
  }, true),
  P(119, {
    Hips:{rot:[60,0,0],posOffset:[0,-0.24,0]}, Spine:{rot:[42,0,0]},
    Chest:{rot:[30,0,0]}, UpperChest:{rot:[14,0,0]},
    Neck:{rot:[-34,0,0]}, Head:{rot:[-24,0,0]},
    LeftUpperArm:{rot:[88,-44,-50]}, LeftLowerArm:{rot:[-8,0,0]},
    RightUpperArm:{rot:[88,44,50]}, RightLowerArm:{rot:[-8,0,0]},
    LeftUpperLeg:{rot:[-66,0,34]}, LeftLowerLeg:{rot:[-108,0,0]},
    RightUpperLeg:{rot:[-62,0,-34]}, RightLowerLeg:{rot:[-106,0,0]}
  }, true),
  P(123, {
    Hips:{rot:[-18,0,0],posOffset:[0,0.05,0]}, Spine:{rot:[-26,0,0]},
    Chest:{rot:[-14,0,0]}, UpperChest:{rot:[-4,0,0]},
    Neck:{rot:[18,0,0]}, Head:{rot:[22,0,0]},
    LeftUpperArm:{rot:[-28,-88,-58]}, LeftLowerArm:{rot:[-42,0,0]},
    RightUpperArm:{rot:[-24,88,58]}, RightLowerArm:{rot:[-40,0,0]},
    LeftUpperLeg:{rot:[-26,0,30]}, LeftLowerLeg:{rot:[-68,0,0]},
    RightUpperLeg:{rot:[-28,0,-30]}, RightLowerLeg:{rot:[-70,0,0]}
  }, true),
  P(132, {
    Hips:{rot:[24,0,0],posOffset:[0,-0.04,0]}, Spine:{rot:[-8,0,-4]},
    Chest:{rot:[-4,0,-2]}, Neck:{rot:[-4,0,0]}, Head:{rot:[0,0,0]},
    LeftUpperArm:{rot:[-8,-54,-24]}, LeftLowerArm:{rot:[-84,0,0]},
    RightUpperArm:{rot:[-8,54,24]}, RightLowerArm:{rot:[-82,0,0]},
    LeftUpperLeg:{rot:[-36,0,12]}, LeftLowerLeg:{rot:[-72,0,0]},
    RightUpperLeg:{rot:[-34,0,-12]}, RightLowerLeg:{rot:[-70,0,0]}
  }),
  P(142, {
    Hips:{rot:[20,-26,12],posOffset:[0,-0.05,0]}, Spine:{rot:[-4,24,-22]},
    Chest:{rot:[0,18,-14]}, UpperChest:{rot:[0,12,-8]},
    Neck:{rot:[-14,40,-26]}, Head:{rot:[0,48,-24]},
    LeftUpperArm:{rot:[4,-76,-56]}, LeftLowerArm:{rot:[-64,0,0]},
    RightUpperArm:{rot:[-10,48,28]}, RightLowerArm:{rot:[-92,0,0]},
    LeftUpperLeg:{rot:[-32,0,18]}, LeftLowerLeg:{rot:[-72,0,0]},
    RightUpperLeg:{rot:[-42,0,-12]}, RightLowerLeg:{rot:[-84,0,0]}
  }),
  P(151, {
    Hips:{rot:[20,26,-12],posOffset:[0,-0.05,0]}, Spine:{rot:[4,-24,22]},
    Chest:{rot:[0,-18,14]}, UpperChest:{rot:[0,-12,8]},
    Neck:{rot:[14,-40,26]}, Head:{rot:[0,-48,24]},
    LeftUpperArm:{rot:[-10,-48,-28]}, LeftLowerArm:{rot:[-92,0,0]},
    RightUpperArm:{rot:[4,76,56]}, RightLowerArm:{rot:[-64,0,0]},
    LeftUpperLeg:{rot:[-42,0,12]}, LeftLowerLeg:{rot:[-84,0,0]},
    RightUpperLeg:{rot:[-32,0,-18]}, RightLowerLeg:{rot:[-72,0,0]}
  }),
  P(160, {
    Hips:{rot:[14,0,0],posOffset:[0,0,0]}, Spine:{rot:[-8,0,-5]},
    Chest:{rot:[-2,0,-2]}, UpperChest:{rot:[0,0,0]},
    Neck:{rot:[0,0,0]}, Head:{rot:[0,0,0]},
    LeftUpperArm:{rot:[-8,-48,-24]}, LeftLowerArm:{rot:[-88,0,0]},
    RightUpperArm:{rot:[-8,48,24]}, RightLowerArm:{rot:[-88,0,0]},
    LeftUpperLeg:{rot:[-28,0,10]}, LeftLowerLeg:{rot:[-60,0,0]},
    RightUpperLeg:{rot:[-28,0,-10]}, RightLowerLeg:{rot:[-60,0,0]}
  }),
  P(170, {
    Hips:{rot:[22,-8,4],posOffset:[0,-0.03,0]}, Spine:{rot:[-10,-8,-5]},
    Chest:{rot:[-2,-4,-2]}, Neck:{rot:[4,6,2]}, Head:{rot:[-2,8,0]},
    LeftUpperArm:{rot:[-14,-64,-30]}, LeftLowerArm:{rot:[-98,0,0]},
    RightUpperArm:{rot:[-2,52,34]}, RightLowerArm:{rot:[-78,0,0]},
    LeftUpperLeg:{rot:[-38,0,14]}, LeftLowerLeg:{rot:[-78,0,0]},
    RightUpperLeg:{rot:[-30,0,-10]}, RightLowerLeg:{rot:[-64,0,0]}
  }),
  P(179, {
    Hips:{rot:[22,-8,4],posOffset:[0,-0.04,0]}, Spine:{rot:[-10,-8,-5]},
    Chest:{rot:[-2,-4,-2]}, Neck:{rot:[4,6,2]}, Head:{rot:[-2,8,0]},
    LeftUpperArm:{rot:[-14,-64,-30]}, LeftLowerArm:{rot:[-98,0,0]},
    RightUpperArm:{rot:[-2,52,34]}, RightLowerArm:{rot:[-78,0,0]},
    LeftUpperLeg:{rot:[-38,0,14]}, LeftLowerLeg:{rot:[-78,0,0]},
    RightUpperLeg:{rot:[-30,0,-10]}, RightLowerLeg:{rot:[-64,0,0]}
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
  return new THREE.AnimationClip("Monkey_Serpent_Ascendant_Combo_6s", frameCount / fps, tracks);
}

async function main() {
  const input = path.resolve(process.argv[2] || "monkey-deity-3d-model-idle.glb");
  const output = path.resolve(process.argv[3] || "Monkey_Deity_Ascendant_Combo.fbx");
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
    motionStyle: "Primate pounce, serpentine torso and neck lash, 360-degree aerial palm cyclone, heel drop, one-hand pivot landing, twin-palm ground breaker, serpentine recovery",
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
