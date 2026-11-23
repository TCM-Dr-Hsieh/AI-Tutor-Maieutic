/** 第十三輪審查（第十二輪修正後的工作目錄）：每一條對應一個回歸測試。 */
import { describe, expect, it } from "vitest";
import { unpairedDisplayMath } from "../pack/markdown";
import { makePack, setText } from "../pack/testing";
import { validatePack } from "../pack/validate";
import { deleteProject, importPack, planImport, projectDir } from "../projects/projects";
import { attemptDir, createAttempt, deleteAttempt, loadAttempt, peekUnsaved, saveAttempt, saveLeftUnsaved } from "../session/attempts";
import { MemoryStore } from "../storage/memory";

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

/** 讓第一個符合的寫入停在半路；放行後照常寫入，或依 fail 丟出錯誤 */
function pauseWrite(s: MemoryStore, match: (path: string) => boolean, fail = false) {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let reachedFn!: () => void;
  const reached = new Promise<void>((r) => (reachedFn = r));
  const orig = s.writeBytes.bind(s);
  let paused = false;
  s.writeBytes = async (path: string, data: Uint8Array) => {
    if (!paused && match(path)) {
      paused = true;
      reachedFn();
      await gate;
      if (fail) throw new Error("磁碟滿了");
    }
    return orig(path, data);
  };
  return { reached, release };
}

describe("#1 刪除已經切走的一刷", () => {
  it("那一刷最後一筆存檔還在寫：刪除會等它，之後不會被寫回來", async () => {
    const s = new MemoryStore();
    const ref = { kind: "notes" as const, node: "ch01/s01" };
    const first = await createAttempt(s, "p", ref);
    await createAttempt(s, "p", ref);
    const base = await loadAttempt(s, "p", ref, first.id);
    const { reached, release } = pauseWrite(s, (p) => p.endsWith("/note.md"));
    const saving = saveAttempt(s, "p", ref, { ...base, markdown: "第一刷最後一筆" }, new Set(), { rev: { current: 0 }, closed: () => true });
    await reached;
    const deleting = deleteAttempt(s, "p", ref, first.id); // 現在畫面在第二刷
    await tick();
    release();
    await saving;
    await deleting;
    expect(await s.exists(attemptDir("p", ref, first.id))).toBe(false);
  });

  it("那一刷最後一筆存檔晚到又失敗：匯出前的重存也不會把它寫回來", async () => {
    const s = new MemoryStore();
    const ref = { kind: "notes" as const, node: "ch01/s02" };
    const first = await createAttempt(s, "p", ref);
    const base = await loadAttempt(s, "p", ref, first.id);
    const { reached, release } = pauseWrite(s, (p) => p.endsWith("/note.md"), true);
    const saving = saveAttempt(s, "p", ref, { ...base, markdown: "失敗的一筆" }, new Set(), { rev: { current: 0 }, closed: () => true }).catch(() => undefined);
    await reached;
    const deleting = deleteAttempt(s, "p", ref, first.id);
    await tick();
    release();
    await saving;
    await deleting;
    await saveLeftUnsaved(s);
    expect(await s.exists(attemptDir("p", ref, first.id))).toBe(false);
  });
});

describe("#2 刪除專案時，壞檔的備份還在寫", () => {
  it("刪除會等備份寫完，專案不會被寫回來", async () => {
    const s = new MemoryStore();
    const p = await importPack(s, makePack(), await planImport(s, makePack()));
    const ref = { kind: "notes" as const, node: "ch01/s01" };
    const a = await createAttempt(s, p.id, ref);
    const dir = attemptDir(p.id, ref, a.id);
    await s.writeBytes(`${dir}/chat.json`, enc.encode("{壞掉的"));
    const { reached, release } = pauseWrite(s, (path) => path.includes(".corrupt-"));
    const loading = loadAttempt(s, p.id, ref, a.id).catch(() => undefined);
    await reached;
    const deleting = deleteProject(s, p.id);
    await tick();
    release();
    await loading;
    await deleting;
    expect(await s.exists(projectDir(p.id))).toBe(false);
  });
});

