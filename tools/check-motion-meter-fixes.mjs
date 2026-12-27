import fs from "node:fs";
import vm from "node:vm";
import assert from "node:assert/strict";

const htmlPath=process.argv[2]||"index.html";
const html=fs.readFileSync(htmlPath,"utf8");

// Verify that absolute quaternion tracks are converted relative to the loaded
// model's rest rotation, not relative to the first incoming track sample.
const motionStart=html.indexOf("function normalizeAIMotionBoneName");
const motionEnd=html.indexOf("\nfunction getAIMotionAssetCommands",motionStart);
assert.ok(motionStart>0&&motionEnd>motionStart,"Motion track conversion code was not found.");

class TestQuaternion{
 constructor(x=0,y=0,z=0,w=1){this.x=x;this.y=y;this.z=z;this.w=w}
 clone(){return new TestQuaternion(this.x,this.y,this.z,this.w)}
 normalize(){const n=Math.hypot(this.x,this.y,this.z,this.w)||1;this.x/=n;this.y/=n;this.z/=n;this.w/=n;return this}
 dot(q){return this.x*q.x+this.y*q.y+this.z*q.z+this.w*q.w}
 set(x,y,z,w){this.x=x;this.y=y;this.z=z;this.w=w;return this}
 invert(){this.x=-this.x;this.y=-this.y;this.z=-this.z;return this}
 multiply(q){
  const ax=this.x,ay=this.y,az=this.z,aw=this.w,bx=q.x,by=q.y,bz=q.z,bw=q.w;
  return this.set(ax*bw+aw*bx+ay*bz-az*by,ay*bw+aw*by+az*bx-ax*bz,az*bw+aw*bz+ax*by-ay*bx,aw*bw-ax*bx-ay*by-az*bz);
 }
 slerp(q,t){
  let dot=this.dot(q),target=q;
  if(dot<0){dot=-dot;target=q.clone().set(-q.x,-q.y,-q.z,-q.w)}
  if(dot>.9995)return this.set(this.x+(target.x-this.x)*t,this.y+(target.y-this.y)*t,this.z+(target.z-this.z)*t,this.w+(target.w-this.w)*t).normalize();
  const theta=Math.acos(Math.max(-1,Math.min(1,dot))),sin=Math.sin(theta),a=Math.sin((1-t)*theta)/sin,b=Math.sin(t*theta)/sin;
  return this.set(this.x*a+target.x*b,this.y*a+target.y*b,this.z*a+target.z*b,this.w*a+target.w*b).normalize();
 }
}
const rad=d=>d*Math.PI/180;
const qz=d=>new TestQuaternion(0,0,Math.sin(rad(d)/2),Math.cos(rad(d)/2));
class TestVector3{
 constructor(x=0,y=0,z=0){this.x=x;this.y=y;this.z=z}
 clone(){return new TestVector3(this.x,this.y,this.z)}
 toArray(){return [this.x,this.y,this.z]}
}
const restQuaternion=qz(45),firstAbsolute=qz(90),lastAbsolute=qz(180);
const restPosition=new TestVector3(1,2,3);
const motionState={bones:[{name:"RightArm",uuid:"right-arm"}],rest:new Map([["right-arm",{quaternion:restQuaternion,position:restPosition}]])};
const motionContext={state:motionState,THREE:{Quaternion:TestQuaternion,Vector3:TestVector3,MathUtils:{clamp:(v,min,max)=>Math.max(min,Math.min(max,v))}}};
vm.runInNewContext(html.slice(motionStart,motionEnd)+"\nglobalThis.__convertTracks=convertMotionTrackList;globalThis.__convertFrames=convertMotionFrameList;globalThis.__normalizeBoneSpec=normalizeMotionBoneSpec;",motionContext,{timeout:5000});
const converted=motionContext.__convertTracks({fps:30},[
 {name:"RightArm.quaternion",times:[0,1/30],values:[firstAbsolute.x,firstAbsolute.y,firstAbsolute.z,firstAbsolute.w,lastAbsolute.x,lastAbsolute.y,lastAbsolute.z,lastAbsolute.w]}
],"tracks-test");
const firstDelta=new TestQuaternion(...converted.frames[0].bones.RightArm.rotQuatDelta);
const lastDelta=new TestQuaternion(...converted.frames[1].bones.RightArm.rotQuatDelta);
assert.ok(Math.abs(restQuaternion.clone().multiply(firstDelta).normalize().dot(firstAbsolute))>0.99999,"First key must reproduce its absolute rotation from the loaded rest pose.");
assert.ok(Math.abs(restQuaternion.clone().multiply(lastDelta).normalize().dot(lastAbsolute))>0.99999,"Last key must reproduce its absolute rotation from the loaded rest pose.");

