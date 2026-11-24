/**
 * 混合圖形與 SVG 動畫：第 66 輪審查（docs/review/mixed-shapes.md §74）。
 * 5. [P3] 清單寫入失敗會丟掉還原位置所需的紀錄：legacyDone 在 clearBareDeleted 之前就加了
 *    → 移到成功之後
 * 6. [P3] 一筆舊紀錄暫時讀不到時會提早清除標記：wasLast 合併不完整卻照樣清
 *    → 有讀不到的紀錄時，舊格式的全部不處理也不刪紀錄
 * 7. [P3] 等待復原時自動建立空白對話／一刷，把它寫成 lastId
 *    → hasRecoverableDeleted：清單上有可復原的項目時才暫緩自動建立
 * 8. [協調者] 清單為空且待復原時載入一刷會崩潰（list[list.length-1].id）
 *    → list 為空時安全跳過 retarget
 * 9. [協調者] deferred 判定不完整：唯一紀錄讀不到、list 失敗、處理失敗留紀錄
 *    → 處理完後依各清單路徑追蹤是否有未辦完的紀錄
 * 10. [P3] 已完成的刪除紀錄檔被鎖住會擋住無關的白板入口
 *    → 分離紀錄清除與處理的錯誤；App.tsx 改用 hasRecoverableDeleted 直接看清單
 * 11. [協調者] 紀錄檔連讀都讀不到時 hasUnreadable=true 退回全域旗標
 *    → App.tsx 不依賴 hasPendingRestore，直接看清單上是否有 deleted+資料夾還在
 * 12. [P3] 舊版遺留的 deleted+資料夾（deleting/ 空的）會一直擋住總導師
 *    → 同時要求 hasPendingRestore 和 hasRecoverableDeleted 才暫緩
 * 13. [P3] 啟動後留下的待復原紀錄會漏判（hasPendingRestore 是啟動快照）
 *    → shouldDeferAutoCreate 即時掃描 deleting/
 * 14. [P3] 無關紀錄仍會擋住總導師（讀不到的紀錄被視為指向所有清單）
 *    → shouldDeferAutoCreate 只計入可讀且確認指向該清單的紀錄
 * 15. [P3] 沒有雜湊前綴的舊紀錄（有 mark 和 deletedBy）被鎖住時漏判
 *    → 舊格式分支也用完整檔名比對 deletedBy
 * 16. [P3] 已配對的刪除紀錄（資料夾已搬走）會落入裸 deleted 迴圈，誤擋同清單的其他殘留
 *    → 配對成功但資料夾不在時 continue，不再看其他 deleted 項目
 * 17. [P3] 連點總導師可能建立兩則空白對話（shouldDeferAutoCreate 期間有空隙）
 *    → createConversationIfEmpty 在寫入佇列內原子地檢查＋建立
 * 18. [P2] 首次切到總導師時，存檔衝突會讓白板未存的字無聲消失
 *    → openMentor 建立前先 flush
 * 19. [P3] 教學筆記首次開啟空白時也有重複建立問題
 *    → createAttemptIfEmpty 在佇列內原子地檢查＋建立；cancelled 在建立前檢查
 * 20. [P2] 總導師已有對話時，存檔衝突仍會讓未存文字消失
 *    → openConversation 改為 async，切頁前先 flush（所有入口統一保護）
 * 21. [P3] 開啟請求取消後，仍可能留下空白的第 1 刷
 *    → createAttemptIfEmpty 接受 cancelled 回呼，佇列內寫入前再次檢查
 * 22. [P2] 等待存檔的舊切換會打斷後來開始的 AI 回合（也會把返回專案封面的使用者切走）
 *    → viewSeq + switchGuard：存好時畫面沒換、AI 沒開始才切（mentorSwitch.ts；行為測試在 src/app/mentorSwitch.test.ts）
 * 23. [P3] 首次開啟總導師時，第二次存檔失敗仍會留下空白對話
 *    → flushUntilClean 先存到沒有新修改再建立；建立後存不成功、不算數時 discardNewConversation
 * 24. [P2] 自動存檔還在排隊就切到總導師（連續輸入超過三次存檔也會提早切）
 *    → 白板記下排進佇列的存檔筆數（saves()），flushUntilClean 等到最後一筆、沒有次數上限
 * 25. [P2] 舊專案的刷次清單會卸載新專案的白板
 *    → reloadAttempts 只放到還在畫面上的專案、session；＋ 新的一刷建立後先看還算不算數
 * 26. [P3] 等待切換的對話刪除後，舊請求仍會切過去
 *    → 確認刪除時記下（removingConversations），切過去之前看最近讀到的清單（listed）
 * 27. [P2] 刪除舊對話時，新對話可能在存好筆記後從清單消失（刪除後直接打開最上面那則＝還沒確定的新對話，原本的請求接著拿掉它）
 *    → 刪除後的換走排進 mentorChain（leaveDeletedConversation）；discardNewConversation 開著的不拿掉
 * 28. [P2]「＋ 新的一刷」仍會在自動存檔完成前切走
 *    → newAttempt 建立前、切過去前都用 flushBoard（flushUntilClean）
 * 29. [P2] 刪除成功後，清單讀取失敗會留下仍可編輯的已刪白板
 *    → 刪好就從畫面上的清單拿掉；換走不先等重讀，讀不到也用最近的清單換走（leaveDeletedConversation 的 known）
 * 30. [P2] 刪除後的自動切換會中止剛開始的 AI 回合（等著換走時露出底下的課程白板）
 *    → 總導師指著清單上沒有的對話時顯示「載入中」；等的時候使用者換走了就不再換回總導師
 * 31. [P3] 建立後存檔失敗時，未開啟的空白刷會被記成上次開啟
 *    → createAttempt／createConversation 的 keepLast：真的切過去時才記下
 * 32. [P2] 刪除前讀到的舊清單比較晚回來，已刪的對話又出現、開成可編輯的白板
 *    → reloadConversations 經過 listApplier：照開始讀的順序放上去，刪掉的不再出現
 * 33. [P3] 沒記下上次打開的時（刪掉第二刷之後），keepLast 仍讓新的第三刷變成預設
 *    → keepLast 記下建立前預設打開的那一刷（那一則）
 * 34. [P3] 刪除失敗後，原對話可能一直停在「載入中」（刪除進行中讀回來的清單把它藏起來，失敗後沒再讀）
 *    → 沒刪成時恢復之後再讀一次清單
 */
import { afterEach, describe, expect, it } from "vitest";
import { CONVERSATIONS_INDEX, conversationDir, createConversation, createConversationIfEmpty, deleteConversation, discardNewConversation, listConversations, loadConversation, saveConversation, setLastConversation } from "../mentor/store";
import { createAttempt, createAttemptIfEmpty, deleteAttempt, listAttempts } from "../session/attempts";
import { sessionKey } from "../session/types";
import { forgetUnsavedUnder } from "../session/unsaved";
import { MemoryStore } from "../storage/memory";
import { unblockWritesUnder } from "../storage/saveQueue";
import { finishPendingDeletes, hasPendingRestore, hasRecoverableDeleted, listHash, shouldDeferAutoCreate, PENDING_DIR } from "../storage/trash";

