/**
 * 混合圖形與 SVG 動畫：第 62 輪審查（docs/review/mixed-shapes.md §71）。
 * 0. （使用者要求）刪除專案刪到一半就失敗，缺資料的專案留在清單上
 * 1. [P3] 一個檔案都沒刪掉時畫面沒有提示失敗：Tauri 的錯誤是字串，取 .message 得到 undefined
 *    → Tauri 的 FileStore 丟出的錯誤一律轉成 Error
 * 2. [P3] 部分刪除後，留下的筆記與對話沒有重試清理的入口，也沒有告知
 *    → 刪除先把整個資料夾搬進垃圾桶（一次改名：整個搬過去或完全沒動），搬過去就算刪除了，再清垃圾桶；
 *      有檔案被占用時搬不走，什麼都沒動（之後可以從清單再刪一次）；垃圾桶清不掉的告訴使用者，之後自動再清
 * 3. [P3] 背景補存失敗，刪除還沒做完就問「不存直接關閉」 → 補存失敗也一樣，有正在進行的刪除就先等它做完
 */
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { saveEverything } from "../app/saveEverything";
import { makePack } from "../pack/testing";
import { deleteProject, importPack, listProjects, planImport, projectDir } from "../projects/projects";
import { attemptDir, createAttempt, deleteAttempt, hasLeftToResave, listAttempts, loadAttempt, loadAttemptAt, resaveLeftUnsaved, saveAttempt, saveAttemptAt } from "../session/attempts";
import type { SessionRef } from "../session/types";
import { forgetUnsavedUnder, leftUnsavedEntries } from "../session/unsaved";
import { NotFoundError, toError, withErrorObjects } from "../storage/fs";
import { MemoryStore } from "../storage/memory";
import { unblockWritesUnder, waitForAllSaves } from "../storage/saveQueue";
import { emptyTrash, TRASH_DIR } from "../storage/trash";

afterEach(() => {
  forgetUnsavedUnder("projects");
  unblockWritesUnder("projects");
});
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const REF: SessionRef = { kind: "notes", node: "ch01/s01" };

/**
 * 照 Windows 的樣子：被占用（locked）的檔案所在的資料夾搬不走（改名失敗）；刪除時逐檔刪，刪到被占用的那一個就停。
 * 搬進垃圾桶時，被占用的檔案跟著搬過去（模擬搬的時候還沒被占用、清垃圾桶時才被占用）用 lockAfterMove
 */
function controlledStore() {
  const store = new MemoryStore();
  const moveDir = store.moveDir.bind(store);
  const remove = store.remove.bind(store);
  const write = store.writeBytes.bind(store);
  const ctl = {
    locked: [] as string[],
    lockAfterMove: null as string | null,
    holdWrite: null as string | null,
    releaseWrite: (_ok: boolean) => undefined as void,
    asString: false,
  };
  store.moveDir = async (from: string, to: string) => {
    if (ctl.locked.some((l) => l.startsWith(`${from}/`))) {
      const message = "另一個程式正在使用此檔案，程序無法存取。 (os error 32)";
      // Tauri 的外掛丟出的是字串
      throw ctl.asString ? message : new Error(message);
    }
    await moveDir(from, to);
    if (ctl.lockAfterMove && ctl.lockAfterMove.startsWith(`${from}/`)) ctl.locked.push(to + ctl.lockAfterMove.slice(from.length));
  };
  store.remove = async (path: string) => {
    const locked = ctl.locked.filter((l) => l === path || l.startsWith(`${path}/`));
    if (!locked.length) return remove(path);
    for (const k of [...store.files.keys()].filter((k) => k.startsWith(`${path}/`)).sort()) {
      if (locked.includes(k)) throw new Error("另一個程式正在使用此檔案 (os error 32)");
      await remove(k);
    }
  };
  store.writeBytes = async (path: string, data: Uint8Array) => {
    if (ctl.holdWrite && path.endsWith(ctl.holdWrite)) {
      ctl.holdWrite = null;
      if (!(await new Promise<boolean>((r) => (ctl.releaseWrite = r)))) throw new Error("寫入失敗（停住後）");
    }
    return write(path, data);
  };
  return { store, ctl };
}

