// Test the actual pure asset/JSON helper slices from index.html to prevent test/runtime drift.
import fs from "node:fs";
import vm from "node:vm";
import assert from "node:assert/strict";

const htmlPath=process.argv[2]||"index.html";
const html=fs.readFileSync(htmlPath,"utf8");
const assetStart=html.indexOf("const LIBRARY_ASSETS=[");
const baseEnd=html.indexOf("\n];",assetStart)+3;
const remoteStart=html.indexOf("LIBRARY_ASSETS.push(",baseEnd);
const remoteEnd=html.indexOf("\n);",remoteStart)+3;
const helperStart=html.indexOf("function normalizeLibraryAssetToken",remoteEnd);
const helperEnd=html.indexOf("\nfunction assetSizeText",helperStart);
const commandStart=html.indexOf("function getAIMotionAssetCommands");
const commandEnd=html.indexOf("\nfunction normalizeAIMotionData",commandStart);
const normalizeStart=commandEnd+1;
const normalizeEnd=html.indexOf("\nfunction inspectAIMotionData",normalizeStart);
for(const [name,index] of Object.entries({assetStart,baseEnd,remoteStart,remoteEnd,helperStart,helperEnd,commandStart,commandEnd,normalizeStart,normalizeEnd})){
 if(index<1)throw new Error("Could not find "+name+" in "+htmlPath);
}
const source=[
 html.slice(assetStart,baseEnd),
 html.slice(remoteStart,remoteEnd),
 html.slice(helperStart,helperEnd),
 html.slice(commandStart,commandEnd),
 html.slice(normalizeStart,normalizeEnd),
 "globalThis.__mf={assets:LIBRARY_ASSETS,resolve:resolveLibraryAsset,normalizeToken:normalizeLibraryAssetToken,normalizeAction:normalizeLibraryAssetAction,getCommands:getAIMotionAssetCommands,normalizeMotion:normalizeAIMotionData,normalizeScale:normalizeAIMotionScale,characterScale:getAIMotionCharacterScale,applyCharacterScale:applyAIMotionCharacterScale};"
].join("\n");
const context={console};
vm.runInNewContext(source,context,{timeout:5000});
const api=context.__mf;
const added=api.assets.filter(item=>item.remoteUrl);
assert.equal(added.length,20,"All 20 online additions must be listed.");
assert.equal(added.filter(item=>item.category==="武器").length,13,"Expected 13 weapon assets.");
assert.equal(added.filter(item=>item.category==="食べ物").length,7,"Expected 7 food assets.");
for(const item of added){
 assert.ok(item.size>=102400&&item.size<=2097152,item.id+" violates 100KB–2MB");
 assert.equal(item.license,"CC0 1.0",item.id+" must be CC0");
 assert.ok(item.aliases?.length,item.id+" must have AI aliases");
 assert.equal(api.resolve(item.id)?.id,item.id,"Direct ID did not resolve: "+item.id);
 for(const alias of item.aliases){
  const resolved=api.resolve(alias);
  assert.ok(resolved,"Alias did not resolve: "+item.id+" / "+alias);
  assert.equal(resolved.id,item.id,"Alias resolved to the wrong asset: "+alias);
 }
}
assert.equal(api.resolve("katana")?.id,"online-katana-sword","English katana alias should resolve to the added GLB.");
assert.equal(api.resolve("日本刀")?.id,"online-katana-sword","Japanese katana alias should resolve to the added GLB.");
assert.equal(api.resolve("カレーライス")?.id,"online-curry-rice","Japanese food alias should resolve.");
assert.equal(api.resolve("チーズバーガー")?.id,"online-cheeseburger","Japanese food alias should resolve.");
assert.equal(api.normalizeAction("equip",true),"add");
assert.equal(api.normalizeAction("place",true),"add");
assert.equal(api.normalizeAction("move-to",false),"move");
assert.equal(api.normalizeAction("unequip",false),"detach");
assert.equal(api.normalizeAction("resize",false),"scale");
assert.equal(api.normalizeAction("size",false),"scale");
assert.equal(JSON.stringify(api.normalizeScale(1.5)),JSON.stringify([1.5,1.5,1.5]));
assert.equal(JSON.stringify(api.normalizeScale([1,1.5,0.75])),JSON.stringify([1,1.5,0.75]));
assert.equal(JSON.stringify(api.normalizeScale({x:0.8,y:1.2,z:1})),JSON.stringify([0.8,1.2,1]));
assert.throws(()=>api.normalizeScale(0),"Scale must reject zero and negative values.");
assert.equal(JSON.stringify(api.characterScale({character:{scale:1.25}})),JSON.stringify([1.25,1.25,1.25]));
assert.equal(JSON.stringify(api.characterScale({characterScale:[1,1.2,0.9]})),JSON.stringify([1,1.2,0.9]));
assert.equal(api.characterScale({}),null);
const sizedModel={scale:{values:null,set(x,y,z){this.values=[x,y,z]}},updateMatrixWorld(){this.updated=true}};
assert.equal(api.applyCharacterScale(sizedModel,{x:2,y:4,z:6},[1.5,0.5,2]),true);
assert.equal(JSON.stringify(sizedModel.scale.values),JSON.stringify([3,2,12]));
assert.equal(sizedModel.updated,true);
const list=api.getCommands({assets:[{action:"equip",asset:"katana",hand:"RightHand"}]});
assert.equal(list.length,1);
assert.equal(list[0].asset,"katana");
const grouped=api.getCommands({assets:{add:[{asset:"カレーライス"}],move:[{target:"meal",frame:12}]}});
assert.equal(grouped.length,2);
assert.equal(grouped[0].action,"add");
assert.equal(grouped[1].action,"move");
const keyed=api.getCommands({assets:{rightSword:{asset:"online-katana-sword",attachTo:"RightHand"}}});
assert.equal(keyed.length,1);
assert.equal(keyed[0].id,"rightSword");
const keyedAsset=api.getCommands({assets:{katana:{hand:"RightHand",position:[0,0.08,0]}}});
assert.equal(keyedAsset.length,1);
assert.equal(keyedAsset[0].asset,"katana","A library asset can be used as the object key.");
assert.equal(keyedAsset[0].action,"add","An asset-keyed object defaults to add.");
const motion=api.normalizeMotion({name:"asset-only-test",fps:30,frameCount:60,assets:[{action:"add",asset:"katana"}]});
assert.equal(motion.frameCount,60);
assert.equal(motion.frames.length,2);
assert.equal(motion._mfFormatLabel,"小物操作JSON");
const characterOnly=api.normalizeMotion({name:"character-size-only",character:{scale:1.4}});
assert.equal(characterOnly.frames.length,2,"Character-size-only JSON should be accepted without bone frames.");
assert.equal(characterOnly._mfFormatLabel,"キャラクターサイズJSON");
assert.equal(JSON.stringify(api.characterScale(characterOnly)),JSON.stringify([1.4,1.4,1.4]));
// Run the actual asset command loop against lightweight Three.js-independent test doubles.
const appHtml=html;
const applyStart=appHtml.indexOf("async function applyAIMotionAssetCommands");
const applyEnd=appHtml.indexOf("\nasync function addLibraryAsset",applyStart);
assert.ok(applyStart>0&&applyEnd>applyStart,"AI asset command handler must be present");
const appTestSource=String.raw`
const LIBRARY_ASSETS=__mf.assets;
function resolveLibraryAsset(value){return __mf.resolve(value)}
function normalizeLibraryAssetAction(value,hasAsset){return __mf.normalizeAction(value,hasAsset)}
function normalizeAIMotionScale(value,label){return __mf.normalizeScale(value,label)}
const state={
 model:{add(prop){prop.parent=this}},
 libraryProps:[],
 libraryPropKeyframes:new Map(),
 bones:[{name:"RightHand",isBone:true}]
};
function $(id){return {value:"MockModel"}}
function findAIBone(name){return state.bones.find(b=>b.name.toLowerCase()===String(name).toLowerCase())||null}
function findAIProp(target){
 const key=String(target||"");
 return state.libraryProps.find(p=>p.userData.instanceId===key||p.userData.libraryAsset.id===key||p.userData.libraryAsset.name===key)||null
}
function makeVector(initial=[0,0,0]){
 let v=initial.slice();
 return {set(x,y,z){v=[x,y,z]},fromArray(a){v=a.slice()},toArray(){return v.slice()}};
}
function makeQuaternion(){let v=[0,0,0,1];return {fromArray(a){v=a.slice()},toArray(){return v.slice()}}}
function getPropSnapshot(prop){return {p:prop.position.toArray(),q:prop.quaternion.toArray(),s:prop.scale.toArray()}}
function setPropKeyframe(prop,frame,patch){
 const id=prop.userData.instanceId;
 if(!state.libraryPropKeyframes.has(id))state.libraryPropKeyframes.set(id,new Map());
 const keys=state.libraryPropKeyframes.get(id),prior=keys.get(frame)||keys.get(0)||getPropSnapshot(prop);
 keys.set(frame,{p:(patch.p||prior.p).slice(),q:(patch.q||prior.q).slice(),s:(patch.s||prior.s).slice()});
}
function applyPropTransformFields(prop,command){
 const frame=command.frame??(command.time!==undefined?Math.round(Number(command.time)*30):undefined);
 const patch={};
 if(command.position!==undefined)patch.p=command.position.slice();
 if(command.rotationDeg!==undefined)patch.q=command.rotationDeg.slice();
 const scaleValue=command.scale??command.scaleMultiplier??command.size??command.sizeMultiplier;
 if(scaleValue!==undefined)patch.s=__mf.normalizeScale(scaleValue).map(v=>v*(prop.userData.libraryAsset.baseScale||1));
 if(frame!==undefined){setPropKeyframe(prop,Math.round(Number(frame)),patch);return}
 if(patch.p)prop.position.fromArray(patch.p);
 if(patch.q)prop.rotationDeg=patch.q;
 if(patch.s)prop.scale.fromArray(patch.s);
}
function setPropParent(prop,parent){prop.parent=parent}
function setPropBaseScaleInWorld(prop){}
function setPropPositionMeters(prop,value){prop.position.fromArray(value)}
async function createLibraryProp(item,instanceId){
 return {name:"MF_PROP_"+item.id,userData:{instanceId,libraryAsset:{id:item.id,name:item.name,category:item.category,icon:item.icon,baseScale:1}},position:makeVector(),quaternion:makeQuaternion(),scale:makeVector([1,1,1]),parent:null};
}
function removeLibraryProp(prop){state.libraryProps=state.libraryProps.filter(p=>p!==prop);state.libraryPropKeyframes.delete(prop.userData.instanceId)}
function applyLibraryPropFrame(){}
function renderLibraryPropList(){}
function updateModelInfo(){}
function setLibraryStatus(){}
globalThis.__state=state;
`;
const applyHandler=appHtml.slice(applyStart,applyEnd);
const applyContext={console,__mf:api};
vm.runInNewContext(appTestSource+"\n"+applyHandler+"\nglobalThis.__applyAssetCommands=applyAIMotionAssetCommands;",applyContext,{timeout:5000});
const applied=await applyContext.__applyAssetCommands(api.getCommands({assets:[
 {action:"equip",id:"heldKatana",asset:"katana",hand:"RightHand",position:[0,0.06,0],scale:0.5,keyframes:[{frame:0,position:[0,0.06,0]},{frame:25,position:[0.12,0.02,0]},{frame:59,position:[0,0.06,0]}]},
 {action:"add",id:"curryMeal",asset:"カレーライス",position:[0.55,0.8,0.25],size:[0.25,0.5,0.75]},
 {action:"move",target:"curryMeal",frame:30,position:[0.35,1.0,0.25]}
]}),60,30);
assert.equal(applied.added,2,"Should add the weapon and food assets.");
assert.equal(applied.updated,1,"Should update the named food prop.");
assert.equal(applied.errors.length,0,"The example command sequence should not produce errors.");
const held=applyContext.__state.libraryProps.find(p=>p.userData.instanceId==="heldKatana");
const meal=applyContext.__state.libraryProps.find(p=>p.userData.instanceId==="curryMeal");
assert.equal(held.userData.libraryAsset.id,"online-katana-sword");
assert.equal(held.parent.name,"RightHand","equip/hand must attach the weapon to the requested bone.");
assert.equal(held.position.toArray()[1],0.06,"explicit hand-local position should be preserved.");
assert.equal(JSON.stringify(held.scale.toArray()),JSON.stringify([0.5,0.5,0.5]),"scale:number should resize an equipped asset uniformly.");
assert.equal(meal.userData.libraryAsset.id,"online-curry-rice");
assert.equal(JSON.stringify(meal.scale.toArray()),JSON.stringify([0.25,0.5,0.75]),"size:[x,y,z] should resize a food prop non-uniformly.");
assert.ok(applyContext.__state.libraryPropKeyframes.get("curryMeal").has(30),"move frame must create a prop keyframe.");
console.log("MOTION FORGE AI asset command execution: OK (equip, add, move, keyframes, bone attach)");

console.log("MOTION FORGE AI asset JSON: OK");
console.log("Tested "+added.length+" added GLB assets, "+added.reduce((n,a)=>n+a.aliases.length,0)+" aliases, JSON array/object/grouped formats, action aliases, and assets-only JSON.");