afterEach(() => {
  forgetUnsavedUnder("tutor");
  unblockWritesUnder("tutor");
});
const INDEX = CONVERSATIONS_INDEX;
const OTHER_INDEX = "projects/p1/sessions/notes/index.json";

function controlledStore() {
  const store = new MemoryStore();
  const moveDir = store.moveDir.bind(store);
  const remove = store.remove.bind(store);
  const readBytes = store.readBytes.bind(store);
  const ctl = {
    locked: [] as string[],
    unreadable: [] as string[],
    writeBlocked: [] as string[],
    listBlocked: [] as string[],
  };
  const isLocked = (path: string) => ctl.locked.some((l) => l === path || l.startsWith(`${path}/`) || path.startsWith(`${l}/`));
  store.moveDir = async (from: string, to: string) => {
    if (isLocked(from)) throw new Error("另一個程式正在使用此檔案 (os error 32)");
    return moveDir(from, to);
  };
  store.remove = async (path: string) => {
    if (isLocked(path)) throw new Error(`${path} 被占用，刪不掉`);
    return remove(path);
  };
  store.readBytes = async (path: string) => {
    if (ctl.unreadable.some((u) => path === u || path.startsWith(`${u}/`))) throw new Error(`${path} 暫時讀不到`);
    return readBytes(path);
  };
  const writeBytes = store.writeBytes.bind(store);
  store.writeBytes = async (path: string, data: Uint8Array) => {
    if (ctl.writeBlocked.some((w) => path === w || path.startsWith(`${w}/`))) throw new Error(`${path} 寫不進去`);
    return writeBytes(path, data);
  };
  const list = store.list.bind(store);
  store.list = async (dir: string) => {
    if (ctl.listBlocked.some((l) => dir === l || dir.startsWith(`${l}/`))) throw new Error(`${dir} 讀不到`);
    return list(dir);
  };
  return { store, ctl };
}

function reopen(from: MemoryStore) {
  const next = controlledStore();
  for (const [k, v] of from.files) next.store.files.set(k, v.slice());
  return next;
}

async function twoConversations(store: MemoryStore) {
  const a = await createConversation(store, "甲", new Date("2026-11-20T10:00:00Z"));
  const b = await createConversation(store, "乙", new Date("2026-11-21T10:00:00Z"));
  for (const c of [a, b]) {
    const loaded = await loadConversation(store, c.id);
    await saveConversation(store, { ...loaded, markdown: `${c.name}的筆記\n` }, new Set());
  }
  return { a, b };
}

const records = async (store: MemoryStore) => (await store.list(PENDING_DIR)).map((e) => e.name);

/** 建立舊格式的刪除狀態：清單上有裸 deleted: true、紀錄沒有 mark */
async function setupLegacy(store: MemoryStore, id: string, wasLast: boolean, recordName: string) {
  const raw = JSON.parse(new TextDecoder().decode(await store.readBytes(INDEX))) as { conversations: Array<{ id: string }>; lastId?: string };
  raw.conversations = raw.conversations.map((c) => (c.id === id ? { ...c, deleted: true } : c));
  raw.lastId = undefined;
  await store.writeBytes(INDEX, new TextEncoder().encode(JSON.stringify(raw)));
  const item = { path: INDEX, key: "conversations", id };
  await store.writeBytes(`${PENDING_DIR}/${recordName}.json`, new TextEncoder().encode(JSON.stringify({ dir: conversationDir(id), item, wasLast })));
}

describe("清單寫入失敗不丟紀錄", () => {
  it("第一次清標記失敗：紀錄保留，下次重開再清（wasLast 不遺失）", async () => {
    const { store } = controlledStore();
    const { a, b } = await twoConversations(store);
    await setLastConversation(store, a.id);
    await setupLegacy(store, a.id, true, "r1");
    // 重開：清單寫不進去
    const again = reopen(store);
    again.ctl.writeBlocked = [INDEX];
    await finishPendingDeletes(again.store);
    // 紀錄還在（沒被刪掉），清單上 deleted 也還在
    expect((await records(again.store)).length).toBe(1);
    const { list: list1 } = await listConversations(again.store);
    expect(list1.map((c) => c.id)).toEqual([b.id]);
    // 解除鎖定，再重開
    const final = reopen(again.store);
    await finishPendingDeletes(final.store);
    const { list, lastId } = await listConversations(final.store);
    expect(list.map((c) => c.id).sort()).toEqual([a.id, b.id].sort());
    expect(lastId).toBe(a.id);
    expect(await records(final.store)).toEqual([]);
  });

  it("兩筆紀錄、第一筆清標記失敗：第二筆的 wasLast=true 也保留，下次重開兩個一起清", async () => {
    const { store } = controlledStore();
    const { a, b } = await twoConversations(store);
    await setLastConversation(store, a.id);
    await setupLegacy(store, a.id, false, "r1");
    // 手動加第二筆
    const item = { path: INDEX, key: "conversations", id: a.id };
    await store.writeBytes(`${PENDING_DIR}/r2.json`, new TextEncoder().encode(JSON.stringify({ dir: conversationDir(a.id), item, wasLast: true })));
    // 重開：清單寫不進去
    const again = reopen(store);
    again.ctl.writeBlocked = [INDEX];
    await finishPendingDeletes(again.store);
    // 兩筆紀錄都還在
    expect((await records(again.store)).length).toBe(2);
    // 解除鎖定，再重開
    const final = reopen(again.store);
    await finishPendingDeletes(final.store);
    const { list, lastId } = await listConversations(final.store);
    expect(list.map((c) => c.id).sort()).toEqual([a.id, b.id].sort());
    expect(lastId).toBe(a.id);
    expect(await records(final.store)).toEqual([]);
  });
});

describe("有讀不到的紀錄時不處理舊格式", () => {
  it("一筆讀不到：所有舊格式紀錄都留著，新格式正常處理", async () => {
    const { store } = controlledStore();
    const { a, b } = await twoConversations(store);
    await setLastConversation(store, a.id);
    await setupLegacy(store, a.id, false, "r1");
    // 多一筆讀不到的紀錄
    await store.writeBytes(`${PENDING_DIR}/r2.json`, new TextEncoder().encode(JSON.stringify({ dir: conversationDir(a.id), item: { path: INDEX, key: "conversations", id: a.id }, wasLast: true })));
    const again = reopen(store);
    again.ctl.unreadable = [`${PENDING_DIR}/r2.json`];
    await finishPendingDeletes(again.store);
    // 兩筆舊格式紀錄都還在，清單上 deleted 也還在
    expect((await records(again.store)).length).toBe(2);
    expect(hasPendingRestore(again.store, INDEX)).toBe(true);
    const { list } = await listConversations(again.store);
    expect(list.map((c) => c.id)).toEqual([b.id]);
    // 解除鎖定，再重開
    const final = reopen(again.store);
    await finishPendingDeletes(final.store);
    expect(hasPendingRestore(final.store, INDEX)).toBe(false);
    const { list: list2, lastId } = await listConversations(final.store);
    expect(list2.map((c) => c.id).sort()).toEqual([a.id, b.id].sort());
    expect(lastId).toBe(a.id);
    expect(await records(final.store)).toEqual([]);
  });
});

