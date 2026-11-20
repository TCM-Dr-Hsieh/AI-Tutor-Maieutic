/** 第六輪審查（60efc55）的修正：每一條對應一個回歸測試。 */
import { describe, expect, it } from "vitest";
import { findImages } from "../pack/markdown";
import { makePack, setText } from "../pack/testing";
import { importPack, packPath, planImport } from "../projects/projects";
import { scoreNumber } from "../session/assess";
import { checkStructureAnswer } from "../chem/answer";
import { aiAccessChanged, DEFAULT_SETTINGS, isFreeSetup, type Settings } from "../lib/settings";
import { createAttempt, loadAttempt, saveAttempt } from "../session/attempts";
import { findOrphanSessions, sessionFromPath } from "../session/orphans";
import { exportMarkdown, type CollectedAttempt } from "../export/run";
import { emptyAnnotations } from "../session/annotations";
import { MemoryStore } from "../storage/memory";
import { readJson } from "../storage/fs";
import type { PackJson } from "../pack/types";
import { stoppedMessage } from "../session/stopped";

const dec = new TextDecoder();

describe("#18 參照式圖片也要檢查與載入", () => {
  it("![圖][名稱]、![圖][]、![名稱] 加上 [名稱]: 路徑", () => {
    const md = ["![示意圖][fig]", "![流程][]", "![logo]", "![行內](images/a.png)", "", "[fig]: images/b.png", "[流程]: <images/c d.png>", "[LOGO]: https://example.com/x.png"].join("\n");
    expect(findImages(md)).toEqual([
      ["示意圖", "images/b.png"],
      ["流程", "images/c d.png"],
      ["logo", "https://example.com/x.png"],
      ["行內", "images/a.png"],
    ]);
    // 程式碼區塊裡的不算；沒有定義的參照略過
    expect(findImages("```\n![x][y]\n[y]: a.png\n```\n![z][nope]")).toEqual([]);
  });
});

describe("#14 評分員回傳空值不能當成 0 分", () => {
  it("只接受數字或數字字串", () => {
    expect(scoreNumber(2)).toBe(2);
    expect(scoreNumber("3")).toBe(3);
    expect(scoreNumber(null)).toBeNaN();
    expect(scoreNumber("")).toBeNaN();
    expect(scoreNumber("  ")).toBeNaN();
    expect(scoreNumber(true)).toBeNaN();
    expect(scoreNumber(undefined)).toBeNaN();
  });
});

describe("#13 多成分的化學結構", () => {
  it("[Na+].[Cl-] 和 [Na+].[Cl-] 相同；只畫一個成分不算", async () => {
    const found = { line: 1, where: "smiles" as const, structures: ["[Na+].[Cl-]"] };
    expect((await checkStructureAnswer(["[Na+].[Cl-]"], found)).matched).toBe(true);
    expect((await checkStructureAnswer(["[Cl-].[Na+]"], found)).matched).toBe(true);
    const half = { line: 1, where: "smiles" as const, structures: ["[Na+]"] };
    expect((await checkStructureAnswer(["[Na+].[Cl-]"], half)).matched).toBe(false);
  });
});

describe("#15、#16 設定", () => {
  const s = (over: Partial<Settings>): Settings => ({ ...DEFAULT_SETTINGS, ...over });
  it("免費模式：家教與各角色都是免費模型，而且沒有付費的產圖模型", () => {
    expect(isFreeSetup(s({ agentModel: "a/b:free", imageModel: "" }))).toBe(true);
    expect(isFreeSetup(s({ agentModel: "a/b:free", imageModel: "bytedance-seed/seedream-5-0-flash" }))).toBe(false);
    expect(isFreeSetup(s({ agentModel: "a/b:free", imageModel: "", reviewModel: "x/paid" }))).toBe(false);
    expect(isFreeSetup(s({ agentModel: "openrouter/free", imageModel: "", reviewModel: "c/d:free" }))).toBe(true);
    expect(isFreeSetup(s({ agentModel: "x/paid", imageModel: "" }))).toBe(false);
  });
  it("改了金鑰、網址或同意：進行中的 AI 工作要停止", () => {
    const base = s({ apiKey: "k", aiConsent: true, consentBaseUrl: DEFAULT_SETTINGS.baseUrl });
    expect(aiAccessChanged(base, { ...base, strictMode: true })).toBe(false);
    expect(aiAccessChanged(base, { ...base, apiKey: "k2" })).toBe(true);
    expect(aiAccessChanged(base, { ...base, aiConsent: false })).toBe(true);
    expect(aiAccessChanged(base, { ...base, baseUrl: "https://example.com/v1" })).toBe(true);
  });
});

describe("⏹ 停止：保留停止前已經完成的步驟", () => {
  it("已經完成的動作留在紀錄裡（回覆學生不算）", () => {
    const m = stoppedMessage([
      { kind: "tool", title: "第 1 步・edit_whiteboard" },
      { kind: "observation", title: "更新白板：寫入步驟 1" },
      { kind: "error", title: "拒絕 generate_image" },
    ]);
    expect(m.stopped).toBe(true);
    expect(m.actions).toEqual(["更新白板：寫入步驟 1"]);
    expect(m.trace).toHaveLength(3);
    expect(stoppedMessage([]).actions).toEqual([]);
  });
});

