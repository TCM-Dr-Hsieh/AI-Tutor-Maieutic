/**
 * 混合圖形與 SVG 動畫：第 63 輪審查（docs/review/mixed-shapes.md §72）。
 * 1. [P2] 搬資料夾時被中斷（等關窗逾時後選「不存直接關閉」）：重開後完整的白板還在原處、垃圾桶是空的，清單卻已經藏起來，
 *    也不能重試 → 刪除前寫下「未完成的刪除」（deleting/），下次開啟 App 時接著辦：資料夾還在原處就再搬一次、確定刪除；
 *    搬不走就拿掉標記、放回清單；已經搬走就確定刪除
 * 2. [P3] 關窗回報已經刪除的草稿的舊錯誤 → 重存只回報還在等著存的
 * 3. [P3] 重試刪除成功後，畫面還留著前一次失敗的提示 → 這一次刪除的結果蓋掉前一次刪除的提示
 */
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { saveEverything } from "../app/saveEverything";
import { conversationDir, createConversation, deleteConversation, listConversations, loadConversation, saveConversation } from "../mentor/store";
import { makePack } from "../pack/testing";
import { importPack, planImport } from "../projects/projects";
import { attemptDir, createAttempt, deleteAttempt, hasLeftToResave, listAttempts, loadAttempt, loadAttemptAt, resaveLeftUnsaved, saveAttempt, saveAttemptAt, setLastAttempt } from "../session/attempts";
import type { SessionRef } from "../session/types";
import { forgetUnsavedUnder, leftUnsavedEntries } from "../session/unsaved";
import { MemoryStore } from "../storage/memory";
import { unblockWritesUnder, waitForAllSaves } from "../storage/saveQueue";
import { emptyTrash, finishPendingDeletes, PENDING_DIR, TRASH_DIR } from "../storage/trash";

afterEach(() => {
  forgetUnsavedUnder("projects");
  forgetUnsavedUnder("tutor");
  unblockWritesUnder("projects");
  unblockWritesUnder("tutor");
});
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const REF: SessionRef = { kind: "notes", node: "ch01/s01" };

/** 搬資料夾時停住、或失敗；寫某個檔案時停住直到放行（ok = false 時失敗） */
function controlledStore() {
  const store = new MemoryStore();
  const moveDir = store.moveDir.bind(store);
  const write = store.writeBytes.bind(store);
  const ctl = {
    holdMove: false,
    moving: false,
    releaseMove: (_ok: boolean) => undefined as void,
    moveFails: false,
    holdWrite: [] as string[],
    releases: new Map<string, (ok: boolean) => void>(),
  };
  store.moveDir = async (from: string, to: string) => {
    if (ctl.holdMove) {
      ctl.moving = true;
      const ok = await new Promise<boolean>((r) => (ctl.releaseMove = r));
      ctl.moving = false;
      if (!ok) throw new Error("搬移停住後失敗");
    }
    if (ctl.moveFails) throw new Error("另一個程式正在使用此檔案 (os error 32)");
    return moveDir(from, to);
  };
  store.writeBytes = async (path: string, data: Uint8Array) => {
    const hold = ctl.holdWrite.find((h) => path.startsWith(h) && path.endsWith("saving.json"));
    if (hold) {
      ctl.holdWrite = ctl.holdWrite.filter((h) => h !== hold);
      if (!(await new Promise<boolean>((r) => ctl.releases.set(hold, r)))) throw new Error("寫入失敗（停住後）");
    }
    return write(path, data);
  };
  return { store, ctl };
}

/** 重開 App：同一份磁碟資料，新的 store（佇列、封鎖、記憶體裡的東西都是新的） */
function reopen(from: MemoryStore) {
  const store = new MemoryStore();
  for (const [k, v] of from.files) store.files.set(k, v.slice());
  const ctl = controlledStore();
  for (const [k, v] of store.files) ctl.store.files.set(k, v);
  return ctl;
}

async function twoAttempts(store: MemoryStore) {
  const p = await importPack(store, makePack(), await planImport(store, makePack()));
  const first = await createAttempt(store, p.id, REF);
  const second = await createAttempt(store, p.id, REF);
  for (const m of [first, second]) {
    const a = await loadAttempt(store, p.id, REF, m.id);
    await saveAttempt(store, p.id, REF, { ...a, markdown: `${m.name} 的筆記\n` }, new Set());
  }
  await setLastAttempt(store, p.id, REF, second.id);
  return { p, first, second, dir: attemptDir(p.id, REF, second.id) };
}

