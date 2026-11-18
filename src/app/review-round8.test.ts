/** 第八輪審查（第七輪修正後的工作目錄）：每一條對應一個回歸測試。 */
import { describe, expect, it } from "vitest";
import { findImages } from "../pack/markdown";
import { makePack, setText } from "../pack/testing";
import { importPack, loadProject, packPath, planImport } from "../projects/projects";
import { checkStructureAnswer } from "../chem/answer";
import { createAttempt, loadAttempt, saveAttempt } from "../session/attempts";
import { appendRecord, type AssessmentRecord } from "../session/analytics";
import { savePending } from "../attach/browser";
import { MemoryStore } from "../storage/memory";
import { readJson } from "../storage/fs";

const dec = new TextDecoder();
const tick = () => new Promise((r) => setTimeout(r, 5));

describe("#1、#2 存檔排隊：離開又馬上回來", () => {
  it("舊畫面的存檔還在寫：新畫面等它寫完才讀，讀到最後的內容與版本號", async () => {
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
        await gate; // 舊畫面的寫入卡在半路
      }
      return orig(path, data);
    };
    const oldSave = saveAttempt(s, "p", ref, { ...base, markdown: "舊畫面最後的內容" }, new Set());
    let loaded = false;
    const loading = loadAttempt(s, "p", ref, a.id).then((x) => {
      loaded = true;
      return x;
    });
    await tick();
    expect(loaded).toBe(false); // 還在等舊畫面的存檔
    release();
    const fresh = await loading;
    expect(await oldSave).toBe(1);
    expect(fresh.markdown).toBe("舊畫面最後的內容");
    expect(fresh.rev).toBe(1);
    // 新畫面接著存，不會被誤判成衝突
    await saveAttempt(s, "p", ref, { ...fresh, markdown: "新畫面" }, new Set());
    expect((await loadAttempt(s, "p", ref, a.id)).markdown).toBe("新畫面");
  });

  it("同一刷連續存兩次：照順序寫，後面那次不會被前面晚到的寫入蓋掉", async () => {
    const s = new MemoryStore();
    const ref = { kind: "notes" as const, node: "ch01/s01" };
    const a = await createAttempt(s, "p", ref);
    const base = await loadAttempt(s, "p", ref, a.id);
    const orig = s.writeBytes.bind(s);
    let slow = true;
    s.writeBytes = async (path: string, data: Uint8Array) => {
      if (slow && path.endsWith("/note.md")) {
        slow = false;
        await tick();
        await tick();
      }
      return orig(path, data);
    };
    const first = saveAttempt(s, "p", ref, { ...base, markdown: "第一次" }, new Set());
    const second = first.then((rev) => saveAttempt(s, "p", ref, { ...base, markdown: "第二次", rev }, new Set()));
    expect(await second).toBe(2);
    expect((await loadAttempt(s, "p", ref, a.id)).markdown).toBe("第二次");
  });
});

describe("#2 同時開兩次專案：從暫存復原只做一次", () => {
  it("兩個讀取同時復原：教材完整、暫存清掉、匯入中標記拿掉", async () => {
    const s = new MemoryStore();
    const p = await importPack(s, makePack(), await planImport(s, makePack()));
    const orig = s.writeBytes.bind(s);
    let broken = true;
    s.writeBytes = async (path: string, data: Uint8Array) => {
      if (broken && path.startsWith(`projects/${p.id}/pack/`)) throw new Error("磁碟暫時壞了");
      return orig(path, data);
    };
    const files = makePack();
    const d = JSON.parse(dec.decode(files.get("pack.json")!));
    d.version = "1.1.0";
    setText(files, "pack.json", JSON.stringify(d));
    await expect(importPack(s, files, await planImport(s, files))).rejects.toThrow(/磁碟暫時壞了/);
    broken = false;
    // 開發版的 StrictMode 會同時讀兩次
    const [r1, r2] = await Promise.all([loadProject(s, p.id), loadProject(s, p.id)]);
    for (const r of [r1, r2]) {
      expect(r.problem).toBeUndefined();
      expect(r.pack?.version).toBe("1.1.0");
    }
    expect(await s.exists(packPath(p.id, "pack.json"))).toBe(true);
    expect(await s.exists(`projects/${p.id}/pack.next`)).toBe(false);
    expect((await readJson<{ importing?: boolean }>(s, `projects/${p.id}/project.json`)).importing).toBeUndefined();
  });
});

describe("#6 多個附件中途失敗", () => {
  it("第二個存不進去：第一個也刪掉，錯誤照樣丟出", async () => {
    const s = new MemoryStore();
    const ok = { id: "a", name: "筆記.txt", type: "text/plain", blob: new Blob(["內容"]) };
    const bad = { id: "b", name: "程式.exe", type: "application/octet-stream", blob: new Blob(["x"]) };
    await expect(savePending(s, "d", [ok, bad])).rejects.toThrow();
    expect(await s.list("d/attachments")).toEqual([]);
  });
});

describe("#7 評分紀錄寫入前再檢查一次", () => {
  it("讀完舊檔後才按 ⏹：不寫入，舊紀錄還在", async () => {
    const s = new MemoryStore();
    const rec = { projectId: "p", deviceId: "dev", attemptId: "a1", score: 8 } as AssessmentRecord;
    await appendRecord(s, rec);
    const path = "projects/p/analytics/dev.jsonl";
    const before = dec.decode(await s.readBytes(path));
    await expect(
      appendRecord(s, { ...rec, attemptId: "a2" }, () => {
        throw new DOMException("已停止", "AbortError");
      }),
    ).rejects.toThrow("已停止");
    expect(dec.decode(await s.readBytes(path))).toBe(before);
  });
});

describe("#10 化學答案分開列的成分", () => {
  it("參考答案分列兩個氯離子：只畫一個不算對", async () => {
    const one = { line: 1, where: "smiles" as const, structures: ["[Ca+2].[Cl-]"] };
    expect((await checkStructureAnswer(["[Ca+2]", "[Cl-]", "[Cl-]"], one)).matched).toBe(false);
    const two = { line: 1, where: "smiles" as const, structures: ["[Cl-].[Ca+2]", "[Cl-]"] };
    expect((await checkStructureAnswer(["[Ca+2]", "[Cl-]", "[Cl-]"], two)).matched).toBe(true);
  });

  it("一個答案寫成兩個成分、另一個單獨列：一起配對", async () => {
    const one = { line: 1, where: "smiles" as const, structures: ["[Ca+2].[Cl-]"] };
    expect((await checkStructureAnswer(["[Ca+2].[Cl-]", "[Cl-]"], one)).matched).toBe(false);
    const all = { line: 1, where: "smiles" as const, structures: ["[Cl-].[Ca+2].[Cl-]"] };
    expect((await checkStructureAnswer(["[Ca+2].[Cl-]", "[Cl-]"], all)).matched).toBe(true);
  });
});

describe("#11 引文裡的參照式定義", () => {
  it("> [名稱]: 路徑（同一行與下一行）都要檢查", () => {
    const md = ["> ![示意圖][fig]", ">", "> [fig]: images/a.png", "", "![流程][flow]", "", "> > [flow]:", "> >   <images/b c.png>"].join("\n");
    expect(findImages(md)).toEqual([
      ["示意圖", "images/a.png"],
      ["流程", "images/b c.png"],
    ]);
  });
});
