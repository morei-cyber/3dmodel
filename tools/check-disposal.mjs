import fs from "node:fs";
import vm from "node:vm";
import assert from "node:assert/strict";

const html=fs.readFileSync(process.argv[2]||"index.html","utf8");
const start=html.indexOf("function disposeObject(obj){");
const end=html.indexOf("\nfunction clearModel",start);
assert.ok(start>=0&&end>start,"disposeObject helper was not found.");
const source=html.slice(start,end)+"\nglobalThis.__disposeObject=disposeObject;";

const counts={geometry:0,material:0,texture:0,nestedTexture:0,skeleton:0};
const makeDisposable=(kind)=>({dispose(){counts[kind]++}});
const sharedGeometry=makeDisposable("geometry");
const sharedMaterial={...makeDisposable("material"),map:{isTexture:true,...makeDisposable("texture")},normalMap:{isTexture:true,...makeDisposable("nestedTexture")},uniforms:{uMap:{value:null}}};
const sharedTexture=sharedMaterial.map;
const sharedNestedTexture=sharedMaterial.normalMap;
sharedMaterial.uniforms.uMap.value=sharedTexture;
const sharedSkeleton=makeDisposable("skeleton");
const a={geometry:sharedGeometry,material:sharedMaterial,skeleton:sharedSkeleton};
const b={geometry:sharedGeometry,material:[sharedMaterial,sharedMaterial],skeleton:sharedSkeleton};
const root={traverse(fn){fn(a);fn(b)}};
const context={Set,WeakSet,Object,Array};
vm.runInNewContext(source,context,{timeout:5000});
context.__disposeObject(root);
assert.deepEqual(counts,{geometry:1,material:1,texture:1,nestedTexture:1,skeleton:1},
 "Shared geometries, materials, textures and skeletons must be disposed exactly once.");
console.log("MOTION FORGE GPU resource cleanup: OK (shared geometry/material/texture/skeleton, nested shader uniforms)");
