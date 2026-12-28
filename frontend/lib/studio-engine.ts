import {
  getApiKey,
  getModelSettings,
  type MotionGraphicsModel,
  type TtsVoice,
} from "./credentials";
import {
  getAssetRecord,
  getCompositionData,
  getConversation,
  getProject,
  inspectMediaBlob,
  listReferenceAssets,
  saveAsset,
  saveConversation,
  saveReferenceAsset,
  updateProject,
  type StoredConversation,
} from "./db";
import {
  blobToBase64,
  editTimelineWithDirector,
  generateImage,
  generateMotionGraphics,
  generateMusic,
  generateVideo,
  generateVoiceover,
  runDirectorTurn,
} from "./gemini";
import {
  emptyTimeline,
  type Asset,
  type Clip,
  type CreativePreferences,
  type MotionGraphicsBundle,
  type ProductionMode,
  type ProductionStep,
  type ProductionSummary,
  type Storyboard,
  type Timeline,
} from "./studio-types";

const activeAbortControllers = new Map<string, AbortController>();

export function cancelConversationProduction(conversationId: string) {
  const ctrl = activeAbortControllers.get(conversationId);
  if (ctrl) {
    ctrl.abort();
    activeAbortControllers.delete(conversationId);
  }
}

function idleStep(status = "pending"): ProductionStep {
  return { job_id: null, status, artifact_id: null, error: null, created_at: null, updated_at: null };
}

function nowSec() {
  return Date.now() / 1000;
}

function buildInitialProduction(
  storyboard: Storyboard,
  previous?: ProductionSummary,
): ProductionSummary {
  const mode: ProductionMode = storyboard.production_mode || "hybrid";
  const prevById = new Map((previous?.scenes || []).map((s) => [s.id, s]));
  const affected: string[] = [];

  const scenes = storyboard.scenes.map((scene) => {
    const prev = prevById.get(scene.id);
    const visualUnchanged =
      prev &&
      prev.visual_prompt === scene.visual_prompt &&
      (prev.visual_mode || "video") === (scene.visual_mode || "video") &&
      prev.editorial_duration_seconds === scene.editorial_duration_seconds;

    if (!visualUnchanged) affected.push(scene.id);
    return {
      ...scene,
      frame: visualUnchanged && prev?.frame.artifact_id ? prev.frame : idleStep(),
      generation: visualUnchanged && prev?.generation.artifact_id ? prev.generation : idleStep(),
      video: visualUnchanged && prev?.video.artifact_id ? prev.video : idleStep(),
    };
  });

  const voiceoverUnchanged =
    previous?.voiceover?.artifact_id &&
    previous.storyboard?.voiceover?.script === storyboard.voiceover?.script &&
    previous.storyboard?.voiceover?.voice === storyboard.voiceover?.voice;

  const musicUnchanged =
    previous?.music?.artifact_id &&
    previous.storyboard?.music?.prompt === storyboard.music?.prompt;

  return {
    mode,
    stage: "storyboard",
    storyboard,
    scenes,
    voiceover: voiceoverUnchanged && previous ? previous.voiceover : idleStep(storyboard.voiceover?.enabled ? "pending" : "skipped"),
    music: musicUnchanged && previous ? previous.music : idleStep(storyboard.music?.enabled ? "pending" : "skipped"),
    music_generation: musicUnchanged && previous ? previous.music_generation : idleStep(storyboard.music?.enabled ? "pending" : "skipped"),
    motion_graphics: idleStep(),
    composition: idleStep(),
    export: idleStep(),
    affected_scene_ids: previous ? affected : [],
  };
}

