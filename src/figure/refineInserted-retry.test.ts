/**
 * 微調插入的圖片：第 3 次複查。用真的送出程式（openrouter.ts 的 postJson：服務暫時失敗時自動重試），只把 fetch 換成替身。
 * [P2] 第一筆產圖請求送出後到設定停用產圖，服務回 503：自動重試不再送圖，工具回報失敗、白板保留原圖。
 *      白板、圖案視窗的微調（makeFigureAi）、看圖請求的重試也一樣。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./browser", async (orig) => ({
  ...(await orig<typeof import("./browser")>()),
  compressImage: vi.fn(async (url: string) => ({ dataUrl: url, width: 512, height: 512 })),
}));

const { executeTool } = await import("../agent/tools");
const { agentImageGenerator, IMAGE_MODEL_CHANGED_MESSAGE, makeFigureAi, NO_IMAGE_MODEL_MESSAGE } = await import("../app/figureAi");
const { photoFigure } = await import("./imageFigure");

const PNG = "data:image/png;base64,iVBORw0KGgo=";
const IMAGE_REPLY = JSON.stringify({ choices: [{ message: { images: [{ image_url: { url: "data:image/png;base64,NEW" } }] } }] });
let base = 0;
/** 每個測試用不同的網址：模型能力的查詢結果照網址快取 */
const llm = () => ({ apiKey: "k", baseUrl: `https://api${++base}.test`, signal: new AbortController().signal, guard: () => undefined });

/** fetch 的替身：照順序回應每一筆 chat/completions；/models 回模型清單（看得到圖） */
function fakeFetch(replies: Array<(body: Record<string, unknown>) => Response>) {
  const sent: Array<Record<string, unknown>> = [];
  const fn = vi.fn(async (url: string, init?: { body?: string }) => {
    if (url.endsWith("/models")) return new Response(JSON.stringify({ data: [{ id: "tutor", architecture: { input_modalities: ["text", "image"] } }] }));
    const body = JSON.parse(init?.body ?? "{}") as Record<string, unknown>;
    sent.push(body);
    const reply = replies.shift();
    if (!reply) throw new Error("沒有預期的請求");
    return reply(body);
  });
  vi.stubGlobal("fetch", fn);
  return { sent };
}
/** 測試用的設定：改產圖模型時和 SessionView 一樣記下改了幾次（ImageSetting） */
function tracked(init: { imageModel: string; agentModel?: string }) {
  let model = init.imageModel;
  let rev = 0;
  return {
    agentModel: init.agentModel ?? "tutor",
    get imageModel() {
      return model;
    },
    set imageModel(v: string) {
      if (v !== model) {
        model = v;
        rev += 1;
      }
    },
    current: () => ({ model, rev }),
  };
}
const status503 = () => new Response(JSON.stringify({ error: { message: "upstream unavailable" } }), { status: 503 });

beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout"] }));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function lectureBoard() {
  const board = { text: "說明\n![骨髓](figures/img-lec.svg)\n" };
  const figures: Record<string, string> = {
    "figures/img-lec.svg": photoFigure(PNG, { width: 300, height: 200 }, { origin: "lecture", caption: "骨髓", source: "ch01/a.png", crop: { x: 0, y: 0, width: 150, height: 100 }, createdBy: "student" }),
  };
  return { board, figures };
}
const turn = () => ({ mode: "chat" as const, boardEdits: 0, lectureImages: true });

