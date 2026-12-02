/**
 * 產圖服務（2026-11-26 使用者定案，比照語音辨識、朗讀）：
 * - 網址空白（或和上面的 AI 服務一樣）＝用上面的 AI 服務，沿用它的金鑰與同意；填別的網址＝另外的服務，用自己的金鑰，
 *   不是本機時要另外同意。
 * - 兩種格式：OpenRouter（chat/completions＋modalities）、OpenAI（images/generations；有參考圖時 images/edits）。
 * - 讀取模型清單：OpenRouter 只列產圖模型（/models?output_modalities=image），其他服務讀 /models。
 * - 寫 prompt、看圖改 prompt 照舊用上面的 AI 服務與家教模型；另外的網址只用來產圖。
 * - 免費模式：用上面的 AI 服務產圖時照舊不能用；另外的服務照常，也不影響「🆓 免費模式」的標示。
 */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../figure/browser", async (orig) => ({
  ...(await orig<typeof import("../figure/browser")>()),
  compressImage: vi.fn(async (url: string) => ({ dataUrl: url, width: 512, height: 512 })),
}));

const { generateImage, listImageModels, LlmError } = await import("../agent/openrouter");
const { agentImageGenerator, IMAGE_MODEL_CHANGED_MESSAGE, imageSettingOf, makeFigureAi } = await import("./figureAi");
const { DEFAULT_SETTINGS, imageReady, imageService, imageTarget, imageUsesAiService, isFreeSetup } = await import("../lib/settings");
type Settings = import("../lib/settings").Settings;

afterEach(() => vi.unstubAllGlobals());

interface Sent {
  url: string;
  init: RequestInit;
}
/** fetch 的替身：記下每一個請求，照網址回應 */
function fakeFetch(reply: (url: string, init: RequestInit) => Response) {
  const sent: Sent[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => {
      sent.push({ url, init });
      return reply(url, init);
    }),
  );
  return sent;
}
const auth = (s: Sent) => (s.init.headers as Record<string, string> | undefined)?.Authorization;
const json = (s: Sent) => JSON.parse(String(s.init.body)) as Record<string, unknown>;
const PNG = "data:image/png;base64,iVBORw0KGgo=";
const cfg = (over: Partial<{ apiKey: string; baseUrl: string; keyless: boolean }> = {}) => ({ apiKey: "k", baseUrl: "http://127.0.0.1:7860/v1", ...over });

