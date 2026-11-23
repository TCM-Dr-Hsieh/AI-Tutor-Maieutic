/**
 * 混合圖形與 SVG 動畫：第 64 輪審查（docs/review/mixed-shapes.md §73）。
 * 清單上的刪除標記是刪除算數的那一刻，「未完成的刪除」的紀錄只記得要搬哪個資料夾：
 * 1. [P2] 刪除失敗（搬不走）、放回清單後紀錄刪不掉：重開時照舊紀錄刪除，連之後存的新筆記一起刪掉
 *    → 接著辦時清單上沒有標記就不動，只刪掉紀錄
 * 2. [P2] 寫下紀錄、還沒寫上標記就被中斷，重開時清單寫不進去：資料夾照樣搬走、清掉，清單留下一張空白白板
 *    → 同上：沒有標記就不搬
 *    另外：搬不走、標記也拿不掉時，刪除照樣算數（不在清單上），畫面不恢復存檔，下次開啟時再搬
 * 3. [P3] 刪除的提示蓋掉還有效的存檔提醒 → 刪除的提示自己一條
 */
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { deleteWithView } from "../app/deleteWithView";
import { makePack } from "../pack/testing";
import { importPack, planImport } from "../projects/projects";
import { attemptDir, createAttempt, deleteAttempt, listAttempts, loadAttempt, loadAttemptAt, saveAttempt, saveAttemptAt, setLastAttempt } from "../session/attempts";
import type { SessionRef } from "../session/types";
import { forgetUnsavedUnder, leftUnsavedEntries, rememberUnsaved } from "../session/unsaved";
import { MemoryStore } from "../storage/memory";
import { unblockWritesUnder, WritesBlockedError } from "../storage/saveQueue";
import { finishPendingDeletes, PENDING_DIR } from "../storage/trash";

afterEach(() => {
  forgetUnsavedUnder("projects");
  unblockWritesUnder("projects");
});
const REF: SessionRef = { kind: "notes", node: "ch01/s01" };

