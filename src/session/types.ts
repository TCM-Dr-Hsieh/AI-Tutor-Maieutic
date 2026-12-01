// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/** Session（教學筆記、經典題目）與每一刷（attempt）的型別。 */
import type { Attachment } from "../attach/types";
import type { SimLog } from "../interactive/reports";
import type { Checkpoint } from "../lib/history";
import type { AssessmentRecord } from "./analytics";
import type { Annotations, MarkSeverity, MarkType } from "./annotations";
import type { CoverageResult } from "./coverage";
import type { QuizRecord, QuizResult } from "./quiz";

export type SessionKind = "notes" | "problem";

/** 一個 session：某一講的教學筆記，或某一題。 */
export interface SessionRef {
  kind: SessionKind;
  /** lecture 的節點路徑：overview、ch01/intro、ch01/s01 */
  node: string;
  /** 題目 id（kind = problem） */
  pid?: string;
}

/**
 * 存放位置：projects/<id>/sessions/<sessionKey>/
 * 教學筆記 = <節點>/notes；題目 = <節點>/problems/<題目 id>（題目 id 剛好叫 notes 也不會撞名）
 */
export function sessionKey(s: SessionRef): string {
  return s.kind === "notes" ? `${s.node}/notes` : `${s.node}/problems/${s.pid}`;
}

export interface AgentTraceItem {
  kind: "thinking" | "tool" | "observation" | "error";
  title: string;
  detail?: string;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant" | "system";
  text: string;
  time: string;
  mode?: string;
  /** agent 這一輪做了哪些事（給學生展開看） */
  trace?: AgentTraceItem[];
  /** agent 這一輪實際完成的動作摘要（下一輪給 agent 當記憶） */
  actions?: string[];
  /** Python 這一輪產生的檔案（對話資料夾 outputs/ 裡的相對路徑；可以下載，SPEC §12.9） */
  outputs?: string[];
  error?: boolean;
  /** 這一則是評分結果：在對話裡顯示成卡片（同一份也寫進評分紀錄） */
  assessment?: AssessmentRecord;
  /** 這一則附了紅筆批改的結果：在對話裡顯示成卡片，點一下跳到那一行 */
  redPen?: RedPenSummary;
  /** 嚴格模式：這一輪寫白板經過幾次審查（通過、沒通過、審查員出錯） */
  review?: { checked: number; passed: number; rejected: number; errors: number };
  /** 口試的訊息：學生的回答（answer）、口試官的題目／回饋／摘要（examiner） */
  quiz?: { id: string; n: number; kind: "answer" | "examiner"; result?: QuizResult; done?: boolean };
  /** 這一輪被學生按 ⏹ 手動停止（trace、actions 是停止前已經完成的部分） */
  stopped?: boolean;
  /** 這一輪的步驟用完了：text 是 App 自己的「步驟用完了」，不是 AI 寫的（評分判斷有沒有真的用到這個模式） */
  exhausted?: boolean;
  /** 學生這一則訊息附上的圖片、文件、手寫圖（SPEC §12.6） */
  attachments?: Attachment[];
  /** 送出時一起帶給 AI 的互動模擬紀錄（SPEC §9.3） */
  simLog?: SimLog;
  /** 學習總導師這一輪寫入的學習者畫像（append：追加的內容；summarize：整理後的全文） */
  profile?: Array<{ mode: "append" | "summarize"; text: string; before: number; after: number }>;
}

/** 對話裡的紅筆批改摘要（批改當時的快照；點選時用 id 找白板上目前的位置） */
export interface RedPenSummary {
  runId: string;
  trigger: "button" | "agent" | "assess";
  items: Array<{ id: string; type: MarkType; severity?: MarkSeverity; line: number; quote: string; comment: string; suggestion?: string | null }>;
}

export interface AttemptMeta {
  id: string;
  name: string;
  createdAt: string;
  /** 刪除標記：保留在清單裡（同步時避免被別台裝置的舊資料復活），畫面上不顯示 */
  deleted?: boolean;
  deletedAt?: string;
}

export interface AttemptIndex {
  attempts: AttemptMeta[];
  /** 上次開啟的那一刷 */
  lastId?: string;
}

/**
 * 白板的復原紀錄（undo.json；SPEC §8，2026-11-21 桌面版實測：關掉程式再打開就不能復原）。
 * history 是 CodeMirror 的歷史（historyField 的 JSON）；docLength、docHash 是它所屬的白板內容，
 * 打開時和 note.md 一樣才套用（檔案被別的程式改過就不套用，從空的紀錄開始）。
 */
export interface UndoSnapshot {
  version: 1;
  docLength: number;
  docHash: string;
  history: unknown;
  /**
   * 寫進 undo.json 時這一刷的版本號（和同一次存檔寫進 meta.json 的一樣）。打開時要和 meta.json 一樣才套用：
   * 某一次只有 undo.json 沒寫成功時，留下的舊檔版本號比較舊，不會被套用——就算白板文字剛好一樣（審查第 2 輪）。
   * 畫面上的快照（還沒寫進檔案）沒有這個欄位
   */
  rev?: number;
  /**
   * 復原紀錄每一步拿掉的行（[文字, 來源, seq, 復原這一步時放回的位置]，一步一個，和 history 的步數一樣）：重新打開後
   * 復原、重做放回的行照這個找回原作者（第 43 輪審查）。沒有、對不上時放回的行照這段文字最近的作者
   */
  lines?: { undo: [string, string, number, number][][]; redo: [string, string, number, number][][] };
}

export interface Attempt {
  id: string;
  markdown: string;
  /** 圖檔：白板裡的路徑（figures/xxx.svg）→ SVG 文字 */
  figures: Record<string, string>;
  checkpoints: Checkpoint[];
  chat: ChatMessage[];
  /** 紅筆批改（annotations.json） */
  annotations: Annotations;
  /** 最近一次涵蓋度檢查（coverage.json；只有教學筆記） */
  coverage: CoverageResult | null;
  /** 口試紀錄（quizzes.json） */
  quizzes: QuizRecord[];
  /** 白板的復原紀錄（undo.json）；沒有存過是 undefined */
  undo?: UndoSnapshot;
  updatedAt: string;
  /** 儲存版本號（同步時判斷衝突用） */
  rev: number;
  /** 讀取時的提醒（例如某個檔案內容壞掉、已經備份）：畫面顯示，不存檔 */
  loadNotices?: string[];
  /** 版本檔（meta.json）內容壞掉，磁碟上的版本未知：有待存稿就直接恢復（不存檔） */
  revUnknown?: boolean;
}