export async function saveCompositionRevision(params: {
  projectId: string;
  conversationId: string | null;
  timeline: Timeline;
  motionGraphics?: MotionGraphicsBundle | null;
  title?: string;
}): Promise<string> {
  const mg = params.motionGraphics !== undefined ? params.motionGraphics : params.timeline.motion_graphics ?? null;
  const fullTimeline: Timeline = { ...params.timeline, motion_graphics: mg };
  const width = fullTimeline.aspect_ratio === "9:16" ? 720 : 1280;
  const height = fullTimeline.aspect_ratio === "9:16" ? 1280 : 720;
  const profile = {
    width,
    height,
    fps: 24,
    duration_seconds: fullTimeline.duration_seconds,
  };
  const inputIds = [
    ...new Set(fullTimeline.clips.map((c) => c.artifact_id).filter((id): id is string => !!id)),
  ];

  const saved = await saveAsset({
    project_id: params.projectId,
    type: "composition",
    title: params.title || fullTimeline.title || "Composition",
    parent_id: fullTimeline.expected_head || undefined,
    input_artifact_ids: inputIds,
    media: {
      mime_type: "application/vnd.vibeshorts.composition+json",
      duration_seconds: fullTimeline.duration_seconds,
      width,
      height,
    },
    json: {
      timeline: { ...fullTimeline, expected_head: null },
      motion_graphics: mg,
      profile,
    },
    provider: mg?.model ? { model: mg.model } : undefined,
  });

  await updateProject(params.projectId, { composition_head: saved.id });
  if (params.conversationId) {
    const convo = await getConversation(params.conversationId);
    if (convo) {
      const next: StoredConversation = {
        ...convo,
        composition_head: saved.id,
        production: convo.production
          ? {
              ...convo.production,
              stage: "preview",
              composition: {
                job_id: null,
                status: "succeeded",
                artifact_id: saved.id,
                updated_at: nowSec(),
              },
            }
          : convo.production,
      };
      await saveConversation(next);
    }
  }
  return saved.id;
}