/** 刪除第二刷，在搬資料夾時停住；這時候的磁碟就是「關窗時」的樣子。之後讓原本的刪除失敗結束（佇列放開） */
async function interruptedDelete(store: MemoryStore, ctl: ReturnType<typeof controlledStore>["ctl"], run: () => Promise<unknown>) {
  ctl.holdMove = true;
  const deleting = run().catch(() => undefined);
  await tick(20);
  expect(ctl.moving).toBe(true);
  const atClose = new MemoryStore();
  for (const [k, v] of store.files) atClose.files.set(k, v.slice());
  ctl.releaseMove(false);
  await deleting;
  return atClose;
}

describe("搬資料夾時被中斷：下次開啟 App 時接著辦", () => {
  it("檢查者的例子：刪除第二刷時搬資料夾停住，選「不存直接關閉」：重開時完整的第二刷還在原處，接著搬進垃圾桶、確定刪除", async () => {
    const { store, ctl } = controlledStore();
    const { p, first, second, dir } = await twoAttempts(store);
    const disk = await interruptedDelete(store, ctl, () => deleteAttempt(store, p.id, REF, second.id));
    // 關窗時的磁碟：清單已經藏起來、資料夾還在原處、有一筆未完成的刪除
    expect((await listAttempts(disk, p.id, REF)).attempts.map((a) => a.id)).toEqual([first.id]);
    expect(await disk.exists(`${dir}/note.md`)).toBe(true);
    expect((await disk.list(PENDING_DIR)).length).toBe(1);
    // 重開
    const again = reopen(disk);
    await finishPendingDeletes(again.store);
    expect(await again.store.exists(dir)).toBe(false);
    expect((await listAttempts(again.store, p.id, REF)).attempts.map((a) => a.id)).toEqual([first.id]);
    expect(await again.store.list(PENDING_DIR)).toEqual([]);
    await emptyTrash(again.store);
    expect(await again.store.list(TRASH_DIR)).toEqual([]);
  });

  it("重開時還是搬不走（檔案還被占用）：拿掉標記、放回清單（上次打開的也還原），完整的白板打得開、可以再刪", async () => {
    const { store, ctl } = controlledStore();
    const { p, first, second } = await twoAttempts(store);
    // 刪的是第一刷，它是上次打開的那一刷（清單沒記上次打開的時，會改開最後一刷：第二刷）
    await setLastAttempt(store, p.id, REF, first.id);
    const firstDir = attemptDir(p.id, REF, first.id);
    const disk = await interruptedDelete(store, ctl, () => deleteAttempt(store, p.id, REF, first.id));
    const again = reopen(disk);
    again.ctl.moveFails = true;
    await finishPendingDeletes(again.store);
    const { attempts, lastId } = await listAttempts(again.store, p.id, REF);
    expect(attempts.map((a) => a.id)).toEqual([first.id, second.id]);
    expect(lastId).toBe(first.id);
    expect((await loadAttemptAt(again.store, firstDir, first.id)).markdown).toBe(`${first.name} 的筆記\n`);
    expect(await again.store.list(PENDING_DIR)).toEqual([]);
    // 解除占用後再刪
    again.ctl.moveFails = false;
    await deleteAttempt(again.store, p.id, REF, first.id);
    expect((await listAttempts(again.store, p.id, REF)).attempts.map((a) => a.id)).toEqual([second.id]);
  });

  it("搬完了、紀錄還沒刪就被中斷：重開時確定刪除，只刪掉紀錄", async () => {
    const { store } = controlledStore();
    const { p, first, second, dir } = await twoAttempts(store);
    // 搬完、刪紀錄之前：放回一筆紀錄（模擬刪紀錄之前被中斷）
    const record = new TextEncoder().encode(JSON.stringify({ dir, item: { path: `projects/${p.id}/sessions/${REF.node}/notes/index.json`, key: "attempts", id: second.id }, wasLast: true }));
    await deleteAttempt(store, p.id, REF, second.id);
    await store.writeBytes(`${PENDING_DIR}/x.json`, record);
    const again = reopen(store);
    await finishPendingDeletes(again.store);
    expect((await listAttempts(again.store, p.id, REF)).attempts.map((a) => a.id)).toEqual([first.id]);
    expect(await again.store.exists(dir)).toBe(false);
    expect(await again.store.list(PENDING_DIR)).toEqual([]);
  });

  it("寫下紀錄、還沒寫上標記就被中斷：這一筆刪除沒有成立，資料夾不動、只刪掉紀錄（第 64 輪起）", async () => {
    const { store } = controlledStore();
    const { p, first, second, dir } = await twoAttempts(store);
    const index = `projects/${p.id}/sessions/${REF.node}/notes/index.json`;
    expect(await store.exists(index)).toBe(true);
    await store.writeBytes(`${PENDING_DIR}/x.json`, new TextEncoder().encode(JSON.stringify({ dir, item: { path: index, key: "attempts", id: second.id }, wasLast: true })));
    const again = reopen(store);
    await finishPendingDeletes(again.store);
    const { attempts, lastId } = await listAttempts(again.store, p.id, REF);
    expect(attempts.map((a) => a.id)).toEqual([first.id, second.id]);
    expect(lastId).toBe(second.id);
    expect((await loadAttemptAt(again.store, dir, second.id)).markdown).toBe(`${second.name} 的筆記\n`);
    expect(await again.store.list(PENDING_DIR)).toEqual([]);
  });

  it("總導師的對話也一樣：搬資料夾時被中斷，重開時接著辦", async () => {
    const { store, ctl } = controlledStore();
    const conv = await createConversation(store, "對話");
    const loaded = await loadConversation(store, conv.id);
    await saveConversation(store, { ...loaded, markdown: "原來的字\n" }, new Set());
    const disk = await interruptedDelete(store, ctl, () => deleteConversation(store, conv.id));
    expect((await listConversations(disk)).list).toEqual([]);
    const again = reopen(disk);
    again.ctl.moveFails = true;
    await finishPendingDeletes(again.store);
    expect((await listConversations(again.store)).list.map((c) => c.id)).toEqual([conv.id]);
    expect((await loadConversation(again.store, conv.id)).markdown).toBe("原來的字\n");
    expect(await again.store.exists(conversationDir(conv.id))).toBe(true);
  });

  it("紀錄壞掉：刪掉它，什麼都不動；同一個 store 只辦一次", async () => {
    const { store } = controlledStore();
    const { p, first, second } = await twoAttempts(store);
    await store.writeBytes(`${PENDING_DIR}/bad.json`, new TextEncoder().encode("{壞掉"));
    const again = reopen(store);
    const a = finishPendingDeletes(again.store);
    expect(finishPendingDeletes(again.store)).toBe(a);
    await a;
    expect(await again.store.list(PENDING_DIR)).toEqual([]);
    expect((await listAttempts(again.store, p.id, REF)).attempts.map((x) => x.id)).toEqual([first.id, second.id]);
  });

  it("刪除成功、刪除失敗（搬不走、清單寫不進去）時都不留紀錄", async () => {
    const { store, ctl } = controlledStore();
    const { p, first, second } = await twoAttempts(store);
    const index = `projects/${p.id}/sessions/${REF.node}/notes/index.json`;
    const write = store.writeBytes;
    store.writeBytes = async (path: string, data: Uint8Array) => {
      if (path === index) throw new Error("清單寫不進去");
      return write(path, data);
    };
    await expect(deleteAttempt(store, p.id, REF, second.id)).rejects.toThrow("清單寫不進去");
    expect(await store.list(PENDING_DIR)).toEqual([]);
    store.writeBytes = write;
    ctl.moveFails = true;
    await expect(deleteAttempt(store, p.id, REF, second.id)).rejects.toThrow("os error 32");
    expect(await store.list(PENDING_DIR)).toEqual([]);
    ctl.moveFails = false;
    await deleteAttempt(store, p.id, REF, first.id);
    expect(await store.list(PENDING_DIR)).toEqual([]);
  });

  it("App：開啟時先接著辦上次沒做完的刪除，專案清單、對話清單、清垃圾桶都等它做完", () => {
    const app = readFileSync("src/app/App.tsx", "utf8");
    expect(app).toContain("const ready = useMemo(() => finishPendingDeletes(store), [store]);");
    expect(app).toContain("void ready.then(refresh);");
    expect(app).toMatch(/const reloadConversations = useCallback\(async \(\) => \{\s+const seq = conversationList\.start\(\);\s+await ready;\s+const r = await listConversations\(store\);/);
    expect(app).toContain("void ready.then(() => emptyTrash(store));");
  });
});

describe("關窗：只回報還在等著存的", () => {
  it("檢查者的例子：兩份待補存的草稿，第一份補存失敗後刪除完成，第二份存好：不回報", async () => {
    const { store, ctl } = controlledStore();
    const p = await importPack(store, makePack(), await planImport(store, makePack()));
    // 兩刷各有一份離開的白板，最後一筆只在記憶體
    const drafts = [];
    for (const name of ["甲", "乙"]) {
      const m = await createAttempt(store, p.id, REF);
      const dir = attemptDir(p.id, REF, m.id);
      const a = await loadAttemptAt(store, dir, m.id);
      ctl.holdWrite.push(dir);
      const leaving = saveAttemptAt(store, dir, { ...a, markdown: `${name}的新行\n` }, new Set(), { rev: { current: a.rev }, closed: () => true }).catch(() => undefined);
      await tick(10);
      ctl.releases.get(dir)!(false);
      await leaving;
      drafts.push({ id: m.id, dir });
    }
    expect(leftUnsavedEntries().length).toBe(2);
    // 關窗：補存兩份，都停在寫交易紀錄
    ctl.holdWrite.push(drafts[0].dir, drafts[1].dir);
    let result: string | null | undefined;
    void saveEverything({ flush: async () => undefined, waitAll: waitForAllSaves, pending: () => false, saveLeft: (s) => resaveLeftUnsaved(store, s), leftover: hasLeftToResave }).then((r) => (result = r));
    await tick(20);
    // 確認刪除第一份的那一刷；第一份補存失敗，刪除完成
    const deleting = deleteAttempt(store, p.id, REF, drafts[0].id);
    await tick(10);
    ctl.releases.get(drafts[0].dir)!(false);
    await deleting;
    // 第二份存好
    await tick(20);
    ctl.releases.get(drafts[1].dir)!(true);
    await tick(150);
    expect(leftUnsavedEntries()).toEqual([]);
    expect(result).toBeNull();
  });

  it("重存失敗、那一份還在等著存：照常回報", async () => {
    const { store, ctl } = controlledStore();
    const p = await importPack(store, makePack(), await planImport(store, makePack()));
    const m = await createAttempt(store, p.id, REF);
    const dir = attemptDir(p.id, REF, m.id);
    const a = await loadAttemptAt(store, dir, m.id);
    ctl.holdWrite.push(dir);
    const leaving = saveAttemptAt(store, dir, { ...a, markdown: "新行\n" }, new Set(), { rev: { current: a.rev }, closed: () => true }).catch(() => undefined);
    await tick(10);
    ctl.releases.get(dir)!(false);
    await leaving;
    ctl.holdWrite.push(dir);
    const resaving = resaveLeftUnsaved(store);
    await tick(10);
    ctl.releases.get(dir)!(false);
    expect(await resaving).toEqual(["寫入失敗（停住後）"]);
  });
});

describe("刪除的提示：這一次刪除的結果蓋掉前一次刪除的提示", () => {
  it("App：三種刪除的失敗、成功都經過 showDeleteNotice；成功時沒有剩下的檔案就清掉前一次刪除的提示（第 64 輪起是自己一條提示）", () => {
    const app = readFileSync("src/app/App.tsx", "utf8");
    expect(app).toContain("const [deleteNotice, showDeleteNotice] = useState<string | null>(null);");
    expect(app).toContain('showDeleteNotice(r.deferred ? t("app.deleteDeferred") : r.leftover ? t("app.trashLeft", { count: r.leftover }) : null);');
    expect(app.match(/showDeleteNotice\(toError\(e\)\.message\);/g)?.length).toBe(3);
    expect(app.match(/noteLeftover\(/g)?.length).toBe(3);
    expect(app).not.toMatch(/setError\(toError\(e\)\.message\)/);
  });
});
