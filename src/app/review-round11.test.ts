/** 第十一輪審查（第十輪修正後的工作目錄）：每一條對應一個回歸測試。 */
import { describe, expect, it } from "vitest";
import { codeFenceMask, fencedBlocks, findImages } from "../pack/markdown";
import { makePack, setText } from "../pack/testing";
import { validatePack } from "../pack/validate";
import { deleteProject, importPack, loadProject, packPath, planImport, projectDir } from "../projects/projects";
import { attemptDir, createAttempt, loadAttempt, peekUnsaved, saveAttempt, saveLeftUnsaved } from "../session/attempts";
import { retryPendingRemovals, saveAttachment } from "../attach/store";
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

/** 讓某個檔案下一次讀取失敗（暫時的讀取錯誤） */
function failNextRead(s: MemoryStore, suffix: string) {
  const orig = s.readBytes.bind(s);
  let armed = true;
  s.readBytes = async (path: string) => {
    if (armed && path.endsWith(suffix)) {
      armed = false;
      throw new Error("暫時讀不到");
    }
    return orig(path);
  };
}

describe("#1 打開一刷時讀不到檔案", () => {
  it("meta.json 暫時讀不到：不打開（不當成版本 0），待救的內容還在，下次打開照樣恢復", async () => {
    const s = new MemoryStore();
    const ref = { kind: "notes" as const, node: "ch01/s01" };
    const a = await createAttempt(s, "p", ref);
    const dir = attemptDir("p", ref, a.id);
    const base = await loadAttempt(s, "p", ref, a.id);
    await saveAttempt(s, "p", ref, { ...base, markdown: "第一版" }, new Set());
    const disk1 = await loadAttempt(s, "p", ref, a.id);
    // 離開時的存檔失敗 → 待救
    const orig = s.writeBytes.bind(s);
    s.writeBytes = async () => {
      throw new Error("磁碟滿了");
    };
    await expect(saveAttempt(s, "p", ref, { ...disk1, markdown: "離開前寫的" }, new Set(), { rev: { current: disk1.rev }, closed: () => true })).rejects.toThrow();
    s.writeBytes = orig;
    // 重新打開時 meta.json 讀不到一次
    failNextRead(s, "/meta.json");
    await expect(loadAttempt(s, "p", ref, a.id)).rejects.toThrow(/讀不到這一刷/);
    // 讀取恢復後再打開：版本相同，待救內容還在
    const disk2 = await loadAttempt(s, "p", ref, a.id);
    expect(disk2.rev).toBe(disk1.rev);
    expect(peekUnsaved(dir, disk2.rev)?.markdown).toBe("離開前寫的");
  });

  it("chat.json 暫時讀不到：不打開（不會以空白對話繼續、之後蓋掉原檔）", async () => {
    const s = new MemoryStore();
    const ref = { kind: "notes" as const, node: "ch01/s02" };
    const a = await createAttempt(s, "p", ref);
    const base = await loadAttempt(s, "p", ref, a.id);
    await saveAttempt(s, "p", ref, { ...base, chat: [{ role: "user", text: "原本的對話" } as never] }, new Set());
    failNextRead(s, "/chat.json");
    await expect(loadAttempt(s, "p", ref, a.id)).rejects.toThrow(/讀不到這一刷/);
    expect((await loadAttempt(s, "p", ref, a.id)).chat).toHaveLength(1);
  });

  it("chat.json 內容壞掉：先備份再從空白開始，並提醒（不會一直打不開）", async () => {
    const s = new MemoryStore();
    const ref = { kind: "notes" as const, node: "ch01/s03" };
    const a = await createAttempt(s, "p", ref);
    const dir = attemptDir("p", ref, a.id);
    await s.writeBytes(`${dir}/chat.json`, enc.encode("{壞掉的"));
    const loaded = await loadAttempt(s, "p", ref, a.id);
    expect(loaded.chat).toEqual([]);
    expect(loaded.loadNotices?.join("")).toContain("chat.json");
    // 第十二輪：只複製備份、不刪原檔（原檔等下一次存檔覆蓋）；重複打開不會一直多出備份
    await loadAttempt(s, "p", ref, a.id);
    const names = (await s.list(dir)).map((e) => e.name);
    expect(names.filter((n) => n.startsWith("chat.json.corrupt-"))).toHaveLength(1);
    expect(names).toContain("chat.json");
    // 下一次存檔把原檔換成正常的內容
    await saveAttempt(s, "p", ref, { ...loaded, chat: [] }, new Set());
    expect((await loadAttempt(s, "p", ref, a.id)).loadNotices).toBeUndefined();
  });

  it("刷題清單讀不到：建立新的一刷失敗，不會把清單蓋成只剩新的一刷", async () => {
    const s = new MemoryStore();
    const ref = { kind: "notes" as const, node: "ch01/s04" };
    await createAttempt(s, "p", ref);
    await createAttempt(s, "p", ref);
    failNextRead(s, "/index.json");
    await expect(createAttempt(s, "p", ref)).rejects.toThrow(/讀不到刷題清單/);
    const idx = await readJson<{ attempts: unknown[] }>(s, "projects/p/sessions/ch01/s04/notes/index.json");
    expect(idx.attempts).toHaveLength(2);
  });
});