// The frame-list format also accepts absolute quaternion and position keys.
// It must use the loaded rest pose rather than treating the first key as a delta baseline.
const frameConverted=motionContext.__convertFrames({fps:30},[
 {frame:0,bones:{RightArm:{quaternion:[firstAbsolute.x,firstAbsolute.y,firstAbsolute.z,firstAbsolute.w],position:[1,2,3]}}},
 {frame:1,bones:{RightArm:{quaternion:[lastAbsolute.x,lastAbsolute.y,lastAbsolute.z,lastAbsolute.w],position:[2,2,3]}}}
],"frames-test");
const frameFirstDelta=new TestQuaternion(...frameConverted.frames[0].bones.RightArm.rotQuatDelta);
const frameLastDelta=new TestQuaternion(...frameConverted.frames[1].bones.RightArm.rotQuatDelta);
assert.ok(Math.abs(restQuaternion.clone().multiply(frameFirstDelta).normalize().dot(firstAbsolute))>0.99999,"Frame-list first quaternion must reproduce its absolute rotation.");
assert.ok(Math.abs(restQuaternion.clone().multiply(frameLastDelta).normalize().dot(lastAbsolute))>0.99999,"Frame-list last quaternion must reproduce its absolute rotation.");
assert.equal(JSON.stringify(frameConverted.frames[0].bones.RightArm.posOffset),JSON.stringify([0,0,0]),"Frame-list first absolute position must align to loaded rest position.");
assert.equal(JSON.stringify(frameConverted.frames[1].bones.RightArm.posOffset),JSON.stringify([1,0,0]),"Frame-list later absolute position must become a rest-relative offset.");

// Absolute position tracks need the same rest-pose treatment as absolute quaternion tracks.
const positionTrack=motionContext.__convertTracks({fps:30},[
 {name:"RightArm.position",times:[0,1/30],values:[1,2,3,2,2,3]}
],"position-track-test");
assert.equal(JSON.stringify(positionTrack.frames[0].bones.RightArm.posOffset),JSON.stringify([0,0,0]),"First absolute position track key must align to loaded rest position.");
assert.equal(JSON.stringify(positionTrack.frames[1].bones.RightArm.posOffset),JSON.stringify([1,0,0]),"Later absolute position track key must be converted relative to loaded rest position.");

// Three.js VectorKeyframeTrack rotation channels are radians even when the
// serialized type is the full class name rather than the shorthand "vector".
const vectorRotation=motionContext.__convertTracks({fps:30},[
 {name:"RightArm.rotation",type:"VectorKeyframeTrack",times:[0,1/30],values:[0,0,0,0,Math.PI/2,0]}
],"vector-rotation-test");
assert.equal(JSON.stringify(vectorRotation.frames[1].bones.RightArm.rot),JSON.stringify([0,90,0]),"VectorKeyframeTrack rotation values must be converted from radians to degrees.");
const vectorRotationKeys=motionContext.__convertTracks({fps:30},[
 {name:"RightArm.rotation",type:"VectorKeyframeTrack",keyframes:[{frame:0,value:[0,0,0]},{frame:1,value:[0,Math.PI/2,0]}]}
],"vector-rotation-keyframes-test");
assert.equal(JSON.stringify(vectorRotationKeys.frames[1].bones.RightArm.rot),JSON.stringify([0,90,0]),"VectorKeyframeTrack keyframe rotation values must also be converted from radians.");

// Bone scale is not represented in the app's timeline/export tracks. Refuse it
// explicitly so a JSON file can never report success while silently dropping scale.
assert.throws(()=>motionContext.__normalizeBoneSpec({scale:[1,1,1]},{}),/scaleアニメーションは現在未対応/);
assert.throws(()=>motionContext.__convertTracks({fps:30},[
 {name:"RightArm.scale",times:[0,1/30],values:[1,1,1,1.2,1.2,1.2]}
],"unsupported-scale-test"),/scaleトラックは現在未対応/);

