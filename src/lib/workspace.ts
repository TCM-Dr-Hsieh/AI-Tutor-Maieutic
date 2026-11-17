/**
 * 刷題紀錄（session）與工作區。
 *
 * 每一題可以有多個刷題紀錄（例如「王曉明第一刷」「林妹妹第5刷」），可以新增、切換、改名、刪除。
 * 每個刷題紀錄是一個獨立的工作區：白板 Markdown、圖檔、diff 點、AI 對話。存在 IndexedDB。
 * 之後包成 Tauri App 時，改成寫進玩家的資料夾（每個刷題紀錄一個資料夾：note.md + figures/ + history.json）。
 *
 * 多分頁保護：
 * - 工作區帶版本號 rev。儲存時在同一個 IndexedDB 交易裡比對版本號；別的分頁已經存過較新的版本時不覆寫，
 *   改回報衝突（畫面提示：重新載入，或把這裡的內容另存成新的一刷）。
 * - 內容沒有變化就不儲存，只是切換題目或分頁不會推進版本號。
 * - 刪除的刷題紀錄留下刪除標記，別的分頁晚到的儲存、AI 回覆都不會讓它復活。
 * - 刪除整題時也留下整題的刪除標記：舊分頁開著、從來沒存過的空白刷題紀錄也寫不進去，清單不會被重建。
 * - 索引的新增、改名、刪除都套用在資料庫裡的最新索引上，不會用舊清單蓋掉別的分頁的修改。
 */
import { createStore, del, get, getMany, keys, promisifyRequest, set, setMany, type UseStore } from "idb-keyval";
import JSZip from "jszip";
import type { Checkpoint } from "./history";

export interface ChatMessage {
  id: string;
  role: "user" | "assistant" | "system";
  text: string;
  time: string;
  mode?: string;
  /** agent 這一輪做了哪些事（給玩家展開看） */
  trace?: AgentTraceItem[];
  /** agent 這一輪實際完成的動作摘要（下一輪給 agent 當記憶） */
  actions?: string[];
  error?: boolean;
}

export interface AgentTraceItem {
  kind: "thinking" | "tool" | "observation" | "error";
  title: string;
  detail?: string;
}

export interface Workspace {
  problemId: string;
  sessionId: string;
  markdown: string;
  figures: Record<string, string>; // 路徑 → SVG 文字
  checkpoints: Checkpoint[];
  chat: ChatMessage[];
  updatedAt: string;
  /** 儲存版本號：每存一次 +1，用來偵測別的分頁是否改過 */
  rev?: number;
}

// ---------------------------------------------------------------------------
// 刷題紀錄索引（純函式，方便測試）
// ---------------------------------------------------------------------------

export interface SessionMeta {
  id: string;
  name: string;
  createdAt: string;
}

export interface SessionIndex {
  activeId: string;
  sessions: SessionMeta[];
}

