import { createServer } from "node:http";
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const outDir = resolve(fileURLToPath(new URL("../out", import.meta.url)));
const port = Number(process.env.PORT || 3100);

const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
};

createServer((req, res) => {
  const url = new URL(req.url || "/", `http://127.0.0.1:${port}`);
  let pathname = decodeURIComponent(url.pathname);
  if (pathname === "/") pathname = "/index.html";

  let filePath = join(outDir, pathname);
  if (existsSync(filePath) && statSync(filePath).isDirectory()) {
    const indexCandidate = join(filePath, "index.html");
    filePath = existsSync(indexCandidate) ? indexCandidate : join(outDir, "404.html");
  } else if (!existsSync(filePath)) {
    const clean = filePath.replace(/\/$/, "");
    if (existsSync(`${clean}.html`)) filePath = `${clean}.html`;
    else if (existsSync(join(clean, "index.html"))) filePath = join(clean, "index.html");
    else filePath = join(outDir, "404.html");
  }

  const ext = extname(filePath);
  res.writeHead(filePath.endsWith("404.html") ? 404 : 200, {
    "Content-Type": mimeTypes[ext] || "application/octet-stream",
    "Cache-Control": "no-store",
  });
  res.end(readFileSync(filePath));
}).listen(port, "127.0.0.1", () => {
  console.log(`Serving static export ${outDir} at http://127.0.0.1:${port}`);
});