async function projectWithNotes(store: MemoryStore) {
  const p = await importPack(store, makePack(), await planImport(store, makePack()));
  const meta = await createAttempt(store, p.id, REF);
  const a = await loadAttempt(store, p.id, REF, meta.id);
  await saveAttempt(store, p.id, REF, { ...a, markdown: "筆記\n" }, new Set());
  return { p, meta, dir: attemptDir(p.id, REF, meta.id) };
}

describe("刪除專案：整個搬進垃圾桶，不會刪到一半", () => {
  it("專案裡有檔案被占用：整個搬不走，刪除失敗、專案完整留在清單上，照常可以存檔；解除占用後再刪就刪掉了", async () => {
    const { store, ctl } = controlledStore();
    const { p, meta, dir } = await projectWithNotes(store);
    const before = [...store.files.keys()].filter((k) => k.startsWith(`${projectDir(p.id)}/`)).sort();
    ctl.locked = [`${dir}/chat.json`];
    await expect(deleteProject(store, p.id)).rejects.toThrow("os error 32");
    // 什麼都沒動
    expect([...store.files.keys()].filter((k) => k.startsWith(`${projectDir(p.id)}/`)).sort()).toEqual(before);
    const list = await listProjects(store);
    expect(list.map((x) => [x.id, !!x.pack])).toEqual([[p.id, true]]);
    const a = await loadAttempt(store, p.id, REF, meta.id);
    await saveAttempt(store, p.id, REF, { ...a, markdown: "還能存\n" }, new Set());
    // 解除占用
    ctl.locked = [];
    expect(await deleteProject(store, p.id)).toEqual({ leftover: 0 });
    expect(await listProjects(store)).toEqual([]);
    expect([...store.files.keys()]).toEqual([]);
  });

  it("刪除後重新匯入同一個學習包：是全新的專案（沒有舊的刷題紀錄）", async () => {
    const { store } = controlledStore();
    const { p } = await projectWithNotes(store);
    await deleteProject(store, p.id);
    const again = await importPack(store, makePack(), await planImport(store, makePack()));
    expect(again.id).toBe(p.id);
    expect((await listAttempts(store, p.id, REF)).attempts).toEqual([]);
  });
});

