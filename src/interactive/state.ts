// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 互動網頁的存進度（SPEC §9.3）：`wb.save(資料)` → 這個網頁旁邊的 `.state.json`。
 *
 * - 一個網頁一個檔案，裡面照起始值分開記（`entries[起始值]`）。
 * - 訊息一到就記在記憶體；寫進磁碟最多每秒一次（只寫最新的），flush 時馬上寫。
 *   等著寫的那一次排在資料夾的存檔佇列裡（io.run）：關掉 App、刪除這一刷時等存檔就會等到它（最多 1 秒）。
 * - 不是必要的資料（和 undo.json 一樣）：讀不到、壞掉當成沒有；寫不進去不擋存檔、不提醒。
 * - 存的內容是不可信的資料：只交回給同一個網頁的同一個嵌入；每一份最多 100 KB（JSON 文字）。
 */
import { statePathOf } from "./paths";

export const MAX_STATE_BYTES = 100 * 1024;
export const STATE_WRITE_INTERVAL = 1000;

export interface StateIo {
  /** 讀這一刷資料夾裡的檔案（相對路徑）；沒有時 null */
  read(path: string): Promise<string | null>;
  /** 寫檔（在 run 裡面呼叫：不要再排進同一個佇列） */
  write(path: string, text: string): Promise<void>;
  /** 排進資料夾的存檔佇列；沒有時直接執行 */
  run?(job: () => Promise<void>): Promise<void>;
}

interface StateFile {
  v: 1;
  entries: Record<string, unknown>;
}

export type SaveResult = "saved" | "too-large" | "invalid";

export class InteractiveStates {
  /** 每個網頁目前的內容（讀過或改過的） */
  private files = new Map<string, Promise<StateFile>>();
  private dirty = new Set<string>();
  /** 排好、等著寫的那一次 */
  private pending: Promise<void> | null = null;
  /** 叫醒等著寫的那一次（flush） */
  private wake: (() => void) | null = null;
  private lastWrite = Number.NEGATIVE_INFINITY;

  constructor(
    private io: StateIo,
    private now: () => number = () => Date.now(),
  ) {}

  private file(path: string): Promise<StateFile> {
    let f = this.files.get(path);
    if (!f) {
      f = this.io
        .read(statePathOf(path))
        .then((text) => parseStateFile(text))
        .catch(() => ({ v: 1 as const, entries: {} }));
      this.files.set(path, f);
    }
    return f;
  }

  /** 上次存的進度（沒有、壞掉時 null） */
  async load(path: string, key: string): Promise<unknown> {
    const f = await this.file(path);
    return Object.prototype.hasOwnProperty.call(f.entries, key) ? f.entries[key] : null;
  }

  async has(path: string, key: string): Promise<boolean> {
    const f = await this.file(path);
    return Object.prototype.hasOwnProperty.call(f.entries, key);
  }

  /** 網頁送來的進度（JSON 文字） */
  async save(path: string, key: string, json: string): Promise<SaveResult> {
    if (json.length > MAX_STATE_BYTES) return "too-large";
    let data: unknown;
    try {
      data = JSON.parse(json);
    } catch {
      return "invalid";
    }
    const f = await this.file(path);
    f.entries[key] = data;
    this.mark(path);
    return "saved";
  }

  /** 清掉這一個嵌入的進度（↻ 重新開始） */
  async clear(path: string, key: string): Promise<void> {
    const f = await this.file(path);
    if (!Object.prototype.hasOwnProperty.call(f.entries, key)) return;
    delete f.entries[key];
    this.mark(path);
    await this.flush();
  }

  private mark(path: string) {
    this.dirty.add(path);
    if (this.pending) return;
    const wait = Math.max(0, this.lastWrite + STATE_WRITE_INTERVAL - this.now());
    const job = async () => {
      if (wait > 0)
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, wait);
          this.wake = () => {
            clearTimeout(timer);
            resolve();
          };
        });
      this.wake = null;
      this.pending = null;
      await this.writeDirty();
    };
    const run = this.io.run ?? ((j: () => Promise<void>) => j());
    this.pending = run(job).catch(() => {
      // 排不進去（例如這一刷正在刪除）：不是必要的資料，算了
      this.pending = null;
      this.wake = null;
    });
  }

  private async writeDirty(): Promise<void> {
    const paths = [...this.dirty];
    this.dirty.clear();
    if (!paths.length) return;
    this.lastWrite = this.now();
    for (const path of paths) {
      try {
        const f = await this.file(path);
        await this.io.write(statePathOf(path), JSON.stringify(f));
      } catch {
        /* 不是必要的資料：寫不進去就算了（SPEC §9.3） */
      }
    }
  }

  /** 馬上寫（區塊停掉、放大、換刷、關掉 App 時） */
  async flush(): Promise<void> {
    const pending = this.pending;
    if (!pending) return;
    this.wake?.();
    await pending;
  }
}

/** .state.json 的內容；壞掉、形狀不對都當成沒有 */
export function parseStateFile(text: string | null): StateFile {
  const empty: StateFile = { v: 1, entries: {} };
  if (!text) return empty;
  try {
    const j = JSON.parse(text) as { v?: unknown; entries?: unknown };
    if (j?.v !== 1 || !j.entries || typeof j.entries !== "object" || Array.isArray(j.entries)) return empty;
    const entries: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(j.entries as Record<string, unknown>)) {
      if (JSON.stringify(v ?? null).length <= MAX_STATE_BYTES) entries[k] = v;
    }
    return { v: 1, entries };
  } catch {
    return empty;
  }
}
