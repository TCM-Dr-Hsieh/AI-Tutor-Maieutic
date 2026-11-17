/** TypeScript 版學習包檢查器：與 tests/skill/test_validate.py 相同的案例。 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { filesFromZip } from "./sources";
import { answer, lecture, makePack, question, setText } from "./testing";
import { validatePack, type PackFiles, type Report } from "./validate";

const dec = new TextDecoder();

function msgs(r: Report, level: "error" | "warning"): string {
  return r.issues
    .filter((i) => i.level === level)
    .map((i) => `${i.path}：${i.message}`)
    .join("\n");
}

function editPack(files: PackFiles, change: (d: Record<string, any>) => void): void {
  const d = JSON.parse(dec.decode(files.get("pack.json")!));
  change(d);
  setText(files, "pack.json", JSON.stringify(d));
}

describe("validatePack", () => {
  it("合格的學習包沒有錯誤也沒有警告", () => {
    const r = validatePack(makePack());
    expect(msgs(r, "error")).toBe("");
    expect(msgs(r, "warning")).toBe("");
    expect(r.stats).toMatchObject({ lectures: 3, problems: 4, verified: 4, slides: 2 });
    expect(r.stats.audioSeconds).toBeCloseTo(5.3);
  });

  it("沒有 pack.json", () => {
    const f = makePack();
    f.delete("pack.json");
    expect(msgs(validatePack(f), "error")).toContain("找不到 pack.json");
  });

  it("pack.json 的欄位錯誤", () => {
    const f = makePack();
    editPack(f, (d) => {
      d.id = "Bad ID";
      d.version = "1.0";
      d.subjectProfile = "medicine";
      d.createdAt = "yesterday";
      d.chapters[0].sections[0].id = "intro";
      d.sources[0].kind = "book";
    });
    const errs = msgs(validatePack(f), "error");
    for (const needle of ["id 必須符合", "version 必須是語意化版本號", "subjectProfile", "createdAt", "保留名稱「intro」", "sources[0].kind"]) {
      expect(errs).toContain(needle);
    }
  });

  it("沒有任何一節、id 重複", () => {
    const f = makePack();
    editPack(f, (d) => d.chapters.push({ id: "ch01", title: "重複", sections: [] }));
    const errs = msgs(validatePack(f), "error");
    expect(errs).toContain("「ch01」重複");
    expect(errs).toContain("至少一節");
  });

  it("lecture 的 front matter 錯誤", () => {
    const f = makePack();
    setText(f, "overview/lecture.md", "---\ntitle: 總覽\nobjectives: []\n---\n\n內容");
    setText(f, "ch01/intro/lecture.md", "---\ntitle: [壞掉\n---\n內容");
    const errs = msgs(validatePack(f), "error");
    expect(errs).toContain("overview/lecture.md：objectives 必須是非空的字串陣列");
    expect(errs).toContain("ch01/intro/lecture.md：front matter 不是合法的 YAML");
  });

  it("學習目標條數與內容太短是警告", () => {
    const f = makePack();
    setText(f, "overview/lecture.md", lecture("總覽", ["只有一條"], "很短的內容。"));
    const r = validatePack(f);
    expect(r.ok).toBe(true);
    expect(msgs(r, "warning")).toContain("學習目標有 1 條");
    expect(msgs(r, "warning")).toContain("內容可能太短");
  });

  it("Markdown 錯誤：圖片、$$、程式碼區塊", () => {
    const f = makePack();
    const body = "## 內容\n\n![不存在](images/missing.png)\n\n![網路圖](https://example.com/a.png)\n\n![外面](../../../outside.png)\n\n$$\nx\n\n```python\nprint(1)\n";
    setText(f, "ch01/s01/lecture.md", lecture("1-1", undefined, body));
    const errs = msgs(validatePack(f), "error");
    expect(errs).toContain("images/missing.png」找不到");
    expect(errs).toContain("網路圖片");
    expect(errs).toContain("跑出學習包");
    expect(errs).toContain("$$ 不成對");
    expect(errs).toContain("沒有關閉");
  });

  it("程式碼裡的 $$ 不算", () => {
    const f = makePack();
    setText(f, "ch01/s01/lecture.md", lecture("1-1", undefined, "## 內容\n\n```bash\necho $$\n```\n\n行內 `$$` 也不算。\n" + "說明".repeat(300)));
    expect(validatePack(f).ok).toBe(true);
  });

  it("題目的錯誤", () => {
    const f = makePack();
    const p = "ch01/s01/problems";
    setText(f, `${p}/p01/question.md`, question({ type: "quiz", difficulty: 9, license: null, source: null }));
    setText(f, `${p}/p02/answer.md`, answer({ verified: "yes", answer: null }));
    f.delete(`${p}/p03/answer.md`);
    const errs = msgs(validatePack(f), "error");
    expect(errs).toContain("p01/question.md：type 必須是");
    expect(errs).toContain("difficulty 必須是 1～5");
    expect(errs).toContain("缺少 source");
    expect(errs).toContain("缺少 license");
    expect(errs).toContain("p02/answer.md：缺少 answer");
    expect(errs).toContain("verified 必須是 true 或 false");
    expect(errs).toContain("p03/answer.md：缺少 answer.md");
  });

  it("題目的警告與題數", () => {
    const f = makePack(3);
    setText(f, "ch01/s01/problems/p01/answer.md", answer({ verified: false, verifyNote: "兩次答案不同" }));
    setText(f, "ch01/s01/problems/p02/question.md", question({ license: "CC-BY-4.0" }));
    const r = validatePack(f);
    expect(r.ok).toBe(true);
    const warns = msgs(r, "warning");
    expect(warns).toContain("尚未驗證（verified: false）：兩次答案不同");
    expect(warns).toContain("license 應該也是 ai-authored");
    expect(warns).toContain("這一節有 3 題，建議 4～10 題");
    expect(r.stats.verified).toBe(2);
  });

  it("pack.json 沒列出的項目是警告", () => {
    const f = makePack();
    setText(f, "work/x.txt", "x");
    setText(f, "ch01/s02/lecture.md", "x");
    setText(f, "ch01/s01/problems/p99/question.md", "x");
    const warns = msgs(validatePack(f), "warning");
    expect(warns).toContain("work：工作資料夾");
    expect(warns).toContain("ch01/s02：pack.json 沒有列出");
    expect(warns).toContain("p99：pack.json 的 problems 沒有列出這一題");
  });

  it("影片的錯誤", () => {
    const f = makePack();
    const v = "ch01/s01/video";
    const timing = JSON.parse(dec.decode(f.get(`${v}/timing.json`)!));
    timing.slides = timing.slides.slice(0, 1);
    setText(f, `${v}/timing.json`, JSON.stringify(timing));
    setText(
      f,
      `${v}/video.json`,
      JSON.stringify({ items: [{ kind: "slides" }, { kind: "online", url: "youtube.com/watch", start: 30, end: 10 }, { kind: "file", path: "missing.mp4" }, { kind: "dvd" }] }),
    );
    const errs = msgs(validatePack(f), "error");
    expect(errs).toContain("timing 有 1 頁，投影片有 2 頁");
    expect(errs).toContain("url 必須是 http(s) 網址");
    expect(errs).toContain("end 必須大於 start");
    expect(errs).toContain("找不到 missing.mp4");
    expect(errs).toContain("items[3].kind");
  });

  it("旁白的警告；沒有語音的頁面可以接受", () => {
    const f = makePack();
    const v = "ch01/s01/video";
    setText(f, `${v}/slides.md`, "---\nmarp: true\n---\n\n# 一\n\n<!-- 公式是 $x^2$ -->\n\n---\n\n# 二\n");
    f.delete(`${v}/timing.json`);
    const r = validatePack(f);
    expect(r.ok).toBe(true);
    const warns = msgs(r, "warning");
    expect(warns).toContain("第 1 頁的旁白有 LaTeX");
    expect(warns).toContain("第 2 頁沒有旁白");
    expect(warns).toContain("沒有 timing.json");

    const g = makePack();
    const timing = JSON.parse(dec.decode(g.get(`${v}/timing.json`)!));
    timing.slides[1] = { audio: null, duration: 4, hash: "x" };
    setText(g, `${v}/timing.json`, JSON.stringify(timing));
    expect(validatePack(g).ok).toBe(true);
  });
});

/**
 * 對照測試：用 skill 實際產生的學習包，TypeScript 版與 Python 版的檢查結果必須一致。
 * 需要 playground/test-pack（不進版本控制）與 .venv；沒有時跳過。
 */
