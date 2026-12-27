import fs from "node:fs";
import assert from "node:assert/strict";

const html=fs.readFileSync(process.argv[2]||"index.html","utf8");
const loadStart=html.indexOf("async function loadModel(");
const loadEnd=html.indexOf("\nfunction normalizeModel",loadStart);
assert.ok(loadStart>=0&&loadEnd>loadStart,"loadModel function was not found.");
const loadModel=html.slice(loadStart,loadEnd);
assert.match(loadModel,/if\(!main\)\{[\s\S]*?return false\}/,"Invalid model selection must report a failed load.");
assert.match(loadModel,/読み込み完了：[\s\S]*?return true/,"A model load must return true only after model setup has completed.");
assert.match(loadModel,/catch\(e\)\{[\s\S]*?return false\}finally/,"Model parse failures must return false after updating the UI.");

const restoreStart=html.indexOf("async function restoreMotionForgeAutosave()");
const restoreEnd=html.indexOf("\n$('saveProjectBtn')",restoreStart);
assert.ok(restoreStart>=0&&restoreEnd>restoreStart,"Autosave restore function was not found.");
const restore=html.slice(restoreStart,restoreEnd);
assert.match(restore,/const loaded=record\.modelBlob\?await loadModel\(\[main\],\[\]\):await loadModel\(\[main,\.\.\.assets\],assets\)/,
 "Autosave restore must check the model loader result.");
assert.match(restore,/if\(!loaded\|\|!state\.model\)throw new Error\(/,
 "Autosave restore must abort instead of reporting success without a loaded model.");
assert.match(restore,/setAutosaveStatus\('復元済み/,
 "Restore success status must remain after the model load validation.");

console.log("MOTION FORGE model load and autosave restore contract: OK");