describe("[P2] 產圖服務暫時失敗後，停用產圖就不重送圖片", () => {
  it("檢查者的例子：家教微調講義圖，第一筆送出後停用產圖、服務回 503：不再重送，工具回報失敗，白板保留原圖", async () => {
    const settings = tracked({ imageModel: "seedream" });
    const { sent } = fakeFetch([
      () => {
        settings.imageModel = ""; // 第一筆送出後：到設定清空產圖模型、儲存
        return status503();
      },
      () => new Response(IMAGE_REPLY), // 重試要是送出了就會成功（原本的問題）
    ]);
    const b = lectureBoard();
    const before = { text: b.board.text, files: Object.keys(b.figures) };
    const host = {
      getMarkdown: () => b.board.text,
      applyAgentEdit: (md: string) => void (b.board.text = md),
      saveFigure: (p: string, svg: string) => void (b.figures[p] = svg),
      getFigure: (p: string) => b.figures[p],
      svgToPng: async () => "data:image/png;base64,VISIBLE",
      generateImage: agentImageGenerator(llm(), settings.current),
    };
    const run = executeTool("edit_image", { path: "figures/img-lec.svg", prompt: "bone marrow, brighter" }, host as never, turn());
    await vi.advanceTimersByTimeAsync(1500); // 自動重試前的等待
    const out = await run;
    expect(sent).toHaveLength(1);
    expect(out.ok).toBe(false);
    expect(out.content).toContain("產圖模型已經在設定裡停用");
    expect(b.board.text).toBe(before.text);
    expect(Object.keys(b.figures)).toEqual(before.files);
  });

  it("對照：沒有停用時，503 之後照常自動重試、取代白板的圖（確認重試真的會發生）", async () => {
    const settings = tracked({ imageModel: "seedream" });
    const { sent } = fakeFetch([status503, () => new Response(IMAGE_REPLY)]);
    const b = lectureBoard();
    const host = {
      getMarkdown: () => b.board.text,
      applyAgentEdit: (md: string) => void (b.board.text = md),
      saveFigure: (p: string, svg: string) => void (b.figures[p] = svg),
      getFigure: (p: string) => b.figures[p],
      svgToPng: async () => "data:image/png;base64,VISIBLE",
      generateImage: agentImageGenerator(llm(), settings.current),
    };
    const run = executeTool("edit_image", { path: "figures/img-lec.svg", prompt: "bone marrow, brighter" }, host as never, turn());
    await vi.advanceTimersByTimeAsync(1500);
    const out = await run;
    expect(sent).toHaveLength(2);
    expect(sent.map((s) => s.model)).toEqual(["seedream", "seedream"]);
    expect(out.ok).toBe(true);
    expect(b.board.text).not.toContain("figures/img-lec.svg");
  });

  it("結果回來之後、用之前停用了：不用（白板保留原圖）", async () => {
    const settings = tracked({ imageModel: "seedream" });
    fakeFetch([
      () => {
        settings.imageModel = ""; // 產圖中停用；這一筆照樣成功回來
        return new Response(IMAGE_REPLY);
      },
    ]);
    const gen = agentImageGenerator(llm(), settings.current);
    await expect(gen("bone marrow", "data:image/png;base64,VISIBLE")).rejects.toThrow("產圖模型已經在設定裡停用");
  });

  describe("白板、圖案視窗的微調（makeFigureAi）", () => {
    const access = (settings: ReturnType<typeof tracked>, l: ReturnType<typeof llm>) =>
      ({ hasKey: true, settings: { ...settings }, connect: vi.fn(async () => ({ settings, llm: l })), openSettings: () => undefined }) as never;

    it("產圖：第一筆送出後停用、503：不重送，回報沒有產圖模型", async () => {
      const settings = tracked({ imageModel: "seedream", agentModel: "tutor" });
      const { sent } = fakeFetch([
        () => {
          settings.imageModel = "";
          return status503();
        },
        () => new Response(IMAGE_REPLY),
      ]);
      const fa = makeFigureAi(access(settings, llm()), "x", settings.current)!;
      const run = fa.generate("bone marrow", "data:image/png;base64,VISIBLE");
      run.catch(() => undefined);
      await vi.advanceTimersByTimeAsync(1500);
      await expect(run).rejects.toThrow(NO_IMAGE_MODEL_MESSAGE);
      expect(sent).toHaveLength(1);
    });

    it("看圖請求：第一筆送出後停用、503：不重送，也不退回直接產圖（就停在這裡）", async () => {
      const settings = tracked({ imageModel: "seedream", agentModel: "tutor" });
      const { sent } = fakeFetch([
        () => {
          settings.imageModel = "";
          return status503();
        },
        () => new Response(JSON.stringify({ choices: [{ message: { content: "A photo of bone marrow." } }] })),
      ]);
      const fa = makeFigureAi(access(settings, llm()), "x", settings.current)!;
      const run = fa.refineFromImage(PNG, "骨髓", "背景改成白色", "生物", true);
      run.catch(() => undefined);
      await vi.advanceTimersByTimeAsync(1500);
      await expect(run).rejects.toThrow(NO_IMAGE_MODEL_MESSAGE);
      expect(sent).toHaveLength(1);
    });
  });
});

