import {
  emptyBrand,
  type Approval,
  type Asset,
  type AssetSelection,
  type AssetType,
  type Brand,
  type ChatMessage,
  type Conversation,
  type Job,
  type MotionGraphicsBundle,
  type ProductionSummary,
  type ProjectRecord,
  type ReferenceAsset,
  type Run,
  type Storyboard,
  type Timeline,
} from "./studio-types";

const DB_NAME = "vibeshorts-studio-v1";
const DB_VERSION = 1;

export type StoredAsset = Asset & {
  project_id: string;
  blob?: Blob;
  json?: unknown;
};

export type StoredConversation = Conversation & {
  project_id: string;
  messages: ChatMessage[];
  approvals: Approval[];
  run: (Run & { approval?: Approval }) | null;
  production?: ProductionSummary;
  jobs: Job[];
  revision: number;
};

export type StoredReferenceAsset = ReferenceAsset & {
  project_id: string;
  history: ReferenceAsset[];
};

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (typeof indexedDB === "undefined") {
    return Promise.reject(new Error("IndexedDB is unavailable in this environment."));
  }
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains("projects")) {
          db.createObjectStore("projects", { keyPath: "project_id" });
        }
        if (!db.objectStoreNames.contains("conversations")) {
          const store = db.createObjectStore("conversations", { keyPath: "id" });
          store.createIndex("by_project", "project_id", { unique: false });
        }
        if (!db.objectStoreNames.contains("assets")) {
          const store = db.createObjectStore("assets", { keyPath: "id" });
          store.createIndex("by_project", "project_id", { unique: false });
        }
        if (!db.objectStoreNames.contains("reference_assets")) {
          const store = db.createObjectStore("reference_assets", { keyPath: "id" });
          store.createIndex("by_project", "project_id", { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

function txPromise<T>(
  storeNames: string | string[],
  mode: IDBTransactionMode,
  run: (tx: IDBTransaction) => Promise<T> | IDBRequest<T>,
): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(storeNames, mode);
        let resultValue: T;
        tx.oncomplete = () => resolve(resultValue);
        tx.onerror = () => reject(tx.error || new Error("IndexedDB transaction failed."));
        tx.onabort = () => reject(tx.error || new Error("IndexedDB transaction aborted."));
        try {
          const out = run(tx);
          if (out && typeof (out as IDBRequest).onsuccess !== "undefined") {
            const req = out as IDBRequest<T>;
            req.onsuccess = () => {
              resultValue = req.result;
            };
          } else {
            Promise.resolve(out as Promise<T>)
              .then((val) => {
                resultValue = val;
              })
              .catch((err) => {
                try {
                  tx.abort();
                } catch {}
                reject(err);
              });
          }
        } catch (err) {
          reject(err);
        }
      }),
  );
}

function reqToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

// --- Projects ---

export async function listProjects(): Promise<ProjectRecord[]> {
  const items = await txPromise("projects", "readonly", (tx) =>
    reqToPromise(tx.objectStore("projects").getAll() as IDBRequest<ProjectRecord[]>),
  );
  return items.sort((a, b) => b.updated_at - a.updated_at);
}

export async function getProject(projectId: string): Promise<ProjectRecord | null> {
  const item = await txPromise("projects", "readonly", (tx) =>
    reqToPromise(tx.objectStore("projects").get(projectId) as IDBRequest<ProjectRecord | undefined>),
  );
  return item || null;
}

export async function createProject(name: string): Promise<ProjectRecord> {
  const now = Date.now();
  const project: ProjectRecord = {
    project_id: `proj_${crypto.randomUUID().slice(0, 10)}`,
    name: name.trim() || "Untitled Project",
    brand: { ...emptyBrand, version: 1 },
    brand_version: 1,
    composition_head: null,
    reference_defaults: { asset_ids: [], excluded_asset_ids: [] },
    created_at: now,
    updated_at: now,
  };
  await txPromise("projects", "readwrite", (tx) => tx.objectStore("projects").put(project));
  return project;
}

export async function updateProject(
  projectId: string,
  patch: Partial<ProjectRecord>,
): Promise<ProjectRecord> {
  const current = await getProject(projectId);
  if (!current) throw new Error("Project not found.");
  const next: ProjectRecord = { ...current, ...patch, updated_at: Date.now() };
  await txPromise("projects", "readwrite", (tx) => tx.objectStore("projects").put(next));
  return next;
}

export async function saveProjectBrand(projectId: string, brand: Brand): Promise<ProjectRecord> {
  const current = await getProject(projectId);
  if (!current) throw new Error("Project not found.");
  const version = (current.brand_version || 0) + 1;
  return updateProject(projectId, {
    brand: { ...brand, version },
    brand_version: version,
  });
}