describe("產圖請求的兩種格式", () => {
  it("OpenAI 格式、沒有參考圖：POST /images/generations（JSON：model、prompt、n）；回傳 b64_json", async () => {
    const sent = fakeFetch(() => new Response(JSON.stringify({ data: [{ b64_json: "QUJD" }] })));
    const url = await generateImage(cfg(), "gpt-image-1", "a red heart", [], "openai");
    expect(url).toBe("data:image/png;base64,QUJD");
    expect(sent.map((s) => s.url)).toEqual(["http://127.0.0.1:7860/v1/images/generations"]);
    expect(json(sent[0])).toEqual({ model: "gpt-image-1", prompt: "a red heart", n: 1 });
    expect(auth(sent[0])).toBe("Bearer k");
  });

  it("OpenAI 格式：回傳的格式是 jpeg、webp 時照著標", async () => {
    fakeFetch(() => new Response(JSON.stringify({ data: [{ b64_json: "QUJD" }], output_format: "jpeg" })));
    expect(await generateImage(cfg(), "m", "p", [], "openai")).toBe("data:image/jpeg;base64,QUJD");
  });

  it("OpenAI 格式：回傳網址時下載下來轉成 data URL", async () => {
    const sent = fakeFetch((url) =>
      url.endsWith("/images/generations") ? new Response(JSON.stringify({ data: [{ url: "http://127.0.0.1:7860/out/1.png" }] })) : new Response(new Uint8Array([65, 66, 67]), { headers: { "content-type": "image/png" } }),
    );
    expect(await generateImage(cfg(), "m", "p", [], "openai")).toBe("data:image/png;base64,QUJD");
    expect(sent.map((s) => s.url)).toEqual(["http://127.0.0.1:7860/v1/images/generations", "http://127.0.0.1:7860/out/1.png"]);
  });

  it("OpenAI 格式、有參考圖（美化、微調）：POST /images/edits（multipart：model、prompt、image 檔案），不自己設 Content-Type", async () => {
    const sent = fakeFetch(() => new Response(JSON.stringify({ data: [{ b64_json: "TkVX" }] })));
    expect(await generateImage(cfg(), "gpt-image-1", "make it blue", [PNG], "openai")).toBe("data:image/png;base64,TkVX");
    expect(sent[0].url).toBe("http://127.0.0.1:7860/v1/images/edits");
    const form = sent[0].init.body as FormData;
    expect(form).toBeInstanceOf(FormData);
    expect([form.get("model"), form.get("prompt"), form.get("n")]).toEqual(["gpt-image-1", "make it blue", "1"]);
    const file = form.get("image") as File;
    expect(file.type).toBe("image/png");
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    const headers = sent[0].init.headers as Record<string, string>;
    expect(headers["Content-Type"]).toBeUndefined();
    expect(headers.Authorization).toBe("Bearer k");
  });

  it("OpenAI 格式：沒有回傳圖片時說明", async () => {
    fakeFetch(() => new Response(JSON.stringify({ data: [] })));
    await expect(generateImage(cfg(), "m", "p", [], "openai")).rejects.toThrow("產圖模型沒有回傳圖片");
  });

  it("OpenRouter 格式（預設）照舊：chat/completions 加 modalities", async () => {
    const sent = fakeFetch(() => new Response(JSON.stringify({ choices: [{ message: { images: [{ image_url: { url: PNG } }] } }] })));
    expect(await generateImage(cfg(), "seedream", "a cell")).toBe(PNG);
    expect(sent[0].url).toBe("http://127.0.0.1:7860/v1/chat/completions");
    expect(json(sent[0])).toMatchObject({ model: "seedream", modalities: ["image"] });
  });

  it("另外的服務可以不用金鑰（keyless）：不帶 Authorization；主要的 AI 服務照舊一定要金鑰", async () => {
    const sent = fakeFetch(() => new Response(JSON.stringify({ data: [{ b64_json: "QUJD" }] })));
    await generateImage(cfg({ apiKey: "", keyless: true }), "m", "p", [], "openai");
    expect(auth(sent[0])).toBeUndefined();
    await expect(generateImage(cfg({ apiKey: "" }), "m", "p", [], "openai")).rejects.toThrow(LlmError);
  });
});

describe("讀取產圖模型清單", () => {
  it("OpenRouter：只列產圖模型；其他服務讀 /models；帶金鑰；回應錯誤時說狀態碼", async () => {
    const sent = fakeFetch((url) => (url.includes("bad") ? new Response("x", { status: 500 }) : new Response(JSON.stringify({ data: [{ id: "a" }, { id: "b" }] }))));
    expect(await listImageModels("https://openrouter.ai/api/v1/", "k1")).toEqual(["a", "b"]);
    expect(await listImageModels("http://127.0.0.1:7860/v1")).toEqual(["a", "b"]);
    expect(sent.map((s) => [s.url, auth(s)])).toEqual([
      ["https://openrouter.ai/api/v1/models?output_modalities=image", "Bearer k1"],
      ["http://127.0.0.1:7860/v1/models", undefined],
    ]);
    await expect(listImageModels("http://127.0.0.1:7860/bad")).rejects.toThrow("服務回應 500");
  });
});

const S = (over: Partial<Settings> = {}): Settings => ({ ...DEFAULT_SETTINGS, apiKey: "main-key", aiConsent: true, consentBaseUrl: DEFAULT_SETTINGS.baseUrl, ...over });

