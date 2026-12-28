import { GoogleGenAI } from "@google/genai";
import type {
  DirectorModel,
  ImageModel,
  MotionGraphicsModel,
  MusicModel,
  TtsModel,
  TtsVoice,
  VideoModel,
} from "./credentials";
import type {
  Brand,
  ChatMessage,
  CreativePreferences,
  MotionGraphicsBundle,
  ProductionMode,
  ReferenceAsset,
  Storyboard,
  Timeline,
} from "./studio-types";

export function makeGenAI(
  apiKey: string,
  options: { v1beta?: boolean; timeout?: number } = {},
) {
  const key = apiKey.trim();
  if (!key) throw new Error("Add your Google AI Studio API key to continue.");
  return new GoogleGenAI({
    apiKey: key,
    httpOptions: {
      ...(options.v1beta ? { apiVersion: "v1beta" } : {}),
      timeout: options.timeout ?? 300_000,
    },
  });
}

export async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const chunkSize = 0x8000;
  const chunks: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + chunkSize)));
  }
  return btoa(chunks.join(""));
}

export function base64ToBlob(base64: string, mimeType: string): Blob {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType });
}

function extractText(interaction: {
  output_text?: string;
  steps?: Array<{ type?: string; content?: Array<{ type?: string; text?: string }> }>;
}): string {
  if (interaction.output_text) return interaction.output_text;
  const parts: string[] = [];
  for (const step of interaction.steps ?? []) {
    if (step.type !== "model_output") continue;
    for (const item of step.content ?? []) {
      if (item.type === "text" && item.text) parts.push(item.text);
    }
  }
  return parts.join("\n").trim();
}

function extractBinaryOutput(
  interaction: {
    output_image?: { data?: string; mime_type?: string };
    output_video?: { data?: string; mime_type?: string };
    output_audio?: { data?: string; mime_type?: string };
    steps?: Array<{
      type?: string;
      content?: Array<{ type?: string; data?: string; mime_type?: string }>;
    }>;
  },
  kind: "image" | "video" | "audio",
): { data: string; mimeType: string } | null {
  const direct =
    kind === "image"
      ? interaction.output_image
      : kind === "video"
        ? interaction.output_video
        : interaction.output_audio;
  if (direct?.data) {
    return {
      data: direct.data,
      mimeType:
        direct.mime_type ||
        (kind === "image" ? "image/png" : kind === "video" ? "video/mp4" : "audio/wav"),
    };
  }
  for (const step of [...(interaction.steps ?? [])].reverse()) {
    if (step.type !== "model_output") continue;
    for (const item of [...(step.content ?? [])].reverse()) {
      if (item.type === kind && item.data) {
        return {
          data: item.data,
          mimeType:
            item.mime_type ||
            (kind === "image" ? "image/png" : kind === "video" ? "video/mp4" : "audio/wav"),
        };
      }
    }
  }
  return null;
}

function parseJsonResponse<T>(raw: string): T {
  const cleaned = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  return JSON.parse(cleaned) as T;
}

// --- 1. Creative Director (Gemini Helium / Gemini 4 Neon) ---

export type DirectorTurnResult = {
  text: string;
  action:
    | "status"
    | "clarify"
    | "storyboard"
    | "edit_composition"
    | "edit_motion_graphics";
  storyboard_only?: boolean;
  edit_instruction?: string;
  motion_graphics_instruction?: string;
  storyboard?: Storyboard;
};

