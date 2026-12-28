"use client";

import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  getProject,
  listReferenceAssets,
  saveReferenceAsset,
  updateReferenceDefaults,
  type StoredReferenceAsset,
} from "../lib/db";
import { generateReferenceCandidate } from "../lib/studio-engine";
import { useWorkspace } from "../lib/workspace";
import type { Asset, AssetSelection, ReferenceAsset } from "../lib/studio-types";
import { PrivateMedia } from "./private-media";

const emptySelection: AssetSelection = { asset_ids: [], excluded_asset_ids: [] };
const empty = {
  name: "",
  category: "character" as ReferenceAsset["category"],
  description: "",
  canonical_artifact_id: null as string | null,
  supporting_artifact_ids: [] as string[],
};

export function useReferenceLibrary() {
  const w = useWorkspace();
  return useQuery({
    queryKey: ["reference-assets", w.projectId],
    queryFn: async () => {
      const [assets, project] = await Promise.all([
        listReferenceAssets(w.projectId),
        getProject(w.projectId),
      ]);
      return {
        assets,
        defaults: project?.reference_defaults || emptySelection,
      };
    },
  });
}

export function ReferenceLibrary({ images }: { images: Asset[] }) {
  const w = useWorkspace();
  const library = useReferenceLibrary();
  const client = useQueryClient();
  const [draft, setDraft] = useState(empty);
  const [editing, setEditing] = useState<StoredReferenceAsset | null>(null);
  const [extraImages, setExtraImages] = useState<Asset[]>([]);
  const [category, setCategory] = useState("all");

  const assets = library.data?.assets || [];
  const projectDefaults = library.data?.defaults || emptySelection;
  const videoDefaults = w.conversationQuery.data?.conversation.reference_defaults || emptySelection;
  const imagesById = new Map(
    [...images.filter((a) => a.type === "image"), ...extraImages].map((a) => [a.id, a]),
  );

  async function update(action: () => Promise<unknown>) {
    await w.action(async () => {
      await action();
      await client.invalidateQueries({ queryKey: ["reference-assets", w.projectId] });
    });
  }

  async function save() {
    await saveReferenceAsset(w.projectId, {
      id: editing?.id,
      ...draft,
    });
    setDraft(empty);
    setEditing(null);
  }

  async function toggleDefault(asset: ReferenceAsset, video: boolean, enabled: boolean) {
    const selection = video ? videoDefaults : projectDefaults;
    const next: AssetSelection = {
      asset_ids: selection.asset_ids.filter((id) => id !== asset.id),
      excluded_asset_ids: selection.excluded_asset_ids.filter((id) => id !== asset.id),
    };
    if (enabled) next.asset_ids.push(asset.id);
    else if (video) next.excluded_asset_ids.push(asset.id);
    await updateReferenceDefaults(w.projectId, next, video ? w.conversationId : null);
  }

  return (
    <section className="reference-library" aria-label="Reference asset library">
      <h3>Characters, locations and objects</h3>
      <p>Build your reusable cast and world stored locally in this browser.</p>
      <div className="asset-filters">
        {["all", "character", "location", "prop", "product"].map((c) => (
          <button key={c} aria-pressed={category === c} onClick={() => setCategory(c)}>
            {c}
          </button>
        ))}
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void update(save);
        }}
        className="reference-form"
      >
        <h4>{editing ? `Revise ${editing.name} · v${editing.revision}` : "Add a reference asset"}</h4>
        <label>
          Name
          <input
            required
            maxLength={120}
            value={draft.name}
            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
          />
        </label>
        <label>
          Category
          <select
            value={draft.category}
            onChange={(e) =>
              setDraft({ ...draft, category: e.target.value as ReferenceAsset["category"] })
            }
          >
            {["character", "location", "prop", "product"].map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </label>
        <label>
          Appearance and identifying details
          <textarea
            required
            maxLength={3000}
            value={draft.description}
            placeholder="Face, hairstyle, proportions, outfit, colours and distinctive features"
            onChange={(e) => setDraft({ ...draft, description: e.target.value })}
          />
        </label>
        <label>
          Canonical image
          <select
            value={draft.canonical_artifact_id || ""}
            onChange={(e) =>
              setDraft({ ...draft, canonical_artifact_id: e.target.value || null })
            }
          >
            <option value="">Generate a candidate after saving</option>
            {[...imagesById.values()].map((a) => (
              <option key={a.id} value={a.id}>
                {a.title}
              </option>
            ))}
          </select>
        </label>
        <label>
          Upload a reference image
          <input
            type="file"
            accept="image/png,image/jpeg"
            disabled={w.busy}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file)
                void update(async () => {
                  const asset = await w.importAsset(file);
                  setExtraImages((old) => [...old, asset]);
                  setDraft((old) => ({ ...old, canonical_artifact_id: asset.id }));
                });
              e.target.value = "";
            }}
          />
        </label>
        <button className="chat-button primary" disabled={w.busy}>
          {editing ? "Save new revision" : "Save asset"}
        </button>
        {editing && (
          <button
            className="chat-button"
            type="button"
            onClick={() => {
              setEditing(null);
              setDraft(empty);
            }}
          >
            Cancel edit
          </button>
        )}
      </form>

      <div className="reference-grid">
        {assets
          .filter((a) => category === "all" || a.category === category)
          .map((a) => (
            <article key={a.id} className="reference-card">
              {a.canonical_artifact_id && (
                <PrivateMedia
                  projectId={w.projectId}
                  artifactId={a.canonical_artifact_id}
                  image
                  title={a.name}
                />
              )}
              <strong>{a.name}</strong>
              <small>
                {a.category} · v{a.revision}
              </small>
              <p>{a.description}</p>
              <label>
                <input
                  type="checkbox"
                  checked={projectDefaults.asset_ids.includes(a.id)}
                  disabled={w.busy}
                  onChange={(e) => void update(() => toggleDefault(a, false, e.target.checked))}
                />
                Common to project
              </label>
              {w.conversationId && (
                <label>
                  <input
                    type="checkbox"
                    disabled={w.busy}
                    checked={
                      !videoDefaults.excluded_asset_ids.includes(a.id) &&
                      (videoDefaults.asset_ids.includes(a.id) ||
                        projectDefaults.asset_ids.includes(a.id))
                    }
                    onChange={(e) => void update(() => toggleDefault(a, true, e.target.checked))}
                  />
                  Common to this video
                </label>
              )}
              <div className="chat-card-actions">
                <button
                  className="chat-button"
                  disabled={w.busy}
                  onClick={() => {
                    setEditing(a);
                    setDraft({
                      name: a.name,
                      category: a.category,
                      description: a.description,
                      canonical_artifact_id: a.canonical_artifact_id,
                      supporting_artifact_ids: a.supporting_artifact_ids,
                    });
                  }}
                >
                  Edit
                </button>
                <button
                  className="chat-button"
                  disabled={w.busy}
                  onClick={() => void update(() => generateReferenceCandidate(w.projectId, a.id))}
                >
                  Generate candidate
                </button>
              </div>
              {a.candidate?.artifact_id && (
                <div role="status">
                  <PrivateMedia
                    projectId={w.projectId}
                    artifactId={a.candidate.artifact_id}
                    image
                    title={`${a.name} candidate`}
                  />
                  <button
                    className="chat-button"
                    disabled={w.busy}
                    onClick={() =>
                      void update(() =>
                        saveReferenceAsset(w.projectId, {
                          id: a.id,
                          name: a.name,
                          category: a.category,
                          description: a.description,
                          supporting_artifact_ids: a.supporting_artifact_ids,
                          canonical_artifact_id: a.candidate!.artifact_id,
                        }),
                      )
                    }
                  >
                    Use this candidate
                  </button>
                </div>
              )}
            </article>
          ))}
      </div>
    </section>
  );
}