describe("設定：產圖服務", () => {
  it("網址空白、或和上面的 AI 服務一樣：用上面的 AI 服務與它的金鑰", () => {
    for (const imageUrl of ["", "https://openrouter.ai/api/v1/"]) {
      const s = S({ imageUrl, imageKey: "image-key" });
      expect(imageUsesAiService(s)).toBe(true);
      expect(imageService(s)).toMatchObject({ custom: false, baseUrl: DEFAULT_SETTINGS.baseUrl, apiKey: "main-key", format: "openrouter", model: DEFAULT_SETTINGS.imageModel });
      expect(imageService(s).problem).toBeUndefined();
    }
  });

  it("另外的服務：用產圖的金鑰與格式；本機不用同意；外部要同意（同意綁網址）", () => {
    const local = S({ imageUrl: "http://127.0.0.1:7860/v1", imageKey: "image-key", imageFormat: "openai", imageModel: "sdxl" });
    expect(imageService(local)).toMatchObject({ custom: true, baseUrl: "http://127.0.0.1:7860/v1", apiKey: "image-key", format: "openai", model: "sdxl" });
    expect(imageService(local).problem).toBeUndefined();
    expect(imageReady(local)).toBe(true);
    const far = S({ imageUrl: "https://images.example.com/v1", imageModel: "sdxl" });
    expect(imageService(far).problem).toContain("打勾同意");
    expect(imageReady(far)).toBe(false);
    expect(imageReady({ ...far, imageConsentUrl: "https://images.example.com/v1" })).toBe(true);
    // 換了網址要重新同意
    expect(imageReady({ ...far, imageUrl: "https://other.example.com/v1", imageConsentUrl: "https://images.example.com/v1" })).toBe(false);
    // 沒有模型：不能產圖
    expect(imageReady({ ...local, imageModel: " " })).toBe(false);
  });

  it("送圖的對象（imageTarget）：網址、金鑰、格式、模型、同意任何一個改了都不同", () => {
    const base = S({ imageUrl: "https://images.example.com/v1", imageConsentUrl: "https://images.example.com/v1", imageKey: "k1", imageModel: "m1" });
    const t = imageTarget(base);
    for (const changed of [
      { imageUrl: "https://images2.example.com/v1" },
      { imageKey: "k2" },
      { imageFormat: "openai" as const },
      { imageModel: "m2" },
      { imageConsentUrl: undefined },
    ])
      expect(imageTarget({ ...base, ...changed }), JSON.stringify(changed)).not.toBe(t);
    // 用上面的 AI 服務：主 API 的網址、金鑰、同意改了也不同
    const ai = S();
    for (const changed of [{ apiKey: "other" }, { baseUrl: "https://api.example.com/v1" }, { aiConsent: false }]) expect(imageTarget({ ...ai, ...changed }), JSON.stringify(changed)).not.toBe(imageTarget(ai));
  });

  it("免費模式：用上面的 AI 服務產圖時，產圖模型要空白才算；另外的服務不影響", () => {
    const free = S({ agentModel: "x/y:free", imageModel: "" });
    expect(isFreeSetup(free)).toBe(true);
    expect(isFreeSetup({ ...free, imageModel: "seedream" })).toBe(false);
    expect(isFreeSetup({ ...free, imageModel: "sdxl", imageUrl: "http://127.0.0.1:7860/v1" })).toBe(true);
  });
});