describe("[P3] 產圖途中換了產圖模型：自動重試不再送給原本的模型（第 4 次複查）", () => {
  it("檢查者的例子：家教用模型 A 送出第一筆後改成模型 B、第一筆回 503：不再送給 A，工具回報換了模型、請再試一次，白板保留原圖", async () => {
    const settings = tracked({ imageModel: "model-a" });
    const { sent } = fakeFetch([
      () => {
        settings.imageModel = "model-b"; // 第一筆送出後：設定換成模型 B
        return status503();
      },
      () => new Response(IMAGE_REPLY), // 重試要是送出了就會用 A 的結果換掉原圖（原本的問題）
    ]);
    const b = lectureBoard();
    const before = { text: b.board.text, files: Object.keys(b.figures) };
    const host = {
      getMarkdown: () => b.board.text,
      applyAgentEdit: (md: string) => void (b.board.text = md),
      saveFigure: (p: string, svg: string) => void (b.figures[p] = svg),
      getFigure: (p: string) => b.figures[p],
      svgToPng: async () => "data:image/png;base64,VISIBLE",
      generateImage: agentImageGenerator(llm(), settings.current),
    };
    const run = executeTool("edit_image", { path: "figures/img-lec.svg", prompt: "bone marrow, brighter" }, host as never, turn());
    await vi.advanceTimersByTimeAsync(1500);
    const out = await run;
    expect(sent.map((s) => s.model)).toEqual(["model-a"]);
    expect(out.ok).toBe(false);
    expect(out.content).toContain(IMAGE_MODEL_CHANGED_MESSAGE);
    expect(b.board.text).toBe(before.text);
    expect(Object.keys(b.figures)).toEqual(before.files);
  });

  it("下一次微調（換好之後才開始）：送給新的模型 B", async () => {
    const settings = tracked({ imageModel: "model-b" });
    const { sent } = fakeFetch([() => new Response(IMAGE_REPLY)]);
    const gen = agentImageGenerator(llm(), settings.current);
    await gen("bone marrow", "data:image/png;base64,VISIBLE");
    expect(sent.map((s) => s.model)).toEqual(["model-b"]);
  });

  it("結果回來之後、用之前換了模型：不用", async () => {
    const settings = tracked({ imageModel: "model-a" });
    fakeFetch([
      () => {
        settings.imageModel = "model-b";
        return new Response(IMAGE_REPLY);
      },
    ]);
    const gen = agentImageGenerator(llm(), settings.current);
    await expect(gen("bone marrow", "data:image/png;base64,VISIBLE")).rejects.toThrow(IMAGE_MODEL_CHANGED_MESSAGE);
  });

  it("白板、圖案視窗的微調（makeFigureAi.generate）也一樣", async () => {
    const settings = tracked({ imageModel: "model-a", agentModel: "tutor" });
    const { sent } = fakeFetch([
      () => {
        settings.imageModel = "model-b";
        return status503();
      },
      () => new Response(IMAGE_REPLY),
    ]);
    const l = llm();
    const fa = makeFigureAi({ hasKey: true, settings: { ...settings }, connect: vi.fn(async () => ({ settings, llm: l })), openSettings: () => undefined } as never, "x", settings.current)!;
    const run = fa.generate("bone marrow", "data:image/png;base64,VISIBLE");
    run.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(1500);
    await expect(run).rejects.toThrow(IMAGE_MODEL_CHANGED_MESSAGE);
    expect(sent.map((s) => s.model)).toEqual(["model-a"]);
  });

  it("看圖、改寫描述的請求只看產圖模型還在不在（換了模型不影響，下一步產圖用當下的模型）", async () => {
    const settings = tracked({ imageModel: "model-a", agentModel: "tutor" });
    const { sent } = fakeFetch([
      () => {
        settings.imageModel = "model-b";
        return status503();
      },
      () => new Response(JSON.stringify({ choices: [{ message: { content: "A photo of bone marrow." } }] })),
    ]);
    const l = llm();
    const fa = makeFigureAi({ hasKey: true, settings: { ...settings }, connect: vi.fn(async () => ({ settings, llm: l })), openSettings: () => undefined } as never, "x", settings.current)!;
    const run = fa.refineFromImage(PNG, "骨髓", "背景改成白色", "生物", true);
    await vi.advanceTimersByTimeAsync(1500);
    expect(await run).toContain("A photo of bone marrow.");
    expect(sent).toHaveLength(2);
  });
});

