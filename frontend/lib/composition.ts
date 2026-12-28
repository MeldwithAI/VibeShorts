import { strToU8, zipSync } from "fflate";
import { withBasePath } from "./base-path";
import { getAssetRecord, getCompositionData } from "./db";
import { blobToBase64 } from "./gemini";
import type { MotionGraphicsBundle, Timeline } from "./studio-types";

const RUNTIME_LOCK = { hyperframes: "0.8.116", gsap: "3.15.0", schema: 1 };

type VendorBundle = {
  gsapJs: string;
  runtimeJs: string;
  interWoff2Bytes: Uint8Array;
  interWoff2DataUrl: string;
};

let vendorCache: Promise<VendorBundle> | null = null;

export function loadVendorBundle(): Promise<VendorBundle> {
  if (!vendorCache) {
    vendorCache = (async () => {
      const [gsapRes, runtimeRes, fontRes] = await Promise.all([
        fetch(withBasePath("/vendor/gsap.min.js")),
        fetch(withBasePath("/vendor/hyperframe.runtime.iife.js")),
        fetch(withBasePath("/vendor/inter-latin-400-normal.woff2")),
      ]);
      if (!gsapRes.ok || !runtimeRes.ok || !fontRes.ok) {
        throw new Error("HyperFrames vendor assets failed to load.");
      }
      const [gsapJs, runtimeJs, fontBuf] = await Promise.all([
        gsapRes.text(),
        runtimeRes.text(),
        fontRes.arrayBuffer(),
      ]);
      const interWoff2Bytes = new Uint8Array(fontBuf);
      const interWoff2DataUrl = `data:font/woff2;base64,${await blobToBase64(new Blob([interWoff2Bytes], { type: "font/woff2" }))}`;
      return { gsapJs, runtimeJs, interWoff2Bytes, interWoff2DataUrl };
    })();
  }
  return vendorCache;
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function mimeExtension(mime: string): string {
  return (
    (
      {
        "video/mp4": "mp4",
        "video/webm": "webm",
        "audio/wav": "wav",
        "audio/mpeg": "mp3",
        "image/png": "png",
        "image/jpeg": "jpg",
        "image/webp": "webp",
        "font/woff2": "woff2",
        "font/ttf": "ttf",
      } as Record<string, string>
    )[mime] || "bin"
  );
}

export function buildCompositionMarkup(
  spec: Timeline,
  paths: Record<string, string>,
  motionGraphics: MotionGraphicsBundle | null,
  fontUrl: string,
  inlineScripts?: { gsapJs: string; runtimeJs: string },
): string {
  const width = spec.aspect_ratio === "9:16" ? 720 : 1280;
  const height = spec.aspect_ratio === "9:16" ? 1280 : 720;
  const clips: string[] = [];
  const motions: string[] = [];

  for (const c of spec.clips) {
    const hiddenAttr = c.hidden ? ' data-hidden="true"' : "";
    const attrs = `id="${escapeHtml(c.id)}" class="clip" data-start="${c.start}" data-duration="${c.duration}" data-track-index="${c.track}"${hiddenAttr}`;

    if (c.kind === "text") {
      // If custom motion graphics already owns on-screen titles and this text clip wasn't manually edited/unhidden,
      // still render it cleanly when visible so timeline edits always reflect in preview.
      clips.push(
        `<div ${attrs} style="z-index:${30 + c.track};position:absolute;inset:0;display:flex;align-items:flex-end;justify-content:center;text-align:center;padding:110px 56px;font-size:52px;line-height:1.12;font-weight:700;overflow-wrap:break-word;text-shadow:0 3px 16px rgba(0,0,0,0.75);pointer-events:none">${escapeHtml(c.text)}</div>`,
      );
      motions.push(
        `tl.fromTo("#${c.id}",{y:24,opacity:0},{y:0,opacity:1,duration:0.35,ease:"power2.out"},${c.start});`,
      );
    } else if (c.kind === "image" && c.artifact_id && paths[c.artifact_id]) {
      const imageStyle =
        c.id === "brand-logo"
          ? "position:absolute;right:48px;top:60px;width:150px;height:96px;object-fit:contain;"
          : "position:absolute;inset:0;width:100%;height:100%;object-fit:cover;";
      clips.push(
        `<img ${attrs} src="${paths[c.artifact_id]}" style="${imageStyle}z-index:${c.track}"/>`,
      );
      if (c.id !== "brand-logo") {
        // Subtle Ken Burns motion on still frames so animated_stills feel alive.
        motions.push(
          `tl.fromTo("#${c.id}",{scale:1.02},{scale:1.09,duration:${c.duration},ease:"none"},${c.start});`,
        );
      }
    } else if (c.kind === "video" && c.artifact_id && paths[c.artifact_id]) {
      clips.push(
        `<video ${attrs} src="${paths[c.artifact_id]}" data-media-start="${c.source_in}" data-volume="0" muted playsinline style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover;z-index:${c.track}"></video>`,
      );
      if (c.volume > 0) {
        clips.push(
          `<audio id="${escapeHtml(c.id)}-audio" class="clip" data-start="${c.start}" data-duration="${c.duration}" data-track-index="${c.track}" src="${paths[c.artifact_id]}" data-media-start="${c.source_in}" data-volume="${c.volume}"></audio>`,
        );
      }
    } else if (c.kind === "audio" && c.artifact_id && paths[c.artifact_id]) {
      const automation = escapeHtml(
        JSON.stringify({
          version: 1,
          lanes: [
            {
              target: "volume",
              points: [
                { t: 0, v: c.fade_in ? 0 : c.volume },
                { t: c.fade_in, v: c.volume },
                { t: Math.max(c.fade_in, c.duration - c.fade_out), v: c.volume },
                { t: c.duration, v: c.fade_out ? 0 : c.volume },
              ],
            },
          ],
        }),
      );
      clips.push(
        `<audio ${attrs} src="${paths[c.artifact_id]}" data-media-start="${c.source_in}" data-volume="${c.volume}" data-automation="${automation}"></audio>`,
      );
    }
  }

  let fontCss = `@font-face{font-family:"Inter";src:url("${fontUrl}");font-weight:100 900} `;
  const brandFontId = spec.fonts?.heading || Object.values(spec.fonts || {})[0];
  if (brandFontId && paths[brandFontId]) {
    fontCss += `@font-face{font-family:"VibeShortsBrand";src:url("${paths[brandFontId]}")} `;
  }
  const fontFamily = brandFontId && paths[brandFontId] ? '"VibeShortsBrand","Inter",sans-serif' : '"Inter",system-ui,sans-serif';

  const mgMarkup = motionGraphics?.markup
    ? `<div id="mg-layer" style="position:absolute;inset:0;width:100%;height:100%;overflow:hidden;pointer-events:none;z-index:20">${motionGraphics.markup}</div>`
    : "";
  const mgCss = motionGraphics?.css || "";
  const mgScript = motionGraphics?.gsap_timeline
    ? `try { (function(tl, gsap, duration) { ${motionGraphics.gsap_timeline} })(tl, gsap, ${spec.duration_seconds}); } catch (e) { console.warn("Motion graphics timeline warning:", e); }`
    : "";

  const scriptsTag = inlineScripts
    ? `<script>${inlineScripts.gsapJs}</script><script>${inlineScripts.runtimeJs}</script>`
    : `<script src="assets/gsap.min.js"></script><script src="assets/runtime.iife.js"></script>`;

  const csp =
    "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' data: blob:; font-src 'self' data:; connect-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'";

  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${escapeHtml(csp)}"><title>${escapeHtml(spec.title)}</title>
<style>${fontCss}:root{--hf-font:${fontFamily};--hf-bg:${spec.background};--hf-fg:${spec.foreground};--hf-accent:${spec.accent};}html,body{margin:0;width:100%;height:100%;overflow:hidden}*{box-sizing:border-box}#root{width:100%;height:100%;position:relative;background:${spec.background};color:${spec.foreground};font-family:var(--hf-font)}video,img{display:block}${mgCss}</style>${scriptsTag}</head><body>
<div id="root" data-composition-id="vibeshorts" data-width="${width}" data-height="${height}" data-duration="${spec.duration_seconds}">${clips.join("")}${mgMarkup}</div>
<script>const tl=gsap.timeline({paused:true});${motions.join("")}${mgScript}window.__timelines=window.__timelines||{};window.__timelines["vibeshorts"]=tl;</script></body></html>`;
}

export async function buildPreviewFromDb(artifactId: string): Promise<{
  html: string;
  profile: { width: number; height: number; fps: number; duration_seconds: number };
}> {
  const data = await getCompositionData(artifactId);
  if (!data) throw new Error("Composition not found in local storage.");
  const vendor = await loadVendorBundle();
  const { timeline, motion_graphics, profile } = data;

  const assetIds = new Set<string>();
  for (const clip of timeline.clips) {
    if (clip.artifact_id) assetIds.add(clip.artifact_id);
  }
  for (const fontId of Object.values(timeline.fonts || {})) {
    if (fontId) assetIds.add(fontId);
  }

  const paths: Record<string, string> = {};
  await Promise.all(
    [...assetIds].map(async (id) => {
      const rec = await getAssetRecord(id);
      if (rec?.blob) {
        const mime = rec.media.mime_type || rec.blob.type || "application/octet-stream";
        paths[id] = `data:${mime};base64,${await blobToBase64(rec.blob)}`;
      }
    }),
  );

  const html = buildCompositionMarkup(
    timeline,
    paths,
    motion_graphics ?? timeline.motion_graphics ?? null,
    vendor.interWoff2DataUrl,
    { gsapJs: vendor.gsapJs, runtimeJs: vendor.runtimeJs },
  );

  return { html, profile };
}

export async function buildHyperframesZip(artifactId: string): Promise<{
  blob: Blob;
  filename: string;
}> {
  const data = await getCompositionData(artifactId);
  if (!data) throw new Error("Composition not found.");
  const vendor = await loadVendorBundle();
  const { timeline, motion_graphics, profile } = data;
  const mg = motion_graphics ?? timeline.motion_graphics ?? null;

  const files: Record<string, Uint8Array> = {};
  const paths: Record<string, string> = {};

  const assetIds = new Set<string>();
  for (const clip of timeline.clips) {
    if (clip.artifact_id) assetIds.add(clip.artifact_id);
  }
  for (const fontId of Object.values(timeline.fonts || {})) {
    if (fontId) assetIds.add(fontId);
  }

  for (const id of assetIds) {
    const rec = await getAssetRecord(id);
    if (!rec?.blob) continue;
    const ext = mimeExtension(rec.media.mime_type || rec.blob.type);
    const rel = `assets/${id}.${ext}`;
    paths[id] = rel;
    files[rel] = new Uint8Array(await rec.blob.arrayBuffer());
  }

  files["assets/inter.woff2"] = vendor.interWoff2Bytes;
  files["assets/gsap.min.js"] = strToU8(vendor.gsapJs);
  files["assets/runtime.iife.js"] = strToU8(vendor.runtimeJs);
  files["index.html"] = strToU8(
    buildCompositionMarkup(timeline, paths, mg, "assets/inter.woff2"),
  );
  files["timeline.json"] = strToU8(JSON.stringify(timeline, null, 2));
  if (mg) {
    files["motion-graphics.json"] = strToU8(JSON.stringify(mg, null, 2));
  }
  files["runtime-lock.json"] = strToU8(JSON.stringify(RUNTIME_LOCK, null, 2));
  files["hyperframes.json"] = strToU8(JSON.stringify({ name: "vibeshorts", entry: "index.html" }, null, 2));
  files["manifest.json"] = strToU8(
    JSON.stringify(
      {
        schema_version: 1,
        entrypoint: "index.html",
        input_artifact_ids: [...assetIds].sort(),
        timeline,
        motion_graphics: mg,
        runtime_lock: RUNTIME_LOCK,
        output_profile: profile,
      },
      null,
      2,
    ),
  );

  const zipped = zipSync(files, { level: 6 });
  const safeName = timeline.title.replace(/[^a-z0-9_-]+/gi, "-").replace(/^-|-$/g, "") || "vibeshorts";
  const zipBuffer = new Uint8Array(zipped.byteLength);
  zipBuffer.set(zipped);
  return {
    blob: new Blob([zipBuffer], { type: "application/zip" }),
    filename: `${safeName}-hyperframes.zip`,
  };
}
