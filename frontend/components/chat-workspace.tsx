"use client";

import Link from "next/link";
import dynamic from "next/dynamic";
import { useEffect, useRef, useState } from "react";
import {
  ArrowUp,
  Check,
  ChevronDown,
  Clapperboard,
  Download,
  Grid2X2,
  Images,
  KeyRound,
  LogOut,
  Mic,
  Music2,
  Palette,
  PanelLeftClose,
  PanelLeftOpen,
  Paperclip,
  Plus,
  Settings2,
  SlidersHorizontal,
  Sparkles,
  Square,
  Trash2,
  X,
} from "lucide-react";
import {
  clearApiKey,
  getModelSettings,
  saveModelSettings,
  subscribeCredentials,
  TTS_VOICES,
  type ModelSettings,
  type MotionGraphicsModel,
  type TtsVoice,
} from "../lib/credentials";
import { withBasePath } from "../lib/base-path";
import { getAssetRecord } from "../lib/db";
import { useWorkspace } from "../lib/workspace";
import { useEditor } from "../lib/studio-store";
import { confirmAction } from "../lib/confirm";
import { LoadingState } from "./loading-state";
import type {
  Asset,
  Conversation,
  CreativePreferences,
  MessageBlock,
  ProductionMode,
} from "../lib/studio-types";
import { Brand } from "./brand";
import { PrivateMedia } from "./private-media";

const WorkspaceTools = dynamic(() =>
  import("./workspace-tools").then((m) => m.WorkspaceTools),
);
const ProductionPlan = dynamic(() =>
  import("./production-view").then((m) => m.ProductionPlan),
);
const ProductionView = dynamic(() =>
  import("./production-view").then((m) => m.ProductionView),
);
const TimelineCanvas = dynamic(
  () => import("./timeline-canvas").then((m) => m.TimelineCanvas),
  {
    loading: () => (
      <LoadingState className="centered" label="Opening timeline…" />
    ),
  },
);
const InlineComposition = dynamic(() =>
  import("./preview").then((m) => m.CompositionPreview),
);

type Props = {
  conversations: Conversation[];
  historyLoading: boolean;
  historyError?: string;
  conversationId: string | null;
  onSelect: (id: string | null) => void;
  onCreate: (title?: string) => Promise<string>;
  onOpenRun: (id: string) => void;
  onCreateBlank: () => Promise<void>;
  onOpenComposition: (id: string) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
};

const activeStates = ["queued", "running", "waiting_for_jobs"];

