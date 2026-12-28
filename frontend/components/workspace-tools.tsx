"use client";

import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Check,
  Download,
  Film,
  KeyRound,
  Mic,
  Music2,
  Package,
  Plus,
  Save,
  Sparkles,
  Upload,
  X,
} from "lucide-react";
import {
  clearApiKey,
  getApiKey,
  getModelSettings,
  isSessionOnlyKey,
  maskApiKey,
  saveApiKey,
  saveModelSettings,
  TTS_VOICES,
  verifyApiKey,
  type DirectorModel,
  type ImageModel,
  type ModelSettings,
  type MotionGraphicsModel,
  type MusicModel,
  type TtsModel,
  type TtsVoice,
} from "../lib/credentials";
import { withBasePath } from "../lib/base-path";
import { getAssetRecord, getStoryboardData, listAssets } from "../lib/db";
import {
  createStandaloneImage,
  createStandaloneMusic,
  createStandaloneVideo,
  createStandaloneVoiceover,
} from "../lib/studio-engine";
import { useWorkspace } from "../lib/workspace";
import { useEditor } from "../lib/studio-store";
import { emptyBrand, type Asset, type Brand, type Clip, type Storyboard } from "../lib/studio-types";
import { PrivateMedia } from "./private-media";
import { LoadingState } from "./loading-state";
import { ReferenceLibrary } from "./reference-library";

const uid = () => crypto.randomUUID();

function AssetThumb({
  asset,
  projectId,
  onClick,
}: {
  asset: Asset;
  projectId: string;
  onClick: () => void;
}) {
  return (
    <button className="media-card" onClick={onClick}>
      <div className="media-thumb">
        {asset.type === "image" ? (
          <PrivateMedia projectId={projectId} artifactId={asset.id} image title={asset.title} />
        ) : asset.type === "voiceover" ? (
          <Mic size={24} />
        ) : asset.type === "music" || asset.type === "audio" ? (
          <Music2 size={24} />
        ) : (
          <Film size={24} />
        )}
      </div>
      <strong>{asset.title}</strong>
      <small>{asset.type}</small>
    </button>
  );
}

