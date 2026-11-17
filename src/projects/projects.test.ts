import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { filesFromZip, stripCommonRoot } from "../pack/sources";
import { makePack, setText } from "../pack/testing";
import { readJson, walk, writeText } from "../storage/fs";
import { MemoryStore } from "../storage/memory";
import { compareVersions, deleteProject, importPack, listProjects, packPath, planImport, touchProject } from "./projects";

const dec = new TextDecoder();

describe("MemoryStore", () => {
  it("寫入、列出、刪除", async () => {
    const s = new MemoryStore();
    await writeText(s, "a/b/c.txt", "c");
    await writeText(s, "a/d.txt", "d");
    expect(await s.list("a")).toEqual([
      { name: "b", kind: "dir" },
      { name: "d.txt", kind: "file" },
    ]);
    expect(await walk(s, "a")).toEqual(["b/c.txt", "d.txt"]);
    expect(await s.exists("a/b")).toBe(true);
    await s.remove("a/b");
    expect(await s.exists("a/b/c.txt")).toBe(false);
    await expect(s.readBytes("nope")).rejects.toThrow("找不到檔案");
    await expect(s.writeBytes("../x", new Uint8Array())).rejects.toThrow("..");
  });
});

describe("匯入來源", () => {
  it("zip 多包一層資料夾時自動去掉，並略過雜檔", async () => {
    const zip = new JSZip();
    for (const [p, d] of makePack(4, false)) zip.file(`my-pack/${p}`, d);
    zip.file("__MACOSX/my-pack/._pack.json", "junk");
    zip.file("my-pack/.DS_Store", "junk");
    const files = await filesFromZip(await zip.generateAsync({ type: "uint8array" }));
    expect(files.has("pack.json")).toBe(true);
    expect([...files.keys()].some((k) => k.includes("DS_Store") || k.includes("MACOSX"))).toBe(false);
  });

  it("根目錄已有 pack.json 時不去掉任何東西", () => {
    const files = makePack(4, false);
    expect(stripCommonRoot(files)).toBe(files);
  });
});

describe("專案", () => {
  it("匯入、列出、更新、刪除", async () => {
    const s = new MemoryStore();
    const files = makePack();
    const plan = await planImport(s, files);
    expect(plan.report.ok).toBe(true);
    expect(plan.existing).toBeNull();
    const p = await importPack(s, files, plan);
    expect(p.pack?.title).toBe("測試學習包");
    expect(dec.decode(await s.readBytes(packPath(p.id, "ch01/s01/images/fig.svg")))).toContain("<svg");
    expect((await listProjects(s)).map((x) => x.id)).toEqual(["test-pack-abc123"]);

    // 新版本：偵測到同一個學習包、版本較新；取代後舊檔不殘留
    const v2 = makePack();
    const d = JSON.parse(dec.decode(v2.get("pack.json")!));
    d.version = "1.1.0";
    setText(v2, "pack.json", JSON.stringify(d));
    v2.delete("ch01/s01/images/fig.svg");
    setText(v2, "ch01/s01/lecture.md", dec.decode(v2.get("ch01/s01/lecture.md")!).replace("![示意圖](images/fig.svg)", ""));
    const plan2 = await planImport(s, v2);
    expect(plan2.report.ok).toBe(true);
    expect(plan2.existing?.pack?.version).toBe("1.0.0");
    expect(plan2.versionDelta).toBeGreaterThan(0);
    await importPack(s, v2, plan2);
    expect(await s.exists(packPath(p.id, "ch01/s01/images/fig.svg"))).toBe(false);
    const meta = await readJson<{ packVersion: string; importing?: boolean }>(s, `projects/${p.id}/project.json`);
    expect(meta.packVersion).toBe("1.1.0");
    expect(meta.importing).toBeUndefined();

    await touchProject(s, p.id);
    expect((await listProjects(s))[0].meta?.lastOpenedAt).toBeTruthy();

    await deleteProject(s, p.id);
    expect(await listProjects(s)).toEqual([]);
  });

  it("有錯誤的學習包不能匯入", async () => {
    const s = new MemoryStore();
    const files = makePack();
    files.delete("cover.md");
    const plan = await planImport(s, files);
    expect(plan.report.ok).toBe(false);
    await expect(importPack(s, files, plan)).rejects.toThrow("不能匯入");
  });

  it("匯入中途中斷的專案會被標示", async () => {
    const s = new MemoryStore();
    await writeText(s, "projects/broken/project.json", JSON.stringify({ id: "broken", importing: true }));
    const [p] = await listProjects(s);
    expect(p.problem).toContain("匯入未完成");
  });

  it("版本比較", () => {
    expect(compareVersions("1.10.0", "1.9.9")).toBeGreaterThan(0);
    expect(compareVersions("1.0.0", "1.0.0")).toBe(0);
    expect(compareVersions("0.9.0", "1.0.0")).toBeLessThan(0);
  });
});
