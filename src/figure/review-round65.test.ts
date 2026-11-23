/**
 * 混合圖形與 SVG 動畫：第 65 輪審查（docs/review/mixed-shapes.md §74）。
 * 1. [P3] 啟動還在接著辦未完成的刪除時點「學習總導師」：直接讀清單，唯一一則對話暫時帶著刪除標記，
 *    讀到空清單就多開一則新對話 → 讀清單（對話、刷）前先等 ready
 * 2. [P3] 舊的刪除紀錄（刪除失敗、已經放回清單，紀錄卻刪不掉）遇到同一項的新刪除：重開時舊紀錄用自己的「上次打開的」
 *    撤銷新標記，新紀錄還原不了，總導師開到另一則對話 → 標記記下是哪一次刪除寫的，接著辦時只認自己的標記
 * 3. [P2] 舊格式紀錄（沒有 mark）留下 deleted: true 但沒有 deletedBy：新版跳過搬移、刪掉紀錄，裸標記把項目藏起來
 *    → 舊格式紀錄且原始資料夾還在時，清掉沒有 deletedBy 的裸標記，放回清單
 * 4. [P3] 同一項目的兩筆舊格式紀錄：第一筆 wasLast=false 先清標記，第二筆看到已清就跳過，lastId 還原不了
 *    → 先合併同一項目的 wasLast（OR），只清一次
 */
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { conversationDir, createConversation, deleteConversation, listConversations, loadConversation, saveConversation, setLastConversation } from "../mentor/store";
import { forgetUnsavedUnder } from "../session/unsaved";
import { MemoryStore } from "../storage/memory";
import { unblockWritesUnder } from "../storage/saveQueue";
import { finishPendingDeletes, PENDING_DIR } from "../storage/trash";

afterEach(() => {
  forgetUnsavedUnder("tutor");
  unblockWritesUnder("tutor");
});
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const INDEX = "tutor/conversations/index.json";

/** 被占用（locked）的路徑：資料夾搬不走、檔案刪不掉；搬資料夾時可以停住 */
function controlledStore() {
  const store = new MemoryStore();
  const moveDir = store.moveDir.bind(store);
  const remove = store.remove.bind(store);
  const ctl = { locked: [] as string[], holdMove: false, moving: false, releaseMove: () => undefined as void };
  const isLocked = (path: string) => ctl.locked.some((l) => l === path || l.startsWith(`${path}/`) || path.startsWith(`${l}/`));
  store.moveDir = async (from: string, to: string) => {
    if (ctl.holdMove) {
      ctl.moving = true;
      await new Promise<void>((r) => (ctl.releaseMove = r));
      ctl.moving = false;
    }
    if (isLocked(from)) throw new Error("另一個程式正在使用此檔案 (os error 32)");
    return moveDir(from, to);
  };
  store.remove = async (path: string) => {
    if (isLocked(path)) throw new Error(`${path} 被占用，刪不掉`);
    return remove(path);
  };
  return { store, ctl };
}

/** 重開 App：同一份磁碟資料，新的 store */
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

