import gsap from "gsap";
import { getAssetRecord, getCompositionData, saveAsset } from "./db";
import { loadVendorBundle } from "./composition";
import type { Clip, MotionGraphicsBundle, Timeline } from "./studio-types";

type LoadedVisual = {
  clip: Clip;
  kind: "video" | "image";
  video?: HTMLVideoElement;
  image?: HTMLImageElement;
  url: string;
};

type LoadedAudio = {
  clip: Clip;
  buffer: AudioBuffer;
};

function pickRecorderMime(): { mimeType: string; ext: "mp4" | "webm" } {
  const candidates: Array<{ mimeType: string; ext: "mp4" | "webm" }> = [
    { mimeType: "video/mp4;codecs=avc1.42E01E,mp4a.40.2", ext: "mp4" },
    { mimeType: "video/mp4", ext: "mp4" },
    { mimeType: "video/webm;codecs=vp9,opus", ext: "webm" },
    { mimeType: "video/webm;codecs=vp8,opus", ext: "webm" },
    { mimeType: "video/webm", ext: "webm" },
  ];
  for (const c of candidates) {
    if (typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(c.mimeType)) {
      return c;
    }
  }
  return { mimeType: "", ext: "webm" };
}

function drawCover(
  ctx: CanvasRenderingContext2D,
  source: HTMLVideoElement | HTMLImageElement,
  sw: number,
  sh: number,
  dw: number,
  dh: number,
  scale = 1,
) {
  if (!sw || !sh) return;
  const srcRatio = sw / sh;
  const dstRatio = dw / dh;
  let rw = dw;
  let rh = dh;
  if (srcRatio > dstRatio) {
    rh = dh * scale;
    rw = rh * srcRatio;
  } else {
    rw = dw * scale;
    rh = rw / srcRatio;
  }
  const dx = (dw - rw) / 2;
  const dy = (dh - rh) / 2;
  ctx.drawImage(source, dx, dy, rw, rh);
}

