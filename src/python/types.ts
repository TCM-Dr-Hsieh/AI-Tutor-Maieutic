// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * Python 資料分析（SPEC §12.9）給 AI 工具用的介面：家教、總導師的白板工具（agent/tools.ts）透過它
 * 執行程式、依編號拿結果；實作在 python/access.ts（存結果、產生的檔案、對話資料夾）。
 */

/** 結果編號的樣子：<順序>-<隨機 6 碼>（例如 3-k7q2m9） */
export const RESULT_ID_RE = /^\d+-[0-9a-z]{6}$/;

/** 一份結果：表格或圖（編號在這個對話裡一直有效，不會重複） */
export interface PythonResultRecord {
  /** <順序>-<隨機 6 碼>（例如 3-k7q2m9；python/access.ts 的 uniqueId） */
  id: string;
  kind: "table" | "figure";
  title: string;
  /** 表格：表頭與各列的文字（純文字；放上白板時由 App 產生 Markdown 表格，python/table.ts） */
  header?: string[];
  cells?: string[][];
  /** 圖：SVG */
  svg?: string;
  /** 產生它的程式與用到的檔案、時間（記下怎麼來的） */
  code: string;
  files: string[];
  time: string;
}

export interface PythonToolOutcome {
  ok: boolean;
  content: string;
  summary: string;
  images?: Array<{ label: string; dataUrl: string }>;
}

export interface PythonAccess {
  /** run_python：執行並回傳給模型看的結果 */
  run(args: Record<string, unknown>): Promise<PythonToolOutcome>;
  /** insert_result：依編號拿到結果（沒有、編號的樣子不對時 undefined；讀不到、壞掉時丟出錯誤） */
  result(id: string): Promise<PythonResultRecord | undefined>;
  /** 每輪最多執行幾次（設定） */
  maxRuns(): number;
}