export function WorkspaceTools({
  panel,
  onClose,
  onOpenRun,
  onCreateBlank,
  onOpenComposition,
}: {
  panel: string;
  onClose: () => void;
  onOpenRun: (id: string) => void;
  onCreateBlank: () => Promise<void>;
  onOpenComposition: (id: string) => Promise<void>;
}) {
  const w = useWorkspace();
  const s = useEditor();
  const [tab, setTab] = useState(panel === "brand" ? "brand" : panel);
  const [brand, setBrand] = useState<Brand>(w.data?.brand || emptyBrand);
  const [assetFilter, setAssetFilter] = useState("all");
  const [prompt, setPrompt] = useState("");
  const [videoDuration, setVideoDuration] = useState(6);
  const [voiceStyle, setVoiceStyle] = useState("warm, energetic studio narrator");
  const [transparentBg, setTransparentBg] = useState(false);

  // API Key & Model settings state
  const [models, setModels] = useState<ModelSettings>(() => getModelSettings());
  const [newKey, setNewKey] = useState("");
  const [sessionOnly, setSessionOnly] = useState(() => isSessionOnlyKey());
  const [keyStatus, setKeyStatus] = useState("");

  const [assetPreview, setAssetPreview] = useState<{ asset: Asset; url: string } | null>(null);
  const [story, setStory] = useState<Storyboard | null>(null);
  const uploadRef = useRef<HTMLInputElement>(null);
  const drawer = useRef<HTMLElement>(null);

  useEffect(() => {
    setTab(panel);
  }, [panel]);

  useEffect(() => {
    if (w.data?.brand) setBrand(w.data.brand);
  }, [w.data?.project.brand_version]);

  useEffect(
    () => () => {
      if (assetPreview?.url) URL.revokeObjectURL(assetPreview.url);
    },
    [assetPreview],
  );

  useEffect(() => {
    const previous = document.activeElement as HTMLElement;
    drawer.current?.querySelector<HTMLButtonElement>("button")?.focus();
    return () => previous?.focus();
  }, []);

  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [onClose]);

  const assetPage = useQuery({
    queryKey: ["assets", w.projectId],
    queryFn: () => listAssets(w.projectId),
  });
  const assets = assetPage.data || [];

  function addClip(asset?: Asset) {
    const kind =
      asset?.type === "audio" || asset?.type === "voiceover" || asset?.type === "music"
        ? "audio"
        : asset?.type === "video" || asset?.type === "render"
          ? "video"
          : asset
            ? "image"
            : "text";
    const clip: Clip = {
      id: "clip-" + uid().slice(0, 8),
      artifact_id: asset?.id || null,
      kind,
      track: kind === "audio" ? 1 : kind === "text" ? 2 : 0,
      start: 0,
      duration: Math.min(asset?.media.duration_seconds || 5, s.timeline.duration_seconds),
      source_in: 0,
      text: kind === "text" ? "Your text" : asset?.title || "",
      volume: kind === "audio" ? 0.9 : 0,
      fade_in: 0,
      fade_out: 0,
      hidden: false,
    };
    s.edit({ ...s.timeline, clips: [...s.timeline.clips, clip] });
    s.select(clip.id);
    w.setNotice("Added to your cut. Open Edit timeline to adjust timing.");
  }

  async function viewAsset(asset: Asset) {
    if (asset.type === "composition") {
      await onOpenComposition(asset.id);
      onClose();
      return;
    }
    if (asset.type === "storyboard") {
      const sb = await getStoryboardData(asset.id);
      setStory(sb);
      return;
    }
    const rec = await getAssetRecord(asset.id);
    if (rec?.blob) {
      setAssetPreview({ asset, url: URL.createObjectURL(rec.blob) });
    }
  }

  function updateModel<K extends keyof ModelSettings>(key: K, value: ModelSettings[K]) {
    const next = saveModelSettings({ [key]: value });
    if (next) setModels(next);
  }

  const tabs =
    panel === "assets"
      ? [
          ["assets", "Assets"],
          ["generate", "Create media"],
        ]
      : [
          ["models", "API & Models"],
          ["brand", "Brand"],
          ["exports", "Exports"],
          ["activity", "Runs"],
        ];

  return (
    <div
      className="workspace-drawer-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <section
        ref={drawer}
        className="workspace-tools"
        role="dialog"
        aria-modal="true"
        aria-label="Workspace tools"
      >
        <header>
          <h2>{panel === "assets" ? "Library & Media" : "Studio Settings"}</h2>
          <button aria-label="Close tools" onClick={onClose}>
            <X size={20} />
          </button>
        </header>
        <nav>
          {tabs.map(([id, label]) => (
            <button key={id} aria-pressed={tab === id} onClick={() => setTab(id)}>
              {label}
            </button>
          ))}
        </nav>

        <div className="library-body">
          {tab === "models" && (
            <>
              <h3>
                <KeyRound size={15} /> Google AI Studio Credentials
              </h3>
              <p className="panel-intro">
                Active key: <code>{maskApiKey(getApiKey()) || "Not set"}</code> (
                {isSessionOnlyKey() ? "this tab only" : "saved in browser"}). Requests go directly to{" "}
                <code>generativelanguage.googleapis.com</code>.
              </p>
              <label>
                Replace API key
                <input
                  type="password"
                  placeholder="AIza..."
                  value={newKey}
                  onChange={(e) => setNewKey(e.target.value)}
                />
              </label>
              <label style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <input
                  type="checkbox"
                  checked={sessionOnly}
                  onChange={(e) => setSessionOnly(e.target.checked)}
                />
                Store for this tab only
              </label>
              <div className="chat-card-actions">
                <button
                  className="chat-button primary"
                  disabled={w.busy || !newKey.trim()}
                  onClick={() =>
                    void w.action(async () => {
                      const res = await verifyApiKey(newKey);
                      if (!res.ok) throw new Error(res.error);
                      saveApiKey(newKey, sessionOnly);
                      setNewKey("");
                      setKeyStatus("API key verified and saved.");
                    })
                  }
                >
                  <Check size={14} /> Verify &amp; save key
                </button>
                <button
                  className="chat-button"
                  disabled={w.busy}
                  onClick={() =>
                    void w.action(async () => {
                      const res = await verifyApiKey(getApiKey());
                      if (!res.ok) throw new Error(res.error);
                      setKeyStatus("Current key is valid.");
                    })
                  }
                >
                  Test current key
                </button>
                <button
                  className="chat-button"
                  onClick={() => {
                    clearApiKey();
                    window.location.assign(withBasePath("/"));
                  }}
                >
                  Clear key
                </button>
              </div>
              {keyStatus && <p role="status">{keyStatus}</p>}

              <h3>
                <Sparkles size={15} /> Gemini Model Selection
              </h3>
              <label>
                Motion Graphics Model (HyperFrames / GSAP)
                <select
                  value={models.motionGraphicsModel}
                  onChange={(e) =>
                    updateModel("motionGraphicsModel", e.target.value as MotionGraphicsModel)
                  }
                >
                  <option value="gemini-4-neon">gemini-4-neon · Frontier motion design (Default)</option>
                  <option value="gemini-helium">gemini-helium · Fast &amp; token-efficient</option>
                </select>
              </label>
              <label>
                Creative Director &amp; Chat Model
                <select
                  value={models.directorModel}
                  onChange={(e) => updateModel("directorModel", e.target.value as DirectorModel)}
                >
                  <option value="gemini-helium">gemini-helium · Fast everyday directing (Default)</option>
                  <option value="gemini-4-neon">gemini-4-neon · Frontier creative planning</option>
                </select>
              </label>
              <label>
                Video Generation Model
                <select value={models.videoModel} disabled>
                  <option value="gemini-omni-1.2-flash">
                    gemini-omni-1.2-flash · 3–15s video + native audio
                  </option>
                </select>
              </label>
              <label>
                Image Generation Model
                <select
                  value={models.imageModel}
                  onChange={(e) => updateModel("imageModel", e.target.value as ImageModel)}
                >
                  <option value="gemini-nano-banana-2.1">
                    gemini-nano-banana-2.1 · High efficiency (Default)
                  </option>
                  <option value="gemini-nano-banana-3">
                    gemini-nano-banana-3 · Paid tier · 2K/4K &amp; transparent PNG
                  </option>
                  <option value="gemini-3.1-flash-lite-image">
                    gemini-3.1-flash-lite-image · Ultra-fast
                  </option>
                </select>
              </label>
              <label>
                Voiceover (TTS) Model
                <select
                  value={models.ttsModel}
                  onChange={(e) => updateModel("ttsModel", e.target.value as TtsModel)}
                >
                  <option value="gemini-3.8-flash-tts">
                    gemini-3.8-flash-tts · Expressive 130+ languages (Default)
                  </option>
                  <option value="gemini-3.8-flash-lite-tts">
                    gemini-3.8-flash-lite-tts · Fast &amp; lightweight
                  </option>
                </select>
              </label>
              <label>
                Default Voiceover Voice
                <select
                  value={models.ttsVoice}
                  onChange={(e) => updateModel("ttsVoice", e.target.value as TtsVoice)}
                >
                  {TTS_VOICES.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.label}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Optional Music Model (Lyria)
                <select
                  value={models.musicModel}
                  onChange={(e) => updateModel("musicModel", e.target.value as MusicModel)}
                >
                  <option value="lyria-3-clip-preview">
                    lyria-3-clip-preview · 30s instrumental clips (Default)
                  </option>
                  <option value="lyria-3.5">lyria-3.5 · Full-length stereo tracks</option>
                  <option value="lyria-4">lyria-4 · Paid tier flagship 48kHz stereo</option>
                </select>
              </label>
            </>
          )}

          {tab === "generate" && (
            <>
              <label>
                Prompt or voiceover script
                <textarea
                  maxLength={4000}
                  value={prompt}
                  placeholder="Describe an image, video clip, music track, or type a voiceover script…"
                  onChange={(e) => setPrompt(e.target.value)}
                />
              </label>
              <div className="field-pair">
                <label>
                  Video clip length (s)
                  <input
                    type="number"
                    min={3}
                    max={15}
                    value={videoDuration}
                    onChange={(e) =>
                      setVideoDuration(Math.max(3, Math.min(15, Number(e.target.value) || 6)))
                    }
                  />
                </label>
                <label>
                  Voiceover style
                  <input
                    value={voiceStyle}
                    onChange={(e) => setVoiceStyle(e.target.value)}
                    placeholder="warm and confident"
                  />
                </label>
              </div>
              {models.imageModel === "gemini-nano-banana-3" && (
                <label style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <input
                    type="checkbox"
                    checked={transparentBg}
                    onChange={(e) => setTransparentBg(e.target.checked)}
                  />
                  Transparent PNG background (Nano Banana 3)
                </label>
              )}
              <button
                className="primary"
                disabled={w.busy || !prompt.trim()}
                onClick={() =>
                  void w.action(async () => {
                    await createStandaloneImage(
                      w.projectId,
                      prompt,
                      s.timeline.aspect_ratio,
                      transparentBg,
                    );
                    w.setNotice(`Image generated with ${models.imageModel}.`);
                  })
                }
              >
                Create image ({models.imageModel})
              </button>
              <button
                className="secondary"
                disabled={w.busy || !prompt.trim()}
                onClick={() =>
                  void w.action(async () => {
                    await createStandaloneVideo(
                      w.projectId,
                      prompt,
                      s.timeline.aspect_ratio,
                      videoDuration,
                    );
                    w.setNotice(`Video clip generated with ${models.videoModel}.`);
                  })
                }
              >
                Create video clip ({models.videoModel})
              </button>
              <button
                className="secondary"
                disabled={w.busy || !prompt.trim()}
                onClick={() =>
                  void w.action(async () => {
                    await createStandaloneVoiceover(
                      w.projectId,
                      prompt,
                      models.ttsVoice,
                      voiceStyle,
                    );
                    w.setNotice(`Voiceover generated with ${models.ttsModel}.`);
                  })
                }
              >
                Create voiceover ({models.ttsVoice})
              </button>
              <button
                className="secondary"
                disabled={w.busy || !prompt.trim()}
                onClick={() =>
                  void w.action(async () => {
                    await createStandaloneMusic(w.projectId, prompt);
                    w.setNotice(`Instrumental music generated with ${models.musicModel}.`);
                  })
                }
              >
                Create instrumental music ({models.musicModel})
              </button>
            </>
          )}

          {tab === "assets" && (
            <>
              <ReferenceLibrary images={assets} />
              <button
                className="chat-button"
                disabled={w.busy}
                onClick={() =>
                  void w.action(async () => {
                    await onCreateBlank();
                    onClose();
                  })
                }
              >
                <Plus size={15} />
                Start a blank video
              </button>
              <div className="asset-filters">
                {["all", "image", "video", "voiceover", "music", "audio"].map((f) => (
                  <button
                    key={f}
                    className={assetFilter === f ? "active" : ""}
                    onClick={() => setAssetFilter(f)}
                  >
                    {f}
                  </button>
                ))}
              </div>
              <button
                className="upload-zone"
                disabled={w.busy}
                onClick={() => uploadRef.current?.click()}
              >
                <Upload size={20} />
                <strong>Import local files</strong>
                <small>Images · audio · video · brand fonts (stored in IndexedDB)</small>
              </button>
              <input
                type="file"
                hidden
                ref={uploadRef}
                accept="image/png,image/jpeg,video/mp4,audio/wav,audio/mpeg,.woff2,.ttf"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void w.action(() => w.importAsset(file));
                  e.target.value = "";
                }}
              />
              <div className="media-grid">
                {assets
                  .filter((a) => assetFilter === "all" || a.type === assetFilter)
                  .map((a) => (
                    <div key={a.id}>
                      <AssetThumb
                        asset={a}
                        projectId={w.projectId}
                        onClick={() => void w.action(() => viewAsset(a))}
                      />
                      {["image", "video", "audio", "voiceover", "music", "render"].includes(a.type) && (
                        <button
                          className="add-to-timeline"
                          disabled={!w.head}
                          onClick={() => addClip(a)}
                        >
                          <Plus size={11} /> Add to timeline
                        </button>
                      )}
                    </div>
                  ))}
              </div>
              {!assetPage.data ? (
                <LoadingState label="Loading your library…" />
              ) : (
                !assets.length && (
                  <p className="empty-note">
                    A clean canvas. Import a file or create your first image, video, or voiceover.
                  </p>
                )
              )}
            </>
          )}

          {tab === "brand" && (
            <>
              <p className="panel-intro">
                Brand palette, logo, and typography automatically inform Gemini 4 Neon / Helium motion graphics.
              </p>
              <h3>Brand palette</h3>
              <div className="color-fields">
                {Object.entries(brand.colors).map(([name, value]) => (
                  <label key={name}>
                    <input
                      type="color"
                      value={value}
                      onChange={(e) =>
                        setBrand({
                          ...brand,
                          colors: { ...brand.colors, [name]: e.target.value },
                        })
                      }
                    />
                    <span>
                      {name}
                      <small>{value.toUpperCase()}</small>
                    </span>
                  </label>
                ))}
              </div>
              <label>
                Exact logo
                <select
                  value={brand.logo || ""}
                  onChange={(e) => setBrand({ ...brand, logo: e.target.value || null })}
                >
                  <option value="">No logo selected</option>
                  {assets
                    .filter((a) => a.type === "image")
                    .map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.title}
                      </option>
                    ))}
                </select>
              </label>
              <h3>Brand typography</h3>
              {["heading", "body"].map((name) => (
                <label key={name}>
                  {name}
                  <select
                    value={brand.fonts[name] || ""}
                    onChange={(e) => {
                      const fonts = { ...brand.fonts };
                      if (e.target.value) fonts[name] = e.target.value;
                      else delete fonts[name];
                      setBrand({ ...brand, fonts });
                    }}
                  >
                    <option value="">Bundled Inter</option>
                    {assets
                      .filter((a) => a.type === "font")
                      .map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.title}
                        </option>
                      ))}
                  </select>
                </label>
              ))}
              <h3>Reference frames</h3>
              <div className="reference-list">
                {assets
                  .filter((a) => a.type === "image")
                  .map((a) => (
                    <label key={a.id}>
                      <input
                        type="checkbox"
                        checked={brand.reference_frames.includes(a.id)}
                        onChange={(e) =>
                          setBrand({
                            ...brand,
                            reference_frames: e.target.checked
                              ? [...brand.reference_frames, a.id].slice(0, 3)
                              : brand.reference_frames.filter((v) => v !== a.id),
                          })
                        }
                      />
                      {a.title}
                    </label>
                  ))}
              </div>
              <button
                className="primary full"
                disabled={w.busy}
                onClick={() => void w.action(() => w.saveBrand(brand))}
              >
                <Save size={14} /> Save brand version
              </button>
            </>
          )}

          {tab === "activity" && (
            <>
              <h3>Recent runs</h3>
              {w.data?.runs.length ? (
                w.data.runs.map((run) => (
                  <div className="run-card" key={run.run_id}>
                    <span className={`status-tag ${run.status}`}>
                      {run.status.replaceAll("_", " ")}
                    </span>
                    <strong>{run.workflow?.brief?.brief || "Video production"}</strong>
                    <small>
                      {run.workflow?.stage || "production"} · v{run.version}
                    </small>
                    <button
                      className="secondary"
                      disabled={w.busy}
                      onClick={() => {
                        onOpenRun(run.run_id);
                        onClose();
                      }}
                    >
                      Open video
                    </button>
                  </div>
                ))
              ) : (
                <p className="empty-note">No runs recorded yet.</p>
              )}
            </>
          )}

          {tab === "exports" && (
            <>
              <div className="chat-card-actions">
                <button
                  className="chat-button primary"
                  disabled={w.busy || !w.head || s.dirty}
                  onClick={() => void w.action(() => w.exportVideo())}
                >
                  <Download size={14} /> Export current video
                </button>
                <button
                  className="chat-button"
                  disabled={w.busy || !w.head}
                  onClick={() => void w.action(() => w.downloadPackageZip())}
                >
                  <Package size={14} /> Download HyperFrames ZIP
                </button>
              </div>
              <p className="panel-intro">
                Exports are rendered directly in your browser (Canvas + Web Audio + MediaRecorder) and stored locally in IndexedDB.
              </p>
              {assets
                .filter((a) => ["render", "composition"].includes(a.type))
                .map((a) => (
                  <div className="export-card" key={a.id}>
                    <Film size={24} />
                    <strong>{a.title}</strong>
                    <small>
                      {a.type === "composition"
                        ? `Editable HyperFrames package${a.provider?.model ? ` · ${a.provider.model}` : ""}`
                        : a.media.mime_type}
                    </small>
                    <button
                      className="secondary full"
                      disabled={w.busy}
                      onClick={() => void w.action(() => w.download(a))}
                    >
                      <Download size={14} /> Download {a.type === "composition" ? "ZIP" : "video"}
                    </button>
                  </div>
                ))}
              {!assets.some((a) => ["render", "composition"].includes(a.type)) && (
                <p className="empty-note">
                  Your browser exports and HyperFrames packages will appear here.
                </p>
              )}
            </>
          )}

          {assetPreview && (
            <div className="asset-preview-box" style={{ marginTop: 16 }}>
              <h4>{assetPreview.asset.title}</h4>
              {assetPreview.asset.type === "image" ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={assetPreview.url} alt={assetPreview.asset.title} style={{ maxWidth: "100%", borderRadius: 8 }} />
              ) : ["audio", "voiceover", "music"].includes(assetPreview.asset.type) ? (
                <audio src={assetPreview.url} controls style={{ width: "100%" }} />
              ) : (
                <video src={assetPreview.url} controls style={{ maxWidth: "100%", borderRadius: 8 }} />
              )}
              <div className="chat-card-actions" style={{ marginTop: 8 }}>
                <button
                  className="chat-button"
                  onClick={() => void w.download(assetPreview.asset)}
                >
                  <Download size={14} /> Download
                </button>
                <button className="chat-button" onClick={() => setAssetPreview(null)}>
                  Close preview
                </button>
              </div>
            </div>
          )}

          {story && (
            <div style={{ marginTop: 16 }}>
              <h4>Storyboard ({story.duration_seconds}s)</h4>
              {story.scenes.map((sc) => (
                <p key={sc.id}>
                  <strong>{sc.objective}</strong>: {sc.exact_copy.join(" · ")}
                </p>
              ))}
              <button className="chat-button" onClick={() => setStory(null)}>
                Close
              </button>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