describe("hasPendingRestore 按清單路徑追蹤", () => {
  it("沒有紀錄時所有路徑都是 false", async () => {
    const { store } = controlledStore();
    await finishPendingDeletes(store);
    expect(hasPendingRestore(store, INDEX)).toBe(false);
    expect(hasPendingRestore(store)).toBe(false);
  });

  it("唯一一筆紀錄讀不到：hasPendingRestore 為 true（不知道是哪個清單）", async () => {
    const { store } = controlledStore();
    const { a } = await twoConversations(store);
    await setupLegacy(store, a.id, true, "r1");
    const again = reopen(store);
    again.ctl.unreadable = [`${PENDING_DIR}/r1.json`];
    await finishPendingDeletes(again.store);
    // 不知道讀不到的紀錄是哪個清單的，保守地所有路徑都回 true
    expect(hasPendingRestore(again.store, INDEX)).toBe(true);
    expect(hasPendingRestore(again.store, OTHER_INDEX)).toBe(true);
    expect((await records(again.store)).length).toBe(1);
  });

  it("store.list(PENDING_DIR) 失敗：hasPendingRestore 為 true", async () => {
    const { store } = controlledStore();
    const { a } = await twoConversations(store);
    await setupLegacy(store, a.id, true, "r1");
    const again = reopen(store);
    again.ctl.listBlocked = [PENDING_DIR];
    await finishPendingDeletes(again.store);
    expect(hasPendingRestore(again.store)).toBe(true);
  });

  it("處理失敗留下紀錄：只影響該清單路徑", async () => {
    const { store } = controlledStore();
    const { a } = await twoConversations(store);
    await setLastConversation(store, a.id);
    await setupLegacy(store, a.id, true, "r1");
    // 重開：清單寫不進去（clearBareDeleted 失敗），紀錄留著
    const again = reopen(store);
    again.ctl.writeBlocked = [INDEX];
    await finishPendingDeletes(again.store);
    expect(hasPendingRestore(again.store, INDEX)).toBe(true);
    expect(hasPendingRestore(again.store, OTHER_INDEX)).toBe(false);
    expect((await records(again.store)).length).toBe(1);
  });

  it("全部辦完：hasPendingRestore 為 false", async () => {
    const { store } = controlledStore();
    const { a } = await twoConversations(store);
    await setupLegacy(store, a.id, true, "r1");
    const again = reopen(store);
    await finishPendingDeletes(again.store);
    expect(hasPendingRestore(again.store, INDEX)).toBe(false);
    expect(hasPendingRestore(again.store)).toBe(false);
    expect(await records(again.store)).toEqual([]);
  });

  it("已完成的刪除紀錄被鎖住：不影響無關的清單", async () => {
    const { store } = controlledStore();
    const { a } = await twoConversations(store);
    // 建立一筆已完成的新格式刪除紀錄（有 mark，清單上有對應標記，資料夾已搬走）
    const mark = "done-mark";
    const raw = JSON.parse(new TextDecoder().decode(await store.readBytes(INDEX))) as Record<string, unknown> & { conversations: Array<{ id: string }> };
    raw.conversations = raw.conversations.map((c) => (c.id === a.id ? { ...c, deleted: true, deletedBy: mark } : c));
    await store.writeBytes(INDEX, new TextEncoder().encode(JSON.stringify(raw)));
    // 資料夾搬走
    await store.moveDir(conversationDir(a.id), `trash/${mark}`);
    // 紀錄檔被鎖住
    const recordFile = `${PENDING_DIR}/${mark}.json`;
    await store.writeBytes(recordFile, new TextEncoder().encode(JSON.stringify({ dir: conversationDir(a.id), item: { path: INDEX, key: "conversations", id: a.id }, mark, wasLast: false })));
    const again = reopen(store);
    again.ctl.locked = [recordFile];
    await finishPendingDeletes(again.store);
    // 紀錄刪不掉留著，但不影響任何清單
    expect(hasPendingRestore(again.store, INDEX)).toBe(false);
    expect(hasPendingRestore(again.store, OTHER_INDEX)).toBe(false);
    expect(hasPendingRestore(again.store)).toBe(false);
  });
});

describe("hasRecoverableDeleted：直接看清單上是否有可復原的項目", () => {
  it("沒有 deleted 項目：false", async () => {
    const { store } = controlledStore();
    await twoConversations(store);
    expect(await hasRecoverableDeleted(store, INDEX, "conversations", conversationDir)).toBe(false);
  });

  it("有 deleted 項目但資料夾已搬走：false", async () => {
    const { store } = controlledStore();
    const { a } = await twoConversations(store);
    const raw = JSON.parse(new TextDecoder().decode(await store.readBytes(INDEX))) as Record<string, unknown> & { conversations: Array<{ id: string }> };
    raw.conversations = raw.conversations.map((c) => (c.id === a.id ? { ...c, deleted: true } : c));
    await store.writeBytes(INDEX, new TextEncoder().encode(JSON.stringify(raw)));
    await store.moveDir(conversationDir(a.id), "trash/gone");
    expect(await hasRecoverableDeleted(store, INDEX, "conversations", conversationDir)).toBe(false);
  });

  it("有 deleted 項目且資料夾還在：true", async () => {
    const { store } = controlledStore();
    const { a } = await twoConversations(store);
    const raw = JSON.parse(new TextDecoder().decode(await store.readBytes(INDEX))) as Record<string, unknown> & { conversations: Array<{ id: string }> };
    raw.conversations = raw.conversations.map((c) => (c.id === a.id ? { ...c, deleted: true } : c));
    await store.writeBytes(INDEX, new TextEncoder().encode(JSON.stringify(raw)));
    expect(await hasRecoverableDeleted(store, INDEX, "conversations", conversationDir)).toBe(true);
  });

  it("清單讀不到：保守回傳 true", async () => {
    const { store, ctl } = controlledStore();
    await twoConversations(store);
    ctl.unreadable = [INDEX];
    expect(await hasRecoverableDeleted(store, INDEX, "conversations", conversationDir)).toBe(true);
  });

  it("清單不存在（從未建立）：false", async () => {
    const { store } = controlledStore();
    expect(await hasRecoverableDeleted(store, OTHER_INDEX, "attempts", (id) => `projects/p1/sessions/notes/${id}`)).toBe(false);
  });
});