const directorTurnSchema = {
  type: "object",
  properties: {
    text: { type: "string", description: "Friendly, concise plain-language response to the creator." },
    action: {
      type: "string",
      enum: ["status", "clarify", "storyboard", "edit_composition", "edit_motion_graphics"],
    },
    storyboard_only: { type: "boolean" },
    edit_instruction: { type: "string" },
    motion_graphics_instruction: { type: "string" },
    storyboard: {
      type: "object",
      properties: {
        duration_seconds: { type: "number" },
        aspect_ratio: { type: "string", enum: ["9:16", "16:9"] },
        production_mode: {
          type: "string",
          enum: ["hybrid", "motion_graphics", "animated_stills"],
        },
        motion_graphics_brief: {
          type: "string",
          description: "Specific motion-graphics aesthetic, typography style, transitions, and animated visual elements for Gemini 4 Neon / Helium.",
        },
        voiceover: {
          type: "object",
          properties: {
            enabled: { type: "boolean" },
            style: { type: "string", description: "Tone and pacing (e.g., 'warm and energetic', 'calm documentary narrator')." },
            script: { type: "string", description: "Complete spoken narration matching the exact total video duration." },
          },
          required: ["enabled"],
        },
        music: {
          type: "object",
          properties: {
            enabled: { type: "boolean" },
            prompt: { type: "string", description: "Instrumental soundtrack prompt without vocals." },
          },
          required: ["enabled"],
        },
        asset_requirements: {
          type: "array",
          items: {
            type: "object",
            properties: {
              key: { type: "string" },
              name: { type: "string" },
              category: { type: "string", enum: ["character", "location", "prop", "product"] },
              description: { type: "string" },
            },
            required: ["key", "name", "category", "description"],
          },
        },
        scenes: {
          type: "array",
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              objective: { type: "string" },
              visual_prompt: { type: "string" },
              motion_prompt: {
                type: "string",
                description: "Motion-graphics animation beat, kinetic typography, SVG/callout or camera transition for this scene.",
              },
              exact_copy: { type: "array", items: { type: "string" } },
              voiceover_line: { type: "string" },
              visual_mode: { type: "string", enum: ["video", "image", "motion_graphics"] },
              editorial_duration_seconds: { type: "number" },
              asset_keys: { type: "array", items: { type: "string" } },
            },
            required: [
              "id",
              "objective",
              "visual_prompt",
              "exact_copy",
              "editorial_duration_seconds",
            ],
          },
        },
      },
      required: ["duration_seconds", "aspect_ratio", "scenes"],
    },
  },
  required: ["text", "action"],
};

