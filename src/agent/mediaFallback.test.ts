/**
 * 圖片、影片被拒時（SPEC §12.6，2026-12-09 使用者定案）：模型清單沒寫能不能看圖當成能、照送；
 * 送了被拒就拿掉、換成一句說明重送，記住這個網址＋模型，之後不再送。
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { chatCompletion, IMAGE_DROPPED_TEXT, IMAGE_REFUSED_TEXT, LlmError, MediaRejectedError, modelCapabilities, VIDEO_DROPPED_TEXT, type ChatMsg } from "./openrouter";
import { IMAGES_DROPPED_TRACE, IMAGES_REFUSED_TRACE, runAgentTurn, VIDEO_DROPPED_TRACE } from "./loop";
import type { WhiteboardHost } from "./tools";
import { transcribePage, NoVisionError, pageTranscriber } from "../pdf/transcribe";
import { relabelImage } from "../figure/relabel";
import { refinePromptFromImage } from "../figure/refine";
import { reviewContent } from "../session/contentReview";
import { buildSystemPrompt, type SessionPromptInput } from "./sessionPrompt";
import { mentorSystemPrompt } from "../mentor/prompt";

type Body = { model?: string; messages: ChatMsg[]; tools?: unknown };
const IMG = "data:image/jpeg;base64,QUJD";
const VID = "data:video/mp4;base64,VklE";
const has = (b: Body, kind: "image_url" | "video_url") => JSON.stringify(b.messages).includes(`"${kind}"`);

/** 假的服務：/models 照 listed 回（沒寫能力欄位）；對話照 answer 回 */
function serve(answer: (b: Body, n: number) => Response, listed: Record<string, unknown> = {}) {
  const bodies: Body[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).endsWith("/models")) return new Response(JSON.stringify({ data: [{ id: "m", ...listed }] }), { status: 200 });
      const b = JSON.parse(String(init?.body)) as Body;
      bodies.push(b);
      return answer(b, bodies.length);
    }),
  );
  return bodies;
}
const ok = (content = "好") => new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 });
const fail = (status: number, message = "bad request") => new Response(JSON.stringify({ error: { message } }), { status });
const llm = () => ({ apiKey: "k", baseUrl: `https://example.invalid/${Math.random()}` });
const withImage = (extra: Array<Record<string, unknown>> = []) => ({
  model: "m",
  messages: [{ role: "user", content: [{ type: "text", text: "（圖片：白板的圖）" }, { type: "image_url", image_url: { url: IMG } }, ...extra] }] as ChatMsg[],
});

describe("模型清單沒寫能不能看圖：當成能（不是不能）", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("清單沒寫 → 不知道；明確寫了照寫的；直接看影片也一樣", async () => {
    serve(() => ok());
    const unknown = await modelCapabilities(llm(), "m");
    expect(unknown?.images).toBeUndefined();
    expect(unknown?.video).toBeUndefined();
    serve(() => ok(), { architecture: { input_modalities: ["text"] } });
    const text = await modelCapabilities(llm(), "m");
    expect([text?.images, text?.video]).toEqual([false, false]);
  });
});