describe("垃圾桶清不掉的檔案：已經刪除了，告訴使用者，之後自動再清", () => {
  it("刪除一刷：搬過去之後清垃圾桶時有檔案被占用：一刷已經刪除（清單上沒有），回傳剩下幾個檔案；之後再清就清掉了", async () => {
    const { store, ctl } = controlledStore();
    const { p, meta, dir } = await projectWithNotes(store);
    const second = await createAttempt(store, p.id, REF);
    ctl.lockAfterMove = `${dir}/note.md`;
    const result = await deleteAttempt(store, p.id, REF, meta.id);
    expect(result.leftover).toBeGreaterThan(0);
    expect((await listAttempts(store, p.id, REF)).attempts.map((a) => a.id)).toEqual([second.id]);
    expect(await store.list(dir)).toEqual([]);
    expect((await store.list(TRASH_DIR)).length).toBe(1);
    // 還被占用：再清一次也清不掉
    expect(await emptyTrash(store)).toBe(result.leftover);
    // 解除占用後（下一次刪除、下次開啟 App）：清掉了
    ctl.locked = [];
    expect(await emptyTrash(store)).toBe(0);
    expect(await store.list(TRASH_DIR)).toEqual([]);
  });

  it("之後每一次刪除都順便再清垃圾桶（剩下的檔案算在那一次）", async () => {
    const { store, ctl } = controlledStore();
    const { p, meta, dir } = await projectWithNotes(store);
    const other = await createAttempt(store, p.id, REF);
    ctl.lockAfterMove = `${dir}/note.md`;
    expect((await deleteAttempt(store, p.id, REF, meta.id)).leftover).toBeGreaterThan(0);
    ctl.lockAfterMove = null;
    ctl.locked = [];
    expect(await deleteAttempt(store, p.id, REF, other.id)).toEqual({ leftover: 0 });
    expect(await store.list(TRASH_DIR)).toEqual([]);
  });

  it("清垃圾桶時讀不到垃圾桶：刪除照樣算數（剩下的下次再清）", async () => {
    const { store } = controlledStore();
    const { p, meta } = await projectWithNotes(store);
    const list = store.list.bind(store);
    store.list = async (dir: string) => {
      if (dir === TRASH_DIR) throw new Error("讀不到垃圾桶");
      return list(dir);
    };
    expect(await deleteAttempt(store, p.id, REF, meta.id)).toEqual({ leftover: 0 });
    expect((await listAttempts(store, p.id, REF)).attempts.map((a) => a.id)).not.toContain(meta.id);
    store.list = list;
    expect(await emptyTrash(store)).toBe(0);
    expect(await store.list(TRASH_DIR)).toEqual([]);
  });

  it("刪除一個從來沒存過的刷（資料夾不存在）：照常從清單拿掉", async () => {
    const { store } = controlledStore();
    const { p } = await projectWithNotes(store);
    const empty = await createAttempt(store, p.id, REF);
    for (const k of [...store.files.keys()].filter((k) => k.startsWith(`${attemptDir(p.id, REF, empty.id)}/`))) store.files.delete(k);
    expect(await deleteAttempt(store, p.id, REF, empty.id)).toEqual({ leftover: 0 });
    expect((await listAttempts(store, p.id, REF)).attempts.map((a) => a.id)).not.toContain(empty.id);
  });

  it("App：刪除後告訴使用者垃圾桶裡剩下的檔案，開啟 App 時再清垃圾桶", () => {
    const app = readFileSync("src/app/App.tsx", "utf8");
    expect(app).toContain("void ready.then(() => emptyTrash(store));");
    expect(app).toContain('showDeleteNotice(r.deferred ? t("app.deleteDeferred") : r.leftover ? t("app.trashLeft", { count: r.leftover }) : null);');
    expect(app).toContain("noteLeftover(result);");
    expect(readFileSync("src/i18n/zh-TW.ts", "utf8")).toContain('"app.trashLeft": "已經刪除，但有 {count} 個檔案暫時刪不掉');
  });
});

describe("搬資料夾（記憶體版，和桌面版的規則一樣）", () => {
  it("整個搬過去、原本的不見；目的地已經存在、原本的不存在時丟出錯誤，什麼都沒動", async () => {
    const store = new MemoryStore();
    await store.writeBytes("a/x.txt", new Uint8Array([1]));
    await store.writeBytes("a/sub/y.txt", new Uint8Array([2]));
    await store.writeBytes("b/z.txt", new Uint8Array([3]));
    await expect(store.moveDir("a", "b")).rejects.toThrow("已經存在");
    await expect(store.moveDir("沒有", "c")).rejects.toBeInstanceOf(NotFoundError);
    expect([...store.files.keys()].sort()).toEqual(["a/sub/y.txt", "a/x.txt", "b/z.txt"]);
    await store.moveDir("a", "t/1");
    expect([...store.files.keys()].sort()).toEqual(["b/z.txt", "t/1/sub/y.txt", "t/1/x.txt"]);
    expect(await store.readBytes("t/1/sub/y.txt")).toEqual(new Uint8Array([2]));
  });
});

