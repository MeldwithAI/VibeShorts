import { expect, test, type Page } from "@playwright/test";

// Tiny valid 1x1 PNG base64
const TINY_PNG_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

// Tiny valid 0.1s silent WAV (8kHz mono 8-bit PCM) base64
function makeTinyWavBase64(): string {
  const sampleRate = 8000;
  const numSamples = 800;
  const buf = new ArrayBuffer(44 + numSamples);
  const view = new DataView(buf);
  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + numSamples, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate, true);
  view.setUint16(32, 1, true);
  view.setUint16(34, 8, true);
  writeStr(36, "data");
  view.setUint32(40, numSamples, true);
  for (let i = 0; i < numSamples; i++) view.setUint8(44 + i, 128);
  return Buffer.from(buf).toString("base64");
}

const TINY_WAV_B64 = makeTinyWavBase64();

async function mockGoogleAiStudio(page: Page) {
  const seenModels: string[] = [];

  await page.route("https://generativelanguage.googleapis.com/**", async (route) => {
    const url = route.request().url();
    if (url.includes("/models")) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ models: [{ name: "models/gemini-4-neon" }] }),
      });
    }

    if (url.includes("/interactions")) {
      const body = route.request().postDataJSON() as {
        model?: string;
        system_instruction?: string;
        response_format?: { type?: string };
      };
      const model = body?.model || "gemini-helium";
      seenModels.push(model);

      // 1. Voiceover (TTS)
      if (model.includes("tts") || body?.response_format?.type === "audio") {
        const genCfg = (body as { generation_config?: { speech_config?: unknown } }).generation_config;
        if (!Array.isArray(genCfg?.speech_config) || !genCfg.speech_config[0]?.voice) {
          return route.fulfill({
            status: 400,
            contentType: "application/json",
            body: JSON.stringify({
              error: {
                message:
                  "speaker_voice_configs must contain between 2 and 10 speakers (expected single-speaker speech_config: [{ voice }]).",
              },
            }),
          });
        }
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            id: "int_tts_1",
            status: "completed",
            model,
            steps: [
              {
                type: "model_output",
                content: [{ type: "audio", mime_type: "audio/wav", data: TINY_WAV_B64 }],
              },
            ],
          }),
        });
      }

      // 2. Video generation (Omni 1.2 Flash)
      if (model.includes("omni") || body?.response_format?.type === "video") {
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            id: "int_vid_1",
            status: "completed",
            model,
            steps: [
              {
                type: "model_output",
                content: [{ type: "video", mime_type: "video/mp4", data: "AAAAIGZ0eXBpc29tAAACAGlzb21pc28y" }],
              },
            ],
          }),
        });
      }

      // 3. Image generation (Nano Banana)
      if (model.includes("nano-banana") || model.includes("image") || body?.response_format?.type === "image") {
        if (!url.includes("/v1beta/") && "response_modalities" in (body as Record<string, unknown>)) {
          return route.fulfill({
            status: 400,
            contentType: "application/json",
            body: JSON.stringify({
              error: { message: "The field 'response_modalities' is only available in v1beta." },
            }),
          });
        }
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            id: "int_img_1",
            status: "completed",
            model,
            steps: [
              {
                type: "model_output",
                content: [{ type: "image", mime_type: "image/png", data: TINY_PNG_B64 }],
              },
            ],
          }),
        });
      }

      // 3. Motion Graphics (Gemini 4 Neon / Gemini Helium)
      if ((body?.system_instruction || "").includes("HyperFrames + GSAP")) {
        const mgJson = {
          summary: "Kinetic neon launch typography with animated geometric accent bar",
          css: "#mg-layer .mg-title{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-size:64px;font-weight:800;letter-spacing:-0.03em;text-align:center;padding:64px;}",
          markup:
            '<div class="mg-title" id="mg-hero"><span>AI WATCH · ZERO LIMITS</span></div>',
          gsap_timeline:
            'tl.fromTo("#mg-hero",{y:40,opacity:0},{y:0,opacity:1,duration:0.6,ease:"power3.out"},0.1);',
        };
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            id: "int_mg_1",
            status: "completed",
            model,
            steps: [
              {
                type: "model_output",
                content: [{ type: "text", text: JSON.stringify(mgJson) }],
              },
            ],
          }),
        });
      }

      // 4. Creative Director storyboard response
      const directorJson = {
        text: "Here is a crisp 6-second motion-graphics launch plan with voiceover. Approve it when you are ready to build.",
        action: "storyboard",
        storyboard: {
          duration_seconds: 6,
          aspect_ratio: "9:16",
          production_mode: "motion_graphics",
          motion_graphics_brief: "Bold kinetic typography, electric accent bar, smooth power3 reveals",
          voiceover: {
            enabled: true,
            style: "crisp and energetic",
            script: "Meet the future on your wrist. Built for speed. Zero limits.",
          },
          music: { enabled: false },
          scenes: [
            {
              id: "scene-1",
              objective: "Hero kinetic title reveal",
              visual_prompt: "Dark obsidian canvas with glowing electric accent line",
              motion_prompt: "Staggered headline slide-up with wipe accent",
              exact_copy: ["THE FUTURE", "ON YOUR WRIST"],
              voiceover_line: "Meet the future on your wrist.",
              visual_mode: "motion_graphics",
              editorial_duration_seconds: 3,
            },
            {
              id: "scene-2",
              objective: "Closing CTA card",
              visual_prompt: "Minimalist bold CTA card with pulse badge",
              motion_prompt: "Scale-in CTA with subtle glow",
              exact_copy: ["AI WATCH", "ZERO LIMITS"],
              voiceover_line: "Built for speed. Zero limits.",
              visual_mode: "motion_graphics",
              editorial_duration_seconds: 3,
            },
          ],
        },
      };

      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          id: "int_dir_1",
          status: "completed",
          model,
          steps: [
            {
              type: "model_output",
              content: [{ type: "text", text: JSON.stringify(directorJson) }],
            },
          ],
        }),
      });
    }

    return route.continue();
  });

  return seenModels;
}