/** 第一次更新與復原都失敗：完整的新版只剩暫存 */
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
  broken = false;
  return { s, id: p.id };
}

describe("#2 再次匯入時 project.json 暫時讀不到", () => {
  it("不匯入、不刪暫存", async () => {
    const { s, id } = await stuck();
    failNextRead(s, `projects/${id}/project.json`);
    const files = v2Pack();
    const plan = await planImport(s, files);
    failNextRead(s, `projects/${id}/project.json`);
    await expect(importPack(s, files, plan)).rejects.toThrow(/讀不到這個專案的 project.json/);
    expect(await s.exists(`projects/${id}/pack.next/.staging-complete.json`)).toBe(true);
  });
});

describe("#3 不完整的暫存不能拿來復原", () => {
  it("只有 pack.json、沒有完成標記：不復原，照舊顯示「匯入未完成」", async () => {
    const s = new MemoryStore();
    const p = await importPack(s, makePack(), await planImport(s, makePack()));
    await s.writeBytes(`projects/${p.id}/pack.next/pack.json`, enc.encode("{}"));
    await writeJson(s, `projects/${p.id}/project.json`, { id: p.id, packVersion: "1.0.0", importedAt: "", updatedAt: "", importing: true });
    const r = await loadProject(s, p.id);
    expect(r.problem).toContain("匯入未完成");
    expect(await s.exists(packPath(p.id, "cover.md"))).toBe(true); // 原本的教材沒被換掉
  });

  it("有完成標記但少了檔案：不復原", async () => {
    const { s, id } = await stuck();
    await s.remove(`projects/${id}/pack.next/cover.md`);
    const r = await loadProject(s, id);
    expect(r.problem).toContain("匯入未完成");
    expect((await readJson<{ importing?: boolean }>(s, `projects/${id}/project.json`)).importing).toBe(true);
  });

  it("完整的暫存：復原後每個檔案都在，完成標記不會留在教材裡", async () => {
    const { s, id } = await stuck();
    const r = await loadProject(s, id);
    expect(r.problem).toBeUndefined();
    expect(r.pack?.version).toBe("1.1.0");
    expect(await s.exists(packPath(id, "cover.md"))).toBe(true);
    expect(await s.exists(packPath(id, ".staging-complete.json"))).toBe(false);
  });
});

describe("#5 匯出前重存剛才離開、沒存成功的白板", () => {
  it("重存成功才匯出；重存不成功就丟出錯誤", async () => {
    const s = new MemoryStore();
    const ref = { kind: "notes" as const, node: "ch02/s01" };
    const a = await createAttempt(s, "p", ref);
    const base = await loadAttempt(s, "p", ref, a.id);
    const orig = s.writeBytes.bind(s);
    s.writeBytes = async () => {
      throw new Error("磁碟滿了");
    };
    await expect(saveAttempt(s, "p", ref, { ...base, markdown: "離開前寫的" }, new Set(), { rev: { current: base.rev }, closed: () => true })).rejects.toThrow();
    await expect(saveLeftUnsaved(s)).rejects.toThrow(/先不匯出/);
    s.writeBytes = orig;
    await saveLeftUnsaved(s);
    expect((await loadAttempt(s, "p", ref, a.id)).markdown).toBe("離開前寫的");
    expect(peekUnsaved(attemptDir("p", ref, a.id), 1)).toBeNull();
  });
});

