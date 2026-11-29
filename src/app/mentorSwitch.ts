// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 切到學習總導師的對話（點「學習總導師」、側邊欄點對話、＋ 新對話、報告）：先存好白板，存好時這次切換還算數才切。
 * App 傳入存白板、讀清單、拿掉新對話、換畫面的方法；這裡只管順序（第 66 輪審查）：
 * - 等白板存檔的時候使用者換了畫面、開始了 AI 家教：這次切換不算數，不切走（原本舊的切換把後來開始的 AI 回合切掉）；
 * - 先存好白板再建立新對話（等存檔時又打的字也先存）；建立之後再存一次才切，存不成功、不算數時拿掉剛建立的對話
 *   （從來沒打開過），不留一則空白對話；
 * - 一次做一個（serialChain）：剛建立、還沒切過去的對話不會被另一個切換搶先打開，存不成功時才拿得掉；
 * - 切過去的那一刻再看一次對話還在不在（等存檔時被刪掉的不切過去，也不寫成上次打開的）。
 */
import type { ConversationMeta } from "../mentor/store";

/** 白板的存檔（SessionHandle 的一部分） */
export interface BoardSaver {
  /** 收進打字中的內容；有沒存的就排一筆存檔，沒有就回傳最後一筆 */
  flush(): Promise<void>;
  pending(): boolean;
  /** 已經排進佇列的存檔筆數（自動存檔也算） */
  saves(): number;
}

/**
 * 離開白板前存好：存到沒有新修改、也沒有還沒等到的存檔為止。等的時候又打的字、自動存檔又排進去的那一筆都要等到
 * （第 66 輪審查：原本只等自己排的那一筆，自動存檔的第二筆還在排隊就切走，遇到檔案鎖只留在待存稿）；
 * 一直有新的修改就一直等，沒有次數上限。存不成功就丟出錯誤（留在白板上、畫面顯示原因）。
 * 等的時候已經換到別的白板：不替新的白板存（這次切換也已經不算數）。
 * 有沒存的卻排不進去（白板還沒讀好、接手的內容還不能存）：等最後一筆就停，不空轉
 */
export async function flushUntilClean(current: () => BoardSaver | null): Promise<void> {
  const h = current();
  if (!h) return;
  /** 已經等到的最後一筆是第幾筆 */
  let waited = -1;
  for (;;) {
    const before = h.saves();
    const job = h.flush();
    const latest = h.saves();
    if (latest === before && h.pending()) {
      await job;
      return;
    }
    // 最後一筆已經等過，之後沒有新修改、也沒有新排進去的：全部存好了
    if (latest === waited) return;
    await job;
    if (current() !== h) return;
    waited = latest;
  }
}

/** 一次做一個：前一個做完（成功或失敗）才開始下一個 */
export function serialChain(): (job: () => Promise<void>) => Promise<void> {
  let tail: Promise<unknown> = Promise.resolve();
  return (job) => {
    const p = tail.then(job, job);
    tail = p.catch(() => undefined);
    return p;
  };
}

export interface MentorSwitchDeps {
  /** 存好目前的白板（存不成功丟出錯誤） */
  flushBoard(): Promise<void>;
  /** 重讀對話清單（畫面上的清單一起更新） */
  reload(): Promise<{ list: ConversationMeta[]; lastId?: string }>;
  /** 這則對話現在還在清單上、沒有正在刪除（最近一次讀到的清單；切過去之前的最後一關） */
  listed(id: string): boolean;
  /** 拿掉剛建立、從來沒打開過的對話 */
  discard(id: string): Promise<void>;
  /** 換到這則對話；created：剛建立的 */
  show(id: string, created: boolean): void;
}

/**
 * 讀回來的對話清單放到畫面上（第 66 輪審查：刪除前讀到的舊清單比較晚回來，已刪的對話又出現在側邊欄、開成可編輯的白板）：
 * - 比較晚開始讀的已經放上去了，比較早開始讀的晚回來就不蓋掉（照開始讀的順序）；
 * - 刪掉的（removed）不管哪一次讀到都不放上去。
 * start() 在開始讀之前呼叫，finish() 回傳拿掉刪掉的之後的清單（不管有沒有放上去）
 */