// Execute the actual prop transform helpers with a Mixamo-like 0.01 parent scale.
const propStart=html.indexOf("function getPropParentWorldScale");
const propEnd=html.indexOf("\nfunction applyLibraryPropFrame",propStart);
assert.ok(propStart>0&&propEnd>propStart,"Meter-based prop transform helpers were not found.");
const propPrelude = [
 'const state={libraryPropKeyframes:new Map()};',
 'function normalizeAIMotionScale(value,label="scale"){',
 ' let values=typeof value==="number"?[value,value,value]:Array.isArray(value)?value.slice(0,3).map(Number):value&&typeof value==="object"?["x","y","z"].map(k=>Number(value[k])):[];',
 ' if(values.length<3||values.some(v=>!Number.isFinite(v)||v<=0||v>100))throw new Error(label+" invalid");return values;',
 '}',
 'function aiPropVector(value,fallback,size=3){',
 ' if(value==null)return fallback.slice();if(typeof value==="number"&&size===3)return [value,value,value];',
 ' const keys=size===4?["x","y","z","w"]:["x","y","z"];const values=Array.isArray(value)?value:(value&&typeof value==="object"?keys.map(k=>value[k]):[]);',
 ' if(values.length<size)return fallback.slice();const out=values.slice(0,size).map(Number);return out.every(Number.isFinite)?out:fallback.slice();',
 '}',
 'function vec(initial=[0,0,0]){let a=initial.slice();return {x:a[0],y:a[1],z:a[2],set(x,y,z){a=[x,y,z];[this.x,this.y,this.z]=a;return this},fromArray(v){a=v.slice();[this.x,this.y,this.z]=a;return this},toArray(){return a.slice()}}}',
 'function getPropSnapshot(p){return {p:p.position.toArray(),q:p.quaternion.toArray(),s:p.scale.toArray()}}',
 'function setPropKeyframe(p,frame,patch){const prior=state.libraryPropKeyframes.get(p.userData.instanceId)?.get(frame)||getPropSnapshot(p);state.libraryPropKeyframes.set(p.userData.instanceId,new Map([[frame,{p:(patch.p||prior.p).slice(),q:(patch.q||prior.q).slice(),s:(patch.s||prior.s).slice()}]]))}',
 'class V3{constructor(x=1,y=1,z=1){this.set(x,y,z)}set(x,y,z){this.x=x;this.y=y;this.z=z;return this}}',
 'class Q{constructor(x=0,y=0,z=0,w=1){this.v=[x,y,z,w]}normalize(){const n=Math.hypot(...this.v)||1;this.v=this.v.map(v=>v/n);return this}toArray(){return this.v.slice()}setFromEuler(){return this}}',
 'const THREE={Vector3:V3,Quaternion:Q,Euler:class{constructor(x,y,z,order){Object.assign(this,{x,y,z,order})}}};',
 'const parent={updateWorldMatrix(){},getWorldScale(v){return v.set(0.01,0.01,0.01)}};',
 'const prop={parent,userData:{instanceId:"sword",libraryAsset:{baseScale:1,baseSizeMeters:[0.82,0.41,0.2]}},position:vec(),quaternion:new Q(),scale:vec([1,1,1]),updateMatrix(){},updateMatrixWorld(){}};',
 'globalThis.__state=state;'
].join("\n");
const propContext={};
vm.runInNewContext(propPrelude+"\n"+html.slice(propStart,propEnd)+"\nglobalThis.__prop={prop,setPropPositionMeters,setPropBaseScaleInWorld,applyPropTransformFields};",propContext,{timeout:5000});
const p=propContext.__prop.prop;
propContext.__prop.setPropBaseScaleInWorld(p);
propContext.__prop.setPropPositionMeters(p,[0,0.08,0]);
assert.ok(Math.abs(p.position.toArray()[1]-8)<1e-9,"Default 0.08m offset must become 8 local units under a 0.01 parent scale.");
assert.ok(Math.abs(p.position.toArray()[1]*0.01-0.08)<1e-9,"Default hand offset must remain 0.08m in world space.");

propContext.__prop.applyPropTransformFields(p,{position:[0,0.06,0],scale:0.5},undefined,30);
assert.ok(Math.abs(p.position.toArray()[1]*0.01-0.06)<1e-9,"JSON position must be interpreted in meters and converted into parent-local units.");
const expectedUniform=0.5/0.82/0.01;
assert.ok(p.scale.toArray().every(v=>Math.abs(v-expectedUniform)<1e-8),"scale:0.5 must create a uniform 0.5m maximum dimension despite 0.01 inherited scale.");

propContext.__prop.applyPropTransformFields(p,{scale:[0.25,0.5,0.75]},undefined,30);
const expectedAxes=[0.25/0.82/0.01,0.5/0.41/0.01,0.75/0.2/0.01];
assert.ok(p.scale.toArray().every((v,i)=>Math.abs(v-expectedAxes[i])<1e-8),"XYZ scale arrays must set bounding dimensions in meters.");

propContext.__prop.applyPropTransformFields(p,{frame:12,position:[0.1,0.2,0.3],sizeMeters:0.12},undefined,30);
const key=propContext.__state.libraryPropKeyframes.get("sword").get(12);
assert.ok(Math.abs(key.p[0]*0.01-0.1)<1e-9&&Math.abs(key.p[1]*0.01-0.2)<1e-9&&Math.abs(key.p[2]*0.01-0.3)<1e-9,"Keyframed positions must also use meters.");
assert.ok(Math.abs(Math.max(...[0.82,0.41,0.2].map((v,i)=>v*key.s[i]*0.01))-0.12)<1e-8,"sizeMeters must set the requested real-world maximum dimension.");

propContext.__prop.applyPropTransformFields(p,{scaleMultiplier:0.5},undefined,30);
assert.ok(p.scale.toArray().every(v=>Math.abs(v-50)<1e-8),"scaleMultiplier must retain the previous multiplier behavior with inherited-scale compensation.");

console.log("MOTION FORGE tracks and frame-list rest-pose rotation/position: OK");
console.log("MOTION FORGE prop meter transforms: OK (position, 0.08m hand offset, scale meters, XYZ sizes, keyframes, legacy multiplier)");