describe("chatCompletion：圖、影片被拒時拿掉重送，記住這個網址＋模型", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("圖被拒（400）：換成說明重送；之後的請求先拿掉、只送一次；查模型能力也是不能看圖", async () => {
    const bodies = serve((b) => (has(b, "image_url") ? fail(400, "image input is not supported") : ok()));
    const cfg = llm();
    const r = await chatCompletion(cfg, withImage());
    expect(r.message.content).toBe("好");
    expect(r.mediaDropped).toEqual(["image"]);
    expect(bodies).toHaveLength(2);
    expect(has(bodies[1], "image_url")).toBe(false);
    expect(JSON.stringify(bodies[1].messages)).toContain(JSON.stringify(IMAGE_DROPPED_TEXT).slice(1, -1));
    // 原本的內容沒有被改掉（請求用的是複本）
    expect(JSON.stringify(withImage().messages)).toContain("image_url");
    const again = await chatCompletion(cfg, withImage());
    expect(again.mediaDropped).toEqual(["image"]);
    // 記住的（確定不能看）：說明照樣寫這個模型不能看圖
    expect(again.mediaRefused).toBeUndefined();
    expect(JSON.stringify(bodies[2].messages)).toContain(JSON.stringify(IMAGE_DROPPED_TEXT).slice(1, -1));
    expect(bodies).toHaveLength(3);
    expect(has(bodies[2], "image_url")).toBe(false);
    expect((await modelCapabilities(cfg, "m"))?.images).toBe(false);
    // 別的模型不受影響
    await chatCompletion(cfg, { ...withImage(), model: "other" }).catch(() => undefined);
    expect(has(bodies[3], "image_url")).toBe(true);
  });

  it("有影片時先拿掉影片：服務只是不收影片時，圖照樣送；只記不能看影片", async () => {
    const bodies = serve((b) => (has(b, "video_url") ? fail(400, "video is not supported") : ok()));
    const cfg = llm();
    const r = await chatCompletion(cfg, withImage([{ type: "video_url", video_url: { url: VID } }]));
    expect(r.mediaDropped).toEqual(["video"]);
    expect(bodies).toHaveLength(2);
    expect(has(bodies[1], "image_url")).toBe(true);
    expect(JSON.stringify(bodies[1].messages)).toContain(JSON.stringify(VIDEO_DROPPED_TEXT).slice(1, -1));
    const caps = await modelCapabilities(cfg, "m");
    expect([caps?.images, caps?.video]).toEqual([undefined, false]);
  });

  it("影片和圖都不收（錯誤沒說原因）：先拿掉影片，還是被拒再拿掉圖；不記（外部複查 P2）", async () => {
    const bodies = serve((b) => (has(b, "video_url") || has(b, "image_url") ? fail(400) : ok()));
    const cfg = llm();
    const r = await chatCompletion(cfg, withImage([{ type: "video_url", video_url: { url: VID } }]));
    expect(r.mediaDropped?.sort()).toEqual(["image", "video"]);
    expect(r.mediaRefused?.sort()).toEqual(["image", "video"]);
    expect(bodies.map((b) => [has(b, "video_url"), has(b, "image_url")])).toEqual([
      [true, true],
      [false, true],
      [false, false],
    ]);
    const caps = await modelCapabilities(cfg, "m");
    expect([caps?.images, caps?.video]).toEqual([undefined, undefined]);
  });

  it("錯誤只說圖：先拿掉圖，影片照送（不是一律先拿掉影片）", async () => {
    const bodies = serve((b) => (has(b, "image_url") ? fail(400, "image input is not supported") : ok()));
    const r = await chatCompletion(llm(), withImage([{ type: "video_url", video_url: { url: VID } }]));
    expect(r.mediaDropped).toEqual(["image"]);
    expect(bodies).toHaveLength(2);
    expect(has(bodies[1], "video_url")).toBe(true);
  });

  it("5xx：錯誤訊息提到 image、vision、mmproj 這類字才算被拒；其他 5xx 照一般錯誤", async () => {
    let bodies = serve((b) => (has(b, "image_url") ? fail(500, "this model has no mmproj, image input unsupported") : ok()));
    const r = await chatCompletion(llm(), withImage());
    expect(r.mediaDropped).toEqual(["image"]);
    // 5xx 會先照一般的重試（3 次），之後才拿掉圖
    expect(bodies.filter((b) => has(b, "image_url"))).toHaveLength(3);
    vi.unstubAllGlobals();
    bodies = serve((b) => (has(b, "image_url") ? fail(500, "internal error") : ok()));
    await expect(chatCompletion(llm(), withImage())).rejects.toThrow("500");
    expect(bodies.every((b) => has(b, "image_url"))).toBe(true);
  }, 20000);

  it("401、402、403、429 不算被拒；沒有圖的請求被拒照舊出錯", async () => {
    for (const status of [401, 403]) {
      const bodies = serve(() => fail(status));
      await expect(chatCompletion(llm(), withImage())).rejects.toThrow();
      expect(bodies).toHaveLength(1);
      vi.unstubAllGlobals();
    }
    const bodies = serve(() => fail(400));
    await expect(chatCompletion(llm(), { model: "m", messages: [{ role: "user", content: "文字" }] })).rejects.toThrow();
    expect(bodies).toHaveLength(1);
  });

  it("拿掉圖重送也被拒：照服務的錯誤，不記（下一次照樣先送圖）", async () => {
    const bodies = serve(() => fail(400, "always bad"));
    const cfg = llm();
    const err = await chatCompletion(cfg, withImage()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LlmError);
    expect((err as LlmError).status).toBe(400);
    expect(bodies).toHaveLength(2);
    await chatCompletion(cfg, withImage()).catch(() => undefined);
    expect(has(bodies[2], "image_url")).toBe(true);
  });

  it("required：錯誤訊息沒提到圖、影片（上下文太長、模型名稱錯）照服務的錯誤，不記（子 agent 複查 P2）", async () => {
    const bodies = serve(() => fail(400, "context length exceeded"));
    const cfg = llm();
    const err = await chatCompletion(cfg, withImage(), { media: "required" }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LlmError);
    expect(err).not.toBeInstanceOf(MediaRejectedError);
    expect((err as Error).message).toContain("context length exceeded");
    expect((await modelCapabilities(cfg, "m"))?.images).toBeUndefined();
    expect(bodies).toHaveLength(1);
  });

  it("隱私設定擋下（404 data policy）：不是圖的問題，不拿掉重送、不記，照原本的說明（子 agent 複查 P2）", async () => {
    const bodies = serve(() => fail(404, "No endpoints found matching your data policy"));
    const cfg = llm();
    await expect(chatCompletion(cfg, withImage())).rejects.toThrow("隱私");
    expect(bodies).toHaveLength(1);
    await expect(chatCompletion(cfg, withImage(), { media: "required" })).rejects.not.toBeInstanceOf(MediaRejectedError);
    expect((await modelCapabilities(cfg, "m"))?.images).toBeUndefined();
  });

  it("清單明確寫了能看圖：被拒（例如這張太大）只拿掉這一次、不記（子 agent 複查 P3）", async () => {
    let n = 0;
    const bodies = serve(
      (b) => {
        n++;
        return has(b, "image_url") && n === 1 ? fail(400, "image exceeds 5 MB maximum") : ok();
      },
      { architecture: { input_modalities: ["text", "image"] } },
    );
    const cfg = llm();
    const r = await chatCompletion(cfg, withImage());
    expect(r.mediaDropped).toEqual(["image"]);
    await chatCompletion(cfg, withImage());
    expect(has(bodies[2], "image_url")).toBe(true);
    expect((await modelCapabilities(cfg, "m"))?.images).toBe(true);
  });

  it("記住不能看圖時，也當成不能直接看影片（子 agent 複查 P3）", async () => {
    serve((b) => (has(b, "image_url") ? fail(400, "image input is not supported") : ok()));
    const cfg = llm();
    await chatCompletion(cfg, withImage());
    const caps = await modelCapabilities(cfg, "m");
    expect([caps?.images, caps?.video]).toEqual([false, false]);
  });

  it("同時送出的兩個請求都被拒：各自拿掉重送，記住的合併（不互相蓋掉）", async () => {
    const bodies = serve((b) => (has(b, "image_url") || has(b, "video_url") ? fail(400, "multimodal input is not supported") : ok()));
    const cfg = llm();
    const [a, b] = await Promise.all([chatCompletion(cfg, withImage()), chatCompletion(cfg, { model: "m", messages: [{ role: "user", content: [{ type: "video_url", video_url: { url: VID } }] }] as ChatMsg[] })]);
    expect(a.mediaDropped).toEqual(["image"]);
    expect(b.mediaDropped).toEqual(["video"]);
    const caps = await modelCapabilities(cfg, "m");
    expect([caps?.images, caps?.video]).toEqual([false, false]);
    expect(bodies.length).toBe(4);
    // 只有影片的請求：記住的影片（不是從「不能看圖」推來的）也在送出前就拿掉
    await chatCompletion(cfg, { model: "m", messages: [{ role: "user", content: [{ type: "video_url", video_url: { url: VID } }] }] as ChatMsg[] });
    expect(bodies).toHaveLength(5);
    expect(has(bodies[4], "video_url")).toBe(false);
  });

  it("清單寫了能看圖、required 被拒（錯誤提到 image）：照服務的錯誤（多半是太大），不是不能看圖、不記（子 agent 第二輪複查 P3）", async () => {
    serve(() => fail(400, "image exceeds 5 MB maximum"), { architecture: { input_modalities: ["text", "image"] } });
    const cfg = llm();
    const err = await chatCompletion(cfg, withImage(), { media: "required" }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LlmError);
    expect(err).not.toBeInstanceOf(MediaRejectedError);
    expect((await modelCapabilities(cfg, "m"))?.images).toBe(true);
  });

  it("沒有圖就沒意義的請求（required）：不重送，丟出 MediaRejectedError，記住；之後不送出就丟出", async () => {
    const bodies = serve(() => fail(400, "image input is not supported"));
    const cfg = llm();
    await expect(chatCompletion(cfg, withImage(), { media: "required" })).rejects.toBeInstanceOf(MediaRejectedError);
    expect(bodies).toHaveLength(1);
    expect((await modelCapabilities(cfg, "m"))?.images).toBe(false);
    await expect(chatCompletion(cfg, withImage(), { media: "required" })).rejects.toBeInstanceOf(MediaRejectedError);
    expect(bodies).toHaveLength(1);
  });
});

