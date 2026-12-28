"use client";

import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { track } from "./loading";
import {
  getAssetRecord,
  getCompositionData,
  getConversation,
  getProject,
  inspectMediaBlob,
  listAssets,
  listConversations,
  saveAsset,
  saveProjectBrand,
} from "./db";
import { buildHyperframesZip } from "./composition";
import { exportCompositionVideo } from "./exporter";
import {
  approveAndRunProduction,
  cancelConversationProduction,
  regenerateMotionGraphicsForConversation,
  removeSceneFromConversation,
  saveCompositionRevision,
  sendDirectorMessage,
} from "./studio-engine";
import { useEditor, useStudio } from "./studio-store";
import type {
  Asset,
  AssetType,
  Brand,
  ConversationState,
  CreativePreferences,
  StudioState,
} from "./studio-types";
import type { MotionGraphicsModel } from "./credentials";

export const operationKey = () => crypto.randomUUID();

function triggerBrowserDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

function useWorkspaceState(projectId: string, conversationId: string | null) {
  const client = useQueryClient();
  const s = useEditor();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [exportProgress, setExportProgress] = useState<{ pct: number; label: string } | null>(null);
  const [head, setHead] = useState<string | null>(null);
  const loaded = useRef<string | null>(null);

  const projectQuery = useQuery({
    queryKey: ["workspace", projectId],
    queryFn: async (): Promise<StudioState> => {
      const [project, assets, conversations] = await Promise.all([
        getProject(projectId),
        listAssets(projectId),
        listConversations(projectId),
      ]);
      if (!project) throw new Error("Project not found in local storage.");
      const runs = conversations
        .map((c) => c.run)
        .filter((r): r is NonNullable<typeof r> => !!r);
      const approvals = conversations.flatMap((c) => c.approvals || []);
      const jobs = conversations.flatMap((c) => c.jobs || []);
      return {
        project: {
          project_id: project.project_id,
          name: project.name,
          brand_version: project.brand_version,
          composition_head: project.composition_head,
        },
        runs,
        jobs,
        assets: { assets, next_cursor: null },
        approvals,
        brand: project.brand,
      };
    },
  });

  const conversationKey = ["conversation", projectId, conversationId];
  const conversationQuery = useQuery({
    queryKey: conversationKey,
    enabled: !!conversationId,
    queryFn: async (): Promise<ConversationState> => {
      const convo = await getConversation(conversationId!);
      if (!convo) throw new Error("Conversation not found.");
      return {
        revision: convo.revision,
        approvals: convo.approvals,
        production: convo.production,
        conversation: {
          id: convo.id,
          project_id: convo.project_id,
          title: convo.title,
          composition_head: convo.composition_head,
          storyboard_head: convo.storyboard_head,
          active_run_id: convo.active_run_id,
          reference_defaults: convo.reference_defaults,
          updated_at: convo.updated_at,
        },
        messages: convo.messages,
        next_cursor: null,
        run: convo.run,
        operations: convo.jobs,
      };
    },
  });

  const data = projectQuery.data
    ? {
        ...projectQuery.data,
        approvals: conversationQuery.data?.approvals || projectQuery.data.approvals,
        project: {
          ...projectQuery.data.project,
          composition_head:
            conversationQuery.data?.conversation.composition_head ??
            projectQuery.data.project.composition_head,
        },
      }
    : undefined;

  useEffect(() => {
    loaded.current = null;
    setHead(null);
    s.reset();
    setError("");
    setNotice("");
  }, [projectId, conversationId]);

  useEffect(() => () => useStudio.getState().reset(), [projectId]);

  useEffect(() => {
    let active = true;
    const current = data?.project.composition_head;
    if (!current || current === loaded.current || s.dirty) return;
    void getCompositionData(current)
      .then((comp) => {
        if (active && comp) {
          loaded.current = current;
          setHead(current);
          s.load({
            ...comp.timeline,
            motion_graphics: comp.motion_graphics ?? comp.timeline.motion_graphics ?? null,
            expected_head: current,
          });
        }
      })
      .catch((e) => active && setError((e as Error).message));
    return () => {
      active = false;
    };
  }, [data?.project.composition_head, s.dirty, projectId, conversationId]);

  async function refresh() {
    await Promise.all([
      client.invalidateQueries({ queryKey: ["workspace", projectId] }),
      client.invalidateQueries({ queryKey: ["conversation", projectId] }),
      client.invalidateQueries({ queryKey: ["conversations", projectId] }),
      client.invalidateQueries({ queryKey: ["assets", projectId] }),
      client.invalidateQueries({ queryKey: ["reference-assets", projectId] }),
    ]);
  }

  async function action(task: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await track(async () => {
        await task();
        await refresh();
      });
    } catch (e) {
      if ((e as Error).name !== "AbortError") {
        setError((e as Error).message || "Something went wrong.");
      }
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    const timeline = useStudio.getState().timeline;
    const artifactId = await saveCompositionRevision({
      projectId,
      conversationId,
      timeline: { ...timeline, expected_head: head },
      motionGraphics: timeline.motion_graphics ?? null,
    });
    loaded.current = artifactId;
    setHead(artifactId);
    useStudio.getState().load({ ...timeline, expected_head: artifactId });
    setNotice("Revision saved locally. Preview updated.");
    await refresh();
    return artifactId;
  }

  async function sendMessage(params: {
    targetConversationId: string;
    text: string;
    duration_seconds: number;
    aspect_ratio: "9:16" | "16:9";
    locale: string;
    policy: string;
    preferences: CreativePreferences;
    reference_artifact_ids: string[];
  }) {
    await sendDirectorMessage({
      projectId,
      conversationId: params.targetConversationId,
      text: params.text,
      duration_seconds: params.duration_seconds,
      aspect_ratio: params.aspect_ratio,
      locale: params.locale,
      policy: params.policy,
      preferences: params.preferences,
      reference_artifact_ids: params.reference_artifact_ids,
      onUpdate: () => void refresh(),
    });
  }

  async function approveStoryboard(approvalId?: string) {
    if (!conversationId) return;
    await approveAndRunProduction({
      projectId,
      conversationId,
      approvalId,
      onUpdate: () => void refresh(),
    });
  }

  function stopProduction() {
    if (conversationId) {
      cancelConversationProduction(conversationId);
      setNotice("Stopping active generation…");
      void refresh();
    }
  }

  async function refineMotionGraphics(instruction: string, model?: MotionGraphicsModel) {
    if (!conversationId) return;
    const res = await regenerateMotionGraphicsForConversation({
      projectId,
      conversationId,
      instruction,
      model,
      onUpdate: () => void refresh(),
    });
    setNotice(`Motion graphics updated with ${res.motionGraphics.model}.`);
  }

  async function deleteScene(sceneId: string) {
    if (!conversationId) return;
    await removeSceneFromConversation(conversationId, sceneId, () => void refresh());
    setNotice("Scene removed from storyboard.");
  }

  async function importAsset(file: File): Promise<Asset> {
    const ext = file.name.split(".").at(-1)?.toLowerCase() || "";
    const mime =
      file.type ||
      (
        {
          woff2: "font/woff2",
          ttf: "font/ttf",
          wav: "audio/wav",
          mp3: "audio/mpeg",
          mp4: "video/mp4",
          webm: "video/webm",
          png: "image/png",
          jpg: "image/jpeg",
          jpeg: "image/jpeg",
        } as Record<string, string>
      )[ext] ||
      "application/octet-stream";

    const type: AssetType = mime.startsWith("image/")
      ? "image"
      : mime.startsWith("video/")
        ? "video"
        : mime.startsWith("audio/")
          ? "audio"
          : mime.startsWith("font/") || ext === "woff2" || ext === "ttf"
            ? "font"
            : "image";

    const media = await inspectMediaBlob(file, mime);
    const saved = await saveAsset({
      project_id: projectId,
      type,
      title: file.name,
      media,
      blob: file,
    });
    setNotice(`Imported "${file.name}" to your local library.`);
    await refresh();
    return saved;
  }

  async function download(asset: Asset) {
    if (asset.type === "composition") {
      const { blob, filename } = await buildHyperframesZip(asset.id);
      triggerBrowserDownload(blob, filename);
      return;
    }
    const rec = await getAssetRecord(asset.id);
    if (!rec?.blob) throw new Error("Asset binary not found.");
    const ext = rec.media.mime_type.includes("mp4")
      ? "mp4"
      : rec.media.mime_type.includes("webm")
        ? "webm"
        : rec.media.mime_type.includes("mpeg")
          ? "mp3"
          : rec.media.mime_type.includes("wav")
            ? "wav"
            : rec.media.mime_type.includes("jpeg")
              ? "jpg"
              : "png";
    triggerBrowserDownload(rec.blob, `${asset.title.replace(/[^a-z0-9_-]/gi, "-")}.${ext}`);
  }

  async function exportVideo(compositionId?: string | null) {
    const target = compositionId || head;
    if (!target) throw new Error("No composition ready to export.");
    setExportProgress({ pct: 0, label: "Starting browser video export…" });
    try {
      const result = await exportCompositionVideo({
        projectId,
        compositionArtifactId: target,
        onProgress: (pct, label) => setExportProgress({ pct, label }),
      });
      triggerBrowserDownload(result.blob, result.filename);
      setNotice(`Exported "${result.filename}" directly in your browser.`);
      await refresh();
      return result;
    } finally {
      setExportProgress(null);
    }
  }

  async function downloadPackageZip(compositionId?: string | null) {
    const target = compositionId || head;
    if (!target) throw new Error("No composition ready to package.");
    const { blob, filename } = await buildHyperframesZip(target);
    triggerBrowserDownload(blob, filename);
    setNotice(`Downloaded editable HyperFrames package "${filename}".`);
  }

  async function saveBrand(brand: Brand) {
    await saveProjectBrand(projectId, brand);
    setNotice("Brand palette and settings saved.");
    await refresh();
  }

  return {
    ...projectQuery,
    queryError: projectQuery.error,
    data,
    conversationQuery,
    projectId,
    conversationId,
    busy,
    error,
    notice,
    exportProgress,
    head,
    setHead,
    setError,
    setNotice,
    action,
    save,
    sendMessage,
    approveStoryboard,
    stopProduction,
    refineMotionGraphics,
    deleteScene,
    importAsset,
    download,
    exportVideo,
    downloadPackageZip,
    saveBrand,
    refresh,
  };
}

type Workspace = ReturnType<typeof useWorkspaceState>;
const Context = createContext<Workspace | null>(null);

export function WorkspaceProvider({
  projectId,
  conversationId,
  children,
}: {
  projectId: string;
  conversationId: string | null;
  children: ReactNode;
}) {
  const value = useWorkspaceState(projectId, conversationId);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useWorkspace() {
  const value = useContext(Context);
  if (!value) throw new Error("WorkspaceProvider is required.");
  return value;
}