describe("紀錄檔連讀都讀不到時不擋住無關入口", () => {
  it("資料夾已搬走、紀錄檔被鎖住連讀都失敗：總導師和無關新專案都不被擋住", async () => {
    const { store } = controlledStore();
    const { a } = await twoConversations(store);
    // 刪除完成：清單標記 deleted，資料夾搬走，紀錄檔還在
    const mark = "locked-mark";
    const raw = JSON.parse(new TextDecoder().decode(await store.readBytes(INDEX))) as Record<string, unknown> & { conversations: Array<{ id: string }> };
    raw.conversations = raw.conversations.map((c) => (c.id === a.id ? { ...c, deleted: true, deletedBy: mark } : c));
    await store.writeBytes(INDEX, new TextEncoder().encode(JSON.stringify(raw)));
    await store.moveDir(conversationDir(a.id), `trash/${mark}`);
    const recordFile = `${PENDING_DIR}/${mark}.json`;
    await store.writeBytes(recordFile, new TextEncoder().encode(JSON.stringify({ dir: conversationDir(a.id), item: { path: INDEX, key: "conversations", id: a.id }, mark, wasLast: false })));
    // 重開：紀錄檔連讀都讀不到（Windows 鎖住）
    const again = reopen(store);
    again.ctl.unreadable = [recordFile];
    await finishPendingDeletes(again.store);
    // hasPendingRestore 保守回 true（不知道是哪個清單）
    expect(hasPendingRestore(again.store)).toBe(true);
    // 但 hasRecoverableDeleted 看清單本身：deleted 的資料夾已搬走 → false
    expect(await hasRecoverableDeleted(again.store, INDEX, "conversations", conversationDir)).toBe(false);
    // 從未建立的專案也不受影響
    expect(await hasRecoverableDeleted(again.store, OTHER_INDEX, "attempts", (id) => `projects/p1/sessions/notes/${id}`)).toBe(false);
  });

  it("資料夾還在、紀錄檔被鎖住連讀都失敗：該清單被正確擋住", async () => {
    const { store } = controlledStore();
    const { a } = await twoConversations(store);
    // 刪除中斷：清單標記 deleted，資料夾還在原處，紀錄檔還在
    await setupLegacy(store, a.id, true, "locked-r1");
    const recordFile = `${PENDING_DIR}/locked-r1.json`;
    // 重開：紀錄檔連讀都讀不到
    const again = reopen(store);
    again.ctl.unreadable = [recordFile];
    await finishPendingDeletes(again.store);
    // 對話清單上 deleted 的資料夾還在 → true
    expect(await hasRecoverableDeleted(again.store, INDEX, "conversations", conversationDir)).toBe(true);
    // 無關的專案 → false
    expect(await hasRecoverableDeleted(again.store, OTHER_INDEX, "attempts", (id) => `projects/p1/sessions/notes/${id}`)).toBe(false);
  });

  it("App：用 shouldDeferAutoCreate 即時查詢", () => {
    const { readFileSync } = require("node:fs") as typeof import("node:fs");
    const app = readFileSync("src/app/App.tsx", "utf8");
    expect(app).toContain("shouldDeferAutoCreate");
    expect(app).toMatch(/shouldDeferAutoCreate\(store, CONVERSATIONS_INDEX, "conversations", conversationDir\)/);
    expect(app).toMatch(/shouldDeferAutoCreate\(store, attemptsIndexPath\(currentId, s\), "attempts"/);
    // 清單為空時安全跳過 retarget
    expect(app).toMatch(/if \(!list\.length\) return;\s+\/\/ 只更新導覽位置/);
  });
});

describe("shouldDeferAutoCreate 即時查詢", () => {
  it("deleting/ 空的、清單有舊版殘留 deleted+資料夾：不暫緩", async () => {
    const { store } = controlledStore();
    const { a } = await twoConversations(store);
    const raw = JSON.parse(new TextDecoder().decode(await store.readBytes(INDEX))) as Record<string, unknown> & { conversations: Array<{ id: string }> };
    raw.conversations = raw.conversations.map((c) => (c.id === a.id ? { ...c, deleted: true } : c));
    await store.writeBytes(INDEX, new TextEncoder().encode(JSON.stringify(raw)));
    expect(await shouldDeferAutoCreate(store, INDEX, "conversations", conversationDir)).toBe(false);
  });

  it("有紀錄指向這個清單且資料夾還在：暫緩", async () => {
    const { store } = controlledStore();
    const { a } = await twoConversations(store);
    await setLastConversation(store, a.id);
    await setupLegacy(store, a.id, true, "r1");
    expect(await shouldDeferAutoCreate(store, INDEX, "conversations", conversationDir)).toBe(true);
  });

  it("有紀錄但資料夾已搬走：不暫緩", async () => {
    const { store } = controlledStore();
    const { a } = await twoConversations(store);
    const mark = "done";
    const raw = JSON.parse(new TextDecoder().decode(await store.readBytes(INDEX))) as Record<string, unknown> & { conversations: Array<{ id: string }> };
    raw.conversations = raw.conversations.map((c) => (c.id === a.id ? { ...c, deleted: true, deletedBy: mark } : c));
    await store.writeBytes(INDEX, new TextEncoder().encode(JSON.stringify(raw)));
    await store.moveDir(conversationDir(a.id), `trash/${mark}`);
    await store.writeBytes(`${PENDING_DIR}/${mark}.json`, new TextEncoder().encode(JSON.stringify({ dir: conversationDir(a.id), item: { path: INDEX, key: "conversations", id: a.id }, mark, wasLast: false })));
    expect(await shouldDeferAutoCreate(store, INDEX, "conversations", conversationDir)).toBe(false);
  });

  it("執行期間留下的紀錄：即時偵測（不靠啟動快照）", async () => {
    const { store } = controlledStore();
    const { a } = await twoConversations(store);
    // 啟動時 deleting/ 是空的
    await finishPendingDeletes(store);
    expect(await shouldDeferAutoCreate(store, INDEX, "conversations", conversationDir)).toBe(false);
    // 執行期間刪除失敗，留下紀錄和 deleted 標記
    const raw = JSON.parse(new TextDecoder().decode(await store.readBytes(INDEX))) as Record<string, unknown> & { conversations: Array<{ id: string }> };
    raw.conversations = raw.conversations.map((c) => (c.id === a.id ? { ...c, deleted: true, deletedBy: "rt" } : c));
    await store.writeBytes(INDEX, new TextEncoder().encode(JSON.stringify(raw)));
    await store.writeBytes(`${PENDING_DIR}/rt.json`, new TextEncoder().encode(JSON.stringify({ dir: conversationDir(a.id), item: { path: INDEX, key: "conversations", id: a.id }, mark: "rt", wasLast: true })));
    // 即時偵測到
    expect(await shouldDeferAutoCreate(store, INDEX, "conversations", conversationDir)).toBe(true);
  });

  it("無關專案的新格式紀錄不擋住總導師（即使紀錄讀不到）", async () => {
    const { store } = controlledStore();
    const { a } = await twoConversations(store);
    // 總導師清單上有舊版殘留的裸 deleted+資料夾
    const raw = JSON.parse(new TextDecoder().decode(await store.readBytes(INDEX))) as Record<string, unknown> & { conversations: Array<{ id: string }> };
    raw.conversations = raw.conversations.map((c) => (c.id === a.id ? { ...c, deleted: true } : c));
    await store.writeBytes(INDEX, new TextEncoder().encode(JSON.stringify(raw)));
    // 另一個專案的新格式紀錄被鎖住，連讀都讀不到（檔名帶另一個專案的雜湊）
    const otherMark = `L${listHash(OTHER_INDEX)}-other`;
    const otherRecord = `${PENDING_DIR}/${otherMark}.json`;
    await store.writeBytes(otherRecord, new TextEncoder().encode(JSON.stringify({ dir: "projects/p2/sessions/notes/x", item: { path: OTHER_INDEX, key: "attempts", id: "x" }, mark: otherMark, wasLast: false })));
    const again = reopen(store);
    again.ctl.unreadable = [otherRecord];
    // 總導師的清單有 deleted+資料夾，但紀錄的雜湊不是總導師的 → 不暫緩
    expect(await shouldDeferAutoCreate(again.store, INDEX, "conversations", conversationDir)).toBe(false);
    // 另一個專案的清單（不存在）→ 也不暫緩
    expect(await shouldDeferAutoCreate(again.store, OTHER_INDEX, "attempts", (id) => `projects/p2/sessions/notes/${id}`)).toBe(false);
  });

  it("單筆舊格式紀錄被鎖住讀不到：該清單仍暫緩（不退化）", async () => {
    const { store } = controlledStore();
    const { a } = await twoConversations(store);
    await setLastConversation(store, a.id);
    // 舊格式：裸 deleted（無 deletedBy），紀錄無 mark
    await setupLegacy(store, a.id, true, "old-r1");
    const again = reopen(store);
    again.ctl.unreadable = [`${PENDING_DIR}/old-r1.json`];
    // 舊格式讀不到 → 檢查清單上裸 deleted + 資料夾還在 → 暫緩
    expect(await shouldDeferAutoCreate(again.store, INDEX, "conversations", conversationDir)).toBe(true);
    // 無關專案不受影響
    expect(await shouldDeferAutoCreate(again.store, OTHER_INDEX, "attempts", (id) => `projects/p1/sessions/notes/${id}`)).toBe(false);
  });

  it("新格式紀錄被鎖住讀不到：從檔名雜湊精確配對", async () => {
    const { store } = controlledStore();
    const { a } = await twoConversations(store);
    // 模擬新格式刪除：清單上有 deletedBy === mark，資料夾還在
    const mark = `L${listHash(INDEX)}-newformat`;
    const raw = JSON.parse(new TextDecoder().decode(await store.readBytes(INDEX))) as Record<string, unknown> & { conversations: Array<{ id: string }> };
    raw.conversations = raw.conversations.map((c) => (c.id === a.id ? { ...c, deleted: true, deletedBy: mark } : c));
    await store.writeBytes(INDEX, new TextEncoder().encode(JSON.stringify(raw)));
    await store.writeBytes(`${PENDING_DIR}/${mark}.json`, new TextEncoder().encode(JSON.stringify({ dir: conversationDir(a.id), item: { path: INDEX, key: "conversations", id: a.id }, mark, wasLast: true })));
    const again = reopen(store);
    again.ctl.unreadable = [`${PENDING_DIR}/${mark}.json`];
    // 新格式雜湊對得上 + deletedBy 配對 + 資料夾還在 → 暫緩
    expect(await shouldDeferAutoCreate(again.store, INDEX, "conversations", conversationDir)).toBe(true);
  });

  it("新格式紀錄被鎖住但資料夾已搬走：不暫緩", async () => {
    const { store } = controlledStore();
    const { a } = await twoConversations(store);
    const mark = `L${listHash(INDEX)}-gone`;
    const raw = JSON.parse(new TextDecoder().decode(await store.readBytes(INDEX))) as Record<string, unknown> & { conversations: Array<{ id: string }> };
    raw.conversations = raw.conversations.map((c) => (c.id === a.id ? { ...c, deleted: true, deletedBy: mark } : c));
    await store.writeBytes(INDEX, new TextEncoder().encode(JSON.stringify(raw)));
    await store.moveDir(conversationDir(a.id), `trash/${mark}`);
    await store.writeBytes(`${PENDING_DIR}/${mark}.json`, new TextEncoder().encode(JSON.stringify({ dir: conversationDir(a.id), item: { path: INDEX, key: "conversations", id: a.id }, mark, wasLast: false })));
    const again = reopen(store);
    again.ctl.unreadable = [`${PENDING_DIR}/${mark}.json`];
    expect(await shouldDeferAutoCreate(again.store, INDEX, "conversations", conversationDir)).toBe(false);
  });

  it("沒有雜湊前綴的舊紀錄（有 mark 和 deletedBy）被鎖住：用檔名比對 deletedBy", async () => {
    const { store } = controlledStore();
    const { a } = await twoConversations(store);
    // 先前版本產生的紀錄：有 mark 但檔名沒有 L 前綴
    const mark = "old-no-prefix-mark";
    const raw = JSON.parse(new TextDecoder().decode(await store.readBytes(INDEX))) as Record<string, unknown> & { conversations: Array<{ id: string }> };
    raw.conversations = raw.conversations.map((c) => (c.id === a.id ? { ...c, deleted: true, deletedBy: mark } : c));
    await store.writeBytes(INDEX, new TextEncoder().encode(JSON.stringify(raw)));
    await store.writeBytes(`${PENDING_DIR}/${mark}.json`, new TextEncoder().encode(JSON.stringify({ dir: conversationDir(a.id), item: { path: INDEX, key: "conversations", id: a.id }, mark, wasLast: true })));
    const again = reopen(store);
    again.ctl.unreadable = [`${PENDING_DIR}/${mark}.json`];
    // 沒有 L 前綴但 deletedBy === 檔名 + 資料夾還在 → 暫緩
    expect(await shouldDeferAutoCreate(again.store, INDEX, "conversations", conversationDir)).toBe(true);
    // 無關專案不受影響
    expect(await shouldDeferAutoCreate(again.store, OTHER_INDEX, "attempts", (id) => `projects/p1/sessions/notes/${id}`)).toBe(false);
  });

  it("沒有雜湊前綴的舊紀錄（有 deletedBy）但資料夾已搬走：不暫緩", async () => {
    const { store } = controlledStore();
    const { a } = await twoConversations(store);
    const mark = "old-no-prefix-gone";
    const raw = JSON.parse(new TextDecoder().decode(await store.readBytes(INDEX))) as Record<string, unknown> & { conversations: Array<{ id: string }> };
    raw.conversations = raw.conversations.map((c) => (c.id === a.id ? { ...c, deleted: true, deletedBy: mark } : c));
    await store.writeBytes(INDEX, new TextEncoder().encode(JSON.stringify(raw)));
    await store.moveDir(conversationDir(a.id), `trash/${mark}`);
    await store.writeBytes(`${PENDING_DIR}/${mark}.json`, new TextEncoder().encode(JSON.stringify({ dir: conversationDir(a.id), item: { path: INDEX, key: "conversations", id: a.id }, mark, wasLast: false })));
    const again = reopen(store);
    again.ctl.unreadable = [`${PENDING_DIR}/${mark}.json`];
    expect(await shouldDeferAutoCreate(again.store, INDEX, "conversations", conversationDir)).toBe(false);
  });

  it("甲配對成功但資料夾已搬走時，不誤擋同清單的乙（舊殘留）", async () => {
    const { store } = controlledStore();
    const { a, b } = await twoConversations(store);
    // 甲：有 deletedBy + 紀錄（無 L 前綴），資料夾已搬走
    const markA = "old-mark-a";
    const raw = JSON.parse(new TextDecoder().decode(await store.readBytes(INDEX))) as Record<string, unknown> & { conversations: Array<{ id: string }> };
    raw.conversations = raw.conversations.map((c) => {
      if (c.id === a.id) return { ...c, deleted: true, deletedBy: markA };
      if (c.id === b.id) return { ...c, deleted: true }; // 乙：舊殘留，裸 deleted，資料夾還在
      return c;
    });
    await store.writeBytes(INDEX, new TextEncoder().encode(JSON.stringify(raw)));
    await store.moveDir(conversationDir(a.id), `trash/${markA}`);
    await store.writeBytes(`${PENDING_DIR}/${markA}.json`, new TextEncoder().encode(JSON.stringify({ dir: conversationDir(a.id), item: { path: INDEX, key: "conversations", id: a.id }, mark: markA, wasLast: false })));
    const again = reopen(store);
    again.ctl.unreadable = [`${PENDING_DIR}/${markA}.json`];
    // 甲配對成功但資料夾不在 → 不落入裸 deleted 迴圈 → 乙不被誤擋
    expect(await shouldDeferAutoCreate(again.store, INDEX, "conversations", conversationDir)).toBe(false);
  });

  it("beginDelete 產生的 mark 帶清單雜湊前綴", () => {
    const { readFileSync } = require("node:fs") as typeof import("node:fs");
    const src = readFileSync("src/storage/trash.ts", "utf8");
    expect(src).toMatch(/const mark = newMark\(item\.path\)/);
    expect(src).toMatch(/const newMark = \(listPath: string\) => `L\$\{listHash\(listPath\)\}/);
  });
});

describe("createConversationIfEmpty：在寫入佇列內原子地檢查＋建立", () => {
  it("清單為空時建立一則對話", async () => {
    const { store } = controlledStore();
    const c = await createConversationIfEmpty(store);
    expect(c).toBeDefined();
    const { list } = await listConversations(store);
    expect(list.length).toBe(1);
    expect(list[0].id).toBe(c!.id);
  });

  it("清單已有對話時回傳 undefined、不多建", async () => {
    const { store } = controlledStore();
    await createConversation(store, "甲");
    const c = await createConversationIfEmpty(store);
    expect(c).toBeUndefined();
    const { list } = await listConversations(store);
    expect(list.length).toBe(1);
  });

  it("兩次同時呼叫只建一則（寫入佇列序列化）", async () => {
    const { store } = controlledStore();
    const [a, b] = await Promise.all([createConversationIfEmpty(store), createConversationIfEmpty(store)]);
    // 一個成功一個 undefined
    const created = [a, b].filter(Boolean);
    expect(created.length).toBe(1);
    const { list } = await listConversations(store);
    expect(list.length).toBe(1);
  });

  it("App：切到總導師的三個入口都走 mentorSwitch（先存好白板、還算數才切、一次一個）", () => {
    const { readFileSync } = require("node:fs") as typeof import("node:fs");
    const app = readFileSync("src/app/App.tsx", "utf8");
    // 畫面換了就加一；還算數 = 沒換畫面、沒開始 AI
    expect(app).toMatch(/useLayoutEffect\(\(\) => \{\s+viewSeq\.current \+= 1;\s+\}, \[currentId, targetKey, mentor, orphanOpen, quickKey\]\);/);
    expect(app).toMatch(/return \(\) => viewSeq\.current === seq && !aiBusyRef\.current;/);
    expect(app).toContain("const flushBoard = () => flushUntilClean(() => sessionHandle.current);");
    // 側邊欄、＋ 新對話、點總導師：按下去時記下 switchGuard，排進同一條 mentorChain
    expect(app).toMatch(/const valid = switchGuard\(\);\s+return inMentorChain\(\(\) => openExistingConversation\(mentorDeps\(\), id, valid\)\);/);
    // ＋ 新對話：上次打開的等真的切過去（showConversation → setLastConversation）才記下
    expect(app).toMatch(/inMentorChain\(\(\) => openNewConversation\(mentorDeps\(auto\), \(\) => createConversation\(store, name, undefined, \{ keepLast: true \}\), valid\)\)/);
    expect(app).toMatch(/openMentorConversation\(mentorDeps\(\), valid, \{\s+defer: \(\) => shouldDeferAutoCreate\(store, CONVERSATIONS_INDEX, "conversations", conversationDir\),\s+create: \(\) => createConversationIfEmpty\(store\),/);
    expect(app).toContain("discard: (id) => discardNewConversation(store, id, () => shownConversation.current === id),");
    // 直接切畫面的只有 showConversation（不經過存檔、檢查就切的舊寫法不見了）
    expect(app.match(/setMentor\(\{ kind: "conversation", id \}\)/g)?.length).toBe(1);
    expect(app).not.toContain("creatingConversation");
  });

  it("App：＋ 新的一刷等存檔時換了畫面、開始了 AI 就不建立、不切走", () => {
    const { readFileSync } = require("node:fs") as typeof import("node:fs");
    const app = readFileSync("src/app/App.tsx", "utf8");
    expect(app).toMatch(/const valid = switchGuard\(\);\s+creatingAttempt\.current = true;/);
    // 建立前、切過去前都等到最後一筆存檔（第 66 輪審查：原本只存一次，自動存檔的第二筆還在排隊就切走）
    expect(app).toMatch(/await flushBoard\(\);\s+\/\/[^\n]*\n\s+if \(!valid\(\)\) return;\s+\/\/[^\n]*\n\s+const a = await createAttempt\(store, currentId, s, undefined, \{ keepLast: true \}\);/);
    expect(app).toMatch(/await reloadAttempts\(s\);\s+\/\/[^\n]*\n\s+await flushBoard\(\);\s+if \(valid\(\)\) navigate\(sessionTarget\(s, a\.id\)\);/);
    expect(app.match(/const newAttempt = [\s\S]*?\n  \};/)?.[0]).not.toContain("sessionHandle.current?.flush()");
    expect(app).toMatch(/if \(valid\(\)\) navigate\(sessionTarget\(s, a\.id\)\);/);
  });
});

describe("第 66 輪後續：自動存檔排隊、舊專案的清單、等待時被刪的對話", () => {
  const { readFileSync } = require("node:fs") as typeof import("node:fs");

  it("[P2] 白板（家教、總導師）記下排進佇列的存檔筆數，切走前等到最後一筆", () => {
    for (const f of ["src/app/SessionView.tsx", "src/mentor/MentorView.tsx"]) {
      const src = readFileSync(f, "utf8");
      expect(src, f).toMatch(/lastJob\.current = job;\s+saveCount\.current \+= 1;\s+return job;/);
      expect(src, f).toContain("saves: () => saveCount.current, pending: () => dirty.current && !discarded.current });");
    }
    expect(readFileSync("src/app/SessionView.tsx", "utf8")).toMatch(/pending\(\): boolean;\s+\/\*\*[^*]*\*\/\s+saves\(\): number;/);
    // 沒有次數上限（原本最多存三次就切走）
    expect(readFileSync("src/app/mentorSwitch.ts", "utf8")).not.toMatch(/i < 3/);
  });

  it("[P2] 重讀各刷的清單只放到還在畫面上的專案、session；＋ 新的一刷建立後先看還算不算數再重讀", () => {
    const app = readFileSync("src/app/App.tsx", "utf8");
    expect(app).toMatch(/if \(shownSession\.current === `\$\{projectId\}\/\$\{sessionKey\(s\)\}`\) setAttempts\(\{ key: sessionKey\(s\), list \}\);/);
    expect(app).toContain("const shownSessionKey = currentId && currentSession ? `${currentId}/${sessionKey(currentSession)}` : null;");
    expect(app).toMatch(/useLayoutEffect\(\(\) => \{\s+shownSession\.current = shownSessionKey;\s+\}, \[shownSessionKey\]\);/);
    expect(app).toMatch(/const a = await createAttempt\(store, currentId, s, undefined, \{ keepLast: true \}\);\s+if \(!valid\(\)\) return;\s+await reloadAttempts\(s\);/);
  });

  it("[P3] 刪除對話一開始就記下；切過去之前看最近讀到的清單和正在刪除的", () => {
    const app = readFileSync("src/app/App.tsx", "utf8");
    expect(app).toMatch(/removingConversations\.current\.add\(id\);\s+let removed = false;[\s\S]{0,400}?await deleteWithView\(h, \(\) => deleteConversation\(store, id\)\)\);\s+removed = true;/);
    // 沒刪成：恢復之後再讀一次清單，把刪除進行中被藏起來的那則放回去（不然一直停在「載入中」）
    expect(app).toMatch(/if \(!removed\) \{\s+removingConversations\.current\.delete\(id\);\s+(\/\/[^\n]*\n\s+)*void reloadConversations\(\)\.catch\(\(e: unknown\) => setError\(\(e as Error\)\.message\)\);\s+\}/);
    // 讀回來的清單經過 listApplier：照開始讀的順序放上去、刪掉的不再出現；最近讀到的清單（conversationsRef）也在那裡更新
    expect(app).toMatch(/const r = await listConversations\(store\);\s+const list = conversationList\.finish\(seq, r\.list\);/);
    expect(app).toMatch(/listApplier<ConversationMeta>\(\s+\(\) => removingConversations\.current,\s+\(list\) => \{\s+conversationsRef\.current = list;\s+setConversations\(list\);/);
    expect(app.match(/setConversations\(/g)?.length).toBe(2); // listApplier 和刪好時拿掉
    expect(app.match(/conversationsRef\.current = /g)?.length).toBe(2);
    expect(app).toContain("const listedConversation = (id: string) => !removingConversations.current.has(id) && conversationsRef.current.some((c) => c.id === id);");
    expect(app).toContain("listed: listedConversation,");
  });

  it("[P2] 刪好之後先從畫面上的清單拿掉（重讀失敗也一樣），不先等重讀；總導師指著清單上沒有的對話時顯示「載入中」，不露出課程白板", () => {
    const app = readFileSync("src/app/App.tsx", "utf8");
    const del = app.match(/const confirmDeleteConversation = [\s\S]*?\n  \};/)?.[0] ?? "";
    expect(del).toMatch(/if \(!removed\) return;\s+(\/\/[^\n]*\n\s+)*conversationsRef\.current = conversationsRef\.current\.filter\(\(c\) => c\.id !== id\);\s+setConversations\(\(cs\) => cs\.filter\(\(c\) => c\.id !== id\)\);/);
    // 換走之前不先等重讀清單（原本重讀失敗就不換走）
    expect(del.slice(0, del.indexOf("const after"))).not.toContain("await reloadConversations()");
    expect(del).toContain(": reloadConversations().then(() => undefined);");
    expect(app).toMatch(/\) : currentConversation \? \([\s\S]*?<\/MentorView>|\) : currentConversation \? \([\s\S]*?\/>\s+\) : mentor\?\.kind === "conversation" \? \(\s+(\/\/[^\n]*\n\s+)*<p className="loading">/);
    expect(app).toMatch(/\/>\s+\) : mentor\?\.kind === "conversation" \? \(\s+(\/\/[^\n]*\n\s+)*<p className="loading">\{t\("app\.loading"\)\}<\/p>\s+\) : projects === null \?/);
  });

  it("[P2] 刪掉開著的對話之後，排在切換的佇列裡再換走；拿掉新對話前看它是不是已經開著", () => {
    const app = readFileSync("src/app/App.tsx", "utf8");
    expect(app).toMatch(/const after = isCurrent\s+\? inMentorChain\(\(\) =>\s+leaveDeletedConversation\(\s+\{ reload: reloadConversations, listed: listedConversation \},\s+id,\s+\(\) => shownConversation\.current,/);
    // 讀不到清單也照樣換走：用最近讀到的清單
    expect(app).toMatch(/setMentor\(next \? \{ kind: "conversation", id: next \} : null\);\s+\},\s+\(\) => conversationsRef\.current,\s+\),/);
    // 刪除後不再直接換到清單最上面那則
    expect(app).not.toContain('setMentor(list.length ? { kind: "conversation", id: list[0].id } : null)');
    // 換對話的地方當下就記下畫面上開著哪則
    expect(app).toMatch(/const showConversation = \(id: string\) => \{\s+shownConversation\.current = id;/);
    expect(app).toMatch(/useLayoutEffect\(\(\) => \{\s+shownConversation\.current = mentor\?\.kind === "conversation" \? mentor\.id : null;\s+\}, \[mentor\]\);/);
  });
});

describe("discardNewConversation：拿掉剛建立、沒打開過的對話", () => {
  it("拿掉清單上的那一則，上次打開的是它時一起清掉", async () => {
    const { store } = controlledStore();
    const c = await createConversationIfEmpty(store);
    await discardNewConversation(store, c!.id);
    const raw = JSON.parse(new TextDecoder().decode(await store.readBytes(INDEX))) as { conversations: unknown[]; lastId?: string };
    expect(raw.conversations).toEqual([]);
    expect(raw.lastId).toBeUndefined();
  });

  it("資料夾已經有東西（存過）：不動", async () => {
    const { store } = controlledStore();
    const c = await createConversation(store, "甲");
    const loaded = await loadConversation(store, c.id);
    await saveConversation(store, { ...loaded, markdown: "甲的筆記\n" }, new Set());
    await discardNewConversation(store, c.id);
    expect((await listConversations(store)).list.map((x) => x.id)).toEqual([c.id]);
  });

  it("上次打開的是別則：保留", async () => {
    const { store } = controlledStore();
    const a = await createConversation(store, "甲");
    const b = await createConversation(store, "乙");
    await setLastConversation(store, a.id);
    await discardNewConversation(store, b.id);
    const { list, lastId } = await listConversations(store);
    expect(list.map((x) => x.id)).toEqual([a.id]);
    expect(lastId).toBe(a.id);
  });

  it("已經開著（keep）：不動（排到時才看）", async () => {
    const { store } = controlledStore();
    const c = await createConversationIfEmpty(store);
    let open = false;
    const p = discardNewConversation(store, c!.id, () => open);
    open = true; // 排進佇列之後、排到之前被打開
    await p;
    expect((await listConversations(store)).list.map((x) => x.id)).toEqual([c!.id]);
  });

  it("已經不在清單上：什麼都不做", async () => {
    const { store } = controlledStore();
    const a = await createConversation(store, "甲");
    await discardNewConversation(store, "nope");
    expect((await listConversations(store)).list.map((x) => x.id)).toEqual([a.id]);
  });
});

describe("[P3] ＋ 新的一刷、＋ 新對話：上次打開的等真的切過去才記下（keepLast）", () => {
  it("檢查者的例子：建立第二刷後白板存不成功、留在第一刷：上次打開的還是第一刷", async () => {
    const { store } = controlledStore();
    const s = { kind: "notes" as const, node: "overview" };
    const first = await createAttempt(store, "p1", s);
    const second = await createAttempt(store, "p1", s, undefined, { keepLast: true });
    const { attempts, lastId } = await listAttempts(store, "p1", s);
    expect(attempts.map((a) => a.id)).toEqual([first.id, second.id]); // 第二刷照使用者的要求留在清單上
    expect(lastId).toBe(first.id); // 下次點教學筆記開第一刷
  });

  it("檢查者的例子：刪掉第二刷（上次打開的被清掉）、建立第三刷後白板存不成功：預設打開的還是第一刷，不是沒打開過的第三刷", async () => {
    const { store } = controlledStore();
    const s = { kind: "notes" as const, node: "overview" };
    const first = await createAttempt(store, "p1", s);
    const second = await createAttempt(store, "p1", s);
    await deleteAttempt(store, "p1", s, second.id);
    // 刪掉之後沒記下上次打開的（App 回到第一刷，預設本來就是它，所以沒寫）
    const raw = JSON.parse(new TextDecoder().decode(await store.readBytes(`projects/p1/sessions/${sessionKey(s)}/index.json`))) as { lastId?: string };
    expect(raw.lastId).toBeUndefined();
    const third = await createAttempt(store, "p1", s, undefined, { keepLast: true });
    const { attempts, lastId } = await listAttempts(store, "p1", s);
    expect(attempts.map((a) => a.id)).toEqual([first.id, third.id]);
    expect(lastId).toBe(first.id);
  });

  it("＋ 新對話：沒記下上次打開的時，預設打開的還是建立前最新的那則", async () => {
    const { store } = controlledStore();
    const a = await createConversation(store, "甲", new Date("2026-11-20T10:00:00Z"));
    const b = await createConversation(store, "乙", new Date("2026-11-21T10:00:00Z"));
    await deleteConversation(store, b.id);
    expect((await listConversations(store)).lastId).toBe(a.id);
    await createConversation(store, "新", new Date("2026-11-22T10:00:00Z"), { keepLast: true });
    expect((await listConversations(store)).lastId).toBe(a.id);
  });

  it("沒有 keepLast（第一次自動建立等）：照舊記成上次打開的", async () => {
    const { store } = controlledStore();
    const s = { kind: "notes" as const, node: "overview" };
    await createAttempt(store, "p1", s);
    const second = await createAttempt(store, "p1", s);
    expect((await listAttempts(store, "p1", s)).lastId).toBe(second.id);
  });

  it("＋ 新對話建立後切不過去、拿掉：原本上次打開的那則不受影響", async () => {
    const { store } = controlledStore();
    const a = await createConversation(store, "甲");
    await setLastConversation(store, a.id);
    const c = await createConversation(store, "新", undefined, { keepLast: true });
    expect((await listConversations(store)).lastId).toBe(a.id);
    await discardNewConversation(store, c.id);
    const { list, lastId } = await listConversations(store);
    expect(list.map((x) => x.id)).toEqual([a.id]);
    expect(lastId).toBe(a.id);
  });
});

describe("createAttemptIfEmpty：在寫入佇列內原子地檢查＋建立", () => {
  it("清單為空時建立一刷", async () => {
    const { store } = controlledStore();
    const s = { kind: "notes" as const, node: "overview" };
    const a = await createAttemptIfEmpty(store, "p1", s);
    expect(a).toBeDefined();
    const { attempts } = await listAttempts(store, "p1", s);
    expect(attempts.length).toBe(1);
    expect(attempts[0].id).toBe(a!.id);
  });

  it("清單已有一刷時回傳 undefined、不多建", async () => {
    const { store } = controlledStore();
    const s = { kind: "notes" as const, node: "overview" };
    await createAttempt(store, "p1", s);
    const a = await createAttemptIfEmpty(store, "p1", s);
    expect(a).toBeUndefined();
    const { attempts } = await listAttempts(store, "p1", s);
    expect(attempts.length).toBe(1);
  });

  it("兩次同時呼叫只建一刷（寫入佇列序列化）", async () => {
    const { store } = controlledStore();
    const s = { kind: "notes" as const, node: "overview" };
    const [a, b] = await Promise.all([createAttemptIfEmpty(store, "p1", s), createAttemptIfEmpty(store, "p1", s)]);
    const created = [a, b].filter(Boolean);
    expect(created.length).toBe(1);
    const { attempts } = await listAttempts(store, "p1", s);
    expect(attempts.length).toBe(1);
  });

  it("cancelled 回呼為 true 時不建立", async () => {
    const { store } = controlledStore();
    const s = { kind: "notes" as const, node: "overview" };
    const a = await createAttemptIfEmpty(store, "p2", s, () => true);
    expect(a).toBeUndefined();
    const { attempts } = await listAttempts(store, "p2", s);
    expect(attempts.length).toBe(0);
  });

  it("App：載入一刷傳入 cancelled 回呼", () => {
    const { readFileSync } = require("node:fs") as typeof import("node:fs");
    const app = readFileSync("src/app/App.tsx", "utf8");
    expect(app).toContain("createAttemptIfEmpty");
    expect(app).toMatch(/createAttemptIfEmpty\(store, currentId, s, \(\) => cancelled\)/);
  });
});