export async function sendDirectorMessage(params: {
  projectId: string;
  conversationId: string;
  text: string;
  duration_seconds: number;
  aspect_ratio: "9:16" | "16:9";
  locale: string;
  policy: string;
  preferences: CreativePreferences;
  reference_artifact_ids: string[];
  onUpdate: () => void;
}) {
  const apiKey = getApiKey();
  const models = getModelSettings();
  const [project, convo, refAssets] = await Promise.all([
    getProject(params.projectId),
    getConversation(params.conversationId),
    listReferenceAssets(params.projectId),
  ]);
  if (!project || !convo) throw new Error("Workspace not found.");

  const nextSeq = (convo.messages.at(-1)?.sequence || 0) + 1;
  const userMessageId = `msg_${crypto.randomUUID().slice(0, 8)}`;
  const assistantMessageId = `msg_${crypto.randomUUID().slice(0, 8)}`;
  const userBlocks = params.reference_artifact_ids.map((id) => ({
    kind: "attachment" as const,
    artifact_id: id,
  }));

  let current: StoredConversation = await saveConversation({
    ...convo,
    title: convo.messages.length === 0 ? params.text.trim().slice(0, 72) || "New video" : convo.title,
    messages: [
      ...convo.messages,
      {
        id: userMessageId,
        sequence: nextSeq,
        role: "user",
        text: params.text,
        blocks: userBlocks,
      },
      {
        id: assistantMessageId,
        sequence: nextSeq + 1,
        role: "assistant",
        text: "",
        blocks: [],
        status: "running",
      },
    ],
  });
  params.onUpdate();

  try {
    const referenceImages: { id: string; mimeType: string; base64: string }[] = [];
    for (const id of params.reference_artifact_ids.slice(0, 3)) {
      const rec = await getAssetRecord(id);
      if (rec?.blob && rec.media.mime_type.startsWith("image/")) {
        referenceImages.push({
          id,
          mimeType: rec.media.mime_type,
          base64: await blobToBase64(rec.blob),
        });
      }
    }

    const currentComp = current.composition_head
      ? await getCompositionData(current.composition_head)
      : null;

    const turn = await runDirectorTurn({
      apiKey,
      model: models.directorModel,
      userText: params.text,
      history: current.messages.filter((m) => m.id !== assistantMessageId),
      currentStoryboard: current.production?.storyboard || null,
      currentTimeline: currentComp?.timeline || null,
      brand: project.brand,
      referenceAssets: refAssets,
      referenceImages,
      settings: {
        duration_seconds: params.duration_seconds,
        aspect_ratio: params.aspect_ratio,
        locale: params.locale,
        policy: params.policy,
        preferences: params.preferences,
      },
    });

    if (turn.action === "storyboard" && turn.storyboard) {
      const storyboardAsset = await saveAsset({
        project_id: params.projectId,
        type: "storyboard",
        title: `${current.title} · Storyboard`,
        media: { mime_type: "application/json", duration_seconds: turn.storyboard.duration_seconds },
        json: turn.storyboard,
        provider: { model: models.directorModel },
      });

      const runId = `run_${crypto.randomUUID().slice(0, 8)}`;
      const approvalId = `apr_${crypto.randomUUID().slice(0, 8)}`;
      const approval = turn.storyboard_only
        ? undefined
        : {
            id: approvalId,
            kind: "storyboard" as const,
            target_artifact_id: storyboardAsset.id,
            decision: "pending" as const,
            run_id: runId,
            conversation_id: params.conversationId,
            storyboard_artifact_id: storyboardAsset.id,
          };

      const production = buildInitialProduction(turn.storyboard, current.production);

      current = await saveConversation({
        ...current,
        storyboard_head: storyboardAsset.id,
        active_run_id: runId,
        production,
        approvals: approval ? [...current.approvals.filter((a) => a.decision !== "pending"), approval] : current.approvals,
        run: {
          run_id: runId,
          status: approval ? "needs_approval" : "succeeded",
          version: (current.run?.version || 0) + 1,
          pending_approval_id: approval?.id || null,
          workflow: {
            version: 1,
            brief: { brief: params.text },
            stage: "storyboard",
          },
          approval,
        },
        messages: current.messages.map((m) =>
          m.id === assistantMessageId
            ? {
                ...m,
                text: turn.text,
                status: "succeeded",
                blocks: [
                  {
                    kind: "storyboard",
                    artifact_id: storyboardAsset.id,
                    storyboard: turn.storyboard,
                  },
                ],
              }
            : m,
        ),
      });
    } else if (turn.action === "edit_motion_graphics" && current.composition_head && currentComp) {
      const mg = await generateMotionGraphics({
        apiKey,
        model: models.motionGraphicsModel,
        storyboard: current.production?.storyboard || null,
        timeline: currentComp.timeline,
        brand: project.brand,
        instruction: turn.motion_graphics_instruction || params.text,
      });
      const newHead = await saveCompositionRevision({
        projectId: params.projectId,
        conversationId: params.conversationId,
        timeline: { ...currentComp.timeline, expected_head: current.composition_head },
        motionGraphics: mg,
      });
      const refreshed = (await getConversation(params.conversationId)) || current;
      current = await saveConversation({
        ...refreshed,
        messages: refreshed.messages.map((m) =>
          m.id === assistantMessageId
            ? {
                ...m,
                text: `${turn.text} (Updated motion graphics with ${mg.model}.)`,
                status: "succeeded",
                blocks: [{ kind: "composition", artifact_id: newHead }],
              }
            : m,
        ),
      });
    } else if (turn.action === "edit_composition" && current.composition_head && currentComp) {
      const updatedTimeline = await editTimelineWithDirector({
        apiKey,
        model: models.directorModel,
        timeline: currentComp.timeline,
        instruction: turn.edit_instruction || params.text,
      });
      const newHead = await saveCompositionRevision({
        projectId: params.projectId,
        conversationId: params.conversationId,
        timeline: { ...updatedTimeline, expected_head: current.composition_head },
        motionGraphics: currentComp.motion_graphics,
      });
      const refreshed = (await getConversation(params.conversationId)) || current;
      current = await saveConversation({
        ...refreshed,
        messages: refreshed.messages.map((m) =>
          m.id === assistantMessageId
            ? {
                ...m,
                text: turn.text,
                status: "succeeded",
                blocks: [{ kind: "composition", artifact_id: newHead }],
              }
            : m,
        ),
      });
    } else {
      current = await saveConversation({
        ...current,
        messages: current.messages.map((m) =>
          m.id === assistantMessageId ? { ...m, text: turn.text, status: "succeeded" } : m,
        ),
      });
    }
  } catch (err) {
    const message = (err as Error).message || "Director request failed.";
    await saveConversation({
      ...current,
      messages: current.messages.map((m) =>
        m.id === assistantMessageId
          ? { ...m, text: `Could not complete request: ${message}`, status: "failed" }
          : m,
      ),
    });
    params.onUpdate();
    throw err;
  }

  params.onUpdate();
}