describe("錯誤訊息明確說不支援才記成不能看；太大、沒說原因的只拿掉這一次（外部複查 P2）", () => {
  afterEach(() => vi.unstubAllGlobals());

  for (const message of ["image exceeds 5 MB maximum", "the request exceeds the available context size, try increasing it", "At most 1 image(s) may be provided in one request.", "Unsupported image format: image/webp", "failed to load image", "this content is not supported", "Image must be at most 0.5 MB", "Unsupported image MIME type: image/heic", "bad request"])
    it(`清單沒寫能不能看、被拒「${message}」：拿掉重送、說明寫服務沒有收；不記，下一張照送，影片也照舊`, async () => {
      let n = 0;
      const bodies = serve((b) => {
        n++;
        return has(b, "image_url") && n === 1 ? fail(400, message) : ok();
      });
      const cfg = llm();
      const r = await chatCompletion(cfg, withImage());
      expect(r.mediaDropped).toEqual(["image"]);
      expect(r.mediaRefused).toEqual(["image"]);
      expect(JSON.stringify(bodies[1].messages)).toContain(JSON.stringify(IMAGE_REFUSED_TEXT).slice(1, -1));
      expect(JSON.stringify(bodies[1].messages)).not.toContain("這個模型不能看圖");
      const caps = await modelCapabilities(cfg, "m");
      expect([caps?.images, caps?.video]).toEqual([undefined, undefined]);
      await chatCompletion(cfg, withImage());
      expect(has(bodies[2], "image_url")).toBe(true);
    });

  for (const message of ["image input is not supported - hint: if this is unexpected, you may need to provide the mmproj", "Model m is not a multimodal model", "Invalid content type. image_url is only supported by certain models.", "This model does not support images", "vision is not enabled for this model", "The provided messages contain images, but qwen3-4b-instruct-2507 does not support image inputs.", "The model is not multimodal.", "At most 0 image(s) may be provided in one prompt."])
    it(`被拒「${message}」：確定不能看，記住`, async () => {
      serve((b) => (has(b, "image_url") ? fail(400, message) : ok()));
      const cfg = llm();
      const r = await chatCompletion(cfg, withImage());
      expect(r.mediaRefused).toBeUndefined();
      expect((await modelCapabilities(cfg, "m"))?.images).toBe(false);
    });

  it("Unsloth Studio 那台電腦沒裝 FFmpeg（2026-12-09 實測的錯誤）：確定不能直接看影片，記住（不然每一輪都要先錄一段才被拒）；圖照送", async () => {
    const message = "This model takes video, but ffmpeg and ffprobe were not found in llama-server's search path. Install FFmpeg so both are on PATH, or correct --video-ffmpeg-dir / LLAMA_ARG_VIDEO_FFMPEG_DIR if configured. Then restart Unsloth and reload the model.";
    const bodies = serve((b) => (has(b, "video_url") ? fail(400, message) : ok()));
    const cfg = llm();
    const r = await chatCompletion(cfg, withImage([{ type: "video_url", video_url: { url: VID } }]));
    expect(r.mediaDropped).toEqual(["video"]);
    expect(r.mediaRefused).toBeUndefined();
    expect(has(bodies[1], "image_url")).toBe(true);
    const caps = await modelCapabilities(cfg, "m");
    expect([caps?.images, caps?.video]).toEqual([undefined, false]);
  });

  for (const message of [
    "Invalid 'content': 'content' objects must have a 'type' field that is either 'text' or 'image_url'.",
    "Unknown part type: video_url",
    "Invalid value: 'video_url'. Supported values are: 'text', 'image_url', 'input_audio', 'refusal', 'audio', and 'file'.",
    "At most 0 video(s) may be provided in one prompt.",
    "Could not find ffmpeg executable in PATH",
    "ffmpeg is not available on this server",
  ])
    it(`不收影片「${message}」（LM Studio 的看圖模型，2026-12-09 實測）：先拿掉影片（不是圖），記住不能直接看影片；圖照送`, async () => {
      const bodies = serve((b) => (has(b, "video_url") ? fail(400, message) : ok()));
      const cfg = llm();
      const r = await chatCompletion(cfg, withImage([{ type: "video_url", video_url: { url: VID } }]));
      expect(r.mediaDropped).toEqual(["video"]);
      expect(r.mediaRefused).toBeUndefined();
      expect(bodies).toHaveLength(2);
      expect(has(bodies[1], "image_url")).toBe(true);
      expect(JSON.stringify(bodies[1].messages)).toContain(JSON.stringify(VIDEO_DROPPED_TEXT).slice(1, -1));
      const caps = await modelCapabilities(cfg, "m");
      expect([caps?.images, caps?.video]).toEqual([undefined, false]);
    });

  it("圖太大、請求裡也有影片：先拿掉圖（錯誤只提到圖），影片照送（子 agent 第三輪複查 P3）", async () => {
    const bodies = serve((b) => (has(b, "image_url") ? fail(400, "image exceeds 5 MB maximum") : ok()));
    const r = await chatCompletion(llm(), withImage([{ type: "video_url", video_url: { url: VID } }]));
    expect(r.mediaDropped).toEqual(["image"]);
    expect(r.mediaRefused).toEqual(["image"]);
    expect(bodies).toHaveLength(2);
    expect(has(bodies[1], "video_url")).toBe(true);
  });

  it("先拿掉的那一種沒有讓請求通過：不算確定不能看（被拒的其實是另一種；子 agent 第三輪複查 P3）", async () => {
    serve((b) => (has(b, "image_url") ? fail(400, "content part type not accepted") : ok()));
    const r = await chatCompletion(llm(), withImage([{ type: "video_url", video_url: { url: VID } }]));
    expect(r.mediaDropped?.sort()).toEqual(["image", "video"]);
    // 影片是先被拿掉的（兩種都像不收），但拿掉影片之後照樣被拒：影片不算確定不能看，說法是服務沒有收
    expect(r.mediaRefused).toEqual(["video"]);
  });

  it("兩種各有原因被拒（影片沒裝 FFmpeg、圖太大）：錯誤變了表示先拿掉的影片拿對了，照樣記住不能看影片；圖只拿掉這一次（子 agent 第四輪複查 P3）", async () => {
    const bodies = serve((b) => (has(b, "video_url") ? fail(400, "This model takes video, but ffmpeg and ffprobe were not found.") : has(b, "image_url") ? fail(400, "image exceeds 5 MB maximum") : ok()));
    const cfg = llm();
    const r = await chatCompletion(cfg, withImage([{ type: "video_url", video_url: { url: VID } }]));
    expect(bodies).toHaveLength(3);
    expect(r.mediaRefused).toEqual(["image"]);
    const caps = await modelCapabilities(cfg, "m");
    expect([caps?.images, caps?.video]).toEqual([undefined, false]);
  });

  it("5xx 說內容類型不收（舊版 llama.cpp：unsupported content[].type）：也算被拒，拿掉影片重送、記住（子 agent 第三輪複查 P3）", async () => {
    const bodies = serve((b) => (has(b, "video_url") ? fail(500, "unsupported content[].type") : ok()));
    const cfg = llm();
    const r = await chatCompletion(cfg, withImage([{ type: "video_url", video_url: { url: VID } }]));
    expect(r.mediaDropped).toEqual(["video"]);
    expect(has(bodies[bodies.length - 1], "image_url")).toBe(true);
    expect((await modelCapabilities(cfg, "m"))?.video).toBe(false);
  }, 20000);

  it("5xx 說的是 Content-Type 標頭：不是內容的類型，照一般的 5xx（不拿掉圖重送）", async () => {
    const bodies = serve(() => fail(500, "Content-Type header is invalid"));
    await expect(chatCompletion(llm(), withImage())).rejects.toThrow("500");
    expect(bodies.every((b) => has(b, "image_url"))).toBe(true);
  }, 20000);

  for (const message of ["Content-Type must be application/json", "Invalid parameter: supported values are 'auto' and 'none'."])
    it(`required 被拒「${message}」（和媒體無關的類型錯誤）：照服務的錯誤，不記成不能看圖（子 agent 第三輪複查 P3）`, async () => {
      serve(() => fail(415, message));
      const cfg = llm();
      const err = await chatCompletion(cfg, withImage(), { media: "required" }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(LlmError);
      expect(err).not.toBeInstanceOf(MediaRejectedError);
      expect((await modelCapabilities(cfg, "m"))?.images).toBeUndefined();
    });

  it("同一個請求先被拒選用參數、再被拒圖：都拿掉，成功後記住不能看圖", async () => {
    const bodies = serve((b) => {
      const body = b as Body & { parallel_tool_calls?: boolean };
      if (body.parallel_tool_calls !== undefined) return fail(400, "parallel_tool_calls is not supported");
      return has(b, "image_url") ? fail(400, "image input is not supported") : ok();
    });
    const cfg = llm();
    const r = await chatCompletion(cfg, { ...withImage(), parallel_tool_calls: false });
    expect(r.mediaDropped).toEqual(["image"]);
    expect(bodies).toHaveLength(3);
    expect((await modelCapabilities(cfg, "m"))?.images).toBe(false);
  });

  it("影片的編碼不收（Unsupported video codec: VP8）：只拿掉這一次、不記，下一支相容的影片照送（第二次外部複查 P2）", async () => {
    const bodies = serve((b) => (JSON.stringify(b.messages).includes("data:video/webm") ? fail(400, "Unsupported video codec: VP8") : ok()));
    const cfg = llm();
    const webm = (url: string) => ({ model: "m", messages: [{ role: "user", content: [{ type: "text", text: "看" }, { type: "video_url", video_url: { url } }] }] as ChatMsg[] });
    const r = await chatCompletion(cfg, webm("data:video/webm;base64,QQ=="));
    expect(r.mediaRefused).toEqual(["video"]);
    expect((await modelCapabilities(cfg, "m"))?.video).toBeUndefined();
    const mp4 = await chatCompletion(cfg, webm(VID));
    expect(mp4.mediaDropped).toBeUndefined();
    expect(has(bodies[bodies.length - 1], "video_url")).toBe(true);
  });

  it("ffmpeg 處理這一段失敗（不是沒裝）：只拿掉這一次、不記（子 agent 第三輪複查 P3）", async () => {
    serve((b) => (has(b, "video_url") ? fail(400, "video processing with ffmpeg failed: Invalid data found when processing input") : ok()));
    const cfg = llm();
    const r = await chatCompletion(cfg, { model: "m", messages: [{ role: "user", content: [{ type: "video_url", video_url: { url: VID } }] }] as ChatMsg[] });
    expect(r.mediaRefused).toEqual(["video"]);
    expect((await modelCapabilities(cfg, "m"))?.video).toBeUndefined();
  });

  it("錯誤訊息裡的模型名稱不算（名稱有 context 這類字時，照樣判成不支援；子 agent 第三輪複查 P3）", async () => {
    const model = "qwen-vl-128k-context";
    serve((b) => (has(b, "image_url") ? fail(400, `The provided messages contain images, but ${model} does not support image inputs.`) : ok()));
    const cfg = llm();
    const r = await chatCompletion(cfg, { ...withImage(), model });
    expect(r.mediaRefused).toBeUndefined();
    expect((await modelCapabilities(cfg, model))?.images).toBe(false);
  });

  it("只拿掉完整的模型名稱：名稱剛好是某個字的一部分（age 和 image）時不拿掉", async () => {
    serve((b) => (has(b, "image_url") ? fail(400, "image input is not supported") : ok()));
    const cfg = llm();
    await chatCompletion(cfg, { ...withImage(), model: "age" });
    expect((await modelCapabilities(cfg, "age"))?.images).toBe(false);
  });

  it("列出的內容類型裡有 image_url：不是不收圖，只有圖的請求被拒時只拿掉這一次、不記", async () => {
    serve((b) => (has(b, "image_url") ? fail(400, "Invalid 'content': 'content' objects must have a 'type' field that is either 'text' or 'image_url'.") : ok()));
    const cfg = llm();
    const r = await chatCompletion(cfg, withImage());
    expect(r.mediaRefused).toEqual(["image"]);
    expect((await modelCapabilities(cfg, "m"))?.images).toBeUndefined();
  });

  it("清單寫了能看圖、被拒「not supported」：拿掉重送，說明寫服務沒有收（照清單，不說模型不能看），不記", async () => {
    let n = 0;
    const bodies = serve(
      (b) => {
        n++;
        return has(b, "image_url") && n === 1 ? fail(400, "image input is not supported") : ok();
      },
      { architecture: { input_modalities: ["text", "image"] } },
    );
    const cfg = llm();
    const r = await chatCompletion(cfg, withImage());
    expect(r.mediaRefused).toEqual(["image"]);
    expect(JSON.stringify(bodies[1].messages)).toContain(JSON.stringify(IMAGE_REFUSED_TEXT).slice(1, -1));
    expect((await modelCapabilities(cfg, "m"))?.images).toBe(true);
  });

  it("清單寫了能看圖、required 被拒「not supported」：照服務的錯誤，不當成看不到圖", async () => {
    serve(() => fail(400, "image input is not supported"), { architecture: { input_modalities: ["text", "image"] } });
    const cfg = llm();
    const err = await chatCompletion(cfg, withImage(), { media: "required" }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LlmError);
    expect(err).not.toBeInstanceOf(MediaRejectedError);
    expect((await modelCapabilities(cfg, "m"))?.images).toBe(true);
  });

  it("拿掉重送回了空的結果（choices: []）：整個請求報錯，不記成不能看圖", async () => {
    const bodies = serve((b) => (has(b, "image_url") ? fail(400, "image input is not supported") : new Response(JSON.stringify({ choices: [] }), { status: 200 })));
    const cfg = llm();
    await expect(chatCompletion(cfg, withImage())).rejects.toThrow("沒有任何結果");
    expect((await modelCapabilities(cfg, "m"))?.images).toBeUndefined();
    await chatCompletion(cfg, withImage()).catch(() => undefined);
    expect(has(bodies[2], "image_url")).toBe(true);
  });

  it("required（PDF 轉寫等）被拒「這張太大」：照服務的錯誤（不是看不到圖），不記；下一頁照送", async () => {
    const bodies = serve(() => fail(400, "image exceeds 5 MB maximum"));
    const cfg = llm();
    const err = await transcribePage(cfg, "m", IMG, { name: "a.pdf", page: 1 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LlmError);
    expect(err).not.toBeInstanceOf(NoVisionError);
    expect((err as Error).message).toContain("exceeds 5 MB");
    expect((await modelCapabilities(cfg, "m"))?.images).toBeUndefined();
    await pageTranscriber(cfg, "m")(IMG, { name: "a.pdf", page: 2 }).catch(() => undefined);
    expect(bodies).toHaveLength(2);
    expect(has(bodies[1], "image_url")).toBe(true);
  });
});

describe("沒有圖就沒意義的請求：PDF 轉寫、重新標註、AI 微調看圖寫 prompt", () => {
  afterEach(() => vi.unstubAllGlobals());
  const reject = () => serve(() => fail(400, "image input is not supported"));

  it("PDF 轉寫：被拒時丟出 NoVisionError（改用文字層），下一頁直接不送", async () => {
    const bodies = reject();
    const cfg = llm();
    await expect(transcribePage(cfg, "m", IMG, { name: "a.pdf", page: 1 })).rejects.toBeInstanceOf(NoVisionError);
    await expect(pageTranscriber(cfg, "m")(IMG, { name: "a.pdf", page: 2 })).rejects.toBeInstanceOf(NoVisionError);
    expect(bodies).toHaveLength(1);
  });

  it("重新標註：被拒時說明看不到圖，不重送", async () => {
    const bodies = reject();
    await expect(relabelImage(llm(), "m", IMG, [{ text: "粒線體", at: [0.5, 0.5] }])).rejects.toThrow("看不到圖");
    expect(bodies).toHaveLength(1);
  });

  it("AI 微調看圖寫 prompt：被拒時丟出錯誤（呼叫端改成直接交給產圖模型），不送拿掉圖的版本", async () => {
    const bodies = reject();
    await expect(refinePromptFromImage(llm(), "m", IMG, "細胞", "背景改白色", "生物", true)).rejects.toBeInstanceOf(MediaRejectedError);
    expect(bodies).toHaveLength(1);
  });
});

describe("嚴格模式的審查員：圖被拿掉時照實寫只審了描述", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("imagesChecked 是 false", async () => {
    serve((b) => (has(b, "image_url") ? fail(400) : ok(JSON.stringify({ pass: true, issues: [] }))));
    const v = await reviewContent(llm(), "m", {
      mode: "chat",
      kind: "notes",
      language: "zh-TW",
      lectureTitle: "一講",
      objectives: ["目標"],
      board: ["![圖](figures/a.svg)"],
      changed: [1],
      canSeeImages: true,
      figures: [{ path: "figures/a.svg", kind: "繪圖", caption: "圖", description: "細胞", png: IMG }],
    } as unknown as Parameters<typeof reviewContent>[2]);
    expect(v.imagesChecked).toBe(false);
  });
});

describe("家教一輪裡：第一個請求、中途的工具圖都照這個規則", () => {
  afterEach(() => vi.unstubAllGlobals());
  const nativeCall = (name: string, args: Record<string, unknown>) =>
    new Response(JSON.stringify({ choices: [{ message: { content: null, tool_calls: [{ id: `c${Math.random()}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] } }] }), { status: 200 });
  const host = (viewVideo?: (req: { modelVideo: boolean }) => Promise<unknown>) =>
    ({
      getMarkdown: () => "![IMG_1234](figures/img-a.svg)",
      getFigure: () => undefined,
      svgToPng: async () => "data:image/png;base64,PNG",
      boardVideoPath: () => "s/media/a.mp4",
      viewVideo,
    }) as unknown as WhiteboardHost;
  const turn = (extra: Partial<Parameters<typeof runAgentTurn>[0]>) =>
    runAgentTurn({
      llm: llm(),
      model: "m",
      protocol: "native",
      maxSteps: 5,
      context: { system: "系統", text: "講義", ack: "好", images: [] },
      history: [],
      mode: "chat",
      userText: "這張圖是什麼？",
      timeline: "",
      host: host(),
      ...extra,
    });

  it("清單沒寫能不能看圖：白板的圖照附（原本當成不能、不附）", async () => {
    const bodies = serve(() => nativeCall("reply", { message: "好" }));
    await turn({ boardImages: [{ path: "figures/img-a.svg", caption: "IMG_1234", dataUrl: IMG }] });
    expect(has(bodies[0], "image_url")).toBe(true);
  });

  it("中途工具的圖被拒（畫了圖、看了圖的下一步）：拿掉重送；這一輪之後的工具圖不再附；步驟紀錄寫明", async () => {
    // 第 1 個請求沒有圖 → 看圖；第 2 個請求附了 view_figure 的圖 → 被拒；第 3 個（拿掉圖）→ 再看一次圖；第 4 個不再附圖 → 回覆
    const bodies = serve((b, n) => {
      if (has(b, "image_url")) return fail(400, "image input is not supported");
      return n <= 3 ? nativeCall("view_figure", { path: "figures/img-a.svg" }) : nativeCall("reply", { message: "好" });
    });
    const titles: string[] = [];
    const res = await turn({ host: { ...host(), getFigure: () => '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"/>' } as unknown as WhiteboardHost, onTrace: (t) => titles.push(t.title) });
    expect(res.reply).toBe("好");
    expect(bodies.map((b) => has(b, "image_url"))).toEqual([false, true, false, false]);
    expect(JSON.stringify(bodies[2].messages)).toContain(JSON.stringify(IMAGE_DROPPED_TEXT).slice(1, -1));
    expect(titles.filter((t) => t === IMAGES_DROPPED_TRACE)).toHaveLength(1);
    // 工具結果說明圖沒有附上（模型才不會照「附上的圖」去猜；子 agent 複查 P3）
    expect(JSON.stringify(bodies[3].messages)).toContain("這個模型不能看圖：上面說的 1 張圖沒有附上");
    // 第二次看圖的結果不再附圖（不是附了再拿掉）：最後一個請求只有第一張被拿掉的說明
    expect(JSON.stringify(bodies[3].messages).split(JSON.stringify(IMAGE_DROPPED_TEXT).slice(1, -1)).length - 1).toBe(1);
  });

  it("第一個請求附了圖被拒（自動協定）：拿掉圖重送成功，不改用 JSON 協定；步驟紀錄寫明", async () => {
    const bodies = serve((b) => (has(b, "image_url") ? fail(400, "image input is not supported") : nativeCall("reply", { message: "好" })));
    const titles: string[] = [];
    const res = await turn({ protocol: "auto", userImages: [{ label: "附件", dataUrl: IMG }], onTrace: (t) => titles.push(t.title) });
    expect(res.reply).toBe("好");
    expect(bodies).toHaveLength(2);
    expect(bodies.every((b) => b.tools !== undefined)).toBe(true);
    expect(titles).toContain(IMAGES_DROPPED_TRACE);
    expect(res.trace.map((t) => t.title)).toContain(IMAGES_DROPPED_TRACE);
  });

  it("view_video 直接看影片：清單沒寫能不能看影片時照送；被拒之後這一輪改用截圖", async () => {
    const asked: boolean[] = [];
    const viewVideo = async (req: { modelVideo: boolean }) => {
      asked.push(req.modelVideo);
      return req.modelVideo ? { duration: 30, start: 0, end: 30, frames: [], video: VID, notes: [] } : { duration: 30, start: 0, end: 30, frames: [{ time: 1, dataUrl: IMG }], notes: [] };
    };
    const bodies = serve((b, n) => {
      if (has(b, "video_url")) return fail(400, "video input is not supported");
      return n === 1 ? nativeCall("view_video", { source: "media/a.mp4", start: 0, end: 30 }) : n <= 3 ? nativeCall("view_video", { source: "media/a.mp4", start: 0, end: 30 }) : nativeCall("reply", { message: "好" });
    });
    const titles: string[] = [];
    await turn({ host: host(viewVideo), onTrace: (t) => titles.push(t.title) });
    expect(asked[0]).toBe(true);
    expect(asked[asked.length - 1]).toBe(false);
    expect(titles).toContain(VIDEO_DROPPED_TRACE);
    expect(bodies.some((b) => has(b, "video_url"))).toBe(true);
  });
});

describe("服務沒有收這張（多半太大）：這一輪只被拒一次、說法不同（子 agent 第二輪複查 P3；清單沒寫能力的也一樣：外部複查 P2）", () => {
  afterEach(() => vi.unstubAllGlobals());
  for (const listed of [{ supported_parameters: ["tools"], architecture: { input_modalities: ["text", "image", "video"] } }, {}])
  for (const protocol of ["native", "json"] as const)
    it(`對話附件的大圖（${protocol}，清單${listed.architecture ? "寫了能看" : "沒寫"}）：第一個請求被拒、拿掉；之後每一步先拿掉（不再每一步送一次被拒）；說明寫服務沒有收；影片照舊直接看；下一輪照送`, async () => {
      const call = (name: string, args: Record<string, unknown>) =>
        protocol === "native"
          ? new Response(JSON.stringify({ choices: [{ message: { content: null, tool_calls: [{ id: `c${Math.random()}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] } }] }), { status: 200 })
          : new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ thinking: "", action: name, action_input: args, next_step: "無" }) } }] }), { status: 200 });
      let ok = 0;
      const bodies = serve(
        (b) => {
          if (has(b, "image_url")) return fail(400, "image exceeds 5 MB maximum");
          ok++;
          return ok === 1 ? call("view_video", { source: "media/a.mp4", start: 0, end: 30 }) : ok === 2 ? call("view_figure", { path: "figures/img-a.svg" }) : ok === 3 ? call("calculate", { expression: "1+1" }) : call("reply", { message: "好" });
        },
        listed,
      );
      const cfg = llm();
      const titles: string[] = [];
      const asked: boolean[] = [];
      const run = () =>
        runAgentTurn({
          llm: cfg,
          model: "m",
          protocol,
          maxSteps: 6,
          context: { system: "系統", text: "講義", ack: "好", images: [] },
          history: [],
          mode: "chat",
          userText: "這張圖是什麼？",
          timeline: "",
          userImages: [{ label: "附件", dataUrl: IMG }],
          host: {
            getMarkdown: () => "",
            getFigure: () => '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"/>',
            svgToPng: async () => "data:image/png;base64,PNG",
            boardVideoPath: () => "s/media/a.mp4",
            viewVideo: async (req: { modelVideo: boolean }) => {
              asked.push(req.modelVideo);
              return { duration: 30, start: 0, end: 30, frames: [], notes: [] };
            },
          } as unknown as WhiteboardHost,
          onTrace: (t) => titles.push(t.title),
        });
      await run();
      expect(bodies.filter((b) => has(b, "image_url"))).toHaveLength(1);
      expect(titles).toContain(IMAGES_REFUSED_TRACE);
      expect(titles).not.toContain(IMAGES_DROPPED_TRACE);
      expect(JSON.stringify(bodies[1].messages)).toContain(JSON.stringify(IMAGE_REFUSED_TEXT).slice(1, -1));
      expect(JSON.stringify(bodies[1].messages)).not.toContain("這個模型不能看圖");
      // 模型其實能看：直接看影片照舊；之後看圖的結果寫「服務沒有收圖」
      expect(asked).toEqual([true]);
      expect(JSON.stringify(bodies[bodies.length - 1].messages)).toContain("服務沒有收圖：上面說的 1 張圖沒有附上");
      // 下一輪：沒有記成不能看圖，照樣先送圖
      ok = 0;
      const before = bodies.length;
      await run();
      expect(has(bodies[before], "image_url")).toBe(true);
    });
});