describe("App 的產圖走哪個服務", () => {
  const mainLlm = () => ({ apiKey: "main-key", baseUrl: "https://openrouter.ai/api/v1", signal: new AbortController().signal, guard: () => undefined });
  const reply = (url: string) => {
    if (url.endsWith("/models")) return new Response(JSON.stringify({ data: [{ id: "tutor", architecture: { input_modalities: ["text", "image"] } }] }));
    if (url.endsWith("/images/generations") || url.endsWith("/images/edits")) return new Response(JSON.stringify({ data: [{ b64_json: "TkVX" }] }));
    return new Response(JSON.stringify({ choices: [{ message: { content: "an English prompt", images: [{ image_url: { url: "data:image/png;base64,T1I=" } }] } }] }));
  };

  it("家教的產圖（generate_image）：另外的服務、OpenAI 格式 → 送到那個網址，帶產圖的金鑰", async () => {
    const sent = fakeFetch(reply);
    const s = S({ imageUrl: "http://127.0.0.1:7860/v1", imageKey: "image-key", imageFormat: "openai", imageModel: "sdxl" });
    const setting = { ...imageSettingOf(s), rev: 0 };
    const png = await agentImageGenerator(mainLlm(), () => setting)("a heart");
    expect(png.dataUrl).toBe("data:image/png;base64,TkVX");
    expect(sent.map((x) => [x.url, auth(x)])).toEqual([["http://127.0.0.1:7860/v1/images/generations", "Bearer image-key"]]);
    expect(json(sent[0])).toMatchObject({ model: "sdxl", prompt: "a heart" });
  });

  it("白板的 ✨ AI 產圖：寫英文 prompt 用上面的 AI 服務與家教模型；產圖送到另外的服務", async () => {
    const sent = fakeFetch(reply);
    const s = S({ agentModel: "tutor", imageUrl: "http://127.0.0.1:7860/v1", imageKey: "", imageFormat: "openai", imageModel: "sdxl" });
    const fa = makeFigureAi({ hasKey: true, settings: s, connect: vi.fn(async () => ({ settings: s, llm: mainLlm() })), openSettings: () => undefined } as never, "x", () => ({ ...imageSettingOf(s), rev: 0 }))!;
    expect(fa.canGenerate).toBe(true);
    const prompt = await fa.expandPrompt("心臟", "生物");
    await fa.generate(prompt, PNG);
    // 送出對話前會先查一次上面的 AI 服務的模型清單（GET，不帶內容）：這裡只看送出內容的請求
    expect(sent.filter((x) => !x.url.endsWith("/models")).map((x) => [x.url, auth(x)])).toEqual([
      ["https://openrouter.ai/api/v1/chat/completions", "Bearer main-key"],
      ["http://127.0.0.1:7860/v1/images/edits", undefined],
    ]);
    expect(json(sent.find((x) => x.url.endsWith("/chat/completions"))!).model).toBe("tutor");
  });

  it("用上面的 AI 服務（網址空白）：產圖照舊送到主 API、OpenRouter 格式", async () => {
    const sent = fakeFetch(reply);
    const s = S({ imageModel: "seedream" });
    await agentImageGenerator(mainLlm(), () => ({ ...imageSettingOf(s), rev: 0 }))("a heart");
    expect(sent.map((x) => [x.url, auth(x)])).toEqual([["https://openrouter.ai/api/v1/chat/completions", "Bearer main-key"]]);
    expect(json(sent[0])).toMatchObject({ model: "seedream", modalities: ["image"] });
  });

  it("另外的服務不是本機、沒有同意：按鈕不能產圖；家教的產圖丟出說明；什麼都不送", async () => {
    const sent = fakeFetch(reply);
    const s = S({ imageUrl: "https://images.example.com/v1", imageModel: "sdxl" });
    const fa = makeFigureAi({ hasKey: true, settings: s, connect: vi.fn(async () => ({ settings: s, llm: mainLlm() })), openSettings: () => undefined } as never, "x", () => ({ ...imageSettingOf(s), rev: 0 }))!;
    expect(fa.canGenerate).toBe(false);
    await expect(fa.generate("p")).rejects.toThrow("打勾同意");
    await expect(agentImageGenerator(mainLlm(), () => ({ ...imageSettingOf(s), rev: 0 }))("a heart")).rejects.toThrow("打勾同意");
    expect(sent).toHaveLength(0);
  });

  it("產圖途中換了產圖服務的網址（設定記成改過一次）：這次不用、不重送", async () => {
    let setting = { ...imageSettingOf(S({ imageUrl: "http://127.0.0.1:7860/v1", imageFormat: "openai", imageModel: "sdxl" })), rev: 0 };
    let finish: (r: Response) => void = () => undefined;
    const sent = fakeFetch(() => new Response(JSON.stringify({ data: [{ b64_json: "TkVX" }] })));
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init: RequestInit) => {
        sent.push({ url, init });
        return new Promise<Response>((done) => (finish = done));
      }),
    );
    const run = agentImageGenerator(mainLlm(), () => setting)("a heart");
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    setting = { ...imageSettingOf(S({ imageUrl: "http://127.0.0.1:7861/v1", imageFormat: "openai", imageModel: "sdxl" })), rev: 1 };
    finish(new Response(JSON.stringify({ data: [{ b64_json: "TkVX" }] })));
    await expect(run).rejects.toThrow(IMAGE_MODEL_CHANGED_MESSAGE);
    expect(sent).toHaveLength(1);
  });
});