export function ChatWorkspace({
  conversations,
  historyLoading,
  historyError,
  conversationId,
  onSelect,
  onCreate,
  onOpenRun,
  onCreateBlank,
  onOpenComposition,
  onDelete,
}: Props) {
  const w = useWorkspace();
  const s = useEditor();
  const [models, setModels] = useState<ModelSettings>(() => getModelSettings());
  const [sidebar, setSidebar] = useState(false);
  const [settings, setSettings] = useState(false);
  const [agentOpen, setAgentOpen] = useState(true);
  const [tools, setTools] = useState<string | null>(null);
  const [preferences, setPreferences] = useState<CreativePreferences>({
    vibe: null,
    motion: "real_time",
    production_mode: "hybrid",
    include_voiceover: false,
    voice: getModelSettings().ttsVoice,
    include_music: false,
  });
  const [policy, setPolicy] = useState("product_launch");
  const [agentWidth, setAgentWidth] = useState(400);
  const [canvas, setCanvas] = useState(false);
  const [text, setText] = useState("");
  const [duration, setDuration] = useState(12);
  const [format, setFormat] = useState<"9:16" | "16:9">("9:16");
  const [locale, setLocale] = useState("en");
  const [attachments, setAttachments] = useState<Asset[]>([]);
  const [newMessages, setNewMessages] = useState(false);
  const [leaveProjects, setLeaveProjects] = useState(false);

  const input = useRef<HTMLTextAreaElement>(null);
  const upload = useRef<HTMLInputElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const historyPanel = useRef<HTMLElement>(null);
  const atBottom = useRef(true);
  const openButton = useRef<HTMLElement | null>(null);
  const toolsButton = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const sync = () => setModels(getModelSettings());
    return subscribeCredentials(sync);
  }, []);

  function openTools(panel: string) {
    toolsButton.current = document.activeElement as HTMLElement;
    setTools(panel);
  }
  function closeTools() {
    setTools(null);
    requestAnimationFrame(() => toolsButton.current?.focus());
  }

  const query = w.conversationQuery;

  useEffect(() => {
    setCanvas(false);
    setAgentOpen(true);
    setText("");
    setAttachments([]);
    atBottom.current = true;
    setNewMessages(false);
  }, [conversationId]);

  const messages = [...(query.data?.messages || [])].sort((a, b) => a.sequence - b.sequence);
  const version =
    messages.map((m) => `${m.id}:${m.status}`).join("|") + (query.data?.run?.version ?? 0);

  useEffect(() => {
    if (atBottom.current) {
      scroll.current?.scrollTo({ top: scroll.current.scrollHeight });
    } else setNewMessages(true);
  }, [version]);

  useEffect(() => {
    const story = query.data?.production?.storyboard;
    if (story) {
      setDuration(story.duration_seconds);
      setFormat(story.aspect_ratio);
      if (story.creative_preferences) {
        setPreferences((prev) => ({ ...prev, ...story.creative_preferences }));
      }
    }
  }, [query.data?.conversation.storyboard_head]);

  const pending = (query.data?.approvals || []).filter(
    (a) => a.decision === "pending" && a.kind === "storyboard",
  );
  const directionPending = messages.some((m) => ["queued", "running"].includes(m.status || ""));
  const generating =
    directionPending || activeStates.includes(query.data?.run?.status || "") || !!w.exportProgress;

  async function send() {
    if (!text.trim() || w.busy) return;
    if (s.dirty) {
      w.setError("Save or discard your timeline edits before asking the director to change this video.");
      return;
    }
    const submitted = text.trim();
    await w.action(async () => {
      const id = conversationId || (await onCreate(submitted.slice(0, 72)));
      setText("");
      const refs = attachments.filter((a) => a.type === "image").map((a) => a.id).slice(0, 3);
      setAttachments([]);
      atBottom.current = true;
      await w.sendMessage({
        targetConversationId: id,
        text: submitted,
        duration_seconds: duration,
        aspect_ratio: format,
        locale,
        policy,
        preferences,
        reference_artifact_ids: refs,
      });
    });
  }

  async function acceptStoryboard(approvalId?: string) {
    await w.action(async () => {
      await w.approveStoryboard(approvalId);
    });
  }

  async function downloadById(id: string) {
    const rec = await getAssetRecord(id);
    if (rec) await w.download(rec);
  }

  function openTimeline() {
    openButton.current = document.activeElement as HTMLElement;
    setCanvas(true);
  }

  function closeTimeline() {
    s.play(false);
    setCanvas(false);
    openButton.current?.focus();
  }

  function revise(scene?: string) {
    setAgentOpen(true);
    setText(scene ? `Change ${scene}: ` : "Change the storyboard: ");
    input.current?.focus();
  }

  function refineMotionPrompt() {
    setAgentOpen(true);
    setText("Refine the motion graphics: ");
    input.current?.focus();
  }

  async function handleDeleteScene(sceneId: string, label: string) {
    if (
      !(await confirmAction({
        title: "Delete this scene?",
        message: `Your video will get shorter by the length of ${label}. Other scenes are kept.`,
        confirmLabel: "Delete scene",
      }))
    )
      return;
    await w.action(() => w.deleteScene(sceneId));
  }

  async function goProjects() {
    if (s.dirty) {
      setLeaveProjects(true);
      return;
    }
    window.location.assign(withBasePath("/"));
  }

  async function handleExportVideo() {
    if (s.dirty) {
      await w.action(async () => {
        await w.save();
        setCanvas(false);
        await w.exportVideo();
      });
      return;
    }
    await w.action(() => w.exportVideo());
  }

  const currentHead = query.data?.conversation.composition_head;
  const failed = query.data?.run?.status === "failed";

  return (
    <main
      className={`chat-workspace unified-workspace ${conversationId ? "has-video" : "idea-screen"} ${agentOpen ? "" : "agent-collapsed"} ${canvas ? "canvas-open" : ""}`}
    >
      <header className="chat-header unified-header">
        <Link
          href="/"
          aria-label="VibeShorts home"
          onClick={(e) => {
            e.preventDefault();
            void goProjects();
          }}
        >
          <Brand compact />
        </Link>
        <button
          onClick={() => setSidebar((v) => !v)}
          aria-label={sidebar ? "Close projects" : "Open projects"}
          aria-expanded={sidebar}
        >
          Videos
        </button>
        <span className="workspace-breadcrumb">
          {w.data?.project.name || "Loading…"} /{" "}
          <strong>
            {query.data?.conversation.title || (conversationId ? "Loading…" : "New video")}
          </strong>
        </span>
        <span className="chat-header-spacer" />
        <button
          className="workspace-status"
          title="Configure Google AI Studio models & API key"
          onClick={() => openTools("models")}
        >
          <Sparkles size={13} aria-hidden="true" />{" "}
          {w.exportProgress
            ? `${w.exportProgress.label} (${w.exportProgress.pct}%)`
            : failed
              ? "Needs attention"
              : generating
                ? "Creating with Gemini…"
                : s.dirty
                  ? "Unsaved edits"
                  : `Motion: ${models.motionGraphicsModel === "gemini-4-neon" ? "Gemini 4 Neon" : "Gemini Helium"}`}
        </button>
        {conversationId && (
          <button
            aria-label={agentOpen ? "Collapse agent" : "Open agent"}
            aria-expanded={agentOpen}
            onClick={() => setAgentOpen((v) => !v)}
          >
            {agentOpen ? <PanelLeftClose size={18} /> : <PanelLeftOpen size={18} />}
            <span>Agent</span>
          </button>
        )}
        <button
          className="chat-button primary"
          disabled={w.busy || generating || !currentHead}
          onClick={() => void handleExportVideo()}
        >
          <Download size={15} />
          Export
        </button>
      </header>

      <nav className="workspace-rail" aria-label="Workspace navigation">
        <button title="New video" onClick={() => onSelect(null)}>
          <Plus size={21} />
          <span>New video</span>
        </button>
        <button
          title="Videos"
          aria-expanded={sidebar}
          onClick={() => setSidebar((v) => !v)}
        >
          <Grid2X2 size={20} />
          <span>Videos</span>
        </button>
        <button title="Style" onClick={() => openTools("style")}>
          <Palette size={20} />
          <span>Style</span>
        </button>
        <button title="Library" onClick={() => openTools("assets")}>
          <Images size={20} />
          <span>Library</span>
        </button>
        <span />
        <button title="API & Models" onClick={() => openTools("models")}>
          <KeyRound size={20} />
          <span>API &amp; Models</span>
        </button>
      </nav>

      {sidebar && (
        <aside
          ref={historyPanel}
          className="chat-sidebar"
          onKeyDown={(e) => {
            if (e.key === "Escape") setSidebar(false);
          }}
          role="dialog"
          aria-modal="true"
          aria-label="Projects and videos"
        >
          <div className="chat-sidebar-brand">
            <Link
              href="/"
              aria-label="All projects"
              onClick={(e) => {
                e.preventDefault();
                void goProjects();
              }}
            >
              <Brand compact />
            </Link>
          </div>
          <button
            className="chat-new-video"
            onClick={() => {
              onSelect(null);
              setSidebar(false);
            }}
          >
            <Plus size={18} /> New video
          </button>
          <span className="chat-sidebar-label">Your local videos</span>
          <nav>
            {conversations.map((c) => (
              <div className="chat-history-row" key={c.id}>
                <button
                  className={c.id === conversationId ? "selected" : ""}
                  onClick={() => {
                    onSelect(c.id);
                    setSidebar(false);
                  }}
                  title={c.title}
                >
                  <Clapperboard size={15} />
                  <span>{c.title}</span>
                </button>
                <button
                  className="delete-button"
                  disabled={w.busy}
                  aria-label={`Delete video ${c.title}`}
                  title="Delete video"
                  onClick={async () => {
                    if (
                      await confirmAction({
                        title: "Delete this video?",
                        message: `“${c.title}” — its chat and storyboard — will be permanently erased from this browser.`,
                        confirmLabel: "Delete video",
                      })
                    )
                      void w.action(() => onDelete(c.id));
                  }}
                >
                  <Trash2 size={15} />
                </button>
              </div>
            ))}
            {historyLoading ? (
              <LoadingState label="Loading your videos…" />
            ) : (
              !conversations.length && <p>Every idea gets its own conversation.</p>
            )}
          </nav>
          {(historyError || w.error) && <p role="alert">{historyError || w.error}</p>}
          <div className="chat-sidebar-footer">
            <button onClick={() => void goProjects()}>← All projects</button>
            <button
              onClick={() => {
                clearApiKey();
                window.location.assign(withBasePath("/"));
              }}
            >
              <LogOut size={15} /> Disconnect key
            </button>
          </div>
        </aside>
      )}

      <section
        className="chat-main"
        aria-label="Video agent"
        style={conversationId ? { width: agentWidth } : undefined}
      >
        {conversationId && (
          <header className="agent-heading">
            <Sparkles size={18} />
            <strong>Video agent</strong>
            <span>
              {models.directorModel} · {models.motionGraphicsModel}
            </span>
          </header>
        )}
        <div
          className="chat-scroll"
          ref={scroll}
          onScroll={() => {
            const node = scroll.current;
            if (node) {
              atBottom.current =
                node.scrollHeight - node.scrollTop - node.clientHeight < 100;
              if (atBottom.current) setNewMessages(false);
            }
          }}
        >
          <div className="chat-thread">
            {!messages.length && !(conversationId && query.isPending) && (
              <div className="chat-welcome">
                <span className="imagine-label">
                  <Sparkles size={18} /> 01 / IMAGINE
                </span>
                <h1>
                  What’s your <span>story?</span>
                </h1>
                <p>
                  Create AI video, images, voiceovers, and Gemini 4 Neon / Helium motion graphics — right in your browser.
                </p>
              </div>
            )}
            {conversationId && query.isPending && (
              <LoadingState className="centered" label="Loading your conversation…" />
            )}
            <ProductionPlan state={query.data} />
            {messages.map((message) => (
              <article className={`chat-message ${message.role}`} key={message.id}>
                <div className="chat-message-label">
                  {message.role === "assistant" ? (
                    <>
                      <span className="chat-avatar">
                        <Clapperboard size={15} />
                      </span>
                      Director
                    </>
                  ) : (
                    "You"
                  )}
                </div>
                <div className="chat-message-body">
                  {message.text && <p>{message.text}</p>}
                  {message.blocks
                    .filter((block) => {
                      if (
                        block.kind === "storyboard" &&
                        block.artifact_id === query.data?.conversation.storyboard_head
                      )
                        return false;
                      if (block.kind === "composition" && block.artifact_id === currentHead)
                        return false;
                      return true;
                    })
                    .map((block, index) => (
                      <ChatBlock
                        key={`${message.id}-${index}`}
                        block={block}
                        projectId={w.projectId}
                        onDownload={(id) => void w.action(() => downloadById(id))}
                        onTimeline={openTimeline}
                        onRevise={revise}
                        currentStoryboard={query.data?.conversation.storyboard_head || null}
                      />
                    ))}
                  {message.status === "running" && (
                    <small className="chat-thinking" role="status">
                      Planning with {models.directorModel}…
                    </small>
                  )}
                </div>
              </article>
            ))}

            {pending.map((approval) => (
              <section className="chat-review" key={approval.id} aria-label="Storyboard approval">
                <Check size={18} />
                <div>
                  <strong>Ready to create your video?</strong>
                  <p>
                    Approve this storyboard to generate media and craft motion graphics with{" "}
                    <strong>{models.motionGraphicsModel}</strong> directly in your browser.
                  </p>
                  <div className="chat-card-actions">
                    <button
                      className="chat-button primary"
                      disabled={w.busy || directionPending || s.dirty}
                      onClick={() => void acceptStoryboard(approval.id)}
                    >
                      Approve and create video
                    </button>
                    <button className="chat-button" onClick={() => revise()}>
                      Revise
                    </button>
                  </div>
                </div>
              </section>
            ))}

            {generating && (
              <div className="chat-production-status" role="status">
                <span className="chat-pulse" />
                {w.exportProgress
                  ? `${w.exportProgress.label} (${w.exportProgress.pct}%)`
                  : "Generating directly with Google AI Studio…"}
              </div>
            )}

            {failed && (
              <div className="chat-review">
                <div>
                  <strong>A generation step needs another try</strong>
                  {query.data?.run?.error?.message && (
                    <p role="alert">{query.data.run.error.message}</p>
                  )}
                  <p>Completed scenes and assets are saved locally in IndexedDB.</p>
                  <button
                    className="chat-button"
                    disabled={w.busy}
                    onClick={() => void acceptStoryboard()}
                  >
                    Retry failed step
                  </button>
                </div>
              </div>
            )}

            {(w.error || query.error) && (
              <p className="chat-error" role="alert">
                {w.error || (query.error as Error)?.message}
              </p>
            )}
            {w.notice && (
              <p className="chat-notice" role="status">
                {w.notice}
              </p>
            )}
          </div>
        </div>

        {newMessages && (
          <button
            className="chat-new-messages"
            onClick={() => {
              atBottom.current = true;
              setNewMessages(false);
              scroll.current?.scrollTo({ top: scroll.current.scrollHeight });
            }}
          >
            New messages <ChevronDown size={15} />
          </button>
        )}

        <footer className="chat-composer-region">
          <form
            className="chat-composer"
            onSubmit={(e) => {
              e.preventDefault();
              void send();
            }}
          >
            {attachments.length > 0 && (
              <div className="chat-attachments">
                {attachments.map((a) => (
                  <span key={a.id}>
                    {a.title}
                    <button
                      type="button"
                      aria-label={`Remove ${a.title}`}
                      onClick={() => setAttachments((v) => v.filter((x) => x.id !== a.id))}
                    >
                      <X size={12} />
                    </button>
                  </span>
                ))}
              </div>
            )}
            <textarea
              ref={input}
              aria-label="Message your video director"
              value={text}
              maxLength={6000}
              rows={2}
              placeholder="Describe your video, ask for motion graphics, or request a change…"
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void send();
                }
              }}
            />
            {!conversationId && (
              <span className="agent-auto">
                <Sparkles size={14} /> {models.directorModel} · {models.motionGraphicsModel}
              </span>
            )}
            {settings && (
              <div className="chat-settings">
                <label>
                  Length
                  <select
                    value={duration}
                    onChange={(e) => setDuration(Number(e.target.value))}
                  >
                    {[6, 10, 12, 15, 20, 30].map((d) => (
                      <option key={d} value={d}>
                        {d} seconds
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Motion model
                  <select
                    value={models.motionGraphicsModel}
                    onChange={(e) =>
                      saveModelSettings({
                        motionGraphicsModel: e.target.value as MotionGraphicsModel,
                      })
                    }
                  >
                    <option value="gemini-4-neon">Gemini 4 Neon (Best)</option>
                    <option value="gemini-helium">Gemini Helium (Fast)</option>
                  </select>
                </label>
                <label>
                  Voiceover voice
                  <select
                    value={preferences.voice || models.ttsVoice}
                    onChange={(e) => {
                      const voice = e.target.value as TtsVoice;
                      setPreferences((p) => ({ ...p, voice }));
                      saveModelSettings({ ttsVoice: voice });
                    }}
                  >
                    {TTS_VOICES.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Language
                  <select value={locale} onChange={(e) => setLocale(e.target.value)}>
                    {[
                      ["en", "English"],
                      ["es", "Spanish"],
                      ["fr", "French"],
                      ["hi", "Hindi"],
                      ["de", "German"],
                      ["ja", "Japanese"],
                    ].map(([v, l]) => (
                      <option key={v} value={v}>
                        {l}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Creative policy
                  <select value={policy} onChange={(e) => setPolicy(e.target.value)}>
                    <option value="product_launch">Product launch</option>
                    <option value="explainer">Explainer</option>
                    <option value="social_ad">Social ad</option>
                  </select>
                </label>
              </div>
            )}
            <div className="chat-composer-actions">
              <input
                type="file"
                hidden
                ref={upload}
                accept="image/png,image/jpeg,video/mp4,audio/wav,audio/mpeg,.woff2,.ttf"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file)
                    void w.action(async () => {
                      const asset = await w.importAsset(file);
                      if (asset.type === "image") setAttachments((v) => [...v, asset].slice(0, 3));
                    });
                  e.target.value = "";
                }}
              />
              <button
                type="button"
                aria-label="Attach an asset"
                disabled={w.busy}
                onClick={() => upload.current?.click()}
              >
                <Paperclip size={19} />
              </button>
              <button
                type="button"
                aria-label="Voiceover"
                aria-pressed={!!preferences.include_voiceover}
                title={
                  preferences.include_voiceover
                    ? "Voiceover enabled (Gemini 3.8 TTS)"
                    : "Enable AI voiceover (Gemini 3.8 TTS)"
                }
                onClick={() =>
                  setPreferences((p) => ({ ...p, include_voiceover: !p.include_voiceover }))
                }
              >
                <Mic size={17} />
                {!conversationId && (preferences.include_voiceover ? "Voiceover: On" : "Voiceover")}
              </button>
              <button
                type="button"
                aria-label="Music"
                aria-pressed={!!preferences.include_music}
                title={
                  preferences.include_music
                    ? "Background music enabled (Lyria)"
                    : "Enable background music (Lyria)"
                }
                onClick={() =>
                  setPreferences((p) => ({ ...p, include_music: !p.include_music }))
                }
              >
                <Music2 size={17} />
                {!conversationId && (preferences.include_music ? "Music: On" : "Music")}
              </button>
              <button
                type="button"
                aria-label="More options"
                aria-expanded={settings}
                onClick={() => setSettings((v) => !v)}
              >
                <Settings2 size={18} />
              </button>
              <span>
                {duration}s · {format}
              </span>
              <span className="chat-header-spacer" />
              {generating && (
                <button
                  type="button"
                  aria-label="Stop generation"
                  onClick={() => w.stopProduction()}
                >
                  <Square size={16} />
                </button>
              )}
              <button
                type="submit"
                className="chat-send"
                aria-label="Send message"
                disabled={w.busy || !text.trim()}
              >
                {!conversationId ? (
                  <>
                    Create storyboard <ArrowUp size={18} />
                  </>
                ) : (
                  <ArrowUp size={20} />
                )}
              </button>
            </div>
          </form>

          {!conversationId && (
            <>
              <CreativeControls
                preferences={preferences}
                onChange={setPreferences}
                format={format}
                onFormat={setFormat}
              />
              <div className="chat-starters">
                {[
                  "A kinetic typography product launch for an AI watch with voiceover",
                  "A perfume bottle on volcanic rock",
                  "Explain how transformers work in 12s using motion graphics",
                ].map((prompt) => (
                  <button
                    key={prompt}
                    onClick={() => {
                      setText(prompt);
                      input.current?.focus();
                    }}
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            </>
          )}
          <p className="chat-composer-hint">
            Runs 100% in your browser via Google AI Studio · Review the plan before generating media.
          </p>
        </footer>
      </section>

      {conversationId && (
        <>
          {agentOpen && (
            <div
              className="agent-resize"
              role="separator"
              tabIndex={0}
              aria-label="Resize agent"
              aria-orientation="vertical"
              onKeyDown={(e) => {
                if (e.key === "ArrowLeft") setAgentWidth((v) => Math.max(300, v - 30));
                if (e.key === "ArrowRight") setAgentWidth((v) => Math.min(600, v + 30));
              }}
              onPointerDown={(e) => {
                const grip = e.currentTarget;
                const start = e.clientX;
                const width = agentWidth;
                grip.setPointerCapture(e.pointerId);
                const move = (event: PointerEvent) =>
                  setAgentWidth(Math.max(300, Math.min(600, width + event.clientX - start)));
                const end = () => {
                  grip.removeEventListener("pointermove", move);
                  grip.removeEventListener("pointerup", end);
                  grip.removeEventListener("pointercancel", end);
                };
                grip.addEventListener("pointermove", move);
                grip.addEventListener("pointerup", end);
                grip.addEventListener("pointercancel", end);
              }}
            />
          )}
          <section className="video-workspace-content" aria-label="Video workspace">
            {canvas ? (
              <TimelineCanvas onClose={closeTimeline} />
            ) : (
              <ProductionView
                key={conversationId}
                state={query.data}
                onEdit={openTimeline}
                onRevise={revise}
                onRefineMotion={refineMotionPrompt}
                onDeleteScene={handleDeleteScene}
                onExport={() => void handleExportVideo()}
                onDownloadZip={() => void w.action(() => w.downloadPackageZip())}
                busy={w.busy || generating || directionPending}
                loading={query.isPending}
              />
            )}
          </section>
        </>
      )}

      {leaveProjects && (
        <StyleDrawer onClose={() => setLeaveProjects(false)} title="Unsaved timeline changes">
          <p>Save your changes before returning to projects?</p>
          <div className="chat-card-actions">
            <button className="chat-button" onClick={() => setLeaveProjects(false)}>
              Cancel
            </button>
            <button
              className="chat-button"
              onClick={() => {
                s.reset();
                window.location.assign(withBasePath("/"));
              }}
            >
              Discard
            </button>
            <button
              className="chat-button primary"
              disabled={w.busy}
              onClick={() =>
                void w.action(async () => {
                  await w.save();
                  window.location.assign(withBasePath("/"));
                })
              }
            >
              Save
            </button>
          </div>
        </StyleDrawer>
      )}

      {tools === "style" && (
        <StyleDrawer onClose={closeTools}>
          <CreativeControls
            preferences={preferences}
            onChange={setPreferences}
            format={format}
            onFormat={setFormat}
          />
          <p>
            Choose between hybrid AI Video + Motion Graphics, pure Gemini 4 Neon / Helium Motion Graphics, or Animated Stills.
          </p>
        </StyleDrawer>
      )}

      {tools && tools !== "style" && (
        <WorkspaceTools
          key={(conversationId || "root") + tools}
          panel={tools}
          onClose={closeTools}
          onOpenRun={onOpenRun}
          onCreateBlank={onCreateBlank}
          onOpenComposition={onOpenComposition}
        />
      )}
    </main>
  );
}

function ChatBlock({
  block,
  projectId,
  onDownload,
  onTimeline,
  onRevise,
  currentStoryboard,
}: {
  block: MessageBlock;
  projectId: string;
  onDownload: (id: string) => void;
  onTimeline: () => void;
  onRevise: (scene?: string) => void;
  currentStoryboard: string | null;
}) {
  if (block.kind === "storyboard" && block.storyboard)
    return (
      <section className="chat-storyboard-card">
        <header>
          <strong>Storyboard</strong>
          <span>
            {block.storyboard.duration_seconds}s · {block.storyboard.scenes.length} scenes
            {currentStoryboard !== block.artifact_id ? " · Earlier version" : ""}
          </span>
        </header>
        {block.storyboard.scenes.map((scene, i) => (
          <article key={scene.id}>
            <span className="chat-scene-number">{String(i + 1).padStart(2, "0")}</span>
            <div>
              <h3>{scene.objective}</h3>
              <p>{scene.visual_prompt}</p>
              {scene.exact_copy.length > 0 && <blockquote>{scene.exact_copy.join(" · ")}</blockquote>}
              <small>{scene.editorial_duration_seconds.toFixed(1)} seconds</small>
            </div>
          </article>
        ))}
        <div className="chat-card-actions">
          <button className="chat-button" onClick={() => onRevise()}>
            Revise storyboard
          </button>
        </div>
      </section>
    );
  if (block.kind === "attachment" && block.artifact_id)
    return <PrivateMedia projectId={projectId} artifactId={block.artifact_id} image title="Reference image" />;
  if (["scene", "video"].includes(block.kind) && block.artifact_id)
    return (
      <section className="chat-media-card">
        <PrivateMedia
          projectId={projectId}
          artifactId={block.artifact_id}
          title={block.kind === "scene" ? `Preview ${block.scene_id}` : "Combined video preview"}
        />
        <div className="chat-card-actions">
          <button className="chat-button" onClick={() => onRevise(block.scene_id)}>
            Revise {block.kind === "scene" ? "scene" : "video"}
          </button>
          {block.kind === "video" && (
            <button className="chat-button" onClick={onTimeline}>
              <SlidersHorizontal size={14} /> Edit
            </button>
          )}
        </div>
      </section>
    );
  if (block.kind === "composition" && block.artifact_id)
    return (
      <section className="chat-media-card">
        <InlineComposition projectId={projectId} artifactId={block.artifact_id} independent />
        <button className="chat-button" onClick={onTimeline}>
          Edit
        </button>
      </section>
    );
  if (block.kind === "export" && block.artifact_id)
    return (
      <button className="chat-button primary" onClick={() => onDownload(block.artifact_id!)}>
        <Download size={16} /> Download video
      </button>
    );
  return null;
}

function CreativeControls({
  preferences,
  onChange,
  format,
  onFormat,
}: {
  preferences: CreativePreferences;
  onChange: (value: CreativePreferences) => void;
  format: "9:16" | "16:9";
  onFormat: (value: "9:16" | "16:9") => void;
}) {
  const mode: ProductionMode = preferences.production_mode || "hybrid";
  return (
    <div className="creative-controls">
      <div role="group" aria-label="Production mode">
        <span>Mode</span>
        {(
          [
            ["hybrid", "Video + Motion"],
            ["motion_graphics", "Motion Graphics Only"],
            ["animated_stills", "Images + Motion"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            aria-pressed={mode === id}
            onClick={() => onChange({ ...preferences, production_mode: id })}
          >
            {label}
          </button>
        ))}
      </div>
      <div role="group" aria-label="Vibe">
        <span>Vibe</span>
        {(
          [
            ["cinematic", "Cinematic"],
            ["cartoon", "Cartoon"],
            ["collage", "Collage"],
            ["3d", "3D"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            aria-pressed={preferences.vibe === id}
            onClick={() =>
              onChange({ ...preferences, vibe: preferences.vibe === id ? null : id })
            }
          >
            {label}
          </button>
        ))}
      </div>
      <div role="group" aria-label="Format">
        <span>Format</span>
        {(["9:16", "16:9"] as const).map((id) => (
          <button
            key={id}
            type="button"
            aria-pressed={format === id}
            onClick={() => onFormat(id)}
          >
            {id}
          </button>
        ))}
      </div>
    </div>
  );
}

function StyleDrawer({
  children,
  onClose,
  title = "Style & mode",
}: {
  children: React.ReactNode;
  onClose: () => void;
  title?: string;
}) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement;
    ref.current?.querySelector<HTMLButtonElement>("button")?.focus();
    return () => previous?.focus();
  }, []);
  return (
    <div
      className="workspace-drawer-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <section
        ref={ref}
        className="workspace-tools"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onKeyDown={(e) => {
          if (e.key === "Escape") onClose();
        }}
      >
        <header>
          <h2>{title}</h2>
          <button aria-label="Close dialog" onClick={onClose}>
            <X size={20} />
          </button>
        </header>
        {children}
      </section>
    </div>
  );
}