const ROOT = resolve(__dirname, "../..");
const ZIP = resolve(ROOT, "playground/test-pack/dist/tcm-clinical-topics-7c41e9-1.0.0.zip");
const PY = resolve(ROOT, ".venv/Scripts/python.exe");
describe.skipIf(!existsSync(ZIP) || !existsSync(PY))("與 Python 版一致", () => {
  it("實際的學習包", async () => {
    const files = await filesFromZip(readFileSync(ZIP));
    const ts = validatePack(files);
    const out = execFileSync(PY, [resolve(ROOT, "skills/ai-tutor-skill/scripts/validate_pack.py"), resolve(ROOT, "playground/test-pack/pack"), "--json"], {
      env: { ...process.env, PYTHONIOENCODING: "utf-8" },
    });
    const py = JSON.parse(out.toString("utf-8"));
    const key = (i: { level?: string; path: string; message: string }) => `${i.path}：${i.message}`;
    expect(ts.errors.map(key)).toEqual(py.errors.map(key));
    expect(ts.warnings.map(key)).toEqual(py.warnings.map(key));
    for (const k of ["chapters", "sections", "lectures", "problems", "verified", "videos", "slides"] as const) expect(ts.stats[k]).toBe(py.stats[k]);
  });
});

/** 化學格式（docs/chem.md）：```reaction 語法與 answerSmiles。 */
function chemPack(): PackFiles {
  const f = makePack(4, false);
  const body = `${"## 反應\n\n說明反應的內容。".repeat(1)}\n\n\`\`\`reaction\nOC1CCCCC1 --[H2SO4][Δ]--> C1=CCCCC1 + O\nCCO CCC\n--> CC\n\`\`\`\n`;
  setText(f, "ch01/s01/lecture.md", lecture("1-1 第一節", undefined, `${body}\n${"課程內容。".repeat(60)}\n`));
  setText(f, "ch01/s01/problems/p01/answer.md", answer({ answerSmiles: "C1=CCCCC1" }));
  setText(f, "ch01/s01/problems/p02/answer.md", answer({ answerSmiles: ["CCO", ""] }));
  setText(f, "ch01/s01/problems/p03/answer.md", answer({ answerSmiles: "環己烯" }));
  return f;
}