export async function runDirectorTurn(params: {
  apiKey: string;
  model: DirectorModel;
  userText: string;
  history: ChatMessage[];
  currentStoryboard: Storyboard | null;
  currentTimeline: Timeline | null;
  brand: Brand | null;
  referenceAssets: ReferenceAsset[];
  referenceImages: { id: string; mimeType: string; base64: string }[];
  settings: {
    duration_seconds: number;
    aspect_ratio: "9:16" | "16:9";
    locale: string;
    policy: string;
    preferences: CreativePreferences;
  };
}): Promise<DirectorTurnResult> {
  const ai = makeGenAI(params.apiKey, { timeout: 120_000 });
  const mode: ProductionMode = params.settings.preferences.production_mode || "hybrid";
  const includeVoiceover = params.settings.preferences.include_voiceover ?? false;
  const includeMusic = params.settings.preferences.include_music ?? false;

  const systemInstruction = [
    "You are VibeShorts' Creative Director in a browser-based AI video and motion-graphics studio.",
    "Return valid JSON matching the exact response schema.",
    "Keep `text` friendly, concise, and plain-language.",
    "Choose `action`: 'storyboard' for new video briefs or scene/style/duration/mode revisions; 'edit_motion_graphics' if the user asks to change animations, kinetic typography, SVG callouts, transitions, or visual graphics on an existing video; 'edit_composition' for timeline text/volume/trim/color tweaks on an existing video; 'status' for questions; 'clarify' only when truly ambiguous.",
    `Requested production_mode: "${mode}".`,
    "- In 'hybrid' mode: plan 3-5 scenes combining AI video plates (visual_mode='video') with crisp GSAP motion-graphics titles/overlays (describe overlays in motion_prompt and motion_graphics_brief).",
    "- In 'motion_graphics' mode: plan 3-5 pure motion-graphics scenes (visual_mode='motion_graphics') driven by animated typography, geometric shapes, SVG diagrams, charts, badges, and kinetic layouts created by Gemini 4 Neon / Helium.",
    "- In 'animated_stills' mode: plan 3-5 illustrated/photographic keyframe scenes (visual_mode='image') with GSAP Ken Burns camera motion and kinetic typography.",
    `Voiceover requested by user toggle: ${includeVoiceover ? "YES (set voiceover.enabled=true and write concise, punchy narration in voiceover.script and per-scene voiceover_line)" : "AUTO (set voiceover.enabled=true ONLY if the user explicitly asks for voiceover/narration/explainer speech, otherwise false)"}.`,
    `Background music requested by user toggle: ${includeMusic ? "YES (set music.enabled=true and provide an instrumental music.prompt)" : "AUTO (set music.enabled=true only if user asks for music, otherwise false)"}.`,
    "Scene rules: 3 to 5 scenes (each 3 to 8 seconds), editorial_duration_seconds MUST sum exactly to requested duration_seconds. Keep each exact_copy line under 80 characters. Preserve unchanged scene ids and prompts on targeted revisions.",
    params.referenceImages.length
      ? "The user attached reference images below. Inspect them carefully and reflect the exact subject, colors, materials, and details in visual_prompt."
      : "",
  ]
    .filter(Boolean)
    .join("\n");

  const contextPayload = {
    user_message: params.userText,
    settings: params.settings,
    brand: params.brand || {},
    reference_assets: params.referenceAssets.map((a) => ({
      id: a.id,
      name: a.name,
      category: a.category,
      description: a.description,
    })),
    current_storyboard: params.currentStoryboard,
    current_timeline: params.currentTimeline
      ? {
          title: params.currentTimeline.title,
          aspect_ratio: params.currentTimeline.aspect_ratio,
          duration_seconds: params.currentTimeline.duration_seconds,
          clips: params.currentTimeline.clips,
          motion_graphics_summary: params.currentTimeline.motion_graphics?.summary || null,
        }
      : null,
    recent_history: params.history.slice(-8).map((m) => ({ role: m.role, text: m.text })),
  };

  const inputParts: Array<Record<string, unknown>> = [
    { type: "text", text: JSON.stringify(contextPayload) },
  ];
  for (const img of params.referenceImages) {
    inputParts.push({ type: "text", text: `Reference image ${img.id}:` });
    inputParts.push({ type: "image", mime_type: img.mimeType, data: img.base64 });
  }

  const interaction = await ai.interactions.create({
    model: params.model,
    system_instruction: systemInstruction,
    input: inputParts as never,
    response_format: {
      type: "text",
      mime_type: "application/json",
      schema: directorTurnSchema,
    } as never,
    generation_config: { temperature: 0.45 } as never,
  });

  const parsed = parseJsonResponse<DirectorTurnResult>(extractText(interaction as never));
  if (parsed.storyboard) {
    parsed.storyboard.production_mode = parsed.storyboard.production_mode || mode;
    parsed.storyboard.creative_preferences = params.settings.preferences;
    if (includeVoiceover && (!parsed.storyboard.voiceover || !parsed.storyboard.voiceover.enabled)) {
      const combined = parsed.storyboard.scenes
        .map((s) => s.voiceover_line || s.exact_copy.join(" "))
        .filter(Boolean)
        .join(" ");
      parsed.storyboard.voiceover = {
        enabled: true,
        style: "clear, engaging, modern",
        voice: params.settings.preferences.voice,
        script: combined || parsed.storyboard.scenes.map((s) => s.objective).join(". "),
      };
    }
    if (includeMusic && (!parsed.storyboard.music || !parsed.storyboard.music.enabled)) {
      parsed.storyboard.music = {
        enabled: true,
        prompt: "Modern cinematic electronic underscore, clean pulse, uplifting, instrumental only",
      };
    }
  }
  return parsed;
}