export async function approveAndRunProduction(params: {
  projectId: string;
  conversationId: string;
  approvalId?: string;
  onUpdate: () => void;
}) {
  const apiKey = getApiKey();
  const models = getModelSettings();
  const [project, initialConvo] = await Promise.all([
    getProject(params.projectId),
    getConversation(params.conversationId),
  ]);
  if (!project || !initialConvo || !initialConvo.production?.storyboard) {
    throw new Error("No storyboard is ready to produce.");
  }

  cancelConversationProduction(params.conversationId);
  const controller = new AbortController();
  activeAbortControllers.set(params.conversationId, controller);
  const { signal } = controller;

  let convo = initialConvo;
  const storyboard = convo.production!.storyboard!;
  const mode: ProductionMode = storyboard.production_mode || "hybrid";
  const prod: ProductionSummary = structuredClone(convo.production!);
  prod.stage = "production";

  const persist = async (patch?: Partial<StoredConversation>) => {
    convo = await saveConversation({
      ...convo,
      ...patch,
      production: structuredClone(prod),
      run: convo.run
        ? {
            ...convo.run,
            ...(patch?.run || {}),
            version: (convo.run.version || 0) + 1,
          }
        : convo.run,
    });
    params.onUpdate();
  };

  // Mark approval accepted
  const approvals = convo.approvals.map((a) =>
    a.id === params.approvalId || (a.kind === "storyboard" && a.decision === "pending")
      ? { ...a, decision: "approved" as const }
      : a,
  );
  await persist({
    approvals,
    run: convo.run
      ? {
          ...convo.run,
          status: "running",
          pending_approval_id: null,
          error: null,
          approval: convo.run.approval
            ? { ...convo.run.approval, decision: "approved" }
            : undefined,
          workflow: convo.run.workflow
            ? { ...convo.run.workflow, stage: "production" }
            : undefined,
        }
      : null,
  });

  const checkAborted = () => {
    if (signal.aborted) throw new DOMException("Production stopped.", "AbortError");
  };

  // Load brand reference images if configured
  const brandRefs: { mimeType: string; base64: string; label?: string }[] = [];
  for (const id of (project.brand.reference_frames || []).slice(0, 3)) {
    const rec = await getAssetRecord(id);
    if (rec?.blob && rec.media.mime_type.startsWith("image/")) {
      brandRefs.push({
        mimeType: rec.media.mime_type,
        base64: await blobToBase64(rec.blob),
        label: `Brand reference ${rec.title}`,
      });
    }
  }

  try {
    // 1. Scene Keyframes (Nano Banana) for hybrid & animated_stills (or scenes needing image/video)
    for (let i = 0; i < prod.scenes.length; i++) {
      checkAborted();
      const scene = prod.scenes[i];
      const sceneMode =
        scene.visual_mode ||
        (mode === "motion_graphics"
          ? "motion_graphics"
          : mode === "animated_stills"
            ? "image"
            : "video");

      if (sceneMode === "motion_graphics") {
        scene.frame = { ...idleStep("skipped") };
        scene.generation = { ...idleStep("skipped") };
        scene.video = { ...idleStep("skipped") };
        continue;
      }

      if (!scene.frame.artifact_id) {
        const started = nowSec();
        scene.frame = {
          job_id: `job_img_${scene.id}`,
          status: "waiting_for_provider",
          artifact_id: null,
          model: models.imageModel,
          created_at: started,
          updated_at: started,
        };
        await persist();

        const imgRes = await generateImage({
          apiKey,
          model: models.imageModel,
          prompt: scene.visual_prompt,
          aspectRatio: storyboard.aspect_ratio,
          references: brandRefs,
        });
        checkAborted();
        const media = await inspectMediaBlob(imgRes.blob, imgRes.mimeType);
        const savedImg = await saveAsset({
          project_id: params.projectId,
          type: "image",
          title: `Scene ${i + 1} · ${scene.objective.slice(0, 40)}`,
          media,
          blob: imgRes.blob,
          provider: { model: models.imageModel },
        });
        scene.frame = {
          job_id: `job_img_${scene.id}`,
          status: "succeeded",
          artifact_id: savedImg.id,
          model: models.imageModel,
          created_at: started,
          updated_at: nowSec(),
        };
        await persist();
      }

      // 2. Video Plate (Gemini Omni 1.2 Flash) if hybrid / video scene
      if (sceneMode === "video" && !scene.video.artifact_id) {
        const started = nowSec();
        scene.generation = {
          job_id: `job_vid_${scene.id}`,
          status: "waiting_for_provider",
          artifact_id: null,
          model: models.videoModel,
          created_at: started,
          updated_at: started,
        };
        await persist();

        let firstFrame: { mimeType: string; base64: string } | null = null;
        if (scene.frame.artifact_id) {
          const frameRec = await getAssetRecord(scene.frame.artifact_id);
          if (frameRec?.blob) {
            firstFrame = {
              mimeType: frameRec.media.mime_type || "image/png",
              base64: await blobToBase64(frameRec.blob),
            };
          }
        }

        const vidRes = await generateVideo({
          apiKey,
          model: models.videoModel,
          prompt: scene.visual_prompt,
          aspectRatio: storyboard.aspect_ratio,
          durationSeconds: Math.max(3, Math.min(15, Math.ceil(scene.editorial_duration_seconds))),
          resolution: "720p",
          firstFrame,
        });
        checkAborted();
        const media = await inspectMediaBlob(vidRes.blob, vidRes.mimeType);
        const savedVid = await saveAsset({
          project_id: params.projectId,
          type: "video",
          title: `Scene ${i + 1} Video · ${scene.objective.slice(0, 36)}`,
          input_artifact_ids: scene.frame.artifact_id ? [scene.frame.artifact_id] : [],
          media,
          blob: vidRes.blob,
          provider: { model: models.videoModel },
        });
        const doneStep: ProductionStep = {
          job_id: `job_vid_${scene.id}`,
          status: "succeeded",
          artifact_id: savedVid.id,
          model: models.videoModel,
          created_at: started,
          updated_at: nowSec(),
        };
        scene.generation = doneStep;
        scene.video = doneStep;
        await persist();
      } else if (sceneMode !== "video") {
        scene.generation = { ...idleStep("skipped") };
        scene.video = { ...idleStep("skipped") };
      }
    }

    // 3. Optional Voiceover (Gemini 3.8 TTS)
    if (storyboard.voiceover?.enabled && !prod.voiceover.artifact_id) {
      checkAborted();
      const script =
        storyboard.voiceover.script?.trim() ||
        prod.scenes
          .map((s) => s.voiceover_line || s.exact_copy.join(" "))
          .filter(Boolean)
          .join(" ");
      if (script) {
        const started = nowSec();
        prod.voiceover = {
          job_id: "job_voiceover",
          status: "waiting_for_provider",
          artifact_id: null,
          model: models.ttsModel,
          created_at: started,
          updated_at: started,
        };
        await persist();

        const voRes = await generateVoiceover({
          apiKey,
          model: models.ttsModel,
          script,
          voice: (storyboard.voiceover.voice || models.ttsVoice) as TtsVoice,
          style: storyboard.voiceover.style,
        });
        checkAborted();
        const media = await inspectMediaBlob(voRes.blob, voRes.mimeType);
        const savedVo = await saveAsset({
          project_id: params.projectId,
          type: "voiceover",
          title: `${convo.title} · Voiceover (${storyboard.voiceover.voice || models.ttsVoice})`,
          media,
          blob: voRes.blob,
          provider: { model: models.ttsModel },
        });
        prod.voiceover = {
          job_id: "job_voiceover",
          status: "succeeded",
          artifact_id: savedVo.id,
          model: models.ttsModel,
          created_at: started,
          updated_at: nowSec(),
        };
        await persist();
      }
    }

    // 4. Optional Background Music (Lyria)
    if (storyboard.music?.enabled && storyboard.music.prompt && !prod.music.artifact_id) {
      checkAborted();
      const started = nowSec();
      prod.music_generation = {
        job_id: "job_music",
        status: "waiting_for_provider",
        artifact_id: null,
        model: models.musicModel,
        created_at: started,
        updated_at: started,
      };
      await persist();

      const musRes = await generateMusic({
        apiKey,
        model: models.musicModel,
        prompt: storyboard.music.prompt,
      });
      checkAborted();
      const media = await inspectMediaBlob(musRes.blob, musRes.mimeType);
      const savedMus = await saveAsset({
        project_id: params.projectId,
        type: "music",
        title: `${convo.title} · Music`,
        media,
        blob: musRes.blob,
        provider: { model: models.musicModel },
      });
      const doneMus: ProductionStep = {
        job_id: "job_music",
        status: "succeeded",
        artifact_id: savedMus.id,
        model: models.musicModel,
        created_at: started,
        updated_at: nowSec(),
      };
      prod.music_generation = doneMus;
      prod.music = doneMus;
      await persist();
    }

    // 5. Assemble Base Timeline Clips
    checkAborted();
    const clips: Clip[] = [];
    let cursor = 0;
    const hasVoiceover = !!prod.voiceover.artifact_id;

    for (let i = 0; i < prod.scenes.length; i++) {
      const scene = prod.scenes[i];
      const dur = Math.max(1, scene.editorial_duration_seconds);
      if (scene.video.artifact_id) {
        clips.push({
          id: `scene-${i + 1}-video`,
          artifact_id: scene.video.artifact_id,
          kind: "video",
          track: 0,
          start: cursor,
          duration: dur,
          source_in: 0,
          text: "",
          volume: hasVoiceover || prod.music.artifact_id ? 0 : 0.7,
          fade_in: 0,
          fade_out: 0,
          hidden: false,
        });
      } else if (scene.frame.artifact_id) {
        clips.push({
          id: `scene-${i + 1}-still`,
          artifact_id: scene.frame.artifact_id,
          kind: "image",
          track: 0,
          start: cursor,
          duration: dur,
          source_in: 0,
          text: "",
          volume: 0,
          fade_in: 0,
          fade_out: 0,
          hidden: false,
        });
      }
      cursor = Math.round((cursor + dur) * 100) / 100;
    }

    const totalDuration = Math.max(cursor || storyboard.duration_seconds, 3);

    if (prod.voiceover.artifact_id) {
      const voRec = await getAssetRecord(prod.voiceover.artifact_id);
      const voDur = Math.min(totalDuration, voRec?.media.duration_seconds || totalDuration);
      clips.push({
        id: "voiceover-main",
        artifact_id: prod.voiceover.artifact_id,
        kind: "audio",
        track: 1,
        start: 0,
        duration: voDur,
        source_in: 0,
        text: "Voiceover",
        volume: 1,
        fade_in: 0.05,
        fade_out: 0.15,
        hidden: false,
      });
    }

    if (prod.music.artifact_id) {
      clips.push({
        id: "music-bed",
        artifact_id: prod.music.artifact_id,
        kind: "audio",
        track: hasVoiceover ? 3 : 1,
        start: 0,
        duration: totalDuration,
        source_in: 0,
        text: "Music",
        volume: hasVoiceover ? 0.25 : 0.75,
        fade_in: 0.4,
        fade_out: 0.8,
        hidden: false,
      });
    }

    if (project.brand.logo) {
      clips.push({
        id: "brand-logo",
        artifact_id: project.brand.logo,
        kind: "image",
        track: 4,
        start: 0,
        duration: totalDuration,
        source_in: 0,
        text: "",
        volume: 0,
        fade_in: 0,
        fade_out: 0,
        hidden: false,
      });
    }

    const baseTimeline: Timeline = {
      ...emptyTimeline,
      title: convo.title,
      aspect_ratio: storyboard.aspect_ratio,
      duration_seconds: totalDuration,
      background: project.brand.colors.secondary || "#101014",
      foreground: "#ffffff",
      accent: project.brand.colors.primary || "#87ceeb",
      fonts: { ...project.brand.fonts },
      clips,
      expected_head: convo.composition_head,
    };

    // 6. Generate Motion Graphics with Gemini 4 Neon / Gemini Helium
    const mgStart = nowSec();
    prod.motion_graphics = {
      job_id: "job_motion_graphics",
      status: "waiting_for_provider",
      artifact_id: null,
      model: models.motionGraphicsModel,
      created_at: mgStart,
      updated_at: mgStart,
    };
    await persist();

    const motionGraphics = await generateMotionGraphics({
      apiKey,
      model: models.motionGraphicsModel,
      storyboard,
      timeline: baseTimeline,
      brand: project.brand,
    });
    checkAborted();

    prod.motion_graphics = {
      job_id: "job_motion_graphics",
      status: "succeeded",
      artifact_id: null,
      model: motionGraphics.model,
      created_at: mgStart,
      updated_at: nowSec(),
    };

    // 7. Save Immutable HyperFrames Composition
    const compId = await saveCompositionRevision({
      projectId: params.projectId,
      conversationId: params.conversationId,
      timeline: baseTimeline,
      motionGraphics,
      title: convo.title,
    });

    prod.stage = "preview";
    prod.composition = {
      job_id: "job_composition",
      status: "succeeded",
      artifact_id: compId,
      updated_at: nowSec(),
    };

    const refreshed = (await getConversation(params.conversationId)) || convo;
    const nextSeq = (refreshed.messages.at(-1)?.sequence || 0) + 1;
    await saveConversation({
      ...refreshed,
      composition_head: compId,
      production: prod,
      run: refreshed.run
        ? {
            ...refreshed.run,
            status: "succeeded",
            pending_approval_id: null,
            error: null,
            workflow: {
              ...refreshed.run.workflow!,
              stage: "preview",
              composition_artifact_id: compId,
            },
          }
        : null,
      messages: [
        ...refreshed.messages,
        {
          id: `msg_${crypto.randomUUID().slice(0, 8)}`,
          sequence: nextSeq,
          role: "assistant",
          text: `Your cut is ready! Motion graphics were crafted by ${motionGraphics.model}: ${motionGraphics.summary}`,
          blocks: [{ kind: "composition", artifact_id: compId }],
          status: "succeeded",
        },
      ],
    });
    params.onUpdate();
  } catch (err) {
    const aborted = (err as Error).name === "AbortError";
    const msg = aborted ? "Production stopped." : (err as Error).message || "Production failed.";
    // Mark any active step as failed/cancelled
    for (const scene of prod.scenes) {
      if (scene.frame.status === "waiting_for_provider") {
        scene.frame = { ...scene.frame, status: aborted ? "cancelled" : "failed", error: { message: msg } };
      }
      if (scene.generation.status === "waiting_for_provider") {
        scene.generation = { ...scene.generation, status: aborted ? "cancelled" : "failed", error: { message: msg } };
      }
    }
    if (prod.voiceover.status === "waiting_for_provider") {
      prod.voiceover = { ...prod.voiceover, status: aborted ? "cancelled" : "failed", error: { message: msg } };
    }
    if (prod.music_generation.status === "waiting_for_provider") {
      prod.music_generation = { ...prod.music_generation, status: aborted ? "cancelled" : "failed", error: { message: msg } };
    }
    if (prod.motion_graphics.status === "waiting_for_provider") {
      prod.motion_graphics = { ...prod.motion_graphics, status: aborted ? "cancelled" : "failed", error: { message: msg } };
    }
    await persist({
      run: convo.run
        ? {
            ...convo.run,
            status: aborted ? "cancelled" : "failed",
            error: aborted ? null : { message: msg },
          }
        : null,
    });
    if (!aborted) throw err;
  } finally {
    if (activeAbortControllers.get(params.conversationId) === controller) {
      activeAbortControllers.delete(params.conversationId);
    }
  }
}

