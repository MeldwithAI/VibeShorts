"use client";

import dynamic from "next/dynamic";
import { useEffect, useRef, useState } from "react";
import { Check, Clapperboard, Download, Package, Sparkles, Trash2 } from "lucide-react";
import { useWorkspace } from "../lib/workspace";
import { acquireMedia } from "../lib/media-cache";
import type { ConversationState, ProductionStep } from "../lib/studio-types";
import { claimPlayback, PrivateMedia } from "./private-media";
import { LoadingState } from "./loading-state";

const CompositionPreview = dynamic(() =>
  import("./preview").then((m) => m.CompositionPreview),
);

const active = (step: ProductionStep) =>
  !["pending", "succeeded", "failed", "cancelled", "skipped"].includes(step.status);

const jobLabels: Record<string, string> = {
  succeeded: "Ready",
  skipped: "Skipped",
  pending: "Waiting",
  queued: "Queued",
  running: "Running",
  waiting_for_provider: "Generating",
  failed: "Failed",
  cancelled: "Stopped",
};

const label = (step: ProductionStep) =>
  jobLabels[step.status] || step.status.replaceAll("_", " ");

const awaitingApproval = (state?: ConversationState) =>
  state?.run?.approval?.kind === "storyboard" && state.run.approval.decision === "pending";

const stepLabel = (step: ProductionStep, state?: ConversationState) =>
  step.status === "pending" && awaitingApproval(state)
    ? "Generated after you approve"
    : label(step);

const elapsed = (step: ProductionStep, now: number) => {
  if (!step.created_at) return "";
  const seconds = Math.max(0, Math.round(now - step.created_at));
  return seconds < 60
    ? ` ${seconds}s`
    : ` ${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`;
};

export function ProductionPlan({ state }: { state?: ConversationState }) {
  const p = state?.production;
  const [now, setNow] = useState(() => Date.now() / 1000);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now() / 1000), 5000);
    return () => clearInterval(timer);
  }, []);

  if (!p?.storyboard) return null;

  const frames = p.scenes.map((scene) => scene.frame);
  const scenes = p.scenes.map((scene) =>
    scene.video.status === "pending" ? scene.generation : scene.video,
  );

  const group = (steps: ProductionStep[]) => {
    const nonSkipped = steps.filter((s) => s.status !== "skipped");
    if (!nonSkipped.length) return "Skipped";
    const ready = nonSkipped.filter((s) => s.status === "succeeded").length;
    const count = nonSkipped.length > 1 ? ` · ${ready}/${nonSkipped.length}` : "";
    return ready === nonSkipped.length
      ? "Ready"
      : nonSkipped.some((s) => s.status === "failed")
        ? "Needs attention" + count
        : nonSkipped.some(active)
          ? "In progress" + count
          : awaitingApproval(state)
            ? "After approval"
            : "Waiting" + count;
  };

  const rawTracked: [string, ProductionStep][] = [
    ...p.scenes.flatMap((scene, i): [string, ProductionStep][] => [
      [`Scene ${i + 1} image`, scene.frame],
      [`Scene ${i + 1} video`, scene.generation],
    ]),
    ["Voiceover", p.voiceover],
    ["Music", p.music_generation],
    ["Motion graphics", p.motion_graphics],
    ["Composition", p.composition],
  ];
  const tracked = rawTracked.filter(([, s]) => s.status !== "skipped");

  const done = tracked.filter(([, s]) => s.status === "succeeded").length;
  const working = tracked.filter(([, s]) => active(s));
  const failed = tracked.find(([, s]) => s.status === "failed");

  const planSteps: [string, string][] = [
    ["Plan", state?.run?.workflow?.stage === "storyboard" ? "Review required" : "Approved"],
    ...(p.mode !== "motion_graphics" ? [["Frames", group(frames)] as [string, string]] : []),
    ...(p.mode === "hybrid" ? [["Scenes", group(scenes)] as [string, string]] : []),
    ...(p.storyboard.voiceover?.enabled ? [["Voiceover", group([p.voiceover])] as [string, string]] : []),
    ...(p.storyboard.music?.enabled ? [["Music", group([p.music.status === "pending" ? p.music_generation : p.music])] as [string, string]] : []),
    ["Motion GFX", group([p.motion_graphics])],
    ["Preview", group([p.composition])],
  ];

  return (
    <section className="production-plan" aria-label="Production plan">
      <header>
        <Sparkles size={17} />
        <strong>Your video plan</strong>
        <span>
          {p.scenes.length} scenes · {p.storyboard.duration_seconds}s ·{" "}
          {p.mode === "motion_graphics"
            ? "Motion Graphics"
            : p.mode === "animated_stills"
              ? "Images + Motion"
              : "Video + Motion"}
        </span>
      </header>
      <ol>
        {planSteps.map(([name, status]) => (
          <li key={name} className={status === "Ready" || status === "Approved" ? "complete" : ""}>
            <span>
              {status === "Ready" || status === "Approved" ? <Check size={14} /> : <i />}
            </span>
            <strong>{name}</strong>
            <small>{status}</small>
          </li>
        ))}
      </ol>
      {state?.run?.workflow?.stage !== "storyboard" && (
        <p className="production-progress" role="status" aria-live="polite">
          {done}/{tracked.length} steps done
          {failed
            ? ` · ${failed[0]} failed: ${failed[1].error?.message || "unknown error"}`
            : working.length
              ? ` · ${working
                  .slice(0, 2)
                  .map(
                    ([name, step]) =>
                      `${name}${step.model ? ` (${step.model})` : ""}: ${label(step)}${elapsed(step, now)}`,
                  )
                  .join(", ")}`
              : ""}
        </p>
      )}
    </section>
  );
}