// --- 2. Motion Graphics Generator (Gemini 4 Neon & Gemini Helium) ---

const motionGraphicsSchema = {
  type: "object",
  properties: {
    summary: { type: "string", description: "Short summary of the motion-graphics design created." },
    css: {
      type: "string",
      description:
        "Self-contained CSS scoped to #mg-layer and its children. Use CSS variables, gradients, backdrop filters, crisp typography, and absolute positioning within the canvas. NEVER use @import or external http(s) URLs.",
    },
    markup: {
      type: "string",
      description:
        "Pure HTML and inline <svg> markup rendered inside <div id='mg-layer'>. NEVER include <script>, <iframe>, or inline on* handlers. Keep all animated elements cleanly identified with unique IDs/classes.",
    },
    gsap_timeline: {
      type: "string",
      description:
        "JavaScript statements using ONLY the pre-defined paused GSAP timeline `tl` and `gsap` (e.g. `tl.fromTo('#hero-title', {y: 40, opacity: 0}, {y: 0, opacity: 1, duration: 0.6, ease: 'power3.out'}, 0.2);`). Every animation MUST be placed on `tl` with explicit numeric start timestamps between 0 and duration_seconds so seeking is 100% deterministic.",
    },
  },
  required: ["summary", "css", "markup", "gsap_timeline"],
};