export async function regenerateMotionGraphicsForConversation(params: {
  projectId: string;
  conversationId: string;
  instruction: string;
  model?: MotionGraphicsModel;
  onUpdate: () => void;
}) {
  const apiKey = getApiKey();
  const models = getModelSettings();
  const [project, convo] = await Promise.all([
    getProject(params.projectId),
    getConversation(params.conversationId),
  ]);
  if (!project || !convo?.composition_head) {
    throw new Error("Create or open a composition first.");
  }
  const comp = await getCompositionData(convo.composition_head);
  if (!comp) throw new Error("Composition data not found.");

  const chosenModel = params.model || models.motionGraphicsModel;
  const mg = await generateMotionGraphics({
    apiKey,
    model: chosenModel,
    storyboard: convo.production?.storyboard || null,
    timeline: comp.timeline,
    brand: project.brand,
    instruction: params.instruction,
  });

  const newHead = await saveCompositionRevision({
    projectId: params.projectId,
    conversationId: params.conversationId,
    timeline: { ...comp.timeline, expected_head: convo.composition_head },
    motionGraphics: mg,
  });
  params.onUpdate();
  return { compositionId: newHead, motionGraphics: mg };
}

export async function removeSceneFromConversation(
  conversationId: string,
  sceneId: string,
  onUpdate: () => void,
) {
  const convo = await getConversation(conversationId);
  if (!convo?.production?.storyboard) return;
  const remaining = convo.production.scenes.filter((s) => s.id !== sceneId);
  if (remaining.length < 2) throw new Error("Keep at least 2 scenes in the storyboard.");
  const totalDuration = remaining.reduce((sum, s) => sum + s.editorial_duration_seconds, 0);
  const nextStoryboard: Storyboard = {
    ...convo.production.storyboard,
    duration_seconds: totalDuration,
    scenes: convo.production.storyboard.scenes.filter((s) => s.id !== sceneId),
  };
  await saveConversation({
    ...convo,
    production: {
      ...convo.production,
      storyboard: nextStoryboard,
      scenes: remaining,
    },
  });
  onUpdate();
}