describe("不能看圖時也不直接看影片（子 agent 複查 P3）", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("這一輪圖被拿掉之後，view_video 改用截圖（不先錄一段才被拒）", async () => {
    const asked: boolean[] = [];
    const viewVideo = async (req: { modelVideo: boolean }) => {
      asked.push(req.modelVideo);
      return { duration: 30, start: 0, end: 30, frames: [], notes: [] };
    };
    const call = (name: string, args: Record<string, unknown>) =>
      new Response(JSON.stringify({ choices: [{ message: { content: null, tool_calls: [{ id: `c${Math.random()}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] } }] }), { status: 200 });
    let n = 0;
    serve((b) => {
      if (has(b, "image_url")) return fail(400, "image input is not supported");
      n++;
      return n === 1 ? call("view_video", { source: "media/a.mp4", start: 0, end: 30 }) : call("reply", { message: "好" });
    });
    await runAgentTurn({
      llm: llm(),
      model: "m",
      protocol: "native",
      maxSteps: 4,
      context: { system: "系統", text: "講義", ack: "好", images: [] },
      history: [],
      mode: "chat",
      userText: "看影片",
      timeline: "",
      userImages: [{ label: "附件", dataUrl: IMG }],
      host: { getMarkdown: () => "", boardVideoPath: () => "s/media/a.mp4", viewVideo } as unknown as WhiteboardHost,
    });
    expect(asked).toEqual([false]);
  });
});

describe("提示詞：看不到附上的圖時直接說看不到", () => {
  it("家教（教學筆記、快速學習）、總導師", () => {
    const lesson: SessionPromptInput = { kind: "notes", pack: { title: "測", language: "zh-TW", subjectProfile: "science", audience: "高中" }, guidance: "", lecture: { title: "一講", objectives: ["目標"] } };
    const quick: SessionPromptInput = { ...lesson, quick: { intro: "", included: [], outlines: [], images: [], notes: [] } };
    for (const p of [buildSystemPrompt(lesson), buildSystemPrompt(quick), mentorSystemPrompt()]) expect(p).toContain("附上的圖如果你其實看不到，直接說看不到，不要猜");
  });
});
