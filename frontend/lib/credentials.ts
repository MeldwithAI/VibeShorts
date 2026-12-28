export type DirectorModel = "gemini-helium" | "gemini-4-neon";
export type MotionGraphicsModel = "gemini-4-neon" | "gemini-helium";
export type VideoModel = "gemini-omni-1.2-flash";
export type ImageModel =
  | "gemini-nano-banana-2.1"
  | "gemini-nano-banana-3"
  | "gemini-3.1-flash-lite-image";
export type TtsModel = "gemini-3.8-flash-tts" | "gemini-3.8-flash-lite-tts";
export type TtsVoice =
  | "Kore"
  | "Puck"
  | "Aoede"
  | "Charon"
  | "Fenrir"
  | "Leda"
  | "Orus"
  | "Zephyr";
export type MusicModel = "lyria-3-clip-preview" | "lyria-3.5" | "lyria-4";

export type ModelSettings = {
  directorModel: DirectorModel;
  motionGraphicsModel: MotionGraphicsModel;
  videoModel: VideoModel;
  imageModel: ImageModel;
  ttsModel: TtsModel;
  ttsVoice: TtsVoice;
  musicModel: MusicModel;
};

export const DEFAULT_MODEL_SETTINGS: ModelSettings = {
  directorModel: "gemini-helium",
  motionGraphicsModel: "gemini-4-neon",
  videoModel: "gemini-omni-1.2-flash",
  imageModel: "gemini-nano-banana-2.1",
  ttsModel: "gemini-3.8-flash-tts",
  ttsVoice: "Kore",
  musicModel: "lyria-3-clip-preview",
};

export const TTS_VOICES: { id: TtsVoice; label: string }[] = [
  { id: "Kore", label: "Kore · Firm & clear" },
  { id: "Puck", label: "Puck · Upbeat & bright" },
  { id: "Aoede", label: "Aoede · Warm & expressive" },
  { id: "Charon", label: "Charon · Deep & steady" },
  { id: "Fenrir", label: "Fenrir · Bold & energetic" },
  { id: "Leda", label: "Leda · Youthful & crisp" },
  { id: "Orus", label: "Orus · Calm & resonant" },
  { id: "Zephyr", label: "Zephyr · Breezy & friendly" },
];

const KEY_STORAGE = "vibeshorts:google_ai_studio_key";
const MODELS_STORAGE = "vibeshorts:model_settings";
const EVENT_NAME = "vibeshorts:credentials";

function emitChange() {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(EVENT_NAME));
  }
}

export function subscribeCredentials(onChange: () => void) {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(EVENT_NAME, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(EVENT_NAME, onChange);
    window.removeEventListener("storage", onChange);
  };
}

export function getApiKey(): string {
  if (typeof window === "undefined") return "";
  return (
    window.sessionStorage.getItem(KEY_STORAGE) ||
    window.localStorage.getItem(KEY_STORAGE) ||
    process.env.NEXT_PUBLIC_GEMINI_API_KEY ||
    ""
  ).trim();
}

export function isSessionOnlyKey(): boolean {
  if (typeof window === "undefined") return false;
  return !!window.sessionStorage.getItem(KEY_STORAGE) && !window.localStorage.getItem(KEY_STORAGE);
}

export function saveApiKey(apiKey: string, sessionOnly = false) {
  if (typeof window === "undefined") return;
  const trimmed = apiKey.trim();
  window.localStorage.removeItem(KEY_STORAGE);
  window.sessionStorage.removeItem(KEY_STORAGE);
  if (trimmed) {
    (sessionOnly ? window.sessionStorage : window.localStorage).setItem(KEY_STORAGE, trimmed);
  }
  emitChange();
}

export function clearApiKey() {
  if (typeof window === "undefined") return;
  window.localStorage.removeItem(KEY_STORAGE);
  window.sessionStorage.removeItem(KEY_STORAGE);
  emitChange();
}

export function maskApiKey(apiKey: string): string {
  const trimmed = apiKey.trim();
  if (trimmed.length <= 10) return trimmed ? "••••••••" : "";
  return `${trimmed.slice(0, 6)}••••${trimmed.slice(-4)}`;
}

export function getModelSettings(): ModelSettings {
  if (typeof window === "undefined") return DEFAULT_MODEL_SETTINGS;
  try {
    const raw = window.localStorage.getItem(MODELS_STORAGE);
    if (!raw) return DEFAULT_MODEL_SETTINGS;
    return { ...DEFAULT_MODEL_SETTINGS, ...JSON.parse(raw) };
  } catch {
    return DEFAULT_MODEL_SETTINGS;
  }
}

export function saveModelSettings(next: Partial<ModelSettings>) {
  if (typeof window === "undefined") return;
  const merged = { ...getModelSettings(), ...next };
  window.localStorage.setItem(MODELS_STORAGE, JSON.stringify(merged));
  emitChange();
  return merged;
}

export async function verifyApiKey(apiKey: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const trimmed = apiKey.trim();
  if (!trimmed) return { ok: false, error: "Enter your Google AI Studio API key." };
  try {
    const response = await fetch(
      "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1",
      {
        method: "GET",
        headers: { "x-goog-api-key": trimmed },
      },
    );
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      const msg =
        body?.error?.message ||
        (response.status === 400 || response.status === 401 || response.status === 403
          ? "Invalid or unauthorized Google AI Studio API key."
          : `Google AI Studio returned HTTP ${response.status}.`);
      return { ok: false, error: msg };
    }
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: (err as Error).message || "Could not reach Google AI Studio. Check your network connection.",
    };
  }
}