/** 下一個預設名稱：「第 N 刷」，N 取現有「第 N 刷」中最大的 +1。 */
export function nextSessionName(sessions: SessionMeta[]): string {
  let max = 0;
  for (const s of sessions) {
    const m = /^第\s*(\d+)\s*刷$/.exec(s.name.trim());
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `第 ${Math.max(max, sessions.length) + 1} 刷`;
}

/** 另存的名稱：「原名稱（另存）」；清單上已經有同名的，改成「原名稱（另存 2）」「（另存 3）」…，看得出哪一份是新的 */
export function copyName(sessions: SessionMeta[], oldName: string): string {
  const base = oldName.replace(/（另存(?: \d+)?）$/, "");
  const taken = new Set(sessions.map((s) => s.name));
  if (!taken.has(`${base}（另存）`)) return `${base}（另存）`;
  let n = 2;
  while (taken.has(`${base}（另存 ${n}）`)) n++;
  return `${base}（另存 ${n}）`;
}

export function addSession(index: SessionIndex | null, name?: string, id = uid()): SessionIndex {
  const sessions = index?.sessions ?? [];
  const meta: SessionMeta = { id, name: (name ?? "").trim() || nextSessionName(sessions), createdAt: new Date().toISOString() };
  return { activeId: id, sessions: [...sessions, meta] };
}

export function renameSessionIn(index: SessionIndex, id: string, name: string): SessionIndex {
  const clean = name.trim().slice(0, 40);
  if (!clean) return index;
  return { ...index, sessions: index.sessions.map((s) => (s.id === id ? { ...s, name: clean } : s)) };
}

/** 刪除後若刪的是目前的紀錄，改用最後一個；全部刪光時回傳 null（呼叫端要再建一個新的）。 */
export function removeSessionFrom(index: SessionIndex, id: string): SessionIndex | null {
  const sessions = index.sessions.filter((s) => s.id !== id);
  if (sessions.length === 0) return null;
  const activeId = index.activeId === id ? sessions[sessions.length - 1].id : index.activeId;
  return { activeId, sessions };
}

/** 把索引裡沒有、但資料庫裡還在的工作區加回索引（命名「復原的紀錄 N」）。 */
export function adoptOrphans(index: SessionIndex, orphans: Array<{ id: string; createdAt?: string }>): SessionIndex {
  const known = new Set(index.sessions.map((s) => s.id));
  let n = 0;
  const added: SessionMeta[] = [];
  for (const o of orphans) {
    if (known.has(o.id)) continue;
    n++;
    added.push({ id: o.id, name: `復原的紀錄 ${n}`, createdAt: o.createdAt ?? new Date().toISOString() });
  }
  return added.length ? { ...index, sessions: [...index.sessions, ...added] } : index;
}

// ---------------------------------------------------------------------------
// 儲存規則（純函式，方便測試）
// ---------------------------------------------------------------------------

/** 刪除的刷題紀錄留下的標記：別的分頁晚到的儲存或 AI 回覆看到它就不寫入，紀錄不會復活 */
export interface Tombstone {
  deleted: true;
  deletedAt: string;
}

export type StoredWorkspace = Workspace | Tombstone;

export function isTombstone(v: unknown): v is Tombstone {
  return !!v && typeof v === "object" && (v as Tombstone).deleted === true;
}

/** 整題已被刪除（匯入的題目在別的分頁被刪掉） */
export class ProblemDeletedError extends Error {
  constructor() {
    super("這一題已經在另一個分頁或視窗被刪除");
    this.name = "ProblemDeletedError";
  }
}

export type SaveResult = { ok: true; rev: number } | { ok: false; reason: "conflict" | "deleted" | "problemDeleted"; storedRev?: number };

/**
 * 決定這次儲存要不要寫入。baseRev 是這個分頁上次讀到／存下的版本號。
 * - 整題已被刪除：不寫入（包括從來沒存過的空白刷題紀錄）
 * - 這一刷已刪除（有刪除標記；或這個分頁存過、資料卻不見了）：不寫入
 * - 資料庫的版本號跟 baseRev 不同（別的分頁存過）：不寫入，回報衝突
 */
export function decideSave(
  old: StoredWorkspace | undefined,
  ws: Workspace,
  baseRev: number,
  now = new Date().toISOString(),
  problemDeleted = false,
): { next?: Workspace; result: SaveResult } {
  if (problemDeleted) return { result: { ok: false, reason: "problemDeleted" } };
  if (isTombstone(old) || (!old && baseRev > 0)) return { result: { ok: false, reason: "deleted" } };
  const storedRev = old?.rev ?? 0;
  if (old && storedRev !== baseRev) return { result: { ok: false, reason: "conflict", storedRev } };
  return { next: { ...ws, rev: baseRev + 1, updatedAt: now }, result: { ok: true, rev: baseRev + 1 } };
}

/** 直接在資料庫的工作區加一則對話；紀錄不存在或已刪除時不寫入 */
export function decideAppendChat(old: StoredWorkspace | undefined, msg: ChatMessage, now = new Date().toISOString()): Workspace | undefined {
  if (!old || isTombstone(old)) return undefined;
  return { ...old, chat: [...old.chat, msg], rev: (old.rev ?? 0) + 1, updatedAt: now };
}

/** 整理索引：拿掉已刪除的紀錄、加回資料庫裡有但索引沒有的紀錄、確保 activeId 有效 */
export function repairIndex(index: SessionIndex, stored: Map<string, StoredWorkspace | undefined>): SessionIndex {
  let out: SessionIndex = { ...index, sessions: index.sessions.filter((s) => !isTombstone(stored.get(s.id))) };
  const orphans = [...stored]
    .filter(([id, v]) => v && !isTombstone(v) && !out.sessions.some((s) => s.id === id))
    .map(([id, v]) => ({ id, createdAt: (v as Workspace).updatedAt }));
  out = adoptOrphans(out, orphans);
  if (out.sessions.length === 0) out = addSession(null, "第 1 刷");
  if (!out.sessions.some((s) => s.id === out.activeId)) out = { ...out, activeId: out.sessions[out.sessions.length - 1].id };
  return out;
}

/** 這一份工作區的內容指紋：沒有變化就不必儲存（避免沒改任何東西也推進版本號，讓別的分頁誤判衝突） */
export function contentSignature(ws: Pick<Workspace, "markdown" | "checkpoints" | "chat" | "figures">): string {
  const lastCp = ws.checkpoints[ws.checkpoints.length - 1];
  const lastMsg = ws.chat[ws.chat.length - 1];
  return [ws.markdown, ws.checkpoints.length, lastCp?.seq ?? 0, ws.chat.length, lastMsg?.id ?? "", Object.keys(ws.figures).length].join("\u0000");
}

/** 舊版（還沒有刷題紀錄時）的單一工作區 */
export type LegacyWorkspace = Omit<Workspace, "sessionId">;

/**
 * 舊版資料搬家的決定（在同一個交易裡讀出刪除標記、索引、舊資料之後呼叫）：
 * - 整題已被刪除：不寫入
 * - 別的分頁已經搬過（索引已存在）：用那份索引
 * - 否則把舊資料寫成「第 1 刷」、寫索引、刪掉舊資料（writes 的值為 null 代表刪除）
 */
export function decideMigration(
  problemId: string,
  mark: unknown,
  index: SessionIndex | undefined,
  legacy: LegacyWorkspace | undefined,
  fresh: SessionIndex,
): { deleted: boolean; index: SessionIndex; writes: Array<[string, unknown]> } {
  if (isTombstone(mark)) return { deleted: true, index: fresh, writes: [] };
  if (index?.sessions?.length) return { deleted: false, index, writes: [] };
  if (!legacy) return { deleted: false, index: fresh, writes: [] };
  const id = fresh.activeId;
  const migrated: SessionIndex = {
    ...fresh,
    sessions: fresh.sessions.map((s) => (s.id === id ? { ...s, createdAt: legacy.updatedAt ?? s.createdAt } : s)),
  };
  return {
    deleted: false,
    index: migrated,
    writes: [
      [wsKey(problemId, id), { ...legacy, problemId, sessionId: id, rev: 1 }],
      [indexKey(problemId), migrated],
      [legacyKey(problemId), null],
    ],
  };
}

// ---------------------------------------------------------------------------
// 儲存（IndexedDB）
// ---------------------------------------------------------------------------

const indexKey = (problemId: string) => `sessions.v1:${problemId}`;
const wsPrefix = (problemId: string) => `ws.v2:${problemId}::`;
const wsKey = (problemId: string, sessionId: string) => `${wsPrefix(problemId)}${sessionId}`;
const legacyKey = (problemId: string) => `ws.v1:${problemId}`;
/** 整題的刪除標記：有它就不再為這一題寫入任何資料 */
const problemDeletedKey = (problemId: string) => `problem.deleted:${problemId}`;

let kvStore: UseStore | null = null;
/** 與 idb-keyval 預設相同的資料庫；用來在同一個交易裡「讀取 → 判斷 → 寫入」 */
const kv = () => (kvStore ??= createStore("keyval-store", "keyval"));

/** transact 的 decide 回傳這個值代表「刪掉這個鍵」 */
const REMOVE = Symbol("remove");

/**
 * 在同一個交易裡讀出幾個鍵的值、決定要寫入什麼（別的分頁插不進來）。
 * decide 回傳要寫入的 [鍵, 值]（值為 REMOVE 代表刪除）；不回傳代表不寫入。
 */
function transact(readKeys: string[], decide: (values: unknown[]) => Array<[string, unknown]> | void): Promise<void> {
  return kv()("readwrite", (s) => {
    const values: unknown[] = new Array(readKeys.length);
    let left = readKeys.length;
    readKeys.forEach((key, i) => {
      const req = s.get(key);
      req.onsuccess = () => {
        values[i] = req.result;
        if (--left > 0) return;
        for (const [k, v] of decide(values) ?? []) {
          if (v === REMOVE) s.delete(k);
          else s.put(v, k);
        }
      };
    });
    return promisifyRequest(s.transaction);
  });
}

export function emptyWorkspace(problemId: string, sessionId: string): Workspace {
  return { problemId, sessionId, markdown: "", figures: {}, checkpoints: [], chat: [], updatedAt: new Date().toISOString(), rev: 0 };
}

const inflight = new Map<string, Promise<SessionIndex>>();

/** 讀取某題的刷題紀錄索引；沒有的話建立「第 1 刷」（並把舊版的單一工作區搬進去）。 */
export function loadSessionIndex(problemId: string): Promise<SessionIndex> {
  // 同一題同時被讀兩次（例如 React 開發模式重複執行 effect）時共用同一個結果，避免建立兩個「第 1 刷」
  const hit = inflight.get(problemId);
  if (hit) return hit;
  const p = readOrCreateIndex(problemId).finally(() => inflight.delete(problemId));
  inflight.set(problemId, p);
  return p;
}

async function readOrCreateIndex(problemId: string): Promise<SessionIndex> {
  if (isTombstone(await get(problemDeletedKey(problemId)))) throw new ProblemDeletedError();
  let index = (await get(indexKey(problemId))) as SessionIndex | undefined;
  if (!index || !index.sessions?.length) {
    const fresh = addSession(null, "第 1 刷");
    index = fresh;
    if (await get(legacyKey(problemId))) {
      // 舊版的單一工作區搬進「第 1 刷」：確認刪除標記、寫工作區與索引、刪舊資料，全部在同一個交易裡。
      // 別的分頁不能在中間把整題刪掉（否則搬家會把已刪除的筆記寫回去）
      let deleted = false;
      await transact([problemDeletedKey(problemId), indexKey(problemId), legacyKey(problemId)], ([mark, rawIndex, legacy]) => {
        const d = decideMigration(problemId, mark, rawIndex as SessionIndex | undefined, legacy as LegacyWorkspace | undefined, fresh);
        deleted = d.deleted;
        index = d.index;
        if (d.writes.length) return d.writes.map(([k, v]) => [k, v === null ? REMOVE : v]);
      });
      if (deleted) throw new ProblemDeletedError();
    }
  }
  // 對照資料庫裡實際的工作區：拿掉別的分頁刪除的紀錄，加回索引漏掉的紀錄
  const prefix = wsPrefix(problemId);
  const wsKeys = ((await keys()) as IDBValidKey[]).filter((k): k is string => typeof k === "string" && k.startsWith(prefix));
  const values = (await getMany(wsKeys)) as Array<StoredWorkspace | undefined>;
  const stored = new Map(wsKeys.map((k, i) => [k.slice(prefix.length), values[i]]));
  let result = repairIndex(index, stored);
  const base = index;
  let deleted = false;
  await transact([indexKey(problemId), problemDeletedKey(problemId)], ([raw, mark]) => {
    if (isTombstone(mark)) {
      deleted = true;
      return;
    }
    // 以資料庫裡最新的索引為準再整理一次（期間別的分頁可能新增了紀錄）
    const cur = raw as SessionIndex | undefined;
    result = repairIndex(cur?.sessions?.length ? cur : base, stored);
    if (JSON.stringify(result) !== JSON.stringify(cur)) return [[indexKey(problemId), result]];
  });
  if (deleted) throw new ProblemDeletedError();
  return result;
}

/**
 * 修改刷題紀錄索引：在同一個交易裡讀出資料庫的最新索引再套用 change，
 * 不會用這個分頁的舊清單蓋掉別的分頁剛做的新增、改名、刪除。整題已被刪除時丟出 ProblemDeletedError。
 */
export async function updateSessionIndex(problemId: string, fallback: SessionIndex, change: (index: SessionIndex) => SessionIndex): Promise<SessionIndex> {
  let result = change(fallback);
  let deleted = false;
  await transact([indexKey(problemId), problemDeletedKey(problemId)], ([raw, mark]) => {
    if (isTombstone(mark)) {
      deleted = true;
      return;
    }
    const cur = raw as SessionIndex | undefined;
    result = change(cur?.sessions?.length ? cur : fallback);
    return [[indexKey(problemId), result]];
  });
  if (deleted) throw new ProblemDeletedError();
  return result;
}

/** 讀取工作區；這一刷已被刪除（例如在別的分頁）時回傳 null */
export async function loadWorkspace(problemId: string, sessionId: string): Promise<Workspace | null> {
  const ws = (await get(wsKey(problemId, sessionId))) as StoredWorkspace | undefined;
  if (isTombstone(ws)) return null;
  return ws ? { ...emptyWorkspace(problemId, sessionId), ...ws, problemId, sessionId, rev: ws.rev ?? 0 } : emptyWorkspace(problemId, sessionId);
}

/** 儲存工作區（版本號檢查與寫入在同一個交易裡）。 */
export async function saveWorkspace(ws: Workspace, baseRev: number): Promise<SaveResult> {
  let result: SaveResult = { ok: false, reason: "conflict" };
  const key = wsKey(ws.problemId, ws.sessionId);
  await transact([key, problemDeletedKey(ws.problemId)], ([old, mark]) => {
    const d = decideSave(old as StoredWorkspace | undefined, ws, baseRev, undefined, isTombstone(mark));
    result = d.result;
    if (d.next) return [[key, d.next]];
  });
  return result;
}

/** 不經過畫面、直接在資料庫裡的工作區加一則對話（AI 回覆時，畫面已經切到別的刷題紀錄的情況）。 */
export async function appendChatInStorage(problemId: string, sessionId: string, msg: ChatMessage): Promise<void> {
  const key = wsKey(problemId, sessionId);
  await transact([key, problemDeletedKey(problemId)], ([old, mark]) => {
    if (isTombstone(mark)) return;
    const next = decideAppendChat(old as StoredWorkspace | undefined, msg);
    if (next) return [[key, next]];
  });
}

/** 刪除一刷：留下刪除標記（不是直接刪掉），別的分頁就無法再把它存回來。 */
export async function deleteWorkspace(problemId: string, sessionId: string): Promise<void> {
  const mark: Tombstone = { deleted: true, deletedAt: new Date().toISOString() };
  await set(wsKey(problemId, sessionId), mark);
}

/**
 * 刪除整題的資料（匯入的題目被刪除時）：先寫整題的刪除標記（之後任何分頁都不能再替這一題寫入，
 * 包括還沒存過的空白刷題紀錄），再把每一刷標成已刪除、刪掉索引。
 */
export async function deleteProblemData(problemId: string): Promise<void> {
  const mark: Tombstone = { deleted: true, deletedAt: new Date().toISOString() };
  await set(problemDeletedKey(problemId), mark);
  const prefix = wsPrefix(problemId);
  const wsKeys = ((await keys()) as IDBValidKey[]).filter((k): k is string => typeof k === "string" && k.startsWith(prefix));
  await setMany(wsKeys.map((k) => [k, mark]));
  await del(indexKey(problemId));
  await del(legacyKey(problemId));
}

// ---------------------------------------------------------------------------
// 匯出
// ---------------------------------------------------------------------------

/** 白板內容（含所有歷史快照）引用到的圖檔路徑 */
export function referencedFigures(ws: Pick<Workspace, "markdown" | "checkpoints" | "figures">): string[] {
  const texts = [ws.markdown, ...ws.checkpoints.map((c) => c.text)];
  return Object.keys(ws.figures).filter((path) => texts.some((t) => t.includes(path)));
}

/** 匯出成 zip：note.md + figures/*.svg（含歷史版本用到的圖）+ history.json + chat.json */
export async function exportWorkspaceZip(ws: Workspace, title: string): Promise<Blob> {
  const zip = new JSZip();
  zip.file("note.md", ws.markdown);
  for (const path of referencedFigures(ws)) zip.file(path, ws.figures[path]);
  zip.file("history.json", JSON.stringify(ws.checkpoints, null, 2));
  zip.file("chat.json", JSON.stringify(ws.chat, null, 2));
  zip.file("README.txt", `${title}\n\nnote.md 是白板內容；figures/ 是圖檔（SVG，內嵌可重新編輯的資料，含歷史版本用到的圖）；history.json 是每個 diff 點的完整快照與來源。\n`);
  return zip.generateAsync({ type: "blob" });
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/** 檔名用：去掉 Windows / macOS 不允許的字元 */
export function safeFileName(s: string): string {
  return s.replace(/[\\/:*?"<>|]+/g, "_").trim() || "note";
}

export function uid(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}