describe("#5 更新學習包途中失敗，原本的教材不能消失", () => {
  /** 寫到某個路徑時故意失敗的儲存區 */
  class FailingStore extends MemoryStore {
    failOn: RegExp | null = null;
    override async writeBytes(path: string, data: Uint8Array): Promise<void> {
      if (this.failOn?.test(path)) throw new Error(`寫入失敗：${path}`);
      return super.writeBytes(path, data);
    }
  }
  const v2 = () => {
    const files = makePack();
    const d = JSON.parse(dec.decode(files.get("pack.json")!));
    d.version = "1.1.0";
    setText(files, "pack.json", JSON.stringify(d));
    return files;
  };

  it("寫暫存時失敗：舊版完整保留，專案不會停在「匯入未完成」", async () => {
    const s = new FailingStore();
    const p = await importPack(s, makePack(), await planImport(s, makePack()));
    s.failOn = /pack\.next\/ch01\/s01\/lecture\.md$/;
    const files = v2();
    await expect(importPack(s, files, await planImport(s, files))).rejects.toThrow(/寫入失敗/);
    const pack = JSON.parse(dec.decode(await s.readBytes(packPath(p.id, "pack.json")))) as PackJson;
    expect(pack.version).toBe("1.0.0");
    expect(await s.exists(packPath(p.id, "ch01/s01/lecture.md"))).toBe(true);
    const meta = await readJson<{ importing?: boolean }>(s, `projects/${p.id}/project.json`);
    expect(meta.importing).toBeUndefined();
    expect(await s.exists(`projects/${p.id}/pack.next`)).toBe(false);
  });

  it("換掉舊版時失敗：從暫存（完整的新版）復原", async () => {
    const s = new FailingStore();
    const p = await importPack(s, makePack(), await planImport(s, makePack()));
    // 只讓「直接寫進 pack/」失敗一次，復原時從暫存複製就會成功
    let failed = false;
    const orig = s.writeBytes.bind(s);
    s.writeBytes = async (path: string, data: Uint8Array) => {
      if (!failed && /\/pack\/ch01\/s01\/lecture\.md$/.test(path)) {
        failed = true;
        throw new Error("寫入失敗");
      }
      return orig(path, data);
    };
    const files = v2();
    const r = await importPack(s, files, await planImport(s, files));
    expect(r.pack?.version).toBe("1.1.0");
    expect(await s.exists(packPath(p.id, "ch01/s01/lecture.md"))).toBe(true);
  });
});

describe("#4 已移除的節點", () => {
  it("新版學習包沒有的節點，紀錄列在「已移除的節點」", async () => {
    const s = new MemoryStore();
    const p = await importPack(s, makePack(), await planImport(s, makePack()));
    const pack = p.pack!;
    // 還在的節點，以及新版裡已經沒有的節點、題目
    for (const ref of [{ kind: "notes" as const, node: "ch01/s01" }, { kind: "notes" as const, node: "ch09/s03" }, { kind: "problem" as const, node: "ch01/s01", pid: "p99" }]) {
      const a = await createAttempt(s, p.id, ref);
      const att = await loadAttempt(s, p.id, ref, a.id);
      att.markdown = "寫過的內容";
      await saveAttempt(s, p.id, ref, att, new Set());
    }
    const orphans = await findOrphanSessions(s, p.id, pack);
    expect(orphans.map((o) => o.label)).toEqual(["ch01/s01・題目 p99", "ch09/s03・教學筆記"]);
    expect(orphans[0].attempts).toHaveLength(1);
    expect(sessionFromPath("ch01/intro/notes")).toEqual({ kind: "notes", node: "ch01/intro" });
    expect(sessionFromPath("overview/notes")).toEqual({ kind: "notes", node: "overview" });
    expect(sessionFromPath("ch01/s01/problems/p01")).toEqual({ kind: "problem", node: "ch01/s01", pid: "p01" });
    expect(sessionFromPath("ch01")).toBeNull();
  });
});

describe("#7 匯出：只差大小寫的兩刷不能互相覆蓋（Windows 不分大小寫）", () => {
  it("第二刷的資料夾加上編號", async () => {
    const unit = { session: { kind: "notes" as const, node: "ch01/s01" }, dirs: ["教學筆記"], crumbs: ["x"] };
    const att = (id: string, markdown: string) => ({ id, markdown, figures: {}, checkpoints: [], chat: [], annotations: emptyAnnotations(), coverage: null, quizzes: [], updatedAt: "", rev: 0 });
    const items: CollectedAttempt[] = [
      { unit, meta: { id: "a", name: "Review", createdAt: "" }, attempt: att("a", "一"), records: [] },
      { unit, meta: { id: "b", name: "review", createdAt: "" }, attempt: att("b", "二"), records: [] },
    ];
    const files = new Map<string, string | Uint8Array | Blob>();
    await exportMarkdown({
      pack: { title: "t" },
      items,
      full: false,
      sink: { begin: async (n) => n, write: async (p, d) => void files.set(p, d), finish: async () => ({ location: "mem" }) },
      renderer: { svgToPng: async () => null, blockSvg: async () => null },
    });
    const notes = [...files.keys()].filter((k) => k.endsWith("note.md"));
    expect(notes).toHaveLength(2);
    expect(new Set(notes.map((k) => k.toLowerCase())).size).toBe(2);
  });
});