export function validateMotionGraphics(
  bundle: MotionGraphicsBundle,
  durationSeconds: number,
): MotionGraphicsBundle {
  const safeCss = (bundle.css || "")
    .replace(/@import[^;]+;/gi, "")
    .replace(/url\(\s*['"]?\s*https?:[^)]+\)/gi, "none")
    .replace(/expression\s*\(/gi, "");

  const safeMarkup = (bundle.markup || "")
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<iframe[\s\S]*?<\/iframe>/gi, "")
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/javascript:/gi, "");

  let safeGsap = (bundle.gsap_timeline || "")
    .replace(/\b(fetch|XMLHttpRequest|WebSocket|eval|Function|importScripts|localStorage|sessionStorage|document\.cookie|window\.parent|window\.top|location)\b/g, "/*blocked*/")
    .trim();

  // Verify JS syntax cleanly without executing arbitrary code.
  try {
    // eslint-disable-next-line no-new-func
    new Function("tl", "gsap", "duration", safeGsap);
  } catch {
    safeGsap = `tl.to("#mg-layer", { opacity: 1, duration: 0.2 }, 0); tl.to("#mg-layer", { opacity: 1, duration: 0.1 }, ${Math.max(0.1, durationSeconds - 0.1)});`;
  }

  return {
    summary: bundle.summary || "Custom GSAP motion graphics",
    model: bundle.model,
    css: safeCss,
    markup: safeMarkup,
    gsap_timeline: safeGsap,
  };
}

export async function generateMotionGraphics(params: {
  apiKey: string;
  model: MotionGraphicsModel;
  storyboard: Storyboard | null;
  timeline: Timeline;
  brand: Brand | null;
  instruction?: string;
}): Promise<MotionGraphicsBundle> {
  const ai = makeGenAI(params.apiKey, { timeout: 180_000 });
  const width = params.timeline.aspect_ratio === "9:16" ? 720 : 1280;
  const height = params.timeline.aspect_ratio === "9:16" ? 1280 : 720;
  const mode: ProductionMode = params.storyboard?.production_mode || "hybrid";
  const hasMediaClips = params.timeline.clips.some(
    (c) => (c.kind === "video" || c.kind === "image") && !c.hidden && !!c.artifact_id,
  );

  const systemInstruction = [
    "You are an elite broadcast & social motion-graphics designer authoring seek-safe HyperFrames + GSAP 3.15 compositions.",
    `Canvas dimensions: ${width}x${height}px (${params.timeline.aspect_ratio}), total duration: ${params.timeline.duration_seconds}s at 24 fps.`,
    hasMediaClips && mode !== "motion_graphics"
      ? "Background video/image clips are already playing underneath `#mg-layer`. Make `#mg-layer` transparent where footage should show through! Design kinetic typography, glassmorphic lower thirds, animated accent lines, progress bars, scene transition wipes, badges, and punchy callouts timed to each scene."
      : "This is a FULL MOTION GRAPHICS video (`#mg-layer` is the entire visual canvas). Design a stunning, high-craft multi-scene motion-graphics piece with layered animated backgrounds (CSS gradients/grids/glows), bold kinetic typography, inline SVG illustrations/icons/charts/diagrams, smooth scene transitions (clip-path wipes, scale reveals, staggers), and a polished closing brand card. Never leave the canvas blank at any timestamp from 0s to duration!",
    "Technical HyperFrames determinism rules:",
    "1. `#mg-layer` covers `position:absolute;inset:0;width:100%;height:100%;overflow:hidden;pointer-events:none;z-index:20;`.",
    "2. Use ONLY `font-family: var(--hf-font)` (already loaded) and inline `<svg>` — zero external URLs, zero `<script>` tags, zero CSS `@keyframes` that drift from scrubbing.",
    "3. Put EVERY animation onto the pre-created paused GSAP timeline `tl` using explicit numeric insertion times (0 to duration_seconds). Every scene should enter cleanly and exit cleanly before the next scene begins so elements never pile up or overlap unreadably.",
    "4. Keep safe margins (at least 56px horizontal, 96px top/bottom on 9:16) so headlines never clip.",
    "5. Use high-contrast colors derived from the brand palette.",
    "Return strictly valid JSON matching the schema.",
  ].join("\n");

  const sceneSchedule: Array<{
    id: string;
    start: number;
    end: number;
    duration: number;
    objective: string;
    copy: string[];
    motion_prompt?: string;
    voiceover_line?: string;
  }> = [];
  let cursor = 0;
  for (const scene of params.storyboard?.scenes || []) {
    const start = Math.round(cursor * 100) / 100;
    const end = Math.round((cursor + scene.editorial_duration_seconds) * 100) / 100;
    sceneSchedule.push({
      id: scene.id,
      start,
      end,
      duration: scene.editorial_duration_seconds,
      objective: scene.objective,
      copy: scene.exact_copy,
      motion_prompt: scene.motion_prompt,
      voiceover_line: scene.voiceover_line,
    });
    cursor = end;
  }

  const promptPayload = {
    title: params.timeline.title,
    production_mode: mode,
    has_background_media: hasMediaClips,
    canvas: { width, height, aspect_ratio: params.timeline.aspect_ratio, duration_seconds: params.timeline.duration_seconds },
    palette: {
      background: params.timeline.background,
      foreground: params.timeline.foreground,
      accent: params.timeline.accent,
      brand_colors: params.brand?.colors || {},
    },
    motion_graphics_brief: params.storyboard?.motion_graphics_brief || "",
    scenes: sceneSchedule,
    existing_motion_graphics: params.timeline.motion_graphics
      ? {
          summary: params.timeline.motion_graphics.summary,
          css: params.timeline.motion_graphics.css,
          markup: params.timeline.motion_graphics.markup,
          gsap_timeline: params.timeline.motion_graphics.gsap_timeline,
        }
      : null,
    refinement_instruction: params.instruction || null,
  };

  const interaction = await ai.interactions.create({
    model: params.model,
    system_instruction: systemInstruction,
    input: JSON.stringify(promptPayload),
    response_format: {
      type: "text",
      mime_type: "application/json",
      schema: motionGraphicsSchema,
    } as never,
    generation_config: { temperature: 0.55 } as never,
  });

  const parsed = parseJsonResponse<Omit<MotionGraphicsBundle, "model">>(
    extractText(interaction as never),
  );
  return validateMotionGraphics({ ...parsed, model: params.model }, params.timeline.duration_seconds);
}

// --- 3. Natural-language Timeline Edit (Gemini Helium / Gemini 4 Neon) ---

export async function editTimelineWithDirector(params: {
  apiKey: string;
  model: DirectorModel;
  timeline: Timeline;
  instruction: string;
}): Promise<Timeline> {
  const ai = makeGenAI(params.apiKey, { timeout: 90_000 });
  const schema = {
    type: "object",
    properties: {
      title: { type: "string" },
      aspect_ratio: { type: "string", enum: ["9:16", "16:9"] },
      duration_seconds: { type: "number" },
      background: { type: "string" },
      foreground: { type: "string" },
      accent: { type: "string" },
      clips: {
        type: "array",
        items: {
          type: "object",
          properties: {
            id: { type: "string" },
            artifact_id: { type: ["string", "null"] },
            kind: { type: "string", enum: ["video", "image", "text", "audio"] },
            track: { type: "integer" },
            start: { type: "number" },
            duration: { type: "number" },
            source_in: { type: "number" },
            text: { type: "string" },
            volume: { type: "number" },
            fade_in: { type: "number" },
            fade_out: { type: "number" },
            hidden: { type: "boolean" },
          },
          required: ["id", "kind", "track", "start", "duration", "source_in", "text", "volume", "fade_in", "fade_out", "hidden"],
        },
      },
    },
    required: ["title", "aspect_ratio", "duration_seconds", "background", "foreground", "accent", "clips"],
  };

  const interaction = await ai.interactions.create({
    model: params.model,
    system_instruction:
      "Edit ONLY the provided video timeline JSON according to the user's instruction. Preserve all existing artifact_id values and unaffected clips. Return valid JSON matching the schema.",
    input: JSON.stringify({
      instruction: params.instruction,
      timeline: {
        title: params.timeline.title,
        aspect_ratio: params.timeline.aspect_ratio,
        duration_seconds: params.timeline.duration_seconds,
        background: params.timeline.background,
        foreground: params.timeline.foreground,
        accent: params.timeline.accent,
        clips: params.timeline.clips,
      },
    }),
    response_format: {
      type: "text",
      mime_type: "application/json",
      schema,
    } as never,
    generation_config: { temperature: 0.2 } as never,
  });

  const edited = parseJsonResponse<Partial<Timeline>>(extractText(interaction as never));
  return {
    ...params.timeline,
    ...edited,
    clips: (edited.clips || params.timeline.clips).map((c) => ({
      ...c,
      artifact_id: c.artifact_id ?? null,
    })),
  };
}

// --- 4. Image Generation (Nano Banana 2.1 / Nano Banana 3 / 3.1 Flash-Lite) ---

export async function generateImage(params: {
  apiKey: string;
  model: ImageModel;
  prompt: string;
  aspectRatio: "9:16" | "16:9" | "1:1";
  references?: { mimeType: string; base64: string; label?: string }[];
  transparent?: boolean;
}): Promise<{ blob: Blob; mimeType: string }> {
  const useBeta = params.model === "gemini-nano-banana-3" && !!params.transparent;
  const ai = makeGenAI(params.apiKey, { v1beta: useBeta, timeout: 180_000 });

  const input: Array<Record<string, unknown>> = [];
  for (const ref of (params.references || []).slice(0, 6)) {
    if (ref.label) input.push({ type: "text", text: ref.label });
    input.push({ type: "image", mime_type: ref.mimeType, data: ref.base64 });
  }
  input.push({ type: "text", text: params.prompt });

  const responseFormat: Record<string, unknown> = {
    type: "image",
    aspect_ratio: params.aspectRatio,
    image_size: params.model === "gemini-nano-banana-3" ? "2K" : "1K",
  };
  if (useBeta) {
    responseFormat.background = "transparent";
    responseFormat.mime_type = "image/png";
  }

  const interaction = await ai.interactions.create({
    model: params.model,
    input: input.length === 1 ? params.prompt : (input as never),
    response_format: responseFormat as never,
  });

  const out = extractBinaryOutput(interaction as never, "image");
  if (!out) throw new Error("Image model returned no image output.");
  return { blob: base64ToBlob(out.data, out.mimeType), mimeType: out.mimeType };
}

// --- 5. Video Generation (Gemini Omni 1.2 Flash) ---

export async function generateVideo(params: {
  apiKey: string;
  model: VideoModel;
  prompt: string;
  aspectRatio: "9:16" | "16:9";
  durationSeconds: number;
  resolution?: "360p" | "720p" | "1080p";
  firstFrame?: { mimeType: string; base64: string } | null;
  references?: { mimeType: string; base64: string }[];
}): Promise<{ blob: Blob; mimeType: string }> {
  const ai = makeGenAI(params.apiKey, { timeout: 600_000 });
  const clampedDuration = Math.max(3, Math.min(15, Math.round(params.durationSeconds)));

  const input: Array<Record<string, unknown>> = [];
  let finalPrompt = params.prompt;
  if (params.firstFrame) {
    input.push({
      type: "image",
      mime_type: params.firstFrame.mimeType,
      data: params.firstFrame.base64,
    });
    finalPrompt = `Use this image as the starting frame. In a single unbroken continuous shot: ${params.prompt}`;
  }
  for (const ref of (params.references || []).slice(0, params.firstFrame ? 5 : 6)) {
    input.push({ type: "image", mime_type: ref.mimeType, data: ref.base64 });
  }
  input.push({ type: "text", text: finalPrompt });

  const interaction = await ai.interactions.create({
    model: params.model,
    input: input.length === 1 ? finalPrompt : (input as never),
    response_format: {
      type: "video",
      aspect_ratio: params.aspectRatio,
      resolution: params.resolution || "720p",
      duration: `${clampedDuration}s`,
    } as never,
  });

  const out = extractBinaryOutput(interaction as never, "video");
  if (!out) throw new Error("Video model returned no video output.");
  return { blob: base64ToBlob(out.data, out.mimeType), mimeType: out.mimeType };
}

// --- 6. Voiceover Generation (Gemini 3.8 TTS) ---

export async function generateVoiceover(params: {
  apiKey: string;
  model: TtsModel;
  script: string;
  voice: TtsVoice;
  style?: string;
}): Promise<{ blob: Blob; mimeType: string }> {
  const ai = makeGenAI(params.apiKey, { v1beta: true, timeout: 180_000 });

  const interaction = await ai.interactions.create({
    model: params.model,
    input: [
      {
        type: "user_input",
        content: [
          {
            type: "text",
            text: params.script.trim(),
            annotations: [
              {
                type: "speech_metadata",
                style: params.style || "clear, engaging, natural studio voiceover",
              },
            ],
          },
        ],
      },
    ] as never,
    response_format: { type: "audio" } as never,
    generation_config: {
      speech_config: [{ voice: params.voice }],
    } as never,
  });

  const out = extractBinaryOutput(interaction as never, "audio");
  if (!out) throw new Error("Voiceover model returned no audio output.");
  return { blob: base64ToBlob(out.data, out.mimeType), mimeType: out.mimeType };
}

// --- 7. Optional Music Generation (Lyria) ---

export async function generateMusic(params: {
  apiKey: string;
  model: MusicModel;
  prompt: string;
}): Promise<{ blob: Blob; mimeType: string }> {
  const ai = makeGenAI(params.apiKey, { v1beta: true, timeout: 300_000 });
  const instrumentalPrompt = /instrumental/i.test(params.prompt)
    ? params.prompt
    : `${params.prompt}. Instrumental only, no vocals.`;

  const interaction = await ai.interactions.create({
    model: params.model,
    input: instrumentalPrompt,
  });

  const out = extractBinaryOutput(interaction as never, "audio");
  if (!out) throw new Error("Music model returned no audio output.");
  return { blob: base64ToBlob(out.data, out.mimeType), mimeType: out.mimeType };
}
