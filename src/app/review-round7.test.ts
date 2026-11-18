/** 第七輪審查（第六輪修正後的工作目錄）：每一條對應一個回歸測試。 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { findImages } from "../pack/markdown";
import { makePack, setText } from "../pack/testing";
import { validatePack } from "../pack/validate";
import { importPack, loadProject, packPath, planImport } from "../projects/projects";
import { checkStructureAnswer } from "../chem/answer";
import { loadRDKit } from "../chem/rdkit";
import { createAttempt, loadAttempt, saveAttempt, SaveConflictError } from "../session/attempts";
import { sessionFromPath, type OrphanSession } from "../session/orphans";
import { collectOrphan } from "../export/run";
import { removeAttachments, saveAttachment } from "../attach/store";
import { startAsrSpeech } from "../lib/speech";
import { mentorTools } from "../mentor/tools";
import { readProfile } from "../mentor/store";
import type { AssessmentRecord } from "../session/analytics";
import { MemoryStore } from "../storage/memory";
import { readJson, writeJson } from "../storage/fs";

const dec = new TextDecoder();

describe("#1 舊畫面的存檔重試不能覆蓋已經存好的新內容", () => {
  it("磁碟上的版本比較新：舊畫面存檔失敗（SaveConflictError），不覆蓋", async () => {
    const s = new MemoryStore();
    const ref = { kind: "notes" as const, node: "ch01/s01" };
    const a = await createAttempt(s, "p", ref);
    const old = await loadAttempt(s, "p", ref, a.id); // 舊畫面讀到 rev 0
    // 新畫面存了兩次（rev 2）
    const fresh = await loadAttempt(s, "p", ref, a.id);
    const r1 = await saveAttempt(s, "p", ref, { ...fresh, markdown: "新內容" }, new Set());
    await saveAttempt(s, "p", ref, { ...fresh, markdown: "新內容 2", rev: r1 }, new Set());
    // 舊畫面晚到的重試
    await expect(saveAttempt(s, "p", ref, { ...old, markdown: "舊內容" }, new Set())).rejects.toBeInstanceOf(SaveConflictError);
    expect((await loadAttempt(s, "p", ref, a.id)).markdown).toBe("新內容 2");
  });
});

describe("#2 更新學習包失敗後，完整的教材要能開啟", () => {
  const v2 = () => {
    const files = makePack();
    const d = JSON.parse(dec.decode(files.get("pack.json")!));
    d.version = "1.1.0";
    setText(files, "pack.json", JSON.stringify(d));
    return files;
  };

  it("刪除舊版失敗：從暫存的完整新版復原，不會停在「匯入未完成」", async () => {
    const s = new MemoryStore();
    const p = await importPack(s, makePack(), await planImport(s, makePack()));
    const orig = s.remove.bind(s);
    let failed = false;
    s.remove = async (path: string) => {
      if (!failed && path === `projects/${p.id}/pack`) {
        failed = true;
        throw new Error("刪除失敗");
      }
      return orig(path);
    };
    const files = v2();
    const r = await importPack(s, files, await planImport(s, files));
    expect(r.problem).toBeUndefined();
    expect(r.pack?.version).toBe("1.1.0");
  });

  it("寫入與立即復原都失敗：下次開啟專案時自動從暫存復原", async () => {
    const s = new MemoryStore();
    const p = await importPack(s, makePack(), await planImport(s, makePack()));
    const orig = s.writeBytes.bind(s);
    let broken = true;
    s.writeBytes = async (path: string, data: Uint8Array) => {
      if (broken && path.startsWith(`projects/${p.id}/pack/`)) throw new Error("磁碟暫時壞了");
      return orig(path, data);
    };
    const files = v2();
    await expect(importPack(s, files, await planImport(s, files))).rejects.toThrow(/磁碟暫時壞了/);
    expect(await s.exists(`projects/${p.id}/pack.next/pack.json`)).toBe(true);
    // 磁碟恢復後再開啟
    broken = false;
    const r = await loadProject(s, p.id);
    expect(r.problem).toBeUndefined();
    expect(r.pack?.version).toBe("1.1.0");
    expect(await s.exists(`projects/${p.id}/pack.next`)).toBe(false);
    expect((await readJson<{ importing?: boolean }>(s, `projects/${p.id}/project.json`)).importing).toBeUndefined();
  });

  it("沒有暫存可以復原時，照舊顯示「匯入未完成」", async () => {
    const s = new MemoryStore();
    const p = await importPack(s, makePack(), await planImport(s, makePack()));
    await writeJson(s, `projects/${p.id}/project.json`, { id: p.id, packVersion: "1.0.0", importedAt: "", updatedAt: "", importing: true });
    expect((await loadProject(s, p.id)).problem).toContain("匯入未完成");
    expect(await s.exists(packPath(p.id, "pack.json"))).toBe(true);
  });
});

describe("#3 AI 語音辨識：轉檔中取消就不送出", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("轉檔時離開頁面：不呼叫辨識、不回呼文字", async () => {
    class FakeRecorder {
      state = "inactive";
      mimeType = "audio/webm";
      ondataavailable: ((e: { data: Blob }) => void) | null = null;
      onstop: (() => void) | null = null;
      start() {
        this.state = "recording";
      }
      stop() {
        this.state = "inactive";
        this.ondataavailable?.({ data: new Blob([new Uint8Array([1, 2, 3])]) });
        this.onstop?.();
      }
    }
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [] }) } });
    vi.stubGlobal("MediaRecorder", FakeRecorder);
    let release!: (v: Uint8Array) => void;
    const converting = new Promise<Uint8Array>((r) => (release = r));
    const transcribe = vi.fn(async () => "不應該送出");
    const onText = vi.fn();
    const onEnd = vi.fn();
    const s = await startAsrSpeech({ onText, onEnd, onError: vi.fn() }, transcribe, () => converting);
    s!.stop(); // 錄完，開始轉檔
    s!.cancel(); // 轉檔中離開頁面
    release(new Uint8Array(44));
    await new Promise((r) => setTimeout(r, 0));
    expect(transcribe).not.toHaveBeenCalled();
    expect(onText).not.toHaveBeenCalled();
  });

  it("辨識中取消：中止請求，結果不寫進來", async () => {
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [] }) } });
    vi.stubGlobal(
      "MediaRecorder",
      class {
        state = "inactive";
        mimeType = "";
        ondataavailable: ((e: { data: Blob }) => void) | null = null;
        onstop: (() => void) | null = null;
        start() {
          this.state = "recording";
        }
        stop() {
          this.state = "inactive";
          this.ondataavailable?.({ data: new Blob([new Uint8Array([1])]) });
          this.onstop?.();
        }
      },
    );
    let seen: AbortSignal | null = null;
    let finish!: (t: string) => void;
    const transcribe = (_w: Uint8Array, signal: AbortSignal) => {
      seen = signal;
      return new Promise<string>((r) => (finish = r));
    };
    const onText = vi.fn();
    const s = await startAsrSpeech({ onText, onEnd: vi.fn(), onError: vi.fn() }, transcribe, async () => new Uint8Array(44));
    s!.stop();
    await new Promise((r) => setTimeout(r, 0));
    s!.cancel();
    expect(seen!.aborted).toBe(true);
    finish("太晚了");
    await new Promise((r) => setTimeout(r, 0));
    expect(onText).not.toHaveBeenCalled();
  });
});

describe("#6、#7 停止後不寫入", () => {
  it("存附件時按了 ⏹：剛存的附件刪掉", async () => {
    const s = new MemoryStore();
    const keep = await saveAttachment(s, "d", { name: "留著.txt", type: "text/plain", bytes: new TextEncoder().encode("a") });
    const drop = await saveAttachment(s, "d", { name: "刪掉.txt", type: "text/plain", bytes: new TextEncoder().encode("b") });
    await removeAttachments(s, "d", [drop]);
    const names = (await s.list("d/attachments")).map((e) => e.name);
    expect(names.some((n) => n.startsWith(drop.id))).toBe(false);
    expect(names.filter((n) => n.startsWith(keep.id))).toHaveLength(2); // 原檔與轉好的文字
  });

  it("總導師寫畫像前已經停止：不寫入", async () => {
    const s = new MemoryStore();
    const tools = mentorTools({
      store: s,
      guide: [],
      limit: 8000,
      guard: () => {
        throw new DOMException("已停止", "AbortError");
      },
    });
    await expect(tools.run("update_profile", { mode: "append", text: "- 暱稱：小明" })).rejects.toThrow("已停止");
    expect(await readProfile(s)).toBe("");
  });
});

describe("#8、#9 已移除的節點", () => {
  it("匯出時帶上原有的評分紀錄", async () => {
    const s = new MemoryStore();
    const ref = { kind: "problem" as const, node: "ch09/s01", pid: "p01" };
    const a = await createAttempt(s, "p", ref);
    const att = await loadAttempt(s, "p", ref, a.id);
    await saveAttempt(s, "p", ref, { ...att, markdown: "作答" }, new Set());
    const o: OrphanSession = { ref, label: "ch09/s01・題目 p01", attempts: [a] };
    const rec = { attemptId: a.id, sessionKind: "problem", nodePath: "ch09/s01", problemId: "p01", score: 7 } as AssessmentRecord;
    const other = { ...rec, attemptId: "x" } as AssessmentRecord;
    const items = await collectOrphan(s, "p", "t", o, [rec, other]);
    expect(items).toHaveLength(1);
    expect(items[0].records).toEqual([rec]);
  });

  it("題目 id 剛好叫 notes：依層數判斷是題目", () => {
    expect(sessionFromPath("ch01/s01/problems/notes")).toEqual({ kind: "problem", node: "ch01/s01", pid: "notes" });
    expect(sessionFromPath("ch01/problems/notes")).toEqual({ kind: "notes", node: "ch01/problems" });
    expect(sessionFromPath("a/b/c/notes")).toBeNull();
  });
});

describe("#10 多成分化學答案", () => {
  it("兩個氯離子要畫兩個，不能重複用同一個", async () => {
    const one = { line: 1, where: "smiles" as const, structures: ["[Ca+2].[Cl-]"] };
    expect((await checkStructureAnswer(["[Ca+2].[Cl-].[Cl-]"], one)).matched).toBe(false);
    const two = { line: 1, where: "smiles" as const, structures: ["[Cl-].[Ca+2].[Cl-]"] };
    expect((await checkStructureAnswer(["[Ca+2].[Cl-].[Cl-]"], two)).matched).toBe(true);
  });

  it("同一份 Molfile 畫了兩個成分，參考答案分列兩個：判對", async () => {
    const rdkit = await loadRDKit();
    const mol = rdkit.get_mol("CCO.O")!;
    const molblock = mol.get_molblock();
    mol.delete();
    const found = { line: 1, where: "figure" as const, structures: [molblock] };
    const r = await checkStructureAnswer(["CCO", "O"], found);
    expect(r.matched).toBe(true);
  });
});

describe("#11、#12 學習包檢查", () => {
  it("章節 id 不能叫 work（根目錄的 work/ 是中間產物）", () => {
    const files = makePack();
    const d = JSON.parse(dec.decode(files.get("pack.json")!));
    d.chapters[0].id = "work";
    setText(files, "pack.json", JSON.stringify(d));
    const errs = validatePack(files).issues.filter((i) => i.level === "error").map((i) => i.message).join("\n");
    expect(errs).toContain("保留名稱「work」");
  });

  it("參照式圖片的定義可以把網址寫在下一行", () => {
    const md = ["![示意圖][fig]", "", "[fig]:", "   images/b.png", "[遠端]:", "  <https://example.com/x.png>", "![遠端]"].join("\n");
    expect(findImages(md)).toEqual([
      ["示意圖", "images/b.png"],
      ["遠端", "https://example.com/x.png"],
    ]);
  });
});
