/** 第九輪審查（第八輪修正後的工作目錄）：每一條對應一個回歸測試。 */
import { describe, expect, it } from "vitest";
import { codeFenceMask, findImages } from "../pack/markdown";
import { makePack, setText } from "../pack/testing";
import { importPack, loadProject, packPath, planImport } from "../projects/projects";
import { checkStructureAnswer } from "../chem/answer";
import { attemptDir, createAttempt, loadAttempt, saveAttempt } from "../session/attempts";
import { removeAttachments, retryPendingRemovals, saveAttachment } from "../attach/store";
import { MemoryStore } from "../storage/memory";
import { readJson } from "../storage/fs";

const dec = new TextDecoder();
const enc = new TextEncoder();
const tick = () => new Promise((r) => setTimeout(r, 5));

describe("#1 離開前又編輯了一次：新畫面要等到最後一筆", () => {
  it("第一筆還在寫時排了第二筆：重開時讀到第二筆，之後存檔不會被當成衝突", async () => {
    const s = new MemoryStore();
    const ref = { kind: "notes" as const, node: "ch01/s01" };
    const a = await createAttempt(s, "p", ref);
    const base = await loadAttempt(s, "p", ref, a.id);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const orig = s.writeBytes.bind(s);
    let paused = false;
    s.writeBytes = async (path: string, data: Uint8Array) => {
      if (!paused && path.endsWith("/note.md")) {
        paused = true;
        await gate; // 第一筆卡在半路
      }
      return orig(path, data);
    };
    // 舊畫面：版本號放在 ref 裡，存檔在呼叫當下就排進共用佇列
    const oldRev = { current: base.rev };
    const first = saveAttempt(s, "p", ref, { ...base, markdown: "第一筆" }, new Set(), { rev: oldRev });
    const second = saveAttempt(s, "p", ref, { ...base, markdown: "第一筆＋離開前又寫的" }, new Set(), { rev: oldRev });
    // 新畫面打開
    const loading = loadAttempt(s, "p", ref, a.id);
    await tick();
    release();
    const fresh = await loading;
    expect(await first).toBe(1);
    expect(await second).toBe(2);
    expect(fresh.markdown).toBe("第一筆＋離開前又寫的");
    expect(fresh.rev).toBe(2);
    const newRev = { current: fresh.rev };
    await saveAttempt(s, "p", ref, { ...fresh, markdown: "新畫面寫的" }, new Set(), { rev: newRev });
    expect((await loadAttempt(s, "p", ref, a.id)).markdown).toBe("新畫面寫的");
  });

  it("排到時這一刷已經不要了：略過，不寫入", async () => {
    const s = new MemoryStore();
    const ref = { kind: "notes" as const, node: "ch01/s01" };
    const a = await createAttempt(s, "p", ref);
    const base = await loadAttempt(s, "p", ref, a.id);
    const rev = { current: base.rev };
    expect(await saveAttempt(s, "p", ref, { ...base, markdown: "x" }, new Set(), { rev, skip: () => true })).toBe(0);
    expect(await s.exists(`${attemptDir("p", ref, a.id)}/note.md`)).toBe(false);
    // 不略過時會寫在這裡
    await saveAttempt(s, "p", ref, { ...base, markdown: "x" }, new Set(), { rev });
    expect(await s.exists(`${attemptDir("p", ref, a.id)}/note.md`)).toBe(true);
  });
});

describe("#2 匯入途中開啟專案", () => {
  it("自動復原等匯入結束再判斷，不會刪掉剛寫好的教材", async () => {
    const s = new MemoryStore();
    const p = await importPack(s, makePack(), await planImport(s, makePack()));
    const files = makePack();
    const d = JSON.parse(dec.decode(files.get("pack.json")!));
    d.version = "1.1.0";
    setText(files, "pack.json", JSON.stringify(d));
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let reached!: () => void;
    const inSwap = new Promise<void>((r) => (reached = r));
    const orig = s.writeBytes.bind(s);
    let paused = false;
    s.writeBytes = async (path: string, data: Uint8Array) => {
      if (!paused && path.startsWith(`projects/${p.id}/pack/`)) {
        paused = true;
        reached();
        await gate; // 匯入正在換教材（project.json 標著「匯入中」、暫存還在）
      }
      return orig(path, data);
    };
    const importing = importPack(s, files, await planImport(s, files));
    await inSwap;
    const opening = loadProject(s, p.id);
    await tick();
    release();
    const [r1, r2] = await Promise.all([importing, opening]);
    for (const r of [r1, r2]) {
      expect(r.problem).toBeUndefined();
      expect(r.pack?.version).toBe("1.1.0");
    }
    expect(await s.exists(packPath(p.id, "pack.json"))).toBe(true);
    expect(await s.exists(`projects/${p.id}/pack.next`)).toBe(false);
    expect((await readJson<{ importing?: boolean }>(s, `projects/${p.id}/project.json`)).importing).toBeUndefined();
    // 重新讀取也正常
    expect((await loadProject(s, p.id)).problem).toBeUndefined();
  });
});

