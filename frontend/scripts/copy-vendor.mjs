import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const outDir = resolve(root, "public/vendor");
mkdirSync(outDir, { recursive: true });

const roots = [resolve(root, "node_modules"), resolve(root, "../node_modules")];

function findFile(relativePath) {
  for (const base of roots) {
    const candidate = resolve(base, relativePath);
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(`Missing vendor asset: ${relativePath}`);
}

const files = [
  ["gsap/dist/gsap.min.js", "gsap.min.js"],
  ["@hyperframes/core/dist/hyperframe.runtime.iife.js", "hyperframe.runtime.iife.js"],
  ["@fontsource/inter/files/inter-latin-400-normal.woff2", "inter-latin-400-normal.woff2"],
];

for (const [src, dest] of files) {
  copyFileSync(findFile(src), resolve(outDir, dest));
}

console.log(`Copied ${files.length} HyperFrames vendor assets to public/vendor/`);
