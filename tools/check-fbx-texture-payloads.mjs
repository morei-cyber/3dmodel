import fs from "node:fs";
import vm from "node:vm";
import assert from "node:assert/strict";

const htmlPath=process.argv[2]||"index.html";
const html=fs.readFileSync(htmlPath,"utf8");
const start=html.indexOf("async function renderCompressedFbxTextureToPng(");
const end=html.indexOf("\nwindow.MOTION_FORGE_AI=",start);
assert.ok(start>=0&&end>start,"FBX compressed texture rasterizer was not found.");
const source=html.slice(start,end)+"\nglobalThis.__prepareFbxTexturePayloads=prepareFbxTexturePayloads;";

class MockVector4{
 constructor(x=0,y=0,z=0,w=0){this.set(x,y,z,w)}
 set(x,y,z,w){this.x=x;this.y=y;this.z=z;this.w=w;return this}
 clone(){return new MockVector4(this.x,this.y,this.z,this.w)}
}
class MockColor{
 constructor(value=0){this.value=value}
 clone(){return new MockColor(this.value)}
}
class MockScene{constructor(){this.children=[];this.background=null}add(item){this.children.push(item)}}
class MockCamera{constructor() {this.position={set(){}}}lookAt(){}}
class MockGeometry{dispose(){}}
class MockMaterial{constructor(options){Object.assign(this,options)}dispose(){}}
class MockMesh{constructor(geometry,material){this.geometry=geometry;this.material=material;this.frustumCulled=true}}
class MockRenderTarget{
 constructor(width,height){this.width=width;this.height=height;this.texture={};}
 dispose(){}
}
const THREE={
 WebGLRenderTarget:MockRenderTarget,Scene:MockScene,OrthographicCamera:MockCamera,
 PlaneGeometry:MockGeometry,MeshBasicMaterial:MockMaterial,Mesh:MockMesh,
 Vector4:MockVector4,Color:MockColor,
 RGBAFormat:1,UnsignedByteType:2,LinearSRGBColorSpace:"linear",SRGBColorSpace:"srgb",
 NoToneMapping:0,DoubleSide:2,NoBlending:0
};
const renderer={
 target:null,toneMapping:4,outputColorSpace:"srgb",autoClear:false,xr:{enabled:true},
 viewport:new MockVector4(2,3,400,300),scissor:new MockVector4(1,2,300,200),
 scissorTest:true,clearColor:new MockColor(0x334455),clearAlpha:.75,
 getRenderTarget(){return this.target},
 getViewport(out){return out.set(this.viewport.x,this.viewport.y,this.viewport.z,this.viewport.w)},
 getScissor(out){return out.set(this.scissor.x,this.scissor.y,this.scissor.z,this.scissor.w)},
 getScissorTest(){return this.scissorTest},
 getClearColor(){return this.clearColor.clone()},
 getClearAlpha(){return this.clearAlpha},
 setRenderTarget(value){this.target=value},
 setViewport(x,y,z,w){this.viewport=typeof x==="object"?x.clone():new MockVector4(x,y,z,w)},
 setScissor(x,y,z,w){this.scissor=typeof x==="object"?x.clone():new MockVector4(x,y,z,w)},
 setScissorTest(value){this.scissorTest=value},
 setClearColor(color,alpha){this.clearColor=color instanceof MockColor?color.clone():new MockColor(color);this.clearAlpha=alpha},
 clear(){},
 render(){this.renderCount=(this.renderCount||0)+1},
 readRenderTargetPixels(target,x,y,width,height,out){
  this.readCount=(this.readCount||0)+1;
  for(let i=0;i<out.length;i+=4){out[i]=64;out[i+1]=128;out[i+2]=192;out[i+3]=255}
 }
};
const canvasFactory=()=>({
 width:1,height:1,__pixelData:null,__drawnImage:null,
 getContext(){
  const canvas=this;
  return {
   imageSmoothingEnabled:false,imageSmoothingQuality:"low",
   drawImage(image){canvas.__drawnImage=image},
   createImageData(width,height){return {width,height,data:new Uint8ClampedArray(width*height*4)}},
   putImageData(imageData){canvas.__pixelData=new Uint8ClampedArray(imageData.data)}
  };
 },
 toBlob(callback,mime){
  const data=this.__pixelData||new TextEncoder().encode(JSON.stringify(this.__drawnImage||"missing"));
  callback(new Blob([data],{type:mime}));
 }
});
const context={
 console,Blob,Buffer,TextEncoder,Uint8Array,Uint8ClampedArray,Map,Set,String,Math,Number,
 THREE,renderer,
 document:{createElement(tag){assert.equal(tag,"canvas");return canvasFactory()}},
 requestAnimationFrame(callback){callback()}
};
vm.runInNewContext(source,context,{timeout:5000});
const prepare=context.__prepareFbxTexturePayloads;
assert.equal(typeof prepare,"function");