describe("錯誤一律是 Error（畫面才看得到訊息）", () => {
  it("檢查者的例子：刪除時 Windows 拒絕移動（Tauri 丟出字串）：刪除的錯誤有訊息，可以顯示", async () => {
    const { store: raw, ctl } = controlledStore();
    const { p, meta } = await projectWithNotes(raw);
    ctl.asString = true;
    ctl.locked = [`${attemptDir(p.id, REF, meta.id)}/chat.json`];
    const store = withErrorObjects(raw);
    const e = await deleteAttempt(store, p.id, REF, meta.id).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(Error);
    expect((e as Error).message).toBe("另一個程式正在使用此檔案，程序無法存取。 (os error 32)");
    expect(toError(e).message).toBe((e as Error).message);
  });

  it("包一層之後：非同步、同步丟出的字串都變成 Error；原本的 Error、回傳值、屬性不變", async () => {
    const original = new NotFoundError("a.txt");
    const target = {
      kind: "tauri" as const,
      async rejectString() {
        throw "壞掉了";
      },
      throwString() {
        throw "同步壞掉";
      },
      async rejectError() {
        throw original;
      },
      async ok() {
        return 42;
      },
    };
    const w = withErrorObjects(target);
    expect(w.kind).toBe("tauri");
    await expect(w.ok()).resolves.toBe(42);
    const e1 = await w.rejectString().catch((x: unknown) => x);
    expect(e1).toBeInstanceOf(Error);
    expect((e1 as Error).message).toBe("壞掉了");
    let e2: unknown;
    try {
      w.throwString();
    } catch (x) {
      e2 = x;
    }
    expect(e2).toBeInstanceOf(Error);
    expect((e2 as Error).message).toBe("同步壞掉");
    await expect(w.rejectError()).rejects.toBe(original);
  });

  it("桌面版的 FileStore 包了這一層；App 顯示刪除錯誤時也先轉成 Error", () => {
    expect(readFileSync("src/storage/index.ts", "utf8")).toContain("current = withErrorObjects(new TauriStore());");
    const app = readFileSync("src/app/App.tsx", "utf8");
    expect(app.match(/showDeleteNotice\(toError\(e\)\.message\);/g)?.length).toBe(3);
  });
});

describe("背景補存失敗：有正在進行的刪除就先等它做完", () => {
  it("檢查者的例子：關窗正在補存已離開的白板時確認刪除專案，補存失敗：等刪除做完（那一份一起丟掉），不問", async () => {
    const { store, ctl } = controlledStore();
    const { p, meta, dir } = await projectWithNotes(store);
    // 離開的白板：最後一筆沒存成功，只在記憶體
    const a = await loadAttemptAt(store, dir, meta.id);
    const rev = { current: a.rev };
    ctl.holdWrite = "saving.json";
    const leaving = saveAttemptAt(store, dir, { ...a, markdown: "筆記\n新的一行\n" }, new Set(), { rev, closed: () => true }).catch(() => undefined);
    await tick(10);
    ctl.releaseWrite(false);
    await leaving;
    expect(leftUnsavedEntries().map(([d]) => d)).toEqual([dir]);
    // 關窗：補存時停在寫交易紀錄
    ctl.holdWrite = "saving.json";
    let result: string | null | undefined;
    void saveEverything({ flush: async () => undefined, waitAll: waitForAllSaves, pending: () => false, saveLeft: (s) => resaveLeftUnsaved(store, s), leftover: hasLeftToResave }).then((r) => (result = r));
    await tick(20);
    // 這時候確認刪除專案；補存失敗
    const deleting = deleteProject(store, p.id);
    await tick(10);
    ctl.releaseWrite(false);
    await tick(20);
    await deleting;
    await tick(100);
    expect(result).toBeNull();
    expect(leftUnsavedEntries()).toEqual([]);
    expect(await listProjects(store)).toEqual([]);
  });

  it("沒有正在進行的刪除時補存失敗：照常馬上回報", async () => {
    const { store, ctl } = controlledStore();
    const { meta, dir } = await projectWithNotes(store);
    const a = await loadAttemptAt(store, dir, meta.id);
    ctl.holdWrite = "saving.json";
    const leaving = saveAttemptAt(store, dir, { ...a, markdown: "新的一行\n" }, new Set(), { rev: { current: a.rev }, closed: () => true }).catch(() => undefined);
    await tick(10);
    ctl.releaseWrite(false);
    await leaving;
    ctl.holdWrite = "saving.json";
    let result: string | null | undefined;
    void saveEverything({ flush: async () => undefined, waitAll: waitForAllSaves, pending: () => false, saveLeft: (s) => resaveLeftUnsaved(store, s), leftover: hasLeftToResave }).then((r) => (result = r));
    await tick(20);
    ctl.releaseWrite(false);
    await tick(20);
    expect(result).toBe("還有 1 份離開的白板沒存成功：寫入失敗（停住後）");
  });
});