it("家教這一輪有沒有產圖工具：照產圖服務能不能用（有模型、另外的服務有同意）（結構檢查）", async () => {
  const { readFileSync } = await import("node:fs");
  expect(readFileSync("src/app/SessionView.tsx", "utf8")).toContain("        imageGen: imageReady(conn.settings),\n");
});

it("這一輪沒有產圖工具時（沒有產圖模型、產圖服務還沒同意、免費模式），AI 硬叫拿到的說明不只說免費模式（第一次檢查 P3）", async () => {
  const { executeTool } = await import("../agent/tools");
  const host = { getMarkdown: () => "", applyAgentEdit: () => undefined, saveFigure: () => undefined, getFigure: () => undefined, svgToPng: async () => null, generateImage: async () => ({ dataUrl: PNG, width: 1, height: 1 }) };
  const r = await executeTool("generate_image", { prompt: "a heart", caption: "心臟" }, host, { mode: "chat", boardEdits: 0, imageGen: false });
  expect(r.ok).toBe(false);
  expect(r.content).toContain("目前不能產圖");
  expect(r.content).toContain("產圖服務還沒同意");
  expect(r.content).not.toContain("目前沒有產圖模型（免費模式），不能產圖");
});

describe("複查", () => {
  const mainLlm = () => ({ apiKey: "main-key", baseUrl: "https://openrouter.ai/api/v1", signal: new AbortController().signal, guard: () => undefined });
  const headersOf = (s: Sent) => s.init.headers as Record<string, string>;

  it("P2：另外的產圖服務只帶 Content-Type 與 Authorization（不帶 X-Title：服務的 CORS 可能只允許這兩個）；主要的 AI 服務照舊", async () => {
    const sent = fakeFetch(() => new Response(JSON.stringify({ data: [{ b64_json: "TkVX" }], choices: [{ message: { images: [{ image_url: { url: PNG } }] } }] })));
    const custom = S({ imageUrl: "http://127.0.0.1:7860/v1", imageKey: "image-key", imageFormat: "openai", imageModel: "sdxl" });
    await agentImageGenerator(mainLlm(), () => ({ ...imageSettingOf(custom), rev: 0 }))("a heart");
    await agentImageGenerator(mainLlm(), () => ({ ...imageSettingOf(custom), rev: 0 }))("a heart", PNG);
    await agentImageGenerator(mainLlm(), () => ({ ...imageSettingOf({ ...custom, imageKey: "" }), rev: 0 }))("a heart");
    expect(Object.keys(headersOf(sent[0])).sort()).toEqual(["Authorization", "Content-Type"]);
    expect(Object.keys(headersOf(sent[1])).sort()).toEqual(["Authorization"]);
    expect(Object.keys(headersOf(sent[2])).sort()).toEqual(["Content-Type"]);
    await agentImageGenerator(mainLlm(), () => ({ ...imageSettingOf(S({ imageModel: "seedream" })), rev: 0 }))("a heart");
    expect(headersOf(sent[3])["X-Title"]).toBe("AI-Tutor-Maieutic");
  });

  it("P3：不能產圖時，FigureAi 說明原因（產圖服務還沒同意、沒有產圖模型）", () => {
    const fa = (s: Settings) => makeFigureAi({ hasKey: true, settings: s, connect: vi.fn(), openSettings: () => undefined } as never, "x")!;
    expect(fa(S({ imageUrl: "https://images.example.com/v1", imageModel: "sdxl" })).cannotGenerate).toContain("打勾同意");
    expect(fa(S({ imageModel: "" })).cannotGenerate).toContain("「🖼 圖片與動畫」填產圖模型");
    expect(fa(S({ imageModel: "seedream" })).cannotGenerate).toBeUndefined();
  });
});
