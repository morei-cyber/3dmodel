import fs from "node:fs";
import vm from "node:vm";
import assert from "node:assert/strict";

const htmlPath=process.argv[2]||"index.html";
const html=fs.readFileSync(htmlPath,"utf8");
const start=html.indexOf("async function prepareFbxTexturePayloads(");
const end=html.indexOf("\nwindow.MOTION_FORGE_AI=",start);
assert.ok(start>=0&&end>start,"FBX texture preparation function was not found.");
const source=html.slice(start,end)+"\nglobalThis.__prepareFbxTexturePayloads=prepareFbxTexturePayloads;";

let canvasId=0;
const canvasFactory=()=>({
 width:1,height:1,
 getContext(){
  const canvas=this;
  return {
   imageSmoothingEnabled:false,imageSmoothingQuality:"low",
   drawImage(image){canvas.__drawnImage=image},
   putImageData(imageData){canvas.__drawnImage={id:"ImageData:"+imageData.width+"x"+imageData.height}}
  };
 },
 toBlob(callback,mime){
  const sourceId=this.__drawnImage?.id||"missing";
  callback(new Blob([sourceId+"|"+this.width+"x"+this.height],{type:mime}));
 }
});
const context={
 console,
 Blob,
 Uint8Array,
 Uint8ClampedArray,
 Map,Set,String,Math,Number,
 document:{createElement(tag){assert.equal(tag,"canvas");canvasId++;return canvasFactory()}},
 requestAnimationFrame(callback){callback()}
};
vm.runInNewContext(source,context,{timeout:5000});
const prepare=context.__prepareFbxTexturePayloads;
assert.equal(typeof prepare,"function");

// Simulate two decoded GLB ImageBitmap sources with same dimensions and no
// userData.content, which was the export failure path for online library assets.
const imageA={id:"arming-sword-base-color",width:512,height:512};
const imageB={id:"another-prop-base-color",width:512,height:512};
const textureA={isTexture:true,image:imageA,userData:{}};
const textureB={isTexture:true,image:imageB,userData:{}};
const model={traverse(visitor){
 visitor({isMesh:true,material:{map:textureA,normalMap:textureB}});
}};
const result=await prepare(model,2048,true);
assert.equal(result.textureCount,2,"Both decoded GLB textures should be processed.");
assert.ok(textureA.userData.content?.byteLength>0,"First decoded GLB texture should receive embedded bytes.");
assert.ok(textureB.userData.content?.byteLength>0,"Second decoded GLB texture should receive embedded bytes.");
assert.equal(textureA.userData.mimeType,"image/png");
assert.equal(textureB.userData.mimeType,"image/png");
const bytesA=Buffer.from(textureA.userData.content).toString("utf8");
const bytesB=Buffer.from(textureB.userData.content).toString("utf8");
assert.match(bytesA,/arming-sword-base-color/);
assert.match(bytesB,/another-prop-base-color/);
assert.notEqual(bytesA,bytesB,"Different images with the same dimensions must not share a cached payload.");
assert.equal(result.optimizedImages,2);
result.restore();
assert.equal(textureA.userData.content,undefined,"Original empty payload state should be restored after export.");
assert.equal(textureB.userData.content,undefined,"Original empty payload state should be restored after export.");

console.log("MOTION FORGE GLB decoded texture embedding: OK");