describe("清單上的標記記下是哪一次刪除寫的", () => {
  it("檢查者的例子：第一次刪除甲失敗（紀錄刪不掉），之後打開甲、再刪一次時被中斷；重開時還是搬不走：兩則都在，上次打開的還是甲", async () => {
    const { store, ctl } = controlledStore();
    const { a, b } = await twoConversations(store);
    await setLastConversation(store, b.id);
    // 第一次刪除甲：搬不走（被占用），放回清單；紀錄寫好之後就被鎖住，刪不掉
    ctl.locked = [`${conversationDir(a.id)}/chat.json`];
    const write = store.writeBytes.bind(store);
    store.writeBytes = async (path: string, data: Uint8Array) => {
      await write(path, data);
      if (path.startsWith(`${PENDING_DIR}/`)) ctl.locked.push(path);
    };
    await expect(deleteConversation(store, a.id)).rejects.toThrow("os error 32");
    expect((await records(store)).length).toBe(1);
    // 之後打開甲（上次打開的是甲），再刪一次：搬資料夾時被中斷（關窗）
    await setLastConversation(store, a.id);
    ctl.holdMove = true;
    const deleting = deleteConversation(store, a.id).catch(() => undefined);
    await tick(20);
    expect(ctl.moving).toBe(true);
    const disk = new MemoryStore();
    for (const [k, v] of store.files) disk.files.set(k, v.slice());
    ctl.holdMove = false;
    ctl.releaseMove();
    await deleting;
    expect((await records(disk)).length).toBe(2);
    expect((await listConversations(disk)).list.map((c) => c.id)).toEqual([b.id]);
    // 重開：甲還是搬不走
    const again = reopen(disk);
    again.ctl.locked = [`${conversationDir(a.id)}/chat.json`];
    await finishPendingDeletes(again.store);
    const { list, lastId } = await listConversations(again.store);
    expect(list.map((c) => c.id).sort()).toEqual([a.id, b.id].sort());
    expect(lastId).toBe(a.id);
    expect((await loadConversation(again.store, a.id)).markdown).toBe("甲的筆記\n");
    expect(await records(again.store)).toEqual([]);
  });

  it("舊紀錄遇到另一次刪除寫的標記：不動（不搬、不放回清單），只刪掉自己", async () => {
    const { store } = controlledStore();
    const { a, b } = await twoConversations(store);
    // 清單上是另一次刪除（y）的標記，但沒有 y 的紀錄；只有舊紀錄 x
    const raw = JSON.parse(new TextDecoder().decode(await store.readBytes(INDEX))) as { conversations: Array<{ id: string }> };
    raw.conversations = raw.conversations.map((c) => (c.id === a.id ? { ...c, deleted: true, deletedBy: "y" } : c));
    await store.writeBytes(INDEX, new TextEncoder().encode(JSON.stringify(raw)));
    await store.writeBytes(`${PENDING_DIR}/x.json`, new TextEncoder().encode(JSON.stringify({ dir: conversationDir(a.id), item: { path: INDEX, key: "conversations", id: a.id }, mark: "x", wasLast: true })));
    const again = reopen(store);
    await finishPendingDeletes(again.store);
    expect(await again.store.exists(`${conversationDir(a.id)}/note.md`)).toBe(true);
    expect((await listConversations(again.store)).list.map((c) => c.id)).toEqual([b.id]);
    expect(await records(again.store)).toEqual([]);
  });

  it("沒有記下標記的紀錄（舊格式）：原始資料夾還在就清掉裸標記、放回清單", async () => {
    const { store } = controlledStore();
    const { a, b } = await twoConversations(store);
    await setLastConversation(store, a.id);
    const raw = JSON.parse(new TextDecoder().decode(await store.readBytes(INDEX))) as { conversations: Array<{ id: string }>; lastId?: string };
    raw.conversations = raw.conversations.map((c) => (c.id === a.id ? { ...c, deleted: true } : c));
    raw.lastId = undefined;
    await store.writeBytes(INDEX, new TextEncoder().encode(JSON.stringify(raw)));
    await store.writeBytes(`${PENDING_DIR}/x.json`, new TextEncoder().encode(JSON.stringify({ dir: conversationDir(a.id), item: { path: INDEX, key: "conversations", id: a.id }, wasLast: true })));
    const again = reopen(store);
    await finishPendingDeletes(again.store);
    expect(await again.store.exists(`${conversationDir(a.id)}/note.md`)).toBe(true);
    const { list, lastId } = await listConversations(again.store);
    expect(list.map((c) => c.id).sort()).toEqual([a.id, b.id].sort());
    expect(lastId).toBe(a.id);
    expect(await records(again.store)).toEqual([]);
  });

  it("兩筆舊格式紀錄：wasLast 合併後只清一次，總導師開到正確的對話", async () => {
    const { store } = controlledStore();
    const { a, b } = await twoConversations(store);
    // 第一次刪除甲失敗（紀錄留著，wasLast=false）；之後打開甲（上次打開的是甲），第二次刪除也失敗（紀錄留著，wasLast=true）
    const raw = JSON.parse(new TextDecoder().decode(await store.readBytes(INDEX))) as { conversations: Array<{ id: string }>; lastId?: string };
    raw.conversations = raw.conversations.map((c) => (c.id === a.id ? { ...c, deleted: true } : c));
    raw.lastId = undefined;
    await store.writeBytes(INDEX, new TextEncoder().encode(JSON.stringify(raw)));
    const item = { path: INDEX, key: "conversations", id: a.id };
    await store.writeBytes(`${PENDING_DIR}/r1.json`, new TextEncoder().encode(JSON.stringify({ dir: conversationDir(a.id), item, wasLast: false })));
    await store.writeBytes(`${PENDING_DIR}/r2.json`, new TextEncoder().encode(JSON.stringify({ dir: conversationDir(a.id), item, wasLast: true })));
    const again = reopen(store);
    await finishPendingDeletes(again.store);
    const { list, lastId } = await listConversations(again.store);
    expect(list.map((c) => c.id).sort()).toEqual([a.id, b.id].sort());
    expect(lastId).toBe(a.id);
    expect(await records(again.store)).toEqual([]);
  });

  it("刪除時清單上記下這一次的標記；放回清單時拿掉", async () => {
    const { store, ctl } = controlledStore();
    const { a } = await twoConversations(store);
    ctl.holdMove = true;
    const deleting = deleteConversation(store, a.id).catch((e: unknown) => e);
    await tick(20);
    const raw = JSON.parse(new TextDecoder().decode(await store.readBytes(INDEX))) as { conversations: Array<{ id: string; deletedBy?: string }> };
    const [rec] = await records(store);
    expect(raw.conversations.find((c) => c.id === a.id)?.deletedBy).toBe(rec.replace(/\.json$/, ""));
    ctl.locked = [`${conversationDir(a.id)}/chat.json`];
    ctl.holdMove = false;
    ctl.releaseMove();
    expect(await deleting).toBeInstanceOf(Error);
    const after = JSON.parse(new TextDecoder().decode(await store.readBytes(INDEX))) as { conversations: Array<Record<string, unknown>> };
    const entry = after.conversations.find((c) => c.id === a.id)!;
    expect(["deleted", "deletedAt", "deletedBy"].filter((k) => k in entry)).toEqual([]);
  });
});

