import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const htmlPath = path.resolve(process.argv[2] || "index.html");
const html = fs.readFileSync(htmlPath, "utf8");
const scripts = [...html.matchAll(/<script\\b([^>]*)>([\\s\\S]*?)<\\/script>/gi)]
  .filter(([, attrs]) => !/\\btype=["']importmap["']/i.test(attrs));
if (!scripts.length) throw new Error("No executable inline scripts found in " + htmlPath);

for (const [index, match] of scripts.entries()) {
  const attrs = match[1] || "";
  const source = match[2] || "";
  const kind = /\\btype=["']module["']/i.test(attrs) ? "module" : "classic";
  const tempPath = path.join(os.tmpdir(), "motion-forge-" + index + (kind === "module" ? ".mjs" : ".js"));
  fs.writeFileSync(tempPath, source);
  const result = spawnSync(process.execPath, ["--check", tempPath], { encoding: "utf8" });
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.status !== 0) process.exit(result.status || 1);
  console.log("MOTION FORGE " + kind + " script " + index + ": OK");
}
console.log("MOTION FORGE all inline scripts: OK (" + scripts.length + ")");