// --- Standalone Media Creation (Library -> Create media) ---

export async function createStandaloneImage(
  projectId: string,
  prompt: string,
  aspectRatio: "9:16" | "16:9" | "1:1" = "9:16",
  transparent = false,
): Promise<Asset> {
  const apiKey = getApiKey();
  const models = getModelSettings();
  const res = await generateImage({
    apiKey,
    model: models.imageModel,
    prompt,
    aspectRatio,
    transparent,
  });
  const media = await inspectMediaBlob(res.blob, res.mimeType);
  return saveAsset({
    project_id: projectId,
    type: "image",
    title: prompt.slice(0, 60) || "Generated image",
    media,
    blob: res.blob,
    provider: { model: models.imageModel },
  });
}

export async function createStandaloneVideo(
  projectId: string,
  prompt: string,
  aspectRatio: "9:16" | "16:9" = "9:16",
  durationSeconds = 6,
): Promise<Asset> {
  const apiKey = getApiKey();
  const models = getModelSettings();
  const res = await generateVideo({
    apiKey,
    model: models.videoModel,
    prompt,
    aspectRatio,
    durationSeconds,
    resolution: "720p",
  });
  const media = await inspectMediaBlob(res.blob, res.mimeType);
  return saveAsset({
    project_id: projectId,
    type: "video",
    title: prompt.slice(0, 60) || "Generated video",
    media,
    blob: res.blob,
    provider: { model: models.videoModel },
  });
}