export function listApplier<T extends { id: string }>(removed: () => ReadonlySet<string>, apply: (list: T[]) => void) {
  let started = 0;
  let applied = 0;
  return {
    start: () => ++started,
    finish(seq: number, list: T[]): T[] {
      const gone = removed();
      const shown = list.filter((c) => !gone.has(c.id));
      if (seq > applied) {
        applied = seq;
        apply(shown);
      }
      return shown;
    },
  };
}

/** 這一次切換還算數嗎（從按下去起畫面沒有換、AI 沒有開始工作） */
export type StillValid = () => boolean;

/** 存好白板之後，這次切換還算數、對話也還在（沒在等的時候被刪掉）才切 */
function showIfStill(deps: MentorSwitchDeps, id: string, valid: StillValid, created: boolean): boolean {
  if (!valid() || !deps.listed(id)) return false;
  deps.show(id, created);
  return true;
}

/** 打開一則既有的對話：還在清單上才開（排在前面的切換可能拿掉了剛建立的那一則；等存檔時被刪掉的也不開） */
export async function openExistingConversation(deps: MentorSwitchDeps, id: string, valid: StillValid): Promise<void> {
  if (!valid()) return;
  await deps.reload();
  if (!deps.listed(id)) return;
  await deps.flushBoard();
  showIfStill(deps, id, valid, false);
}

/** 建立一則新對話並切過去。create 回傳 undefined：沒有建立（清單已經有對話），改開上次的那一則 */
export async function openNewConversation(deps: MentorSwitchDeps, create: () => Promise<ConversationMeta | undefined>, valid: StillValid): Promise<void> {
  if (!valid()) return;
  await deps.flushBoard();
  if (!valid()) return;
  const c = await create();
  if (!c) {
    const { list, lastId } = await deps.reload();
    if (!list.length) return;
    await deps.flushBoard();
    showIfStill(deps, lastId ?? list[0].id, valid, false);
    return;
  }
  let shown = false;
  try {
    await deps.reload();
    await deps.flushBoard();
    shown = showIfStill(deps, c.id, valid, true);
  } finally {
    if (!shown) {
      await deps.discard(c.id).catch(() => undefined);
      await deps.reload().catch(() => undefined);
    }
  }
}

/**
 * 刪掉開著的那則對話之後換到別則（也排在 serialChain 裡：第 66 輪審查）。
 * 排在前面、還在等存檔的切換先做完；刪掉的那則已經不在畫面上（前面的切換換走了）就不動。
 * 原本刪除後直接換到清單最上面那則：剛建立、還沒確定的新對話被它打開，原本的請求以為「不算數」就把它拿掉，
 * 之後寫的筆記存進了不在清單上的資料夾。
 * 讀不到清單也照樣換走（用最近讀到的清單 known），再丟出讀不到的錯誤：刪掉的白板已經停止存檔，不能留在畫面上讓人繼續寫
 */
export async function leaveDeletedConversation(
  deps: Pick<MentorSwitchDeps, "reload" | "listed">,
  deletedId: string,
  shownId: () => string | null,
  open: (id: string | null) => void,
  known: () => ConversationMeta[] = () => [],
): Promise<void> {
  if (shownId() !== deletedId) return;
  let list: ConversationMeta[];
  let failed: unknown = null;
  try {
    ({ list } = await deps.reload());
  } catch (e) {
    list = known();
    failed = e;
  }
  if (shownId() === deletedId) open(list.find((c) => c.id !== deletedId && deps.listed(c.id))?.id ?? null);
  if (failed) throw failed;
}

/** 點「學習總導師」：打開上次的對話；還沒有對話（而且沒有等著復原的）就建立第一則 */
export async function openMentorConversation(
  deps: MentorSwitchDeps,
  valid: StillValid,
  first: { defer(): Promise<boolean>; create(): Promise<ConversationMeta | undefined> },
): Promise<void> {
  if (!valid()) return;
  const { list, lastId } = await deps.reload();
  if (list.length) {
    await deps.flushBoard();
    showIfStill(deps, lastId ?? list[0].id, valid, false);
    return;
  }
  if (await first.defer()) return;
  await openNewConversation(deps, first.create, valid);
}
