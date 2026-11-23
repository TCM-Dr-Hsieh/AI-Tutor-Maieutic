/** 第十輪審查（第九輪修正後的工作目錄）：每一條對應一個回歸測試。 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { codeFenceMask, findImages } from "../pack/markdown";
import { makePack, setText } from "../pack/testing";
import { deleteProject, importPack, loadProject, packPath, planImport, projectDir } from "../projects/projects";
import { checkStructureAnswer, finalProducts, findStudentStructures } from "../chem/answer";
import { parseReaction, reactionToSpec } from "../chem/reaction";
import { attemptDir, createAttempt, loadAttempt, onLeftUnsaved, peekUnsaved, saveAttempt } from "../session/attempts";
import { removeAttachments, retryPendingRemovals, saveAttachment } from "../attach/store";
import type { LineBlame } from "../lib/history";
import { MemoryStore } from "../storage/memory";
import { readJson, writeJson } from "../storage/fs";

const dec = new TextDecoder();
const enc = new TextEncoder();
const tick = () => new Promise((r) => setTimeout(r, 5));

function v2Pack() {
  const files = makePack();
  const d = JSON.parse(dec.decode(files.get("pack.json")!));
  d.version = "1.1.0";
  setText(files, "pack.json", JSON.stringify(d));
  return files;
}

describe("#1 打開時不會誤刪已經送出的附件", () => {
  it("沒有待刪清單時什麼都不刪（不再依對話紀錄推斷；對話紀錄讀不到也一樣）", async () => {
    const s = new MemoryStore();
    const sent = await saveAttachment(s, "d", { name: "送出的.txt", type: "text/plain", bytes: enc.encode("a") });
    await s.writeBytes("d/chat.json", enc.encode("{壞掉的 JSON"));
    await retryPendingRemovals(s, "d");
    expect((await s.list("d/attachments")).filter((e) => e.name.startsWith(sent.id))).toHaveLength(2);
  });

  it("同時重刪兩次（開發版會打開兩次）、刪不存在的檔會丟錯（瀏覽器的儲存）：清單照樣清掉", async () => {
    const s = new MemoryStore();
    const sent = await saveAttachment(s, "d", { name: "送出的.txt", type: "text/plain", bytes: enc.encode("a") });
    const stopped = await saveAttachment(s, "d", { name: "停止的.txt", type: "text/plain", bytes: enc.encode("b") });
    const orig = s.remove.bind(s);
    let broken = true;
    s.remove = async (path: string) => {
      if (broken && path.includes(stopped.id)) throw new Error("刪不掉");
      if (!(await s.exists(path))) throw new DOMException("找不到", "NotFoundError");
      return orig(path);
    };
    await removeAttachments(s, "d", [stopped]);
    expect(await s.exists("d/attachments/_pending-delete.json")).toBe(true);
    broken = false;
    await Promise.all([retryPendingRemovals(s, "d"), retryPendingRemovals(s, "d")]);
    const names = (await s.list("d/attachments")).map((e) => e.name).sort();
    expect(names.some((n) => n.startsWith(stopped.id))).toBe(false);
    expect(names.filter((n) => n.startsWith(sent.id))).toHaveLength(2);
    expect(names).not.toContain("_pending-delete.json");
  });
});

describe("#2 離開時最後一筆存檔失敗", () => {
  it("內容留在記憶體、App 收到提醒；重新打開時同一個版本就恢復，存成功後清掉", async () => {
    const s = new MemoryStore();
    const ref = { kind: "notes" as const, node: "ch01/s01" };
    const a = await createAttempt(s, "p", ref);
    const dir = attemptDir("p", ref, a.id);
    const base = await loadAttempt(s, "p", ref, a.id);
    const messages: string[] = [];
    const off = onLeftUnsaved((m) => messages.push(m));
    const orig = s.writeBytes.bind(s);
    s.writeBytes = async (path: string, data: Uint8Array) => {
      if (path.endsWith("/saving.json")) throw new Error("磁碟滿了");
      return orig(path, data);
    };
    const rev = { current: base.rev };
    await expect(saveAttempt(s, "p", ref, { ...base, markdown: "離開前寫的" }, new Set(), { rev, closed: () => true })).rejects.toThrow("磁碟滿了");
    off();
    expect(messages).toEqual(["磁碟滿了"]);
    s.writeBytes = orig;
    // 重新打開：磁碟上還是同一個版本 → 恢復
    const disk = await loadAttempt(s, "p", ref, a.id);
    const restored = peekUnsaved(dir, disk.rev);
    expect(restored?.markdown).toBe("離開前寫的");
    // 第十一輪：重存成功之前都還在（打開時讀取失敗、重存又失敗都不會丟掉）
    expect(peekUnsaved(dir, disk.rev)?.markdown).toBe("離開前寫的");
    // 重存成功後才清掉
    const r2 = { current: disk.rev };
    await saveAttempt(s, "p", ref, restored!, new Set(), { rev: r2 });
    expect((await loadAttempt(s, "p", ref, a.id)).markdown).toBe("離開前寫的");
    expect(peekUnsaved(dir, r2.current)).toBeNull();
  });

  it("磁碟上已經是別的版本：不恢復舊內容", async () => {
    const s = new MemoryStore();
    const ref = { kind: "notes" as const, node: "ch01/s02" };
    const a = await createAttempt(s, "p", ref);
    const dir = attemptDir("p", ref, a.id);
    const base = await loadAttempt(s, "p", ref, a.id);
    const orig = s.writeBytes.bind(s);
    s.writeBytes = async () => {
      throw new Error("暫時失敗");
    };
    await expect(saveAttempt(s, "p", ref, { ...base, markdown: "舊的" }, new Set(), { rev: { current: base.rev } })).rejects.toThrow();
    s.writeBytes = orig;
    await saveAttempt(s, "p", ref, { ...base, markdown: "別處存的新內容" }, new Set());
    expect(peekUnsaved(dir, (await loadAttempt(s, "p", ref, a.id)).rev)).toBeNull();
  });
});

describe("#3 上次更新失敗、完整的新版只剩暫存", () => {
  async function stuck() {
    const s = new MemoryStore();
    const p = await importPack(s, makePack(), await planImport(s, makePack()));
    const orig = s.writeBytes.bind(s);
    let broken = true;
    s.writeBytes = async (path: string, data: Uint8Array) => {
      if (broken && path.startsWith(`projects/${p.id}/pack/`)) throw new Error("磁碟暫時壞了");
      return orig(path, data);
    };
    const files = v2Pack();
    await expect(importPack(s, files, await planImport(s, files))).rejects.toThrow(/磁碟暫時壞了/);
    expect(await s.exists(`projects/${p.id}/pack.next/pack.json`)).toBe(true);
    return { s, id: p.id, fix: () => (broken = false) };
  }

  it("復原不了時不匯入，也不刪暫存", async () => {
    const { s, id } = await stuck();
    const files = v2Pack();
    await expect(importPack(s, files, await planImport(s, files))).rejects.toThrow(/還沒復原成功/);
    expect(await s.exists(`projects/${id}/pack.next/pack.json`)).toBe(true);
  });

  it("磁碟恢復後再匯入：先從暫存復原，再正常匯入", async () => {
    const { s, id, fix } = await stuck();
    fix();
    const files = v2Pack();
    const r = await importPack(s, files, await planImport(s, files));
    expect(r.problem).toBeUndefined();
    expect(r.pack?.version).toBe("1.1.0");
    expect(await s.exists(`projects/${id}/pack.next`)).toBe(false);
  });
});

describe("#6 刪除專案前等白板存檔", () => {
  it("晚到的存檔不會把刪掉的專案資料夾寫回來", async () => {
    const s = new MemoryStore();
    const p = await importPack(s, makePack(), await planImport(s, makePack()));
    const ref = { kind: "notes" as const, node: "ch01/s01" };
    const a = await createAttempt(s, p.id, ref);
    const base = await loadAttempt(s, p.id, ref, a.id);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const orig = s.writeBytes.bind(s);
    let paused = false;
    s.writeBytes = async (path: string, data: Uint8Array) => {
      if (!paused && path.endsWith("/note.md")) {
        paused = true;
        await gate;
      }
      return orig(path, data);
    };
    const saving = saveAttempt(s, p.id, ref, { ...base, markdown: "剛離開的那一刷" }, new Set(), { rev: { current: base.rev } });
    const deleting = deleteProject(s, p.id);
    await tick();
    release();
    await saving;
    await deleting;
    expect(await s.exists(projectDir(p.id))).toBe(false);
  });
});

describe("#7 更新途中開啟專案", () => {
  it("在匯入改「匯入中」標記之前就開始讀：也等更新完成，不誤報損壞", async () => {
    const s = new MemoryStore();
    const p = await importPack(s, makePack(), await planImport(s, makePack()));
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let reached!: () => void;
    const inStaging = new Promise<void>((r) => (reached = r));
    const orig = s.writeBytes.bind(s);
    let paused = false;
    s.writeBytes = async (path: string, data: Uint8Array) => {
      if (!paused && path.startsWith(`projects/${p.id}/pack.next/`)) {
        paused = true;
        reached();
        await gate; // 還在寫暫存，project.json 還沒標「匯入中」
      }
      return orig(path, data);
    };
    const files = v2Pack();
    const importing = importPack(s, files, await planImport(s, files));
    await inStaging;
    const opening = loadProject(s, p.id);
    await tick();
    release();
    const [, opened] = await Promise.all([importing, opening]);
    expect(opened.problem).toBeUndefined();
    expect(opened.pack?.version).toBe("1.1.0");
  });

  it("沒有暫存可以復原時，照舊顯示「匯入未完成」", async () => {
    const s = new MemoryStore();
    const p = await importPack(s, makePack(), await planImport(s, makePack()));
    await writeJson(s, `projects/${p.id}/project.json`, { id: p.id, packVersion: "1.0.0", importedAt: "", updatedAt: "", importing: true });
    expect((await loadProject(s, p.id)).problem).toContain("匯入未完成");
    expect(await s.exists(packPath(p.id, "pack.json"))).toBe(true);
    expect((await readJson<{ importing?: boolean }>(s, `projects/${p.id}/project.json`)).importing).toBe(true);
  });
});

describe("#9 反應式的係數", () => {
  const blame = (md: string): LineBlame[] => md.split("\n").map((text) => ({ text, source: "typing", seq: 0 }));

  it("2 [Cl-] 算兩個氯離子，和 [Cl-] + [Cl-] 一樣", async () => {
    for (const product of ["[Ca+2] + 2 [Cl-]", "[Ca+2] + [Cl-] + [Cl-]"]) {
      const md = ["```reaction", `CaCl2 --> ${product}`.replace("CaCl2", "[Ca+2].[Cl-].[Cl-]"), "```"].join("\n");
      const found = findStudentStructures(md, blame(md), {});
      expect(found?.structures.filter((x) => x === "[Cl-]")).toHaveLength(2);
      expect((await checkStructureAnswer(["[Ca+2]", "[Cl-]", "[Cl-]"], found)).matched).toBe(true);
    }
  });

  it("化學圖（由反應式轉成）的係數也算", () => {
    const spec = reactionToSpec(parseReaction("[Na+] + [Cl-] --> 3 O + [Na+]"));
    expect(finalProducts(spec)).toEqual(["O", "O", "O", "[Na+]"]);
  });

  it("係數最多算到 20 個", () => {
    const spec = reactionToSpec(parseReaction("C --> 999 O"));
    expect(finalProducts(spec)).toHaveLength(20);
  });
});

describe("#10 巢狀引文多縮排", () => {
  it(">  > ``` 也是第二層引文裡的程式碼範例", () => {
    const md = [">  > ```markdown", ">  > ![範例](https://example.com/x.png)", ">  > ```", "", "![真的圖](images/a.png)"].join("\n");
    expect(codeFenceMask(md.split("\n")).mask).toEqual([true, true, true, false, false]);
    expect(findImages(md)).toEqual([["真的圖", "images/a.png"]]);
  });

  it("引文裡的參照式定義在多縮排的第二層也找得到", () => {
    const md = ["![圖][fig]", "", ">  >   [fig]: images/b.png"].join("\n");
    expect(findImages(md)).toEqual([["圖", "images/b.png"]]);
  });
});

describe("#13 原始碼不能有 NUL 字元（git 會當成二進位檔）", () => {
  it("src 底下的 .ts、.tsx 都是純文字", () => {
    const bad: string[] = [];
    const walkDir = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) walkDir(p);
        else if (/\.(ts|tsx)$/.test(name) && readFileSync(p).includes(0)) bad.push(p);
      }
    };
    walkDir(join(__dirname, ".."));
    expect(bad).toEqual([]);
  });
});
