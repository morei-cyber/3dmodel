import fs from "node:fs";
import vm from "node:vm";
import assert from "node:assert/strict";

const html=fs.readFileSync(process.argv[2]||"index.html","utf8");
assert.match(html,/import \{ MeshoptDecoder \} from 'three\/addons\/libs\/meshopt_decoder\.module\.js';/);
assert.match(html,/import \{ KTX2Loader \} from 'three\/addons\/loaders\/KTX2Loader\.js';/);
assert.match(html,/import \{ DRACOLoader \} from 'three\/addons\/loaders\/DRACOLoader\.js';/);

const start=html.indexOf("function configureMotionForgeGltfLoader(loader){");
const end=html.indexOf("\nconst state=",start);
assert.ok(start>=0&&end>start,"Shared GLTF decoder configuration helper must exist.");
const source=html.slice(start,end)+"\nglobalThis.__configure=configureMotionForgeGltfLoader;";

class FakeKTX2Loader{
 constructor(){this.calls=[];FakeKTX2Loader.instances.push(this)}
 setTranscoderPath(path){this.calls.push(["path",path]);return this}
 detectSupport(renderer){this.calls.push(["support",renderer]);return this}
}
FakeKTX2Loader.instances=[];
class FakeDRACOLoader{
 constructor(){this.calls=[];FakeDRACOLoader.instances.push(this)}
 setDecoderPath(path){this.calls.push(["path",path]);return this}
}
FakeDRACOLoader.instances=[];
const meshopt={name:"MeshoptDecoder"},renderer={name:"active-webgl-renderer"};
const context={MeshoptDecoder:meshopt,KTX2Loader:FakeKTX2Loader,DRACOLoader:FakeDRACOLoader,renderer,mfAssetKTX2Loader:null,mfAssetDracoLoader:null};
vm.runInNewContext(source,context,{timeout:5000});

function mockLoader(){
 return {
  calls:[],
  setMeshoptDecoder(value){this.calls.push(["meshopt",value])},
  setKTX2Loader(value){this.calls.push(["ktx2",value])},
  setDRACOLoader(value){this.calls.push(["draco",value])}
 };
}
const directImport=mockLoader(),libraryImport=mockLoader();
assert.equal(context.__configure(directImport),directImport,"Helper should return the configured GLTFLoader.");
assert.equal(context.__configure(libraryImport),libraryImport);
for(const loader of [directImport,libraryImport]){
 assert.equal(loader.calls.length,3,"All GLTF loaders must receive all three decoders.");
 assert.equal(loader.calls[0][0],"meshopt");
 assert.equal(loader.calls[0][1],meshopt);
 assert.equal(loader.calls[1][0],"ktx2");
 assert.equal(loader.calls[2][0],"draco");
 assert.equal(loader.calls[1][1],directImport.calls[1][1],"KTX2 decoder should be shared.");
 assert.equal(loader.calls[2][1],directImport.calls[2][1],"Draco decoder should be shared.");
}
assert.equal(FakeKTX2Loader.instances.length,1,"KTX2 loader should initialize once.");
assert.equal(FakeKTX2Loader.instances[0].calls.length,2,"KTX2 loader should be configured and detect renderer support once.");
assert.equal(FakeKTX2Loader.instances[0].calls[1][1],renderer);
assert.equal(FakeDRACOLoader.instances.length,1,"Draco loader should initialize once.");
assert.match(FakeKTX2Loader.instances[0].calls[0][1],/three@0\.176\.0\/examples\/jsm\/libs\/basis\/$/);
assert.match(FakeDRACOLoader.instances[0].calls[0][1],/three@0\.176\.0\/examples\/jsm\/libs\/draco\/$/);

const directCall=(html.match(/configureMotionForgeGltfLoader\(new GLTFLoader\(manager\)\)/g)||[]).length;
const libraryCall=(html.match(/configureMotionForgeGltfLoader\(new GLTFLoader\(\)\)/g)||[]).length;
assert.equal(directCall,1,"User-selected GLB/GLTF import must use the shared decoders.");
assert.equal(libraryCall,1,"Online library GLB import must use the shared decoders.");
assert.equal((html.match(/new GLTFLoader\(/g)||[]).length,2,"No GLTFLoader creation should bypass shared decoder configuration.");

console.log("MOTION FORGE GLB decoder configuration: OK (Meshopt, KTX2, Draco on direct and library imports)");