export async function deleteProject(projectId: string): Promise<void> {
  const [conversations, assets, refs] = await Promise.all([
    listConversations(projectId),
    listAssets(projectId),
    listReferenceAssets(projectId),
  ]);
  await txPromise(["projects", "conversations", "assets", "reference_assets"], "readwrite", (tx) => {
    tx.objectStore("projects").delete(projectId);
    for (const c of conversations) tx.objectStore("conversations").delete(c.id);
    for (const a of assets) tx.objectStore("assets").delete(a.id);
    for (const r of refs) tx.objectStore("reference_assets").delete(r.id);
    return Promise.resolve();
  });
}

// --- Conversations ---

export async function listConversations(projectId: string): Promise<StoredConversation[]> {
  const items = await txPromise("conversations", "readonly", (tx) =>
    reqToPromise(
      tx.objectStore("conversations").index("by_project").getAll(projectId) as IDBRequest<
        StoredConversation[]
      >,
    ),
  );
  return items.sort((a, b) => b.updated_at - a.updated_at);
}

export async function getConversation(conversationId: string): Promise<StoredConversation | null> {
  const item = await txPromise("conversations", "readonly", (tx) =>
    reqToPromise(
      tx.objectStore("conversations").get(conversationId) as IDBRequest<
        StoredConversation | undefined
      >,
    ),
  );
  return item || null;
}

export async function createConversation(
  projectId: string,
  title = "New video",
  compositionHead: string | null = null,
): Promise<StoredConversation> {
  const now = Date.now();
  const convo: StoredConversation = {
    id: `chat_${crypto.randomUUID().slice(0, 10)}`,
    project_id: projectId,
    title: title.slice(0, 120),
    composition_head: compositionHead,
    storyboard_head: null,
    active_run_id: null,
    reference_defaults: { asset_ids: [], excluded_asset_ids: [] },
    messages: [],
    approvals: [],
    run: null,
    jobs: [],
    revision: 1,
    updated_at: now,
  };
  await txPromise("conversations", "readwrite", (tx) => tx.objectStore("conversations").put(convo));
  return convo;
}

export async function saveConversation(convo: StoredConversation): Promise<StoredConversation> {
  const next: StoredConversation = {
    ...convo,
    revision: (convo.revision || 0) + 1,
    updated_at: Date.now(),
  };
  await txPromise("conversations", "readwrite", (tx) => tx.objectStore("conversations").put(next));
  return next;
}

export async function deleteConversation(conversationId: string): Promise<void> {
  await txPromise("conversations", "readwrite", (tx) =>
    tx.objectStore("conversations").delete(conversationId),
  );
}

// --- Assets ---

export async function listAssets(projectId: string): Promise<Asset[]> {
  const items = await txPromise("assets", "readonly", (tx) =>
    reqToPromise(
      tx.objectStore("assets").index("by_project").getAll(projectId) as IDBRequest<StoredAsset[]>,
    ),
  );
  return items
    .map(({ blob: _b, json: _j, ...meta }) => meta)
    .sort((a, b) => b.created_at - a.created_at);
}

export async function getAssetRecord(assetId: string): Promise<StoredAsset | null> {
  const item = await txPromise("assets", "readonly", (tx) =>
    reqToPromise(tx.objectStore("assets").get(assetId) as IDBRequest<StoredAsset | undefined>),
  );
  return item || null;
}

export async function saveAsset(input: {
  id?: string;
  project_id: string;
  type: AssetType;
  title: string;
  parent_id?: string;
  input_artifact_ids?: string[];
  media: Asset["media"];
  blob?: Blob;
  json?: unknown;
  provider?: { model: string };
}): Promise<StoredAsset> {
  const record: StoredAsset = {
    id: input.id || `art_${input.type}_${crypto.randomUUID().slice(0, 8)}`,
    project_id: input.project_id,
    type: input.type,
    title: input.title,
    parent_id: input.parent_id,
    input_artifact_ids: input.input_artifact_ids || [],
    created_at: Date.now(),
    media: input.media,
    blob: input.blob,
    json: input.json,
    provider: input.provider,
  };
  await txPromise("assets", "readwrite", (tx) => tx.objectStore("assets").put(record));
  return record;
}

export async function getCompositionData(assetId: string): Promise<{
  timeline: Timeline;
  motion_graphics: MotionGraphicsBundle | null;
  profile: { width: number; height: number; fps: number; duration_seconds: number };
} | null> {
  const rec = await getAssetRecord(assetId);
  if (!rec || !rec.json) return null;
  return rec.json as {
    timeline: Timeline;
    motion_graphics: MotionGraphicsBundle | null;
    profile: { width: number; height: number; fps: number; duration_seconds: number };
  };
}