describe("#6 按了 ⏹ 之後沒刪成功的附件", () => {
  it("刪檔失敗的記進待刪清單，下次打開時只重刪清單上的（第十輪改法）", async () => {
    const s = new MemoryStore();
    const keep = await saveAttachment(s, "d", { name: "送出的.txt", type: "text/plain", bytes: enc.encode("a") });
    const left = await saveAttachment(s, "d", { name: "停止後留下的.txt", type: "text/plain", bytes: enc.encode("b") });
    const orig = s.remove.bind(s);
    let broken = true;
    s.remove = async (path: string) => {
      if (broken && path.includes(left.id)) throw new Error("刪不掉");
      return orig(path);
    };
    await removeAttachments(s, "d", [left]);
    expect((await s.list("d/attachments")).some((e) => e.name.startsWith(left.id))).toBe(true);
    broken = false;
    await retryPendingRemovals(s, "d");
    const names = (await s.list("d/attachments")).map((e) => e.name);
    expect(names.some((n) => n.startsWith(left.id))).toBe(false);
    expect(names.filter((n) => n.startsWith(keep.id))).toHaveLength(2); // 沒在清單上的不動
    expect(names).not.toContain("_pending-delete.json");
    // 沒有附件資料夾也不出錯
    await retryPendingRemovals(s, "empty");
  });
});

describe("#7 化學答案不受學生畫的順序影響", () => {
  const R = "C[C@@H](O)CC";
  const S = "C[C@H](O)CC";
  const answers = ["CC(O)CC", S]; // 沒指定構型的答案在前，指定構型的在後

  it("畫了一對對映異構物：兩種順序都判對", async () => {
    for (const structures of [[S, R], [R, S]]) {
      const r = await checkStructureAnswer(answers, { line: 1, where: "smiles", structures });
      expect(r.matched).toBe(true);
    }
  });

  it("只畫了同一個構型兩次：兩種順序都判錯，缺的是指定構型的答案", async () => {
    for (const structures of [[R, R], [R, "CC(O)CC"]]) {
      const r = await checkStructureAnswer(answers, { line: 1, where: "smiles", structures });
      expect(r.matched).toBe(false);
      expect(r.missing).toEqual([S]);
    }
  });
});

describe("#8 引文裡的程式碼範例", () => {
  it("> ``` 裡的圖片是範例，不算教材圖", () => {
    const md = ["> 參照式圖片的寫法：", "> ```markdown", "> ![圖][ex]", "> [ex]: https://example.com/x.png", "> ![行內](https://example.com/y.png)", "> ```", "", "![真的圖](images/a.png)"].join("\n");
    expect(findImages(md)).toEqual([["真的圖", "images/a.png"]]);
    expect(codeFenceMask(md.split("\n")).unclosed).toBe(false);
  });

  it("引文結束時，引文裡沒關閉的程式碼區塊跟著結束", () => {
    const lines = ["> ```", "> ![範例](https://example.com/x.png)", "", "![真的圖](images/b.png)"];
    const { mask, unclosed } = codeFenceMask(lines);
    expect(mask).toEqual([true, true, false, false]);
    expect(unclosed).toBe(false);
    expect(findImages(lines.join("\n"))).toEqual([["真的圖", "images/b.png"]]);
  });

  it("最外層程式碼裡的「> ```」只是內容，不會提早結束", () => {
    const lines = ["```", "> ```", "![範例](https://example.com/x.png)", "```", "![真的圖](images/c.png)"];
    expect(codeFenceMask(lines).mask).toEqual([true, true, true, true, false]);
    expect(findImages(lines.join("\n"))).toEqual([["真的圖", "images/c.png"]]);
  });
});
