"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useQueryClient } from "@tanstack/react-query";
import {
  ArrowUpRight,
  Eye,
  EyeOff,
  Film,
  KeyRound,
  Layers3,
  LockKeyhole,
  Sparkles,
  Trash2,
} from "lucide-react";
import {
  clearApiKey,
  getApiKey,
  getModelSettings,
  maskApiKey,
  saveApiKey,
  subscribeCredentials,
  verifyApiKey,
} from "../lib/credentials";
import { createProject, deleteProject as removeProject, listProjects } from "../lib/db";
import { track } from "../lib/loading";
import { confirmAction } from "../lib/confirm";
import { clearMediaCache } from "../lib/media-cache";
import type { ProjectRecord } from "../lib/studio-types";
import { LoadingState } from "./loading-state";
import { ProjectWorkspace } from "./project-workspace";
import { Brand } from "./brand";

export function AuthPanel({ projectId }: { projectId?: string }) {
  const queryClient = useQueryClient();
  const [apiKey, setApiKeyState] = useState("");
  const [keyInput, setKeyInput] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [sessionOnly, setSessionOnly] = useState(false);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [loadingProjects, setLoadingProjects] = useState(true);
  const [name, setName] = useState("");

  useEffect(() => {
    const sync = () => {
      setApiKeyState(getApiKey());
      setReady(true);
    };
    sync();
    return subscribeCredentials(sync);
  }, []);

  useEffect(() => {
    if (!apiKey || projectId) return;
    let active = true;
    async function load() {
      setLoadingProjects(true);
      try {
        const items = await listProjects();
        if (active) setProjects(items);
      } catch (exception) {
        if (active) setError((exception as Error).message);
      } finally {
        if (active) setLoadingProjects(false);
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [apiKey, projectId]);

  async function action(task: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await track(task);
    } catch (exception) {
      setError((exception as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function connectKey() {
    const candidate = keyInput.trim();
    const verdict = await verifyApiKey(candidate);
    if (!verdict.ok) {
      throw new Error(verdict.error);
    }
    saveApiKey(candidate, sessionOnly);
    setKeyInput("");
  }

  async function disconnectKey() {
    clearMediaCache();
    queryClient.clear();
    clearApiKey();
    setProjects([]);
  }

  async function handleCreateProject() {
    const created = await createProject(name.trim());
    setProjects((current) => [created, ...current]);
    setName("");
  }

  async function handleDeleteProject(project: ProjectRecord) {
    if (
      !(await confirmAction({
        title: "Delete this project?",
        message: `“${project.name}” and all of its local videos, chats, and generated media will be permanently erased from this browser. This can’t be undone.`,
        confirmLabel: "Delete project",
      }))
    ) {
      return;
    }
    await action(async () => {
      await removeProject(project.project_id);
      setProjects((current) => current.filter((p) => p.project_id !== project.project_id));
    });
  }

  if (projectId && apiKey) {
    return <ProjectWorkspace key={projectId} projectId={projectId} />;
  }

  const models = getModelSettings();

  return (
    <main className="shell workspace-shell">
      <header className="workspace-header">
        <Link href="/" aria-label="VibeShortsAI home">
          <Brand />
        </Link>
        <span className="stage">
          <span className="dot" /> BROWSER STUDIO · GOOGLE AI STUDIO
        </span>
      </header>
      <div className={`workspace-content ${!apiKey ? "welcome-content" : ""}`}>
        <section className="workspace-intro">
          <div className="eyebrow">
            <Sparkles size={17} aria-hidden="true" />
            100% BROWSER-NATIVE AI VIDEO STUDIO
          </div>
          <h1>
            {projectId ? (
              <>
                Connect your key
                <br />
                <span>to open this project.</span>
              </>
            ) : apiKey ? (
              <>
                Big ideas.
                <br />
                <span>Your next story.</span>
              </>
            ) : (
              <>
                Turn your ideas into
                <br />
                <span>cinematic AI shorts.</span>
              </>
            )}
          </h1>
          <p className="intro">
            {apiKey
              ? `Powered directly by Google AI Studio in your browser — ${models.motionGraphicsModel} motion graphics, ${models.videoModel} video, ${models.imageModel} images, and ${models.ttsModel} voiceover.`
              : "Generate AI video, images, voiceovers, and Gemini 4 Neon & Helium motion graphics directly in your browser. No backend, no Google Cloud setup — just your Google AI Studio API key."}
          </p>
          {!apiKey && (
            <div className="creative-directions">
              <span>
                <Film size={15} /> Omni 1.2 Flash video
              </span>
              <span>
                <Layers3 size={15} /> Gemini 4 Neon &amp; Helium motion graphics
              </span>
              <span>
                <Sparkles size={15} /> Nano Banana &amp; 3.8 TTS voiceover
              </span>
            </div>
          )}
        </section>

        <section
          className="card workspace-card"
          aria-label={apiKey ? "Your projects" : "Connect Google AI Studio"}
        >
          {!apiKey && (
            <>
              <div className="card-kicker">
                <span className="dot" /> DIRECT BROWSER CONNECTION · ZERO BACKEND
              </div>
              <h2>
                Connect your
                <br />
                <span>Google AI Studio</span> key.
              </h2>
              <p className="card-description">
                Your key stays strictly in this browser and calls Google AI Studio directly.{" "}
                <a
                  href="https://aistudio.google.com/apikey"
                  target="_blank"
                  rel="noreferrer"
                >
                  Get an API key ↗
                </a>
              </p>
            </>
          )}

          {!ready ? (
            <LoadingState label="Checking local studio…" />
          ) : !apiKey ? (
            <form
              className="create"
              onSubmit={(e) => {
                e.preventDefault();
                void action(connectKey);
              }}
            >
              <label htmlFor="ai-studio-key">Google AI Studio API Key</label>
              <div>
                <input
                  id="ai-studio-key"
                  type={showKey ? "text" : "password"}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="AIza..."
                  value={keyInput}
                  onChange={(e) => setKeyInput(e.target.value)}
                />
                <button
                  type="button"
                  className="secondary"
                  aria-label={showKey ? "Hide API key" : "Show API key"}
                  onClick={() => setShowKey((v) => !v)}
                >
                  {showKey ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
              <label style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 10, fontSize: 13 }}>
                <input
                  type="checkbox"
                  checked={sessionOnly}
                  onChange={(e) => setSessionOnly(e.target.checked)}
                />
                Store for this browser tab only (clears when tab closes)
              </label>
              <button
                type="submit"
                className="primary"
                style={{ marginTop: 14, width: "100%" }}
                disabled={busy || !keyInput.trim()}
              >
                <KeyRound size={16} aria-hidden="true" />
                {busy ? "Verifying key…" : "Verify & open studio"}
                <ArrowUpRight size={17} aria-hidden="true" />
              </button>
            </form>
          ) : (
            <>
              <div className="identity">
                <span className="avatar">
                  <KeyRound size={16} />
                </span>
                <div>
                  <strong>Google AI Studio Connected</strong>
                  <small>{maskApiKey(apiKey)} · Stored locally</small>
                </div>
                <button
                  className="text"
                  disabled={busy}
                  onClick={() => void action(disconnectKey)}
                >
                  Disconnect key
                </button>
              </div>
              <div className="project-heading">
                <h2>Your local projects</h2>
                {!loadingProjects && (
                  <span className="tiny-badge">
                    {projects.length} {projects.length === 1 ? "PROJECT" : "PROJECTS"}
                  </span>
                )}
              </div>
              {loadingProjects ? (
                <LoadingState label="Loading your local projects…" />
              ) : projects.length ? (
                <div className="projects">
                  {projects.map((project) => (
                    <div className="project-row" key={project.project_id}>
                      <Link
                        className="project project-link"
                        href={`/studio?project=${encodeURIComponent(project.project_id)}`}
                      >
                        <strong>
                          {project.name}
                          <span aria-hidden="true">→</span>
                        </strong>
                        <code>{project.project_id}</code>
                      </Link>
                      <button
                        className="delete-button"
                        disabled={busy}
                        aria-label={`Delete project ${project.name}`}
                        title="Delete project"
                        onClick={() => void handleDeleteProject(project)}
                      >
                        <Trash2 size={16} aria-hidden="true" />
                      </button>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="muted">Create your first project to start generating.</p>
              )}
              <form
                className="create"
                onSubmit={(event) => {
                  event.preventDefault();
                  void action(handleCreateProject);
                }}
              >
                <label htmlFor="project-name">New project</label>
                <div>
                  <input
                    id="project-name"
                    maxLength={120}
                    placeholder="Your next launch"
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                  />
                  <button className="primary" disabled={busy || !name.trim()}>
                    Create
                  </button>
                </div>
              </form>
            </>
          )}
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          {!apiKey && (
            <p className="signin-note">
              <LockKeyhole size={13} aria-hidden="true" /> Everything runs in your browser. Media and projects stay in local IndexedDB.
            </p>
          )}
        </section>
      </div>
      <div className="workspace-ticker" aria-hidden="true">
        <span>GEMINI 4 NEON MOTION GRAPHICS</span>
        <b>✳</b>
        <span>OMNI 1.2 FLASH VIDEO</span>
        <b>✳</b>
        <span>NANO BANANA &amp; 3.8 TTS</span>
      </div>
      <footer className="workspace-footer">
        <span>Big ideas deserve to be seen.</span>
        <span>THINK IT. MAKE IT MOVE.</span>
      </footer>
    </main>
  );
}