test("Browser-only Google AI Studio workflow: connect key, create motion graphics + voiceover, preview, edit, and package ZIP", async ({
  page,
}) => {
  const seenModels = await mockGoogleAiStudio(page);

  // 1. Connect Google AI Studio API key
  await page.goto("/");
  await expect(page.getByLabel("Google AI Studio API Key")).toBeVisible();
  await page.getByLabel("Google AI Studio API Key").fill("test-browser-only-api-key");
  await page.getByRole("button", { name: /Verify & open studio/i }).click();

  await expect(page.getByRole("heading", { name: "Your local projects" })).toBeVisible();

  // 2. Create project and verify persistence across page reload (IndexedDB + localStorage)
  await page.getByLabel("New project").fill("Neon Launch");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect(page.getByRole("link", { name: /Neon Launch/ })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("link", { name: /Neon Launch/ })).toBeVisible();

  // 3. Open studio workspace
  await page.getByRole("link", { name: /Neon Launch/ }).click();
  await expect(page.getByRole("heading", { name: /What’s your/i })).toBeVisible();

  // 4. Select Motion Graphics Only + Voiceover On and create storyboard
  await page.getByRole("button", { name: "Motion Graphics Only" }).click();
  await page.getByRole("button", { name: "Voiceover", exact: true }).click();
  await page
    .getByLabel("Message your video director")
    .fill("Create a 6s kinetic typography launch for an AI watch with voiceover");
  await page.getByRole("button", { name: "Send message" }).click();

  // 5. Approve storyboard -> generates Voiceover (gemini-3.8-flash-tts) + Motion Graphics (gemini-4-neon)
  await expect(
    page.getByRole("button", { name: "Approve and create video", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Approve and create video", exact: true }).click();

  // 6. Verify live HyperFrames preview appears & models called included gemini-helium, gemini-3.8-flash-tts, gemini-4-neon
  await expect(page.getByRole("heading", { name: "Your video" })).toBeVisible();
  await expect(page.locator("hyperframes-player")).toBeVisible();
  expect(seenModels).toContain("gemini-helium");
  expect(seenModels).toContain("gemini-3.8-flash-tts");
  expect(seenModels).toContain("gemini-4-neon");

  // Verify composer action bar stays aligned (circular send button, non-wrapping duration) inside narrow agent sidebar
  const sendBox = await page.getByRole("button", { name: "Send message" }).boundingBox();
  const composerBox = await page.locator(".chat-composer").boundingBox();
  expect(sendBox).not.toBeNull();
  expect(composerBox).not.toBeNull();
  expect(Math.round(sendBox!.width)).toBe(36);
  expect(Math.round(sendBox!.height)).toBe(36);
  expect(sendBox!.x + sendBox!.width).toBeLessThanOrEqual(composerBox!.x + composerBox!.width);

  // 7. Open Timeline editor, add text clip, save revision locally
  await page.getByRole("button", { name: "Edit timeline" }).click();
  await expect(page.getByRole("heading", { name: "Video settings" })).toBeVisible();
  await page.getByRole("button", { name: "Add text" }).click();
  await page.getByRole("button", { name: "Save revision" }).click();
  await expect(page.getByText("All changes saved")).toBeVisible();
  await page.getByRole("button", { name: "Back to preview" }).click();

  // 8. Download HyperFrames ZIP directly in browser
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download HyperFrames ZIP" }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/-hyperframes\.zip$/);

  // 9. Open API & Models settings and verify switching Motion Graphics model to Gemini Helium
  await page.getByRole("button", { name: "API & Models" }).click();
  await page
    .getByLabel("Motion Graphics Model (HyperFrames / GSAP)")
    .selectOption("gemini-helium");
  await page.getByRole("button", { name: "Close tools" }).click();
  await expect(page.getByText(/Motion: Gemini Helium/)).toBeVisible();

  // 10. Open Library -> Create media and generate standalone image + video + voiceover
  await page.getByRole("button", { name: "Library", exact: true }).click();
  await page.getByRole("button", { name: "Create media" }).click();
  await page.getByLabel("Prompt or voiceover script").fill("Volcanic obsidian perfume bottle");
  await page.getByRole("button", { name: /Create image/ }).click();
  await expect(page.getByText(/Image generated with gemini-nano-banana-2\.1/)).toBeVisible();
  await page.getByRole("button", { name: /Create video clip/ }).click();
  await expect(page.getByText(/Video clip generated with gemini-omni-1\.2-flash/)).toBeVisible();
  expect(seenModels).toContain("gemini-nano-banana-2.1");
  expect(seenModels).toContain("gemini-omni-1.2-flash");
});