describe("讀清單前先等開啟 App 時接著辦的刪除", () => {
  it("接著辦的時候讀清單，會讀到暫時帶著刪除標記的那一項不見了（所以要先等 ready）", async () => {
    const { store, ctl } = controlledStore();
    const { a, b } = await twoConversations(store);
    ctl.holdMove = true;
    void deleteConversation(store, a.id).catch(() => undefined);
    await tick(20);
    const disk = new MemoryStore();
    for (const [k, v] of store.files) disk.files.set(k, v.slice());
    ctl.holdMove = false;
    ctl.releaseMove();
    await tick(20);
    // 重開：接著辦時搬資料夾停住（還搬不走）
    const again = reopen(disk);
    again.ctl.locked = [`${conversationDir(a.id)}/chat.json`];
    again.ctl.holdMove = true;
    const ready = finishPendingDeletes(again.store);
    await tick(20);
    expect((await listConversations(again.store)).list.map((c) => c.id)).toEqual([b.id]);
    again.ctl.holdMove = false;
    again.ctl.releaseMove();
    await ready;
    expect((await listConversations(again.store)).list.map((c) => c.id).sort()).toEqual([a.id, b.id].sort());
  });

  it("App：對話清單、刷的清單在讀之前都先等 ready（點總導師、新增、刪除、切換都經過這裡）", () => {
    const app = readFileSync("src/app/App.tsx", "utf8");
    expect(app).toMatch(/const reloadConversations = useCallback\(async \(\) => \{\s+const seq = conversationList\.start\(\);\s+await ready;\s+const r = await listConversations\(store\);/);
    expect(app).toMatch(/const reloadAttempts = async \(s: SessionRef\) => \{\s+if \(!currentId\) return \[\];\s+const projectId = currentId;\s+await ready;\s+const \{ attempts: list \} = await listAttempts\(store, projectId, s\);/);
    expect(app).toMatch(/await ready;\s+let \{ attempts: list, lastId \} = await listAttempts\(store, currentId, s\);/);
    // App 裡讀清單的地方只有這幾個
    expect(app.match(/await listConversations\(/g)?.length).toBe(1);
    expect(app.match(/await listAttempts\(/g)?.length).toBe(3);
  });
});