export async function createStandaloneVoiceover(
  projectId: string,
  script: string,
  voice?: TtsVoice,
  style?: string,
): Promise<Asset> {
  const apiKey = getApiKey();
  const models = getModelSettings();
  const chosenVoice = voice || models.ttsVoice;
  const res = await generateVoiceover({
    apiKey,
    model: models.ttsModel,
    script,
    voice: chosenVoice,
    style,
  });
  const media = await inspectMediaBlob(res.blob, res.mimeType);
  return saveAsset({
    project_id: projectId,
    type: "voiceover",
    title: `Voiceover (${chosenVoice}): ${script.slice(0, 40)}`,
    media,
    blob: res.blob,
    provider: { model: models.ttsModel },
  });
}

export async function createStandaloneMusic(projectId: string, prompt: string): Promise<Asset> {
  const apiKey = getApiKey();
  const models = getModelSettings();
  const res = await generateMusic({
    apiKey,
    model: models.musicModel,
    prompt,
  });
  const media = await inspectMediaBlob(res.blob, res.mimeType);
  return saveAsset({
    project_id: projectId,
    type: "music",
    title: `Music: ${prompt.slice(0, 48)}`,
    media,
    blob: res.blob,
    provider: { model: models.musicModel },
  });
}

export async function generateReferenceCandidate(projectId: string, refId: string) {
  const refs = await listReferenceAssets(projectId);
  const target = refs.find((r) => r.id === refId);
  if (!target) throw new Error("Reference asset not found.");
  const asset = await createStandaloneImage(
    projectId,
    `${target.category}: ${target.name}. ${target.description}. Clean studio reference sheet portrait, consistent lighting, high detail.`,
    "1:1",
  );
  await saveReferenceAsset(projectId, {
    id: target.id,
    name: target.name,
    category: target.category,
    description: target.description,
    canonical_artifact_id: target.canonical_artifact_id,
    supporting_artifact_ids: target.supporting_artifact_ids,
    candidate: {
      job_id: `cand_${crypto.randomUUID().slice(0, 8)}`,
      status: "succeeded",
      artifact_id: asset.id,
    },
  });
  return asset;
}