export function ProductionView({
  state,
  onEdit,
  onRevise,
  onRefineMotion,
  onDeleteScene,
  onExport,
  onDownloadZip,
  busy,
  loading,
}: {
  state?: ConversationState;
  loading: boolean;
  onEdit: () => void;
  onRevise: (scene?: string) => void;
  onRefineMotion: () => void;
  onDeleteScene: (scene: string, label: string) => void;
  onExport: () => void;
  onDownloadZip: () => void;
  busy: boolean;
}) {
  const w = useWorkspace();
  const p = state?.production;
  const [selected, setSelected] = useState<string | null>(null);
  const head = state?.conversation.composition_head;
  const hasPreview = !!head;

  const current =
    state?.run?.approval?.kind === "storyboard" && state.run.approval.decision === "pending"
      ? "storyboard"
      : hasPreview && ["preview", "complete"].includes(p?.stage || "preview")
        ? "preview"
        : p?.scenes.some((scene) => scene.video.artifact_id || active(scene.generation))
          ? "scenes"
          : "storyboard";
  const view = selected || current;
  const sceneCount = p?.scenes.length || 0;

  return (
    <div className="production-view">
      <header className="production-heading">
        <nav aria-label="Video stages">
          {[
            ["storyboard", "Storyboard"],
            ["scenes", "Scenes"],
            ["preview", "Preview"],
          ].map(([id, text]) => (
            <button
              key={id}
              aria-pressed={view === id}
              disabled={id === "preview" && !hasPreview}
              onClick={() => setSelected(id)}
            >
              {text}
            </button>
          ))}
        </nav>
        <span>{p?.scenes.length || 0} scenes</span>
        {selected && selected !== current && (
          <button className="chat-button" onClick={() => setSelected(null)}>
            Return to current step
          </button>
        )}
      </header>

      {loading ? (
        <LoadingState className="centered" label="Loading your video…" />
      ) : !p?.storyboard && !head ? (
        <div className="workspace-pending">
          <Sparkles size={28} />
          <h2>Let’s shape your story</h2>
          <p>
            Describe a video or motion-graphics explainer. Review the storyboard, then generate directly in your browser.
          </p>
        </div>
      ) : view === "preview" && head ? (
        <section className="combined-preview" aria-label="Combined video">
          <h2>Your video</h2>
          <CompositionPreview projectId={w.projectId} artifactId={head} independent />
          <div className="chat-card-actions">
            <button className="chat-button" disabled={!w.head || w.head !== head} onClick={onEdit}>
              Edit timeline
            </button>
            <button className="chat-button" disabled={busy} onClick={onRefineMotion}>
              <Sparkles size={14} /> Refine motion graphics
            </button>
            <button className="chat-button primary" disabled={busy} onClick={onExport}>
              <Download size={14} />{" "}
              {w.exportProgress ? `Exporting ${w.exportProgress.pct}%…` : "Export video"}
            </button>
            <button className="chat-button" disabled={busy} onClick={onDownloadZip}>
              <Package size={14} /> Download HyperFrames ZIP
            </button>
          </div>
          {w.exportProgress && (
            <p role="status">
              {w.exportProgress.label} ({w.exportProgress.pct}%)
            </p>
          )}
        </section>
      ) : (
        <>
          <div className="scene-grid">
            {p?.scenes.map((scene, i) => {
              const step =
                view === "scenes"
                  ? scene.video.artifact_id
                    ? scene.video
                    : scene.generation
                  : scene.frame;
              return (
                <article className="scene-card" key={scene.id}>
                  <div className="scene-card-media">
                    <span className="scene-card-badge">
                      {scene.visual_mode === "motion_graphics" || p.mode === "motion_graphics"
                        ? "MOTION"
                        : view === "scenes"
                          ? "SCENE"
                          : "FRAME"}{" "}
                      {String(i + 1).padStart(2, "0")}
                    </span>
                    <span className="scene-card-duration">
                      {scene.editorial_duration_seconds}s
                    </span>
                    {step.artifact_id ? (
                      <PrivateMedia
                        projectId={w.projectId}
                        artifactId={step.artifact_id}
                        image={view !== "scenes"}
                        title={view === "scenes" ? `Preview ${scene.id}` : scene.objective}
                      />
                    ) : (
                      <div className="scene-placeholder">
                        <Clapperboard size={26} />
                        <span>
                          {scene.visual_mode === "motion_graphics" || p.mode === "motion_graphics"
                            ? "Crafted by Gemini 4 Neon / Helium"
                            : stepLabel(step, state)}
                        </span>
                      </div>
                    )}
                  </div>
                  <h3>
                    {String(i + 1).padStart(2, "0")} {scene.objective}
                  </h3>
                  <p>
                    {view === "storyboard"
                      ? scene.motion_prompt || scene.visual_prompt
                      : scene.exact_copy.join(" · ")}
                  </p>
                  {scene.voiceover_line && (
                    <small>Voiceover: “{scene.voiceover_line}”</small>
                  )}
                  <small>{stepLabel(step, state)}</small>
                  {step.error && (
                    <p className="chat-error" role="alert">
                      {step.error.message}
                    </p>
                  )}
                  <div className="scene-card-actions">
                    <button className="chat-button" onClick={() => onRevise(scene.id)}>
                      Revise scene
                    </button>
                    <button
                      className="delete-button"
                      disabled={busy || sceneCount <= 2}
                      aria-label={`Delete scene ${i + 1}`}
                      title={sceneCount <= 2 ? "Keep at least 2 scenes" : "Delete scene"}
                      onClick={() =>
                        onDeleteScene(scene.id, `scene ${i + 1} (${scene.objective})`)
                      }
                    >
                      <Trash2 size={15} aria-hidden="true" />
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
          {p?.voiceover.artifact_id && (
            <section className="production-music">
              <h3>Voiceover (Gemini 3.8 TTS)</h3>
              <AudioPreview artifactId={p.voiceover.artifact_id} label="Voiceover preview" />
            </section>
          )}
          {p?.music.artifact_id && (
            <section className="production-music">
              <h3>Music (Lyria)</h3>
              <AudioPreview artifactId={p.music.artifact_id} label="Music preview" />
            </section>
          )}
          {p?.storyboard && (
            <section className="production-captions">
              <h3>On-screen copy</h3>
              {p.scenes.map((scene) => (
                <span key={scene.id}>{scene.exact_copy.join(" · ") || "No captions"}</span>
              ))}
            </section>
          )}
        </>
      )}
    </div>
  );
}

function AudioPreview({ artifactId, label }: { artifactId: string; label: string }) {
  const w = useWorkspace();
  const audio = useRef<HTMLAudioElement>(null);
  const [url, setUrl] = useState("");
  const [error, setError] = useState("");
  const [wave, setWave] = useState<number[]>([]);

  useEffect(() => {
    let active = true;
    setUrl("");
    setError("");
    setWave([]);
    const media = acquireMedia(w.projectId, artifactId);
    void media.ready
      .then(({ url }) => active && setUrl(url))
      .catch((e) => active && setError(e.message));
    void media
      .waveform()
      .then((wave) => active && setWave(wave))
      .catch(() => {});
    return () => {
      active = false;
      audio.current?.pause();
      media.release();
    };
  }, [w.projectId, artifactId]);

  useEffect(() => {
    const pause = (event: Event) => {
      if ((event as CustomEvent).detail !== audio.current) audio.current?.pause();
    };
    window.addEventListener("vibeshorts:play", pause);
    return () => window.removeEventListener("vibeshorts:play", pause);
  }, []);

  return (
    <>
      {error ? (
        <p role="alert">{error}</p>
      ) : url ? (
        <audio
          ref={audio}
          aria-label={label}
          src={url}
          controls
          onPlay={() => audio.current && claimPlayback(audio.current)}
        />
      ) : (
        <LoadingState label="Loading audio…" />
      )}
      {wave.length > 0 && (
        <div className="audio-waveform" aria-hidden="true">
          {wave.map((value, i) => (
            <i key={i} style={{ height: Math.max(2, value * 56) }} />
          ))}
        </div>
      )}
    </>
  );
}
