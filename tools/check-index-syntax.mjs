import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const htmlPath = path.resolve(process.argv[2] || "index.html");
const html = fs.readFileSync(htmlPath, "utf8");
const match = html.match(/<script\\b([^>]*)>([\\s\\S]*?)<\\/script>/gi)?.find((tag) => /type=["']module["']/.test(tag.slice(0, tag.indexOf(">"))));
if (!match) throw new Error("No module script found in " + htmlPath);
const code = match.slice(match.indexOf(">") + 1, -9);
const tempPath = path.join(os.tmpdir(), "motion-forge-module-check.mjs");
fs.writeFileSync(tempPath, code);
const result = spawnSync(process.execPath, ["--check", tempPath], { encoding: "utf8" });
if (result.stdout) process.stdout.write(result.stdout);
if (result.stderr) process.stderr.write(result.stderr);
if (result.status !== 0) process.exit(result.status || 1);
console.log("MOTION FORGE module syntax: OK");