// Ordinary decoded ImageBitmap-like sources remain supported and must not
// share cache entries merely because their dimensions are identical.
const imageA={id:"image-a",width:512,height:512};
const imageB={id:"image-b",width:512,height:512};
const textureA={isTexture:true,image:imageA,userData:{}};
const textureB={isTexture:true,image:imageB,userData:{}};
const modelA={traverse(visitor){visitor({isMesh:true,material:{map:textureA,normalMap:textureB}})}};
const regular=await prepare(modelA,2048,true);
assert.equal(regular.textureCount,2);
assert.ok(textureA.userData.content?.byteLength>0);
assert.ok(textureB.userData.content?.byteLength>0);
assert.equal(textureA.userData.mimeType,"image/png");
assert.equal(textureB.userData.mimeType,"image/png");
assert.notDeepEqual(Buffer.from(textureA.userData.content),Buffer.from(textureB.userData.content));
regular.restore();
assert.equal(textureA.userData.content,undefined);
assert.equal(textureB.userData.content,undefined);

// Reproduce the Tevy/KTX2 path: KTX2Loader supplies a GPU-compressed texture
// (dimensions only, no CanvasImageSource and no userData.content). The FBX
// preparation must render it through WebGL and read it back as PNG.
const compressed={
 isTexture:true,isCompressedTexture:true,
 image:{width:4,height:4},mipmaps:[{width:4,height:4,data:new Uint8Array([1,2,3,4])}],
 colorSpace:"srgb",userData:{fileName:"arming-sword-base-color.ktx2"}
};
const modelB={traverse(visitor){visitor({isMesh:true,material:{map:compressed}})}};
const before={target:renderer.target,toneMapping:renderer.toneMapping,outputColorSpace:renderer.outputColorSpace,autoClear:renderer.autoClear,xr:renderer.xr.enabled};
const gpu=await prepare(modelB,2048,true);
assert.equal(gpu.textureCount,1);
assert.equal(renderer.readCount,1,"Compressed KTX2 must use WebGL readback rather than canvas.drawImage.");
assert.equal(renderer.renderCount,1);
assert.ok(compressed.userData.content?.byteLength>0,"Compressed KTX2 must gain embedded PNG bytes.");
assert.equal(compressed.userData.mimeType,"image/png");
assert.equal(compressed.userData.fileName,"arming-sword-base-color.png");
const pngBytes=new Uint8Array(compressed.userData.content);
assert.ok(pngBytes.length>=4);
assert.equal(renderer.target,before.target,"Original render target must be restored.");
assert.equal(renderer.toneMapping,before.toneMapping,"Tone mapping must be restored.");
assert.equal(renderer.outputColorSpace,before.outputColorSpace,"Output color space must be restored.");
assert.equal(renderer.autoClear,before.autoClear,"Auto-clear state must be restored.");
assert.equal(renderer.xr.enabled,before.xr,"XR state must be restored.");
assert.equal(gpu.optimizedImages,1);
gpu.restore();
assert.equal(compressed.userData.content,undefined);

console.log("MOTION FORGE FBX texture embedding: ordinary decoded images + KTX2 GPU readback OK");
