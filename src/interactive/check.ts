// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * make_interactive 放上白板前的檢查（SPEC §9.3）：在看不見的隔離 iframe（試玩用的那一份）載入一次，
 * 等它說準備好了（最多約 3 秒），收集未處理的錯誤、被擋下的連網、引用旁邊的檔案、console.error；
 * 載入沒有錯誤時接著自動試玩（SPEC §9.3「AI 試玩與截圖」的 A）。
 */
import { autoplayReport, ProbeSession, runAutoplay, type AutoplayResult, type ProbeEnv } from "./probe";

export interface InteractiveCheck {
  /** 載入完成（load 事件）了沒 */
  ready: boolean;
  errors: string[];
  files: string[];
  nets: string[];
  /** 想用（被擋下、或組網頁時拿掉）的子框架、shadow DOM、document.write、會連網的 <link> */
  frames: string[];
  consoles: string[];
  /** 自動試玩（載入有錯誤、沒有載入完成時不試） */
  autoplay?: AutoplayResult;
}

export const CHECK_TIMEOUT_MS = 3000;
/** 準備好之後再等一下（第一個畫面、計時器裡的錯誤） */
export const CHECK_SETTLE_MS = 800;

/** 按了停止（env.signal）：關掉、丟出 AbortError（不回傳一半的結果） */
export async function checkInteractive(html: string, params: Record<string, string> = {}, env: ProbeEnv = {}, opt: { autoplay?: boolean } = {}): Promise<InteractiveCheck> {
  // 桌面版用 asset 網址載入（另一個程序）：寫錯的無窮迴圈不會在檢查時卡住 App
  const s = await ProbeSession.open(html, { params, saved: null, env, title: "檢查" });
  const out: InteractiveCheck = { ready: false, errors: [], files: [], nets: [], frames: [...s.removed], consoles: [] };
  try {
    out.ready = await s.waitReady(CHECK_TIMEOUT_MS, CHECK_SETTLE_MS);
    out.errors.push(...s.load.errors);
    if (opt.autoplay !== false && out.ready && !out.errors.length) out.autoplay = await runAutoplay(s);
  } finally {
    s.close();
  }
  const add = (list: string[], v: string) => {
    if (list.length < 20 && !list.includes(v)) list.push(v);
  };
  for (const b of [s.load, ...s.buckets]) {
    for (const c of b.consoles) add(out.consoles, c);
    for (const x of b.blocked) {
      if (x.kind === "file") add(out.files, x.uri);
      else if (x.kind === "net") add(out.nets, x.uri);
      else if (x.kind === "frame") add(out.frames, x.uri);
    }
  }
  return out;
}

/** 檢查的結果給 AI 讀（沒有問題時空字串） */
export function checkReport(c: InteractiveCheck): string {
  const lines: string[] = [];
  if (!c.ready) lines.push("網頁 3 秒內沒有載入完成（程式可能卡住、太慢，或在等不會來的東西）。");
  if (c.errors.length) lines.push(`執行錯誤：\n${c.errors.map((e) => `  - ${e}`).join("\n")}`);
  if (c.files.length) lines.push(`引用了旁邊的檔案（沒有載入；互動網頁要是單一檔案，圖片用 data: 網址或用程式畫）：${c.files.join("、")}`);
  if (c.frames.length) lines.push(`用到互動網頁不能用的東西（已拿掉或擋下：子框架、shadow DOM、document.write、預先連線的 <link> 會把資料送出去；javascript: 網址、執行時才建的 <script> 不會執行）：${c.frames.join("、")}；請直接寫在這一頁裡（程式寫在網頁原本的 <script>，按鈕用 onclick 或 addEventListener）`);
  if (c.nets.length) lines.push(`想連網（已擋下；不能從網路載入，Three.js 等請照指引 import App 內附的）：${c.nets.join("、")}`);
  if (c.consoles.length) lines.push(`console.error：\n${c.consoles.map((e) => `  - ${e}`).join("\n")}`);
  if (c.autoplay) lines.push(autoplayReport(c.autoplay));
  return lines.join("\n");
}