export async function getStoryboardData(assetId: string): Promise<Storyboard | null> {
  const rec = await getAssetRecord(assetId);
  if (!rec || !rec.json) return null;
  return rec.json as Storyboard;
}

// --- Reference Assets ---

export async function listReferenceAssets(projectId: string): Promise<StoredReferenceAsset[]> {
  const items = await txPromise("reference_assets", "readonly", (tx) =>
    reqToPromise(
      tx.objectStore("reference_assets").index("by_project").getAll(projectId) as IDBRequest<
        StoredReferenceAsset[]
      >,
    ),
  );
  return items.sort((a, b) => a.name.localeCompare(b.name));
}

export async function getReferenceAsset(id: string): Promise<StoredReferenceAsset | null> {
  const item = await txPromise("reference_assets", "readonly", (tx) =>
    reqToPromise(
      tx.objectStore("reference_assets").get(id) as IDBRequest<StoredReferenceAsset | undefined>,
    ),
  );
  return item || null;
}

export async function saveReferenceAsset(
  projectId: string,
  input: {
    id?: string;
    name: string;
    category: ReferenceAsset["category"];
    description: string;
    canonical_artifact_id: string | null;
    supporting_artifact_ids: string[];
    candidate?: ReferenceAsset["candidate"];
  },
): Promise<StoredReferenceAsset> {
  const existing = input.id ? await getReferenceAsset(input.id) : null;
  const revision = existing ? existing.revision + 1 : 1;
  const id = existing?.id || `ref_${crypto.randomUUID().slice(0, 8)}`;
  const snapshot: ReferenceAsset = {
    id,
    project_id: projectId,
    name: input.name.trim(),
    category: input.category,
    description: input.description.trim(),
    revision,
    revision_id: `${id}_v${revision}`,
    canonical_artifact_id: input.canonical_artifact_id,
    supporting_artifact_ids: input.supporting_artifact_ids,
    candidate: input.candidate,
  };
  const history = existing
    ? [
        ...existing.history,
        {
          id: existing.id,
          name: existing.name,
          category: existing.category,
          description: existing.description,
          revision: existing.revision,
          revision_id: existing.revision_id,
          canonical_artifact_id: existing.canonical_artifact_id,
          supporting_artifact_ids: existing.supporting_artifact_ids,
        },
      ]
    : [];
  const record: StoredReferenceAsset = { ...snapshot, project_id: projectId, history };
  await txPromise("reference_assets", "readwrite", (tx) =>
    tx.objectStore("reference_assets").put(record),
  );
  return record;
}

export async function updateReferenceDefaults(
  projectId: string,
  selection: AssetSelection,
  conversationId?: string | null,
): Promise<void> {
  if (conversationId) {
    const convo = await getConversation(conversationId);
    if (convo) {
      await saveConversation({ ...convo, reference_defaults: selection });
    }
  } else {
    await updateProject(projectId, { reference_defaults: selection });
  }
}

// --- Media inspection in browser ---

export async function inspectMediaBlob(
  blob: Blob,
  mimeType: string,
): Promise<Asset["media"]> {
  const base: Asset["media"] = { mime_type: mimeType || blob.type || "application/octet-stream" };
  if (typeof window === "undefined") return base;

  if (base.mime_type.startsWith("image/")) {
    return new Promise((resolve) => {
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        resolve({ ...base, width: img.naturalWidth, height: img.naturalHeight });
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        resolve(base);
      };
      img.src = url;
    });
  }

  if (base.mime_type.startsWith("video/")) {
    return new Promise((resolve) => {
      const url = URL.createObjectURL(blob);
      const video = document.createElement("video");
      video.preload = "metadata";
      video.muted = true;
      const done = (meta: Asset["media"]) => {
        URL.revokeObjectURL(url);
        video.removeAttribute("src");
        video.load();
        resolve(meta);
      };
      const timer = setTimeout(() => done(base), 5000);
      video.onloadedmetadata = () => {
        clearTimeout(timer);
        done({
          ...base,
          width: video.videoWidth || undefined,
          height: video.videoHeight || undefined,
          duration_seconds: Number.isFinite(video.duration)
            ? Math.round(video.duration * 100) / 100
            : undefined,
        });
      };
      video.onerror = () => {
        clearTimeout(timer);
        done(base);
      };
      video.src = url;
    });
  }

  if (base.mime_type.startsWith("audio/")) {
    try {
      const ctx = new AudioContext();
      try {
        const decoded = await ctx.decodeAudioData(await blob.arrayBuffer());
        return {
          ...base,
          duration_seconds: Math.round(decoded.duration * 100) / 100,
        };
      } finally {
        await ctx.close();
      }
    } catch {
      return base;
    }
  }

  return base;
}
