import { execFileSync } from "node:child_process";
import { readdir } from "node:fs/promises";
import path from "node:path";

async function collectJsFiles(root) {
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  const files = [];
  for (const entry of entries) {
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectJsFiles(full)));
      continue;
    }
    if (entry.isFile() && (entry.name.endsWith(".js") || entry.name.endsWith(".mjs"))) {
      files.push(full);
    }
  }
  return files;
}

const roots = ["lib", "pages/api", "evaluation", "tests/js", "scripts"];
const files = [];
for (const root of roots) {
  files.push(...(await collectJsFiles(root)));
}

for (const file of files.sort()) {
  execFileSync(process.execPath, ["--check", file], { stdio: "inherit" });
}

console.log(`lint: checked ${files.length} files`);