async function renderDomToImage(
  htmlNode: HTMLElement,
  css: string,
  fontDataUrl: string,
  width: number,
  height: number,
  vars: { bg: string; fg: string; accent: string },
): Promise<HTMLImageElement | null> {
  const serialized = new XMLSerializer().serializeToString(htmlNode);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <foreignObject width="100%" height="100%">
      <div xmlns="http://www.w3.org/1999/xhtml" style="width:${width}px;height:${height}px;position:relative;overflow:hidden;font-family:'Inter',system-ui,sans-serif;color:${vars.fg};--hf-font:'Inter',system-ui,sans-serif;--hf-bg:${vars.bg};--hf-fg:${vars.fg};--hf-accent:${vars.accent};">
        <style>@font-face{font-family:"Inter";src:url("${fontDataUrl}");font-weight:100 900}*{box-sizing:border-box}${css}</style>
        ${serialized}
      </div>
    </foreignObject>
  </svg>`;
  const blob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Overlay frame failed"));
      el.src = url;
    });
    return img;
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function exportCompositionVideo(params: {
  projectId: string;
  compositionArtifactId: string;
  onProgress?: (pct: number, label: string) => void;
  signal?: AbortSignal;
}): Promise<{ assetId: string; blob: Blob; filename: string; mimeType: string }> {
  if (typeof MediaRecorder === "undefined") {
    throw new Error("This browser does not support in-browser video recording (MediaRecorder). Download the HyperFrames ZIP package instead.");
  }

  const data = await getCompositionData(params.compositionArtifactId);
  if (!data) throw new Error("Composition not found.");
  const { timeline, profile } = data;
  const mg: MotionGraphicsBundle | null = data.motion_graphics ?? timeline.motion_graphics ?? null;
  const vendor = await loadVendorBundle();

  const width = profile.width;
  const height = profile.height;
  const duration = Math.max(1, timeline.duration_seconds);
  const fps = 24;

  params.onProgress?.(5, "Loading media assets…");

  const visuals: LoadedVisual[] = [];
  const audioTracks: LoadedAudio[] = [];
  const urlsToRevoke: string[] = [];

  const audioCtx = new AudioContext();
  const audioDest = audioCtx.createMediaStreamDestination();

  try {
    // Load visual & audio clips from IndexedDB
    for (const clip of timeline.clips) {
      if (clip.hidden || !clip.artifact_id) continue;
      const rec = await getAssetRecord(clip.artifact_id);
      if (!rec?.blob) continue;

      if (clip.kind === "image") {
        const url = URL.createObjectURL(rec.blob);
        urlsToRevoke.push(url);
        const image = await new Promise<HTMLImageElement>((resolve, reject) => {
          const el = new Image();
          el.onload = () => resolve(el);
          el.onerror = () => reject(new Error(`Could not load image ${clip.id}`));
          el.src = url;
        });
        visuals.push({ clip, kind: "image", image, url });
      } else if (clip.kind === "video") {
        const url = URL.createObjectURL(rec.blob);
        urlsToRevoke.push(url);
        const video = document.createElement("video");
        video.muted = true;
        video.playsInline = true;
        video.preload = "auto";
        video.src = url;
        await new Promise<void>((resolve) => {
          const done = () => resolve();
          video.onloadeddata = done;
          video.onerror = done;
          setTimeout(done, 5000);
        });
        visuals.push({ clip, kind: "video", video, url });

        if (clip.volume > 0) {
          try {
            const decoded = await audioCtx.decodeAudioData(await rec.blob.arrayBuffer());
            audioTracks.push({ clip, buffer: decoded });
          } catch {
            // Video clip might not have an audio stream.
          }
        }
      } else if (clip.kind === "audio" && clip.volume > 0) {
        try {
          const decoded = await audioCtx.decodeAudioData(await rec.blob.arrayBuffer());
          audioTracks.push({ clip, buffer: decoded });
        } catch {
          // Ignore undecodable audio
        }
      }
    }

    // Mount hidden motion-graphics DOM host for GSAP seeking
    const mgHost = document.createElement("div");
    mgHost.style.cssText = `position:fixed;left:-99999px;top:0;width:${width}px;height:${height}px;overflow:hidden;pointer-events:none;opacity:1;`;
    let mgTimeline: gsap.core.Timeline | null = null;
    let mgLayerEl: HTMLElement | null = null;

    if (mg?.markup) {
      mgHost.innerHTML = `<div id="mg-layer" style="position:relative;width:${width}px;height:${height}px;overflow:hidden;">${mg.markup}</div>`;
      document.body.appendChild(mgHost);
      mgLayerEl = mgHost.querySelector("#mg-layer");
      mgTimeline = gsap.timeline({ paused: true });
      try {
        // eslint-disable-next-line no-new-func
        const buildTl = new Function("tl", "gsap", "duration", mg.gsap_timeline || "");
        buildTl(mgTimeline, gsap, duration);
      } catch {
        // Keep static markup if timeline snippet fails
      }
    }

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas 2D context unavailable.");

    const stream = canvas.captureStream(fps);
    for (const track of audioDest.stream.getAudioTracks()) {
      stream.addTrack(track);
    }

    const { mimeType, ext } = pickRecorderMime();
    const recorder = new MediaRecorder(
      stream,
      mimeType ? { mimeType, videoBitsPerSecond: 4_500_000 } : { videoBitsPerSecond: 4_500_000 },
    );
    const chunks: BlobPart[] = [];
    recorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) chunks.push(e.data);
    };
    const stopped = new Promise<void>((resolve) => {
      recorder.onstop = () => resolve();
    });

    if (audioCtx.state === "suspended") await audioCtx.resume();
    const baseAudioTime = audioCtx.currentTime + 0.08;

    // Schedule all audio clips with fade envelopes
    for (const track of audioTracks) {
      const source = audioCtx.createBufferSource();
      source.buffer = track.buffer;
      const gain = audioCtx.createGain();
      const startAt = baseAudioTime + track.clip.start;
      const endAt = startAt + track.clip.duration;
      const vol = Math.max(0, Math.min(1, track.clip.volume));
      const fadeIn = Math.max(0, Math.min(track.clip.fade_in || 0, track.clip.duration / 2));
      const fadeOut = Math.max(0, Math.min(track.clip.fade_out || 0, track.clip.duration / 2));

      if (fadeIn > 0) {
        gain.gain.setValueAtTime(0.0001, startAt);
        gain.gain.linearRampToValueAtTime(vol, startAt + fadeIn);
      } else {
        gain.gain.setValueAtTime(vol, startAt);
      }
      if (fadeOut > 0) {
        gain.gain.setValueAtTime(vol, Math.max(startAt + fadeIn, endAt - fadeOut));
        gain.gain.linearRampToValueAtTime(0.0001, endAt);
      }
      source.connect(gain).connect(audioDest);
      source.start(startAt, Math.max(0, track.clip.source_in || 0), track.clip.duration);
    }

    const textClips = timeline.clips.filter((c) => c.kind === "text" && !c.hidden && c.text.trim());
    const sortedVisuals = [...visuals].sort((a, b) => a.clip.track - b.clip.track);

    recorder.start(250);
    const startWall = performance.now();
    const frameInterval = 1000 / fps;

    try {
      while (true) {
        if (params.signal?.aborted) {
          throw new DOMException("Export cancelled", "AbortError");
        }
        const elapsed = (performance.now() - startWall) / 1000;
        if (elapsed >= duration) break;

        params.onProgress?.(
          Math.min(95, Math.round(10 + (elapsed / duration) * 85)),
          `Rendering ${elapsed.toFixed(1)}s / ${duration.toFixed(1)}s…`,
        );

        // 1. Background fill
        ctx.fillStyle = timeline.background || "#101014";
        ctx.fillRect(0, 0, width, height);

        // 2. Active video & image clips
        for (const v of sortedVisuals) {
          if (elapsed < v.clip.start || elapsed > v.clip.start + v.clip.duration) continue;
          const localTime = elapsed - v.clip.start;
          if (v.kind === "image" && v.image) {
            if (v.clip.id === "brand-logo") {
              ctx.drawImage(v.image, width - 198, 60, 150, 96);
            } else {
              const progress = Math.max(0, Math.min(1, localTime / Math.max(0.1, v.clip.duration)));
              drawCover(ctx, v.image, v.image.naturalWidth, v.image.naturalHeight, width, height, 1.02 + progress * 0.07);
            }
          } else if (v.kind === "video" && v.video) {
            const targetTime = Math.min(
              Math.max(0, (v.clip.source_in || 0) + localTime),
              Math.max(0, (v.video.duration || 10) - 0.04),
            );
            if (Math.abs(v.video.currentTime - targetTime) > 0.12) {
              v.video.currentTime = targetTime;
            }
            if (v.video.readyState >= 2) {
              drawCover(ctx, v.video, v.video.videoWidth, v.video.videoHeight, width, height, 1);
            }
          }
        }

        // 3. Motion graphics layer (Gemini 4 Neon / Helium GSAP timeline)
        if (mgLayerEl && mgTimeline) {
          mgTimeline.time(elapsed, false);
          const overlayImg = await renderDomToImage(
            mgLayerEl,
            mg?.css || "",
            vendor.interWoff2DataUrl,
            width,
            height,
            {
              bg: timeline.background,
              fg: timeline.foreground,
              accent: timeline.accent,
            },
          );
          if (overlayImg) {
            ctx.drawImage(overlayImg, 0, 0, width, height);
          }
        }

        // 4. Visible timeline text clips
        for (const tc of textClips) {
          if (elapsed < tc.start || elapsed > tc.start + tc.duration) continue;
          const local = elapsed - tc.start;
          const alpha = Math.min(1, local / 0.35);
          ctx.save();
          ctx.globalAlpha = alpha;
          ctx.font = '700 48px "Inter", system-ui, sans-serif';
          ctx.textAlign = "center";
          ctx.textBaseline = "bottom";
          ctx.fillStyle = timeline.foreground || "#ffffff";
          ctx.shadowColor = "rgba(0,0,0,0.8)";
          ctx.shadowBlur = 14;
          ctx.shadowOffsetY = 3;
          ctx.fillText(tc.text, width / 2, height - 110, width - 112);
          ctx.restore();
        }

        await new Promise((r) => setTimeout(r, Math.max(8, frameInterval * 0.7)));
      }
    } finally {
      if (mgHost.parentNode) mgHost.parentNode.removeChild(mgHost);
      if (recorder.state !== "inactive") recorder.stop();
      await stopped;
    }

    const outMime = recorder.mimeType || mimeType || (ext === "mp4" ? "video/mp4" : "video/webm");
    const blob = new Blob(chunks, { type: outMime });
    const safeName =
      timeline.title.replace(/[^a-z0-9_-]+/gi, "-").replace(/^-|-$/g, "") || "vibeshorts";
    const finalExt = outMime.includes("mp4") ? "mp4" : "webm";

    params.onProgress?.(98, "Saving video export…");
    const saved = await saveAsset({
      project_id: params.projectId,
      type: "render",
      title: `${timeline.title} (${finalExt.toUpperCase()})`,
      parent_id: params.compositionArtifactId,
      input_artifact_ids: [params.compositionArtifactId],
      media: {
        mime_type: outMime,
        duration_seconds: duration,
        width,
        height,
      },
      blob,
    });

    params.onProgress?.(100, "Export complete!");
    return {
      assetId: saved.id,
      blob,
      filename: `${safeName}.${finalExt}`,
      mimeType: outMime,
    };
  } finally {
    for (const url of urlsToRevoke) URL.revokeObjectURL(url);
    await audioCtx.close().catch(() => {});
  }
}