describe("#6 建立第一刷到一半時刪除專案", () => {
  it("刪除會等刷題清單寫完；刪除後才到的寫入被擋掉，專案不會被寫回來", async () => {
    const s = new MemoryStore();
    const p = await importPack(s, makePack(), await planImport(s, makePack()));
    const ref = { kind: "notes" as const, node: "ch01/s01" };
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const orig = s.writeBytes.bind(s);
    let paused = false;
    s.writeBytes = async (path: string, data: Uint8Array) => {
      if (!paused && path.endsWith("/index.json")) {
        paused = true;
        await gate;
      }
      return orig(path, data);
    };
    const creating = createAttempt(s, p.id, ref);
    await tick();
    const deleting = deleteProject(s, p.id);
    await tick();
    release();
    await creating;
    await deleting;
    await expect(createAttempt(s, p.id, ref)).rejects.toThrow(/已經刪除/);
    expect(await s.exists(projectDir(p.id))).toBe(false);
    // 重新匯入同一個學習包：解除封鎖
    await importPack(s, makePack(), await planImport(s, makePack()));
    await createAttempt(s, p.id, ref);
  });
});

describe("#7 附件解析失敗、當下刪檔也失敗", () => {
  it("留下的原檔記進待刪清單，下次打開時刪掉", async () => {
    const s = new MemoryStore();
    const orig = s.remove.bind(s);
    let broken = true;
    s.remove = async (path: string) => {
      if (broken && path.includes("/attachments/")) throw new Error("刪不掉");
      return orig(path);
    };
    // 副檔名是 .docx、內容卻不是 Word：解析失敗
    await expect(saveAttachment(s, "d", { name: "壞的.docx", type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", bytes: enc.encode("not a zip") })).rejects.toThrow();
    const left = (await s.list("d/attachments")).map((e) => e.name);
    expect(left.some((n) => n.endsWith(".docx"))).toBe(true);
    expect(left).toContain("_pending-delete.json");
    broken = false;
    await retryPendingRemovals(s, "d");
    expect((await s.list("d/attachments")).map((e) => e.name)).toEqual([]);
  });
});

describe("#9 程式碼區塊用 markdown-it 判斷（和 App 顯示一致）", () => {
  it("引文裡的四格縮排程式碼：``` 只是範例文字，不算沒關閉", () => {
    const lines = [">     ```", ">     ![範例](https://example.com/x.png)", "", "![真的圖](images/a.png)"];
    const { mask, unclosed } = codeFenceMask(lines);
    expect(unclosed).toBe(false);
    expect(mask).toEqual([true, true, false, false]);
    expect(findImages(lines.join("\n"))).toEqual([["真的圖", "images/a.png"]]);
  });

  it("列表裡縮排的 ``` 程式碼區塊照樣認得出來", () => {
    const lines = ["1. 步驟一", "", "    ```smiles", "    CCO", "    ```", "", "![真的圖](images/b.png)"];
    expect(codeFenceMask(lines).mask).toEqual([false, false, true, true, true, false, false]);
    expect(fencedBlocks(lines)).toEqual([{ lang: "smiles", firstLine: 4, content: ["CCO"] }]);
  });

  it("真的沒關閉的 ``` 還是報錯", () => {
    const files = makePack();
    setText(files, "ch01/s01/lecture.md", `${dec.decode(files.get("ch01/s01/lecture.md")!)}\n\n\`\`\`\n沒有結束\n`);
    const errs = validatePack(files).issues.filter((i) => i.level === "error").map((i) => i.message);
    expect(errs.some((m) => m.includes("沒有關閉"))).toBe(true);
  });
});
