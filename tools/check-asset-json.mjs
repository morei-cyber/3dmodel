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
 "globalThis.__mf={assets:LIBRARY_ASSETS,resolve:resolveLibraryAsset,normalizeToken:normalizeLibraryAssetToken,normalizeAction:normalizeLibraryAssetAction,getCommands:getAIMotionAssetCommands,normalizeMotion:normalizeAIMotionData};"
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
const motion=api.normalizeMotion({name:"asset-only-test",fps:30,frameCount:60,assets:[{action:"add",asset:"katana"}]});
assert.equal(motion.frameCount,60);
assert.equal(motion.frames.length,2);
assert.equal(motion._mfFormatLabel,"小物操作JSON");
console.log("MOTION FORGE AI asset JSON: OK");
console.log("Tested "+added.length+" added GLB assets, "+added.reduce((n,a)=>n+a.aliases.length,0)+" aliases, JSON array/object/grouped formats, action aliases, and assets-only JSON.");