describe("[P3] 等待時改過產圖模型的設定、又改回原值：舊請求一樣不再重試（第 5 次複查）", () => {
  async function agentRetry(changeDuringFirst: (s: ReturnType<typeof tracked>) => void) {
    const settings = tracked({ imageModel: "model-a" });
    const { sent } = fakeFetch([
      () => {
        changeDuringFirst(settings);
        return status503();
      },
      () => new Response(IMAGE_REPLY),
    ]);
    const b = lectureBoard();
    const before = { text: b.board.text, files: Object.keys(b.figures) };
    const host = {
      getMarkdown: () => b.board.text,
      applyAgentEdit: (md: string) => void (b.board.text = md),
      saveFigure: (p: string, svg: string) => void (b.figures[p] = svg),
      getFigure: (p: string) => b.figures[p],
      svgToPng: async () => "data:image/png;base64,VISIBLE",
      generateImage: agentImageGenerator(llm(), settings.current),
    };
    const run = executeTool("edit_image", { path: "figures/img-lec.svg", prompt: "bone marrow, brighter" }, host as never, turn());
    await vi.advanceTimersByTimeAsync(1500);
    return { out: await run, sent, b, before };
  }

  it("檢查者的例子：A 送出第一筆後改成 B 再改回 A、第一筆回 503：不再重送，工具回報設定改過、白板保留原圖", async () => {
    const { out, sent, b, before } = await agentRetry((s) => {
      s.imageModel = "model-b";
      s.imageModel = "model-a";
    });
    expect(sent.map((x) => x.model)).toEqual(["model-a"]);
    expect(out.ok).toBe(false);
    expect(out.content).toContain(IMAGE_MODEL_CHANGED_MESSAGE);
    expect(b.board.text).toBe(before.text);
    expect(Object.keys(b.figures)).toEqual(before.files);
  });

  it("先停用再開回 A：一樣不重送", async () => {
    const { out, sent, b, before } = await agentRetry((s) => {
      s.imageModel = "";
      s.imageModel = "model-a";
    });
    expect(sent).toHaveLength(1);
    expect(out.ok).toBe(false);
    expect(out.content).toContain(IMAGE_MODEL_CHANGED_MESSAGE);
    expect(b.board.text).toBe(before.text);
  });

  it("對照：等待時沒有改設定（只是存了別的設定）：照常重試", async () => {
    const { out, sent } = await agentRetry(() => undefined);
    expect(sent).toHaveLength(2);
    expect(out.ok).toBe(true);
  });

  it("白板、圖案視窗的微調（makeFigureAi.generate）：改成 B 又改回 A 也不重送", async () => {
    const settings = tracked({ imageModel: "model-a", agentModel: "tutor" });
    const { sent } = fakeFetch([
      () => {
        settings.imageModel = "model-b";
        settings.imageModel = "model-a";
        return status503();
      },
      () => new Response(IMAGE_REPLY),
    ]);
    const l = llm();
    const fa = makeFigureAi({ hasKey: true, settings: { imageModel: "model-a", agentModel: "tutor" }, connect: vi.fn(async () => ({ settings, llm: l })), openSettings: () => undefined } as never, "x", settings.current)!;
    const run = fa.generate("bone marrow", "data:image/png;base64,VISIBLE");
    run.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(1500);
    await expect(run).rejects.toThrow(IMAGE_MODEL_CHANGED_MESSAGE);
    expect(sent).toHaveLength(1);
  });
});

describe("接法（結構檢查）", () => {
  it("SessionView 把跟著設定更新的產圖模型交給 makeFigureAi、家教的 host", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync("src/app/SessionView.tsx", "utf8");
    expect(src).toContain('useMemo(() => makeFigureAi(ai, t("session.purposeImage"), currentImage), [ai]);');
    expect(src).toContain("generateImage: agentImageGenerator(llm, currentImage),");
    // 產圖的設定改一次（換了、改回、停用又開回；2026-11-26 起產圖服務的網址、金鑰、格式、同意也算）就加一，在畫面更新的同一步記
    expect(src).toContain("const target = imageTarget(props.ai.settings);");
    expect(src).toMatch(/useLayoutEffect\(\(\) => \{\s+if \(imageSetting\.current\.target !== target\) imageSetting\.current = \{ \.\.\.imageSettingOf\(propsRef\.current\.ai\.settings\), target, rev: imageSetting\.current\.rev \+ 1 \};\s+\}, \[target\]\);/);
  });
});