/** 被占用（locked）的路徑：底下的資料夾搬不走、檔案寫不進去也刪不掉（照 Windows 的樣子） */
function controlledStore() {
  const store = new MemoryStore();
  const moveDir = store.moveDir.bind(store);
  const write = store.writeBytes.bind(store);
  const remove = store.remove.bind(store);
  const ctl = { locked: [] as string[] };
  const isLocked = (path: string) => ctl.locked.some((l) => l === path || l.startsWith(`${path}/`) || path.startsWith(`${l}/`));
  store.moveDir = async (from: string, to: string) => {
    if (isLocked(from)) throw new Error("另一個程式正在使用此檔案 (os error 32)");
    return moveDir(from, to);
  };
  store.writeBytes = async (path: string, data: Uint8Array) => {
    if (isLocked(path)) throw new Error(`${path} 被占用，寫不進去`);
    return write(path, data);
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

async function twoAttempts(store: MemoryStore) {
  const p = await importPack(store, makePack(), await planImport(store, makePack()));
  const first = await createAttempt(store, p.id, REF);
  const second = await createAttempt(store, p.id, REF);
  for (const m of [first, second]) {
    const a = await loadAttempt(store, p.id, REF, m.id);
    await saveAttempt(store, p.id, REF, { ...a, markdown: `${m.name} 的筆記\n` }, new Set());
  }
  await setLastAttempt(store, p.id, REF, second.id);
  const index = `projects/${p.id}/sessions/${REF.node}/notes/index.json`;
  return { p, first, second, dir: attemptDir(p.id, REF, second.id), index };
}

const pendingRecords = async (store: MemoryStore) => (await store.list(PENDING_DIR)).map((e) => `${PENDING_DIR}/${e.name}`);

describe("清單上沒有刪除標記的紀錄：接著辦時不動資料夾，只刪掉紀錄", () => {
  it("檢查者的例子 1：搬不走、放回清單後紀錄刪不掉；之後存了新筆記，重開時不會照舊紀錄刪掉", async () => {
    const { store, ctl } = controlledStore();
    const { p, first, second, dir } = await twoAttempts(store);
    // 第二刷有檔案被占用（搬不走），刪除紀錄也被鎖住（刪不掉）
    ctl.locked = [`${dir}/chat.json`, PENDING_DIR];
    // 寫紀錄時還沒鎖住：等寫完再鎖
    const write = store.writeBytes;
    store.writeBytes = async (path: string, data: Uint8Array) => {
      if (path.startsWith(`${PENDING_DIR}/`)) {
        ctl.locked = ctl.locked.filter((l) => l !== PENDING_DIR);
        await write(path, data);
        ctl.locked.push(path);
        return;
      }
      return write(path, data);
    };
    await expect(deleteAttempt(store, p.id, REF, second.id)).rejects.toThrow("os error 32");
    store.writeBytes = write;
    expect((await pendingRecords(store)).length).toBe(1);
    // 放回清單：打得開，存了新筆記
    expect((await listAttempts(store, p.id, REF)).attempts.map((a) => a.id)).toEqual([first.id, second.id]);
    ctl.locked = ctl.locked.filter((l) => !l.startsWith(dir));
    const a = await loadAttemptAt(store, dir, second.id);
    await saveAttemptAt(store, dir, { ...a, markdown: "刪除失敗後寫的新筆記\n" }, new Set());
    // 重開（紀錄還被鎖住，或已經解鎖）：都不刪
    for (const unlock of [false, true]) {
      const again = reopen(store);
      if (!unlock) again.ctl.locked = [...ctl.locked];
      await finishPendingDeletes(again.store);
      expect((await listAttempts(again.store, p.id, REF)).attempts.map((x) => x.id)).toEqual([first.id, second.id]);
      expect((await loadAttemptAt(again.store, dir, second.id)).markdown).toBe("刪除失敗後寫的新筆記\n");
      expect((await pendingRecords(again.store)).length).toBe(unlock ? 0 : 1);
    }
  });

  it("檢查者的例子 2：寫下紀錄、還沒寫上標記就被中斷，重開時清單被鎖住：資料夾不動，打開還是原本的筆記（不是空白白板）", async () => {
    const { store } = controlledStore();
    const { p, first, second, dir, index } = await twoAttempts(store);
    await store.writeBytes(`${PENDING_DIR}/x.json`, new TextEncoder().encode(JSON.stringify({ dir, item: { path: index, key: "attempts", id: second.id }, wasLast: true })));
    const again = reopen(store);
    again.ctl.locked = [index];
    await finishPendingDeletes(again.store);
    expect(await again.store.exists(`${dir}/note.md`)).toBe(true);
    expect((await listAttempts(again.store, p.id, REF)).attempts.map((x) => x.id)).toEqual([first.id, second.id]);
    expect((await loadAttemptAt(again.store, dir, second.id)).markdown).toBe(`${second.name} 的筆記\n`);
    // 在它上面存新筆記，再重開：還在
    again.ctl.locked = [];
    const a = await loadAttemptAt(again.store, dir, second.id);
    await saveAttemptAt(again.store, dir, { ...a, markdown: "新筆記\n" }, new Set());
    const third = reopen(again.store);
    await finishPendingDeletes(third.store);
    expect((await loadAttemptAt(third.store, dir, second.id)).markdown).toBe("新筆記\n");
  });

  it("有標記、重開時搬不走、清單又寫不進去：資料夾不動、還是藏著（不會變成空白白板），紀錄留著下次再辦", async () => {
    const { store } = controlledStore();
    const { p, first, second, dir, index } = await twoAttempts(store);
    // 寫上標記之後被中斷
    const raw = JSON.parse(new TextDecoder().decode(await store.readBytes(index))) as { attempts: Array<{ id: string; deleted?: boolean }>; lastId?: string };
    raw.attempts = raw.attempts.map((x) => (x.id === second.id ? { ...x, deleted: true, deletedBy: "x" } : x));
    delete raw.lastId;
    await store.writeBytes(index, new TextEncoder().encode(JSON.stringify(raw)));
    await store.writeBytes(`${PENDING_DIR}/x.json`, new TextEncoder().encode(JSON.stringify({ dir, item: { path: index, key: "attempts", id: second.id }, mark: "x", wasLast: true })));
    const again = reopen(store);
    again.ctl.locked = [`${dir}/chat.json`, index];
    await finishPendingDeletes(again.store);
    expect(await again.store.exists(`${dir}/note.md`)).toBe(true);
    expect((await listAttempts(again.store, p.id, REF)).attempts.map((x) => x.id)).toEqual([first.id]);
    expect((await pendingRecords(again.store)).length).toBe(1);
    // 再下次：都解鎖了，接著刪掉
    const third = reopen(again.store);
    await finishPendingDeletes(third.store);
    expect(await third.store.exists(dir)).toBe(false);
    expect(await pendingRecords(third.store)).toEqual([]);
  });
});

describe("搬不走、清單上的標記也拿不掉：刪除照樣算數，下次開啟時再搬", () => {
  it("不在清單上、畫面不恢復存檔、寫入繼續封鎖；下次開啟時搬走", async () => {
    const { store, ctl } = controlledStore();
    const { p, first, second, dir, index } = await twoAttempts(store);
    // 寫上標記之後才鎖住：搬不走，清單也寫不進去
    const write = store.writeBytes;
    store.writeBytes = async (path: string, data: Uint8Array) => {
      await write(path, data);
      if (path === index) ctl.locked = [`${dir}/chat.json`, index];
    };
    // 這一刷有一份離開時沒存成功的草稿（刪除算數時一起丟掉，不會在關窗、匯出前一直重存）
    rememberUnsaved(dir, { ...(await loadAttemptAt(store, dir, second.id)), markdown: "沒存成功的\n" }, true);
    const log: string[] = [];
    const view = { flush: async () => void log.push("flush"), discard: async () => void log.push("discard"), resume: () => void log.push("resume") };
    expect(await deleteWithView(view, () => deleteAttempt(store, p.id, REF, second.id))).toEqual({ leftover: 0, deferred: true });
    store.writeBytes = write;
    expect(log).toEqual(["discard"]);
    expect(leftUnsavedEntries()).toEqual([]);
    expect((await listAttempts(store, p.id, REF)).attempts.map((x) => x.id)).toEqual([first.id]);
    ctl.locked = [];
    await expect(saveAttemptAt(store, dir, await loadAttemptAt(store, dir, second.id), new Set())).rejects.toBeInstanceOf(WritesBlockedError);
    const again = reopen(store);
    await finishPendingDeletes(again.store);
    expect(await again.store.exists(dir)).toBe(false);
    expect((await listAttempts(again.store, p.id, REF)).attempts.map((x) => x.id)).toEqual([first.id]);
  });

  it("App：下次開啟時再搬的提示", () => {
    const app = readFileSync("src/app/App.tsx", "utf8");
    expect(app).toContain('showDeleteNotice(r.deferred ? t("app.deleteDeferred") : r.leftover ? t("app.trashLeft", { count: r.leftover }) : null);');
    expect(readFileSync("src/i18n/zh-TW.ts", "utf8")).toContain('"app.deleteDeferred": "已經從清單拿掉，但資料夾暫時搬不走');
  });
});

describe("刪除的提示自己一條，不蓋掉存檔提醒", () => {
  it("App：刪除的提示另外一條；刪除的失敗、成功都不動原本的提示（例如存檔提醒）", () => {
    const app = readFileSync("src/app/App.tsx", "utf8");
    expect(app).toContain("const [deleteNotice, showDeleteNotice] = useState<string | null>(null);");
    expect(app).toMatch(/\{deleteNotice && \(\s+<div className="storage-banner error" role="alert">\s+<span>⚠ \{deleteNotice\}<\/span>\s+<button type="button" className="btn small" onClick=\{\(\) => showDeleteNotice\(null\)\}>/);
    // 三種刪除：失敗、成功都只動刪除的提示
    expect(app.match(/showDeleteNotice\(toError\(e\)\.message\);/g)?.length).toBe(3);
    expect(app.match(/noteLeftover\(/g)?.length).toBe(3);
    expect(app).not.toMatch(/setError\(toError\(e\)\.message\)/);
    expect(app).not.toContain("deleteNotice.current");
  });
});
