/** 朗讀 AI 的回覆（SPEC §12.6，2026-11-25）：要唸的文字、分段、音訊格式、API 的請求（邊收邊交出 PCM）、聲音清單、系統語音的挑法。 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { audioBlob, fetchSpeech, FIRST_SPEECH_CHUNK, httpSpeech, listSpeechVoices, pcmToWav, pickSystemVoice, speechAudio, speechTextFromMarkdown, splitSpeech, SPEECH_CHUNK } from "./tts";

const playableAudio = (bytes: Uint8Array, type: string, rate?: string) => audioBlob(speechAudio(bytes, type, rate));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

afterEach(() => vi.unstubAllGlobals());

describe("要唸的文字", () => {
  it("Markdown 的符號拿掉；連結只唸文字；程式碼、數學式、表格、圖用一句帶過", () => {
    const md = [
      "## 光合作用",
      "",
      "**光反應**產生 $ATP$，見 [講義](documents/a.pdf)。",
      "",
      "![示意圖](figures/a.svg)",
      "",
      "| a | b |",
      "|---|---|",
      "| 1 | 2 |",
      "",
      "$$x^2$$",
      "",
      "```python",
      "print(1)",
      "```",
      "",
      "```mermaid",
      "graph TD",
      "```",
      "",
      "- 第一點",
    ].join("\n");
    expect(speechTextFromMarkdown(md)).toBe(["光合作用", "光反應產生 （數學式），見 講義。", "（圖）", "（表格）", "（數學式）", "（程式碼）", "（流程圖）", "第一點"].join("\n"));
  });

  it("段落裡的換行只是排版：接起來（中間一個空白）；強制換行照舊分行", () => {
    expect(speechTextFromMarkdown("Python is\ngreat。\n第二行  \n第三行")).toBe("Python is great。 第二行\n第三行");
  });

  it("照句子分段：第一段最多約 40 字（比較快開始唸），之後每段不超過上限；一句太長時硬切", () => {
    const text = `${"這是一句話。".repeat(60)}\n${"長".repeat(450)}`;
    const parts = splitSpeech(text);
    expect([...parts[0]].length).toBeLessThanOrEqual(FIRST_SPEECH_CHUNK);
    expect(parts[0]).toBe("這是一句話。".repeat(6));
    expect(parts.every((p) => [...p].length <= SPEECH_CHUNK)).toBe(true);
    expect(parts.join("")).toBe(`${text.replace(/\n/g, "")}。`);
    expect(parts.slice(0, -3).every((p) => p.endsWith("。"))).toBe(true);
    expect(splitSpeech("  \n ")).toEqual([]);
  });

  it("第一句太長：在逗號切開，第一段還是短的；後面的接著唸", () => {
    const first = `${"甲".repeat(30)}，${"乙".repeat(30)}，${"丙".repeat(30)}。`;
    const parts = splitSpeech(`${first}第二句。`);
    expect(parts[0]).toBe(`${"甲".repeat(30)}，`);
    expect(parts.join("")).toBe(`${first}第二句。`);
    expect(parts).toHaveLength(2);
  });

  it("第一句沒有逗號又太長：在 40 字處切開（後半段有空白時切在空白），第一段照樣短（複查：原本一次送了 101 字）", () => {
    const zh = `${"甲".repeat(100)}。`;
    const parts = splitSpeech(zh);
    expect(parts[0]).toBe("甲".repeat(FIRST_SPEECH_CHUNK));
    expect(parts.join("")).toBe(zh);
    const en = "The quadratic formula gives both roots of any equation we meet today.";
    const p2 = splitSpeech(en);
    expect(p2[0]).toBe("The quadratic formula gives both roots");
    expect([...p2[0]].length).toBeLessThanOrEqual(FIRST_SPEECH_CHUNK);
    expect(p2.join(" ")).toBe(en);
  });

  it("一句太長（超過一段）：先在逗號切，不硬切在字中間", () => {
    const long = `${"甲".repeat(150)}，${"乙".repeat(150)}，${"丙".repeat(150)}。`;
    const parts = splitSpeech(`開始。${long}`);
    expect(parts).toEqual(["開始。", `${"甲".repeat(150)}，`, `${"乙".repeat(150)}，`, `${"丙".repeat(150)}。`]);
  });

  it("每一行沒有標點結尾的補「。」（標題、清單項目不會黏在下一行）；英文句子接英文留空白", () => {
    expect(splitSpeech("一元二次方程式\n決定根的個數：\n兩個相異實根\n（表格）\nHello!\nWorld")).toEqual(["一元二次方程式。決定根的個數：兩個相異實根。（表格）。Hello! World。"]);
  });
});

describe("音訊格式", () => {
  const bytes = (s: number[]) => new Uint8Array([...s, ...new Array(20).fill(0)]);
  it("WAV、MP3、Ogg 直接播；其他當成 16 位元 PCM，照 Content-Type 的取樣率包成 WAV（Gemini：24000 Hz）", async () => {
    expect(speechAudio(bytes([82, 73, 70, 70, 0, 0, 0, 0, 87, 65, 86, 69]), "audio/pcm")).toMatchObject({ kind: "encoded", type: "audio/wav" });
    expect(speechAudio(new Uint8Array(7), "audio/pcm;channels=2")).toMatchObject({ kind: "pcm", rate: 24000, channels: 2, data: new Uint8Array(4) });
    expect(playableAudio(bytes([82, 73, 70, 70, 0, 0, 0, 0, 87, 65, 86, 69]), "").type).toBe("audio/wav");
    expect(playableAudio(bytes([73, 68, 51]), "").type).toBe("audio/mpeg");
    expect(playableAudio(bytes([0xff, 0xfb]), "").type).toBe("audio/mpeg");
    expect(playableAudio(bytes([79, 103, 103, 83]), "").type).toBe("audio/ogg");
    const pcm = playableAudio(new Uint8Array(4800), "audio/pcm;rate=24000;channels=1");
    expect(pcm.type).toBe("audio/wav");
    const head = new DataView(await pcm.slice(0, 44).arrayBuffer());
    expect(head.getUint32(24, true)).toBe(24000);
    expect(head.getUint16(22, true)).toBe(1);
    expect(head.getUint32(40, true)).toBe(4800);
  });

  it("PCM → WAV 的檔頭（16 位元）；沒寫取樣率時用 24000 Hz", () => {
    const wav = pcmToWav(new Uint8Array(8), 16000, 2);
    const v = new DataView(wav.buffer);
    expect(String.fromCharCode(...wav.slice(0, 4))).toBe("RIFF");
    expect([v.getUint32(24, true), v.getUint16(22, true), v.getUint16(34, true), v.getUint32(28, true)]).toEqual([16000, 2, 16, 64000]);
    expect(playableAudio(new Uint8Array(100), "application/octet-stream").size).toBe(144);
  });

  it("Content-Type 說是 PCM 就照它：第一個取樣是 -1（FF FF，像 MP3 的開頭）照樣是 PCM（複查）；沒說清楚時才看開頭", () => {
    const minusOne = new Uint8Array([0xff, 0xff, 0x00, 0x10, 0x00, 0x20, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect(speechAudio(minusOne, "audio/pcm")).toMatchObject({ kind: "pcm" });
    expect(speechAudio(minusOne, "audio/pcm;rate=24000;channels=1")).toMatchObject({ kind: "pcm", rate: 24000 });
    expect(speechAudio(minusOne, "application/octet-stream")).toMatchObject({ kind: "encoded", type: "audio/mpeg" });
    expect(speechAudio(minusOne, "")).toMatchObject({ kind: "encoded", type: "audio/mpeg" });
    expect(speechAudio(new Uint8Array([73, 68, 51, 4, 0, 0, 0, 0, 0, 0, 0, 0]), "audio/pcm")).toMatchObject({ kind: "pcm" }); // 「ID3」也可能是巧合
    // 說是有格式的檔案：照它（看得出格式時用看到的）
    expect(speechAudio(new Uint8Array(20), "audio/mpeg")).toMatchObject({ kind: "encoded", type: "audio/mpeg" });
    expect(speechAudio(bytes([82, 73, 70, 70, 0, 0, 0, 0, 87, 65, 86, 69]), "audio/mpeg")).toMatchObject({ kind: "encoded", type: "audio/wav" });
  });

  it("取樣率不在 Content-Type 時看 X-Sample-Rate（自己架的 audio.cpp）；Content-Type 有寫的優先", async () => {
    const rate = async (b: Blob) => new DataView(await b.slice(0, 44).arrayBuffer()).getUint32(24, true);
    expect(await rate(playableAudio(new Uint8Array(100), "audio/pcm", "22050"))).toBe(22050);
    expect(await rate(playableAudio(new Uint8Array(100), "audio/pcm;rate=16000", "22050"))).toBe(16000);
    expect(await rate(playableAudio(new Uint8Array(100), "audio/pcm", "abc"))).toBe(24000);
  });
});

describe("朗讀 API（OpenAI／OpenRouter 相容的 /audio/speech）", () => {
  function mockFetch(status = 200, body: Uint8Array | string = new Uint8Array([82, 73, 70, 70, 0, 0, 0, 0, 87, 65, 86, 69]), type = "audio/wav") {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        calls.push({ url, init });
        return new Response(body as BodyInit, { status, headers: { "content-type": type } });
      }),
    );
    return calls;
  }

  it("送 model、input、voice、instructions；沒有金鑰就不送 Authorization；不跟隨重新導向", async () => {
    const calls = mockFetch();
    const blob = await httpSpeech({ baseUrl: "http://127.0.0.1:7300/v1/", model: "qwen3-tts", voice: "Vivian", instructions: " 溫和 " }, "你好");
    expect(blob.type).toBe("audio/wav");
    expect(calls[0].url).toBe("http://127.0.0.1:7300/v1/audio/speech");
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ model: "qwen3-tts", input: "你好", voice: "Vivian", instructions: "溫和" });
    expect(calls[0].init.redirect).toBe("error");
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBeUndefined();
  });

  it("有金鑰才送 Authorization；沒有語氣指示就不送", async () => {
    const calls = mockFetch();
    await httpSpeech({ baseUrl: "https://openrouter.ai/api/v1", apiKey: "k", model: "google/gemini-3.8-flash-lite-tts", voice: "Kore" }, "你好");
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe("Bearer k");
    expect("instructions" in JSON.parse(String(calls[0].init.body))).toBe(false);
  });

  it("設定已經改了就不送；服務回錯誤時附上說明；連不上時提醒 CORS", async () => {
    const calls = mockFetch();
    await expect(httpSpeech({ baseUrl: "x", model: "m", voice: "v" }, "a", { allowed: () => false })).rejects.toThrow(/已經變更/);
    expect(calls).toHaveLength(0);
    mockFetch(400, JSON.stringify({ error: { message: "voice not found" } }), "application/json");
    await expect(httpSpeech({ baseUrl: "x", model: "m", voice: "v" }, "a")).rejects.toThrow("朗讀服務回傳錯誤 400：voice not found");
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("Failed to fetch"))));
    await expect(httpSpeech({ baseUrl: "x", model: "m", voice: "v" }, "a")).rejects.toThrow(/CORS/);
  });

  it("PCM 邊收邊交出去（服務串流時還沒收完就有聲音）；每次都是完整的取樣，半個取樣留到下一次", async () => {
    let ctrl!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        ctrl = c;
        c.enqueue(new Uint8Array([1, 0, 2, 0, 3, 0, 4, 0, 5, 0, 6, 0, 7]));
      },
    });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(body, { headers: { "content-type": "audio/pcm", "x-sample-rate": "22050" } })));
    const got: Array<{ bytes: number[]; rate: number }> = [];
    const p = fetchSpeech({ baseUrl: "http://127.0.0.1:7500/v1", model: "m", voice: "v" }, "你好", { onPcm: (pcm, f) => got.push({ bytes: [...pcm], rate: f.rate }) });
    await vi.waitFor(() => expect(got).toHaveLength(1));
    expect(got[0]).toEqual({ bytes: [1, 0, 2, 0, 3, 0, 4, 0, 5, 0, 6, 0], rate: 22050 });
    ctrl.enqueue(new Uint8Array([0, 8]));
    ctrl.close();
    const a = await p;
    expect(got[1].bytes).toEqual([7, 0]);
    expect(a).toMatchObject({ kind: "pcm", rate: 22050, channels: 1 });
    expect([...a.data]).toEqual([1, 0, 2, 0, 3, 0, 4, 0, 5, 0, 6, 0, 7, 0]);
  });

  it("Content-Type 說是 PCM：開頭的取樣像 MP3 也邊收邊交出去；第一塊不到 12 個位元組也馬上交", async () => {
    let ctrl!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({ start: (c) => void ((ctrl = c), c.enqueue(new Uint8Array([0xff, 0xff, 0x00, 0x10]))) });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(body, { headers: { "content-type": "audio/pcm" } })));
    const got: number[][] = [];
    const p = fetchSpeech({ baseUrl: "x", model: "m", voice: "v" }, "a", { onPcm: (pcm) => got.push([...pcm]) });
    await vi.waitFor(() => expect(got).toEqual([[0xff, 0xff, 0x00, 0x10]]));
    ctrl.close();
    expect(await p).toMatchObject({ kind: "pcm" });
  });

  it("標成 PCM 的 WAV，檔頭被拆開送：等到看得出檔頭再判斷，不會先當成 PCM 交出去、收完又當成檔案（第二輪複查：同一段播兩遍）", async () => {
    const wav = new Uint8Array([82, 73, 70, 70, 36, 0, 0, 0, 87, 65, 86, 69, 1, 0, 2, 0]);
    let ctrl!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({ start: (c) => void ((ctrl = c), c.enqueue(wav.slice(0, 4))) });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(body, { headers: { "content-type": "audio/pcm" } })));
    const onPcm = vi.fn();
    const p = fetchSpeech({ baseUrl: "x", model: "m", voice: "v" }, "a", { onPcm });
    await sleep(30);
    expect(onPcm).not.toHaveBeenCalled(); // 「RIFF」：可能是 WAV 的檔頭，先不交
    ctrl.enqueue(wav.slice(4));
    ctrl.close();
    expect(await p).toMatchObject({ kind: "encoded", type: "audio/wav" });
    expect(onPcm).not.toHaveBeenCalled();
    // 開頭不像任何檔頭：照樣馬上交；收完回傳的格式和收的時候判斷的一樣
    const body2 = new ReadableStream<Uint8Array>({ start: (c) => void ((ctrl = c), c.enqueue(new Uint8Array([82, 0]))) });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(body2, { headers: { "content-type": "audio/pcm" } })));
    const got: number[][] = [];
    const p2 = fetchSpeech({ baseUrl: "x", model: "m", voice: "v" }, "a", { onPcm: (pcm) => got.push([...pcm]) });
    await vi.waitFor(() => expect(got).toEqual([[82, 0]]));
    ctrl.close();
    expect(await p2).toMatchObject({ kind: "pcm" });
  });

  it("停止或設定改了（signal）：不等下一塊，立刻停止接收（第二輪複查）", async () => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({ start: (c) => void c.enqueue(new Uint8Array(24)), cancel: () => void (cancelled = true) });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(body, { headers: { "content-type": "audio/pcm" } })));
    const stop = new AbortController();
    const got: number[] = [];
    const p = fetchSpeech({ baseUrl: "x", model: "m", voice: "v" }, "a", { signal: stop.signal, onPcm: (pcm) => got.push(pcm.length) });
    await vi.waitFor(() => expect(got).toEqual([24]));
    stop.abort();
    await expect(p).rejects.toMatchObject({ name: "AbortError" });
    expect(cancelled).toBe(true);
  });

  it("收到一塊時設定已經改了（換成系統語音、撤回同意）：停止接收、丟出說明，之後的不交出去（複查）", async () => {
    let ctrl!: ReadableStreamDefaultController<Uint8Array>;
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      start: (c) => void ((ctrl = c), c.enqueue(new Uint8Array(24))),
      cancel: () => void (cancelled = true),
    });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(body, { headers: { "content-type": "audio/pcm" } })));
    let ok = true;
    const got: number[] = [];
    const p = fetchSpeech({ baseUrl: "x", model: "m", voice: "v" }, "a", { allowed: () => ok, onPcm: (pcm) => got.push(pcm.length) });
    await vi.waitFor(() => expect(got).toEqual([24]));
    ok = false;
    ctrl.enqueue(new Uint8Array(24));
    await expect(p).rejects.toThrow("朗讀的設定已經變更（或撤回了同意），已停止");
    expect(got).toEqual([24]);
    expect(cancelled).toBe(true);
  });

  it("有格式的檔案（MP3）不交出 PCM，整段收完回傳；開頭不到 12 個位元組也判斷得出來；沒有聲音時說明", async () => {
    const onPcm = vi.fn();
    vi.stubGlobal("fetch", vi.fn(async () => new Response(new Uint8Array([73, 68, 51, 4, 0]), { headers: { "content-type": "audio/mpeg" } })));
    expect(await fetchSpeech({ baseUrl: "x", model: "m", voice: "v" }, "a", { onPcm })).toMatchObject({ kind: "encoded", type: "audio/mpeg" });
    expect(onPcm).not.toHaveBeenCalled();
    vi.stubGlobal("fetch", vi.fn(async () => new Response(new Uint8Array([1, 0, 2, 0]), { headers: { "content-type": "audio/pcm" } })));
    expect(await fetchSpeech({ baseUrl: "x", model: "m", voice: "v" }, "a", { onPcm })).toMatchObject({ kind: "pcm", rate: 24000 });
    expect(onPcm).toHaveBeenCalledTimes(1);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(new Uint8Array(0), { headers: { "content-type": "audio/pcm" } })));
    await expect(fetchSpeech({ baseUrl: "x", model: "m", voice: "v" }, "a")).rejects.toThrow("朗讀服務沒有回傳聲音");
  });

  it("傳到一半中斷：說明", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(new ReadableStream({ start: (c) => (c.enqueue(new Uint8Array(20)), c.error(new TypeError("network error"))) }))),
    );
    await expect(fetchSpeech({ baseUrl: "x", model: "m", voice: "v" }, "a")).rejects.toThrow("朗讀服務的聲音傳到一半中斷了");
  });

  it("聲音清單：OpenRouter 讀模型資料的 output_modalities[].supported_parameters.voice.values（2026-11-28 實際的格式，外面沒有 data）；其他服務讀 /audio/voices", async () => {
    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        urls.push(url);
        return new Response(
          JSON.stringify(
            url.includes("openrouter")
              ? { id: "google/gemini-3.8-flash-lite-tts", output_modalities: [{ type: "speech", supported_parameters: { voice: { type: "enum", values: ["Kore", "Zephyr"] }, response_format: { type: "enum", values: ["pcm", "wav"] } } }] }
              : { voices: [{ id: "Vivian" }, { name: "Serena" }] },
          ),
        );
      }),
    );
    expect(await listSpeechVoices("https://openrouter.ai/api/v1", "google/gemini-3.8-flash-lite-tts")).toEqual(["Kore", "Zephyr"]);
    expect(await listSpeechVoices("http://127.0.0.1:7300/v1", "qwen3-tts")).toEqual(["Vivian", "Serena"]);
    expect(urls).toEqual(["https://openrouter.ai/api/v1/audio/speech/models/google/gemini-3.8-flash-lite-tts", "http://127.0.0.1:7300/v1/audio/voices"]);
  });
});

describe("系統語音的挑法", () => {
  const v = (name: string, lang: string) => ({ name, lang }) as SpeechSynthesisVoice;
  const voices = [v("Microsoft Huihui", "zh-CN"), v("Microsoft Hanhan", "zh-TW"), v("Microsoft HsiaoChen Online (Natural)", "zh-TW"), v("David", "en-US")];
  it("沒有指定時：中文（台灣）的自然語音優先；指定了就用指定的", () => {
    expect(pickSystemVoice(voices, "")?.name).toBe("Microsoft HsiaoChen Online (Natural)");
    expect(pickSystemVoice(voices.filter((x) => !/Natural/.test(x.name)), "")?.name).toBe("Microsoft Hanhan");
    expect(pickSystemVoice(voices, "David")?.name).toBe("David");
    expect(pickSystemVoice([v("David", "en-US")], "")).toBeNull();
  });
});