describe("化學格式的檢查", () => {
  it("reaction 語法錯誤是警告；answerSmiles 格式錯誤是錯誤", () => {
    const r = validatePack(chemPack());
    const msgs = [...r.errors, ...r.warnings].map((i) => `${i.path}：${i.message}`).filter((m) => /reaction|answerSmiles/.test(m));
    expect(msgs).toEqual([
      "ch01/s01/problems/p02/answer.md：answerSmiles 必須是非空字串或字串陣列（SMILES）",
      "ch01/s01/problems/p03/answer.md：answerSmiles「環己烯」不是 SMILES 的寫法",
      "ch01/s01/lecture.md：第 8 行（reaction 區塊）：兩個物種之間要有「 + 」或箭頭",
    ]);
  });
});

describe.skipIf(!existsSync(PY))("化學格式：與 Python 版一致", () => {
  it("同一份學習包", () => {
    const dir = resolve(ROOT, "playground/parity-chem");
    rmSync(dir, { recursive: true, force: true });
    const files = chemPack();
    for (const [p, data] of files) {
      mkdirSync(dirname(resolve(dir, p)), { recursive: true });
      writeFileSync(resolve(dir, p), data);
    }
    const ts = validatePack(files);
    // 有錯誤時 Python 版的結束碼是 1，照樣讀輸出
    const out = spawnSync(PY, [resolve(ROOT, "skills/ai-tutor-skill/scripts/validate_pack.py"), dir, "--json"], { env: { ...process.env, PYTHONIOENCODING: "utf-8" } });
    const py = JSON.parse(out.stdout.toString("utf-8"));
    const key = (i: { path: string; message: string }) => `${i.path}：${i.message}`;
    expect(ts.errors.map(key)).toEqual(py.errors.map(key));
    expect(ts.warnings.map(key)).toEqual(py.warnings.map(key));
  });
});