describe("#3 刪除專案失敗時，排隊中的最後一筆", () => {
  it("被擋下的那一筆留成待存稿，重新打開時恢復", async () => {
    const s = new MemoryStore();
    const p = await importPack(s, makePack(), await planImport(s, makePack()));
    const ref = { kind: "notes" as const, node: "ch01/s01" };
    const a = await createAttempt(s, p.id, ref);
    const dir = attemptDir(p.id, ref, a.id);
    const base = await loadAttempt(s, p.id, ref, a.id);
    const rev = { current: base.rev };
    const { reached, release } = pauseWrite(s, (path) => path.endsWith("/note.md"));
    const first = saveAttempt(s, p.id, ref, { ...base, markdown: "第一筆" }, new Set(), { rev, closed: () => true });
    await reached;
    const second = saveAttempt(s, p.id, ref, { ...base, markdown: "第一筆＋第二筆" }, new Set(), { rev, closed: () => true }).catch((e: Error) => e);
    // 專案搬不進垃圾桶（第 62 輪起刪除先整個搬走）
    const origMove = s.moveDir.bind(s);
    s.moveDir = async (from: string, to: string) => {
      if (from === projectDir(p.id)) throw new Error("刪不掉");
      return origMove(from, to);
    };
    const deleting = deleteProject(s, p.id).catch((e: Error) => e);
    await tick();
    release();
    await first;
    expect(((await second) as Error).name).toBe("WritesBlockedError");
    expect(((await deleting) as Error).message).toBe("刪不掉");
    const disk = await loadAttempt(s, p.id, ref, a.id);
    expect(disk.markdown).toBe("第一筆");
    expect(peekUnsaved(dir, disk.rev, disk.revUnknown)?.markdown).toBe("第一筆＋第二筆");
  });
});

describe("#4 完成標記的內容壞掉", () => {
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
    const plan = await planImport(s, files);
    await orig(`projects/${p.id}/pack.next/.staging-complete.json`, enc.encode("{壞掉的"));
    broken = false;
    return { s, id: p.id, files, plan };
  }

  it("暫存本身是完整的：用學習包檢查器確認後照常復原，再匯入", async () => {
    const { s, files, plan } = await stuck();
    const r = await importPack(s, files, plan);
    expect(r.problem).toBeUndefined();
    expect(r.pack?.version).toBe("1.1.0");
  });

  it("暫存本身缺檔：不是可以救回的副本，照常匯入新的", async () => {
    const { s, id, files, plan } = await stuck();
    await s.remove(`projects/${id}/pack.next/cover.md`);
    const r = await importPack(s, files, plan);
    expect(r.problem).toBeUndefined();
    expect(r.pack?.version).toBe("1.1.0");
  });
});

describe("#5 版本檔內容壞掉時的待存稿", () => {
  it("磁碟上的版本未知：直接恢復待存稿，重存後才清掉", async () => {
    const s = new MemoryStore();
    const ref = { kind: "notes" as const, node: "ch02/s01" };
    const a = await createAttempt(s, "p", ref);
    const dir = attemptDir("p", ref, a.id);
    const base = await loadAttempt(s, "p", ref, a.id);
    await saveAttempt(s, "p", ref, { ...base, markdown: "第一版" }, new Set());
    const v1 = await loadAttempt(s, "p", ref, a.id);
    const orig = s.writeBytes.bind(s);
    s.writeBytes = async () => {
      throw new Error("磁碟滿了");
    };
    await expect(saveAttempt(s, "p", ref, { ...v1, markdown: "沒存成功的草稿" }, new Set(), { rev: { current: v1.rev }, closed: () => true })).rejects.toThrow();
    s.writeBytes = orig;
    await s.writeBytes(`${dir}/meta.json`, enc.encode("{壞掉的"));
    const disk = await loadAttempt(s, "p", ref, a.id);
    expect(disk.revUnknown).toBe(true);
    const restored = peekUnsaved(dir, disk.rev, disk.revUnknown);
    expect(restored?.markdown).toBe("沒存成功的草稿");
    const rev = { current: disk.rev };
    await saveAttempt(s, "p", ref, restored!, new Set(), { rev });
    expect((await loadAttempt(s, "p", ref, a.id)).markdown).toBe("沒存成功的草稿");
    expect(peekUnsaved(dir, rev.current)).toBeNull();
  });
});

describe("#7 用跳脫字元寫字面上的 $$", () => {
  it("\\$\\$ 不算沒配對的公式符號", () => {
    expect(unpairedDisplayMath("字面上的 \\$\\$ 符號")).toBe(0);
    expect(unpairedDisplayMath("價格 $$ 而已")).toBe(1);
    const files = makePack();
    setText(files, "ch01/s01/lecture.md", `${dec.decode(files.get("ch01/s01/lecture.md")!)}\n\n字面上的 \\$\\$ 符號\n`);
    const errs = validatePack(files).issues.filter((i) => i.level === "error").map((i) => i.message);
    expect(errs.some((m) => m.includes("$$"))).toBe(false);
  });
});
