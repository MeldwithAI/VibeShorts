# VibeShorts

> **100% browser-native AI video & motion-graphics studio powered by Google AI Studio.**

VibeShorts runs completely in the browser — **no backend, no Firebase, no Google Cloud setup**. Bring your [Google AI Studio API key](https://aistudio.google.com/apikey) to plan storyboards, generate AI video plates, images, voiceovers, optional music, and custom **Gemini 4 Neon & Gemini Helium** HyperFrames/GSAP motion graphics, edit on an interactive timeline, and export videos right from your browser.

---

## Models Used (Google AI Studio / `@google/genai`)

| Capability | Default Model | Optional Models |
|---|---|---|
| **Motion Graphics (HTML / CSS / SVG / GSAP)** | `gemini-4-neon` | `gemini-helium` |
| **Creative Director & Chat** | `gemini-helium` | `gemini-4-neon` |
| **Video Generation** | `gemini-omni-1.2-flash` | — |
| **Image Generation** | `gemini-nano-banana-2.1` | `gemini-nano-banana-3` (paid tier), `gemini-3.1-flash-lite-image` |
| **Voiceover (TTS, optional)** | `gemini-3.8-flash-tts` | `gemini-3.8-flash-lite-tts` |
| **Background Music (optional)** | `lyria-3-clip-preview` | `lyria-3.5`, `lyria-4` (paid tier) |

---

## Production Modes

1. **Video + Motion (`hybrid`)**: Generates scene keyframes (Nano Banana) → video plates (`gemini-omni-1.2-flash`) → optional voiceover (`gemini-3.8-flash-tts`) & music (Lyria) → animated GSAP kinetic typography, callouts, and overlays authored by `gemini-4-neon` / `gemini-helium`.
2. **Motion Graphics Only (`motion_graphics`)**: Generates full multi-scene animated HTML/CSS/SVG/GSAP motion-graphics videos directly with `gemini-4-neon` or `gemini-helium` + optional voiceover & music.
3. **Images + Motion (`animated_stills`)**: Generates crisp illustrated/photographic frames (Nano Banana) + GSAP Ken Burns camera moves and kinetic typography + optional voiceover & music.

---

## Local Storage & Export

- **Credentials:** Your Google AI Studio API key is stored locally in `localStorage` (or `sessionStorage` if "this tab only" is checked) and sent directly from your browser to `https://generativelanguage.googleapis.com`.
- **Persistence:** Projects, conversations, storyboards, compositions, and all generated media blobs live in browser **IndexedDB** (`vibeshorts-studio-v1`).
- **Preview & Timeline:** Live scrubbing at 24 fps via `@hyperframes/player` with undo/redo timeline editing.
- **Export:** In-browser **Canvas + Web Audio API + MediaRecorder** export (MP4 where supported by browser, else WebM) plus downloadable **HyperFrames `.zip`** packages and individual media files.

---

## Quick Start

```bash
npm install
npm run dev
```

Open `http://127.0.0.1:3000`, paste your Google AI Studio API key, and start creating.

### Static Build & GitHub Pages Deployment

```bash
npm run build
```

This emits a pure static site to `frontend/out/` (including `.nojekyll`).

To deploy on **GitHub Pages**:
1. Push to `main`.
2. In your repository **Settings → Pages**, set **Source** to **GitHub Actions**.
3. The bundled [`.github/workflows/deploy-pages.yml`](.github/workflows/deploy-pages.yml) workflow automatically sets `NEXT_PUBLIC_BASE_PATH` (for project URLs like `https://<user>.github.io/<repo>/`, or empty for custom domains / `<user>.github.io` repos), builds `frontend/out/`, and deploys.

To test a subpath build locally:

```bash
NEXT_PUBLIC_BASE_PATH=/VibeShorts npm run build
```

### Checks & Tests

```bash
npm run check        # TypeScript typecheck
npm run build        # Static production build
npm run test:browser # Playwright E2E browser suite (zero backend)
```
