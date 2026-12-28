"use client";

import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  createConversation,
  deleteConversation,
  listConversations,
} from "../lib/db";
import { saveCompositionRevision } from "../lib/studio-engine";
import { useStudio } from "../lib/studio-store";
import { WorkspaceProvider, useWorkspace } from "../lib/workspace";
import { emptyTimeline } from "../lib/studio-types";
import type { Conversation } from "../lib/studio-types";
import { ChatWorkspace } from "./chat-workspace";
import { LoadingState } from "./loading-state";

export function ProjectWorkspace({ projectId }: { projectId: string }) {
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [transition, setTransition] = useState<(() => void) | null>(null);
  const cancelTransition = useRef<(() => void) | null>(null);
  const [linkError, setLinkError] = useState("");
  const queryClient = useQueryClient();

  const { data, error, isPending } = useQuery({
    queryKey: ["conversations", projectId, "list"],
    queryFn: async () => {
      const conversations = await listConversations(projectId);
      return { conversations: conversations as Conversation[], next_cursor: null };
    },
  });

  useEffect(() => {
    const search = new URLSearchParams(window.location.search);
    setConversationId(search.get("chat"));
    setReady(true);
  }, [projectId]);

  useEffect(() => {
    if (!ready) return;
    const url = new URL(window.location.href);
    url.searchParams.set("project", projectId);
    if (conversationId) url.searchParams.set("chat", conversationId);
    else url.searchParams.delete("chat");
    window.history.replaceState(null, "", url);
  }, [ready, conversationId, projectId]);

  function select(id: string | null) {
    const apply = () => setConversationId(id);
    if (id !== conversationId && useStudio.getState().dirty) setTransition(() => apply);
    else apply();
  }

  async function canSwitch() {
    if (!useStudio.getState().dirty) return true;
    return new Promise<boolean>((resolve) => {
      cancelTransition.current = () => resolve(false);
      setTransition(() => () => resolve(true));
    });
  }

  async function create(title = "New video", compositionId: string | null = null) {
    const created = await createConversation(projectId, title, compositionId);
    select(created.id);
    await queryClient.invalidateQueries({ queryKey: ["conversations", projectId] });
    return created.id;
  }

  if (!ready) {
    return (
      <LoadingState
        className="workspace-loading centered"
        label="Opening your workspace…"
      />
    );
  }

  const history = data?.conversations || [];

  return (
    <WorkspaceProvider projectId={projectId} conversationId={conversationId}>
      {linkError && <p role="alert">{linkError}</p>}
      <ChatWorkspace
        conversations={history}
        historyLoading={isPending}
        historyError={error ? (error as Error).message : undefined}
        conversationId={conversationId}
        onSelect={select}
        onCreate={(title?: string) => create(title || "New video")}
        onOpenRun={(runId) => {
          const match = history.find((c) => c.active_run_id === runId);
          if (match) select(match.id);
          else setLinkError("Could not find the conversation for this run.");
        }}
        onCreateBlank={async () => {
          if (!(await canSwitch())) return;
          const id = await create("Untitled video");
          await saveCompositionRevision({
            projectId,
            conversationId: id,
            timeline: { ...emptyTimeline, title: "Untitled video", accent: "#87ceeb" },
            motionGraphics: null,
          });
          await queryClient.invalidateQueries({ queryKey: ["conversations", projectId] });
          await queryClient.invalidateQueries({ queryKey: ["workspace", projectId] });
        }}
        onOpenComposition={async (compId) => {
          if (!(await canSwitch())) return;
          await create("Existing cut", compId);
        }}
        onDelete={async (id) => {
          await deleteConversation(id);
          if (id === conversationId) {
            useStudio.getState().reset();
            setConversationId(null);
          }
          await queryClient.invalidateQueries({ queryKey: ["conversations", projectId] });
        }}
      />
      {transition && (
        <UnsavedDialog
          waitingForChoice={!!cancelTransition.current}
          onCancel={() => {
            cancelTransition.current?.();
            cancelTransition.current = null;
            setTransition(null);
          }}
          onDiscard={() => {
            useStudio.getState().reset();
            transition();
            cancelTransition.current = null;
            setTransition(null);
          }}
          onSaved={() => {
            transition();
            cancelTransition.current = null;
            setTransition(null);
          }}
        />
      )}
    </WorkspaceProvider>
  );
}

function UnsavedDialog({
  onCancel,
  onDiscard,
  onSaved,
  waitingForChoice,
}: {
  onCancel: () => void;
  onDiscard: () => void;
  onSaved: () => void;
  waitingForChoice: boolean;
}) {
  const w = useWorkspace();
  const [saving, setSaving] = useState(false);
  const disabled = saving || (w.busy && !waitingForChoice);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement;
    ref.current?.querySelector<HTMLButtonElement>("button")?.focus();
    return () => previous?.focus();
  }, []);

  return (
    <div className="chat-dialog-backdrop">
      <div
        ref={ref}
        className="chat-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Unsaved timeline changes"
        onKeyDown={(e) => {
          if (e.key === "Escape" && !disabled) onCancel();
        }}
      >
        <h2>Save your timeline changes?</h2>
        <p>Save this revision before opening another video, or discard the local edits.</p>
        {w.error && <p role="alert">{w.error}</p>}
        <div>
          <button disabled={disabled} onClick={onCancel}>
            Cancel
          </button>
          <button disabled={disabled} onClick={onDiscard}>
            Discard
          </button>
          <button
            className="chat-button primary"
            disabled={disabled}
            onClick={async () => {
              setSaving(true);
              await w.action(async () => {
                await w.save();
                onSaved();
              });
              setSaving(false);
            }}
          >
            Save revision
          </button>
        </div>
      </div>
    </div>
  );
}
