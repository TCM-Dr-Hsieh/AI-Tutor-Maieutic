// @vitest-environment jsdom
/**
 * 前後文從哪裡來（SPEC §12.6，2026-11-24）：白板取插入位置（游標、選取範圍）前後的字；
 * 對話框按 🎤 結束錄音、送出辨識時，取最近兩輪對話與輸入框裡的字；校稿的提醒顯示在輸入框上方。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { EditorSelection } from "@codemirror/state";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { BoardController } from "../editor/board";
import { editorVoiceContext, VOICE_HERE } from "../agent/voiceServices";
import ChatPanel from "../app/ChatPanel";
import type { VoiceAccess } from "./useVoice";
import type { ChatMessage } from "../session/types";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(() => {
  const rects = Object.assign([], { item: () => null }) as unknown as DOMRectList;
  Range.prototype.getClientRects = () => rects;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
});

let root: Root | null = null;
afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

describe("白板的前後文", () => {
  it("游標前後的字；選取範圍（會被語音取代）本身不算", () => {
    const parent = document.createElement("div");
    document.body.appendChild(parent);
    const b = new BoardController({ parent, initialText: "光合作用分成光反應和碳反應。要刪掉的字暗反應在基質進行。", checkpoints: [], handlers: { resolveAsset: () => undefined, edit: () => undefined }, onChange: () => undefined });
    const text = b.view.state.doc.toString();
    const at = text.indexOf("要刪掉的字");
    b.view.dispatch({ selection: EditorSelection.single(at, at + "要刪掉的字".length) });
    expect(editorVoiceContext(b.view.state)).toBe(`光合作用分成光反應和碳反應。\n${VOICE_HERE}\n暗反應在基質進行。`);
    b.view.dispatch({ selection: EditorSelection.single(0) });
    expect(editorVoiceContext(b.view.state)).toBe(`${VOICE_HERE}\n${text.slice(0, 50)}`);
  });

  function board(text: string, at: number) {
    const parent = document.createElement("div");
    document.body.appendChild(parent);
    const b = new BoardController({ parent, initialText: text, checkpoints: [], handlers: { resolveAsset: () => undefined, edit: () => undefined }, onChange: () => undefined });
    b.view.dispatch({ selection: EditorSelection.single(at) });
    return b.view.state;
  }

  it("第一輪複查：游標在圖片路徑中間，路徑不會被切成兩半留下來", () => {
    const text = "前面的筆記 ![光合作用](figures/fig-photosynthesis.svg) 後面的筆記";
    const ctx = editorVoiceContext(board(text, text.indexOf("photo")))!;
    expect(ctx).toBe(`前面的筆記\n${VOICE_HERE}\n後面的筆記`);
  });

  it("第一輪複查：檔名有括號的 PDF 連結整段拿掉（游標在中間也一樣）；一般連結的文字有括號也留著", () => {
    const text = "講義 [講義(第3版).pdf](documents/講義(第3版).pdf#page=2) 參考 [光合作用(植物)](https://zh.wikipedia.org/wiki/光合作用_(植物)) 結束";
    expect(editorVoiceContext(board(text, text.length))).toBe(`講義 參考 光合作用(植物) 結束\n${VOICE_HERE}`);
    const ctx = editorVoiceContext(board(text, text.indexOf("第3版).pdf#")))!;
    expect(ctx).toBe(`講義\n${VOICE_HERE}\n參考 光合作用(植物) 結束`);
  });

  it("第二輪複查：跨行的圖片（閱讀模式照樣顯示），游標在路徑中間也整段拿掉", () => {
    const text = "前面的筆記\n![光合作用\n的示意圖](figures/\nfig-photo.svg) 後面的筆記";
    expect(editorVoiceContext(board(text, text.indexOf("photo")))).toBe(`前面的筆記\n${VOICE_HERE}\n後面的筆記`);
    // 有空行就不是同一段語法：不會把前後的字吃掉
    const two = "甲 [連結\n\n乙](x) 丙";
    expect(editorVoiceContext(board(two, two.length))).toContain("乙");
  });

  it("第三輪複查：取的範圍延伸到切點那一行的頭尾，網址（含中文網址）、語法完整清掉，前後的字也留著", () => {
    const longUrl = `參考 https://example.com/${"a".repeat(2000)} 這裡的筆記`;
    expect(editorVoiceContext(board(longUrl, longUrl.length))).toBe(`參考 這裡的筆記\n${VOICE_HERE}`);
    const zhUrl = `參考 https://zh.wikipedia.org/wiki/${"光合作用".repeat(400)}?x=1&y=二 這裡的筆記`;
    expect(editorVoiceContext(board(zhUrl, zhUrl.length))).toBe(`參考 這裡的筆記\n${VOICE_HERE}`);
    const longImage = `後面的筆記 ![圖](figures/${"c".repeat(800)}.svg) 再後面`;
    expect(editorVoiceContext(board(longImage, 0))).toBe(`${VOICE_HERE}\n後面的筆記 再後面`);
    // 對齊到某一段的開頭（不是文件開頭）：那一行是完整的，不當成被切斷的行丟掉
    const lines = `${"甲".repeat(10)}\n\n第一行的字${"乙".repeat(1500)}\n前面`;
    expect(editorVoiceContext(board(lines, lines.length))).toBe(`${"乙".repeat(147)}\n前面\n${VOICE_HERE}`);
  });

  it("第四輪複查：跨行的圖片從上一行開始、取的範圍從中間切入，仍整段清掉（前後兩邊都是）", () => {
    // 前面：範圍從圖片說明的第二行切入，只對齊整行時會留下「](figures/…)」
    const before = `第一段\n\n![說明\n${"說".repeat(1600)}\n](figures/fig-multi.svg) 結尾`;
    expect(editorVoiceContext(board(before, before.length))).toBe(`結尾\n${VOICE_HERE}`);
    // 後面：範圍在圖片說明的第二行結束，只對齊整行時會留下「![說明」
    const after = `開頭 ![說明\n${"說".repeat(1600)}\n](figures/fig-multi.svg)\n\n下一段`;
    expect(editorVoiceContext(board(after, 0))).toBe(`${VOICE_HERE}\n開頭`);
  });

  it("第五輪複查：圖片說明裡只有全形空格的一行不算空行（和 Markdown 一樣），範圍從那裡之後切入也整段清掉", () => {
    const text = `第一段\n\n![說明\n　　\n${"說".repeat(1600)}\n](figures/fig-multi.svg) 結尾`;
    expect(editorVoiceContext(board(text, text.length))).toBe(`結尾\n${VOICE_HERE}`);
    // 只有空格、Tab 的一行才是空行：照樣當成段落的分界
    const tabs = `前一段的字\n \t \n${"說".repeat(1600)}\n後面的字`;
    expect(editorVoiceContext(board(tabs, tabs.length))).not.toContain("前一段的字");
  });

  it("第四輪複查：段落太長（超過 lineSlack）時退回整行", () => {
    const para = `${"短行\n".repeat(1500)}最後一行的字`;
    const ctx = editorVoiceContext(board(para, para.length))!;
    expect(ctx.endsWith(`最後一行的字\n${VOICE_HERE}`)).toBe(true);
    expect(ctx).toContain("短行");
  });

  it("第二輪複查：那一行太長（超過 lineSlack）、還是從中間切斷時，網址、語法被切掉的那一截不留下", () => {
    const longUrl = `參考 https://example.com/${"a".repeat(6000)} 這裡的筆記`;
    expect(editorVoiceContext(board(longUrl, longUrl.length))).toBe(`這裡的筆記\n${VOICE_HERE}`);
    const longImage = `後面的筆記 ![圖](figures/${"c".repeat(6000)}.svg) 再後面`;
    expect(editorVoiceContext(board(longImage, 0))).toBe(`${VOICE_HERE}\n後面的筆記`);
  });

  it("第一輪複查：那一行太長、從中間切斷時，被切斷的第一行、最後一行不算（語法可能只剩一半）", () => {
    const head = `![很長的圖](figures/${"a".repeat(6000)}.svg)\n`;
    const tail = `\n${"尾".repeat(10)}[附件](documents/${"b".repeat(6000)}.pdf)`;
    const text = `${head}前面\n${tail}`;
    expect(editorVoiceContext(board(text, head.length + 2))).toBe(`前面\n${VOICE_HERE}`);
    // 那一行不長：整行都在範圍裡，附件語法清掉後，前後的字留著
    const short = `![圖](figures/${"a".repeat(1600)}.svg)\n前面\n\n${"尾".repeat(10)}[附件](documents/${"b".repeat(700)}.pdf)`;
    const at = short.indexOf("前面") + 2;
    expect(editorVoiceContext(board(short, at))).toBe(`前面\n${VOICE_HERE}\n${"尾".repeat(10)}`);
  });
});

describe("對話框：送出辨識時取前後文", () => {
  /** 假的麥克風、錄音與轉檔；getUserMedia 可以先卡住（等權限） */
  function stubRecording(permission: Promise<unknown> = Promise.resolve()) {
    const recorders: Array<{ state: string }> = [];
    vi.stubGlobal("navigator", { ...navigator, mediaDevices: { getUserMedia: async () => (await permission, { getTracks: () => [] }) } });
    vi.stubGlobal(
      "MediaRecorder",
      class {
        state = "inactive";
        mimeType = "";
        ondataavailable: ((e: { data: Blob }) => void) | null = null;
        onstop: (() => void) | null = null;
        constructor() {
          recorders.push(this);
        }
        start() {
          this.state = "recording";
        }
        stop() {
          this.state = "inactive";
          this.ondataavailable?.({ data: new Blob([new Uint8Array([1])]) });
          this.onstop?.();
        }
      },
    );
    // 測試環境沒有 Web Audio：轉檔換成固定的 WAV
    vi.stubGlobal(
      "AudioContext",
      class {
        decodeAudioData = async () => ({ duration: 0.1 });
        close = async () => undefined;
      },
    );
    vi.stubGlobal(
      "OfflineAudioContext",
      class {
        createBufferSource = () => ({ connect: () => undefined, start: () => undefined, buffer: null });
        destination = {};
        startRendering = async () => ({ getChannelData: () => new Float32Array(16) });
      },
    );
    return recorders;
  }
  const messages: ChatMessage[] = [
    { id: "1", role: "user", text: "光反應會產生什麼？", time: "" },
    { id: "2", role: "assistant", text: "ATP 和 NADPH。那卡爾文循環在哪裡進行？", time: "" },
  ];
  function renderChat(voice: VoiceAccess) {
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    const props = { title: "t", subtitle: "", intro: null, messages, busy: false, liveTrace: [], hasKey: true, actions: [], modeIcon: {}, onAction: () => undefined, onSend: () => undefined, onStop: () => undefined };
    act(() => root!.render(createElement(ChatPanel, { ...props, voice })));
    const mic = () => [...host.querySelectorAll("button")].find((b) => /🎤|⏹|⏺|⏳/.test(b.textContent ?? "")) as HTMLButtonElement;
    return { host, mic, rerender: (v: VoiceAccess) => act(() => root!.render(createElement(ChatPanel, { ...props, voice: v }))) };
  }

  it("第一輪複查：錄音中改成瀏覽器內建，原本的錄音取消、不送出", async () => {
    const recorders = stubRecording();
    const transcribe = vi.fn(async () => "不應該送出");
    const { mic, rerender } = renderChat({ mode: "asr", transcribe });
    await act(async () => mic().click());
    expect(mic().textContent).toBe("⏹");
    rerender({ mode: "browser" });
    expect(recorders[0].state).toBe("inactive");
    expect(mic().textContent).toBe("🎤");
    await new Promise((r) => setTimeout(r, 0));
    expect(transcribe).not.toHaveBeenCalled();
  });

  it("第一輪複查：等麥克風權限時改成瀏覽器內建，權限回來後不錄音", async () => {
    let allow!: () => void;
    const recorders = stubRecording(new Promise<void>((r) => (allow = r)));
    const transcribe = vi.fn(async () => "不應該送出");
    const { mic, rerender } = renderChat({ mode: "asr", transcribe });
    await act(async () => mic().click());
    rerender({ mode: "browser" });
    await act(async () => allow());
    await new Promise((r) => setTimeout(r, 0));
    expect(recorders.every((r) => r.state === "inactive")).toBe(true);
    expect(mic().textContent).toBe("🎤");
    expect(transcribe).not.toHaveBeenCalled();
  });

  it("第二輪複查：等麥克風權限時切到瀏覽器內建又切回來，權限回來後舊的這一次也不錄音", async () => {
    let allow!: () => void;
    const recorders = stubRecording(new Promise<void>((r) => (allow = r)));
    const transcribe = vi.fn(async () => "不應該送出");
    const { mic, rerender } = renderChat({ mode: "asr", transcribe });
    await act(async () => mic().click());
    rerender({ mode: "browser" });
    rerender({ mode: "asr", transcribe });
    await act(async () => allow());
    await new Promise((r) => setTimeout(r, 0));
    expect(recorders.every((r) => r.state === "inactive")).toBe(true);
    expect(mic().textContent).toBe("🎤");
    await act(async () => mic().click()); // 再按一下：新的一次照常開始
    expect(mic().textContent).toBe("⏹");
    expect(transcribe).not.toHaveBeenCalled();
  });

  it("第三輪複查：兩次等權限重疊（第一次較晚結束），之後再切換方式，第二次也作廢；作廢的那一次不開麥克風", async () => {
    const grants: Array<() => void> = [];
    let opened = 0;
    const recorders = stubRecording();
    vi.stubGlobal("navigator", {
      ...navigator,
      mediaDevices: {
        getUserMedia: () =>
          new Promise((resolve) =>
            grants.push(() => {
              opened++;
              resolve({ getTracks: () => [{ stop: () => opened-- }] });
            }),
          ),
      },
    });
    const transcribe = vi.fn(async () => "不應該送出");
    const { mic, rerender } = renderChat({ mode: "asr", transcribe });
    await act(async () => mic().click()); // 第一次：等權限
    rerender({ mode: "browser" }); // 第一次作廢
    rerender({ mode: "asr", transcribe });
    await act(async () => mic().click()); // 第二次：等權限
    await act(async () => grants[0]()); // 第一次的權限較晚回來
    rerender({ mode: "browser" }); // 第二次也要作廢
    await act(async () => grants[1]());
    await new Promise((r) => setTimeout(r, 0));
    expect(recorders).toHaveLength(0); // 兩次都沒有開始錄音
    expect(opened).toBe(0); // 拿到的麥克風都關掉了
    expect(mic().textContent).toBe("🎤");
    expect(transcribe).not.toHaveBeenCalled();
  });

  it("最近兩輪對話與輸入框裡的字一起交給語音辨識；校稿的提醒顯示在輸入框上方", async () => {
    stubRecording();
    const transcribe = vi.fn(async (_wav: Uint8Array, _signal: AbortSignal, _context?: string) => ({ text: "基質", notice: "校稿沒有完成（10 秒沒有回應），先用原本的辨識結果。" }));
    const { host, mic } = renderChat({ mode: "asr", transcribe });
    const box = host.querySelector("textarea")!;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    act(() => {
      setter.call(box, "我想是在");
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => mic().click());
    await act(async () => mic().click());
    await vi.waitFor(() => expect(transcribe).toHaveBeenCalled());
    expect(transcribe.mock.calls[0][2]).toBe("學生：光反應會產生什麼？\nAI：ATP 和 NADPH。那卡爾文循環在哪裡進行？\n學生（正在輸入）：我想是在");
    await vi.waitFor(() => expect(box.value).toBe("我想是在，基質"));
    expect(host.querySelector(".composer-notice")?.textContent).toContain("校稿沒有完成（10 秒沒有回應）");
  });
});
