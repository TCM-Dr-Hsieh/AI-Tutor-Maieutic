/** 第十二輪審查（第十一輪修正後的工作目錄）：每一條對應一個回歸測試。 */
import { describe, expect, it } from "vitest";
import { codeFenceMask, unpairedDisplayMath } from "../pack/markdown";
import { makePack, setText } from "../pack/testing";
import { validatePack } from "../pack/validate";
import { deleteProject, importPack, planImport, projectDir } from "../projects/projects";
import { attemptDir, createAttempt, deleteAttempt, emptyAttempt, loadAttempt, peekUnsaved, saveAttempt, saveLeftUnsaved } from "../session/attempts";
import type { Attempt } from "../session/types";
import { createConversation, listConversations } from "../mentor/store";
import { MemoryStore } from "../storage/memory";
import { readJson } from "../storage/fs";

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

/** 讓某個寫入停在半路，回傳放行函式 */
function pauseWrite(s: MemoryStore, match: (path: string) => boolean): { reached: Promise<void>; release: () => void } {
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
    }
    return orig(path, data);
  };
  return { reached, release };
}

const brokenWrites = (s: MemoryStore) => {
  const orig = s.writeBytes.bind(s);
  s.writeBytes = async () => {
    throw new Error("磁碟滿了");
  };
  return () => (s.writeBytes = orig);
};

describe("#1 舊畫面備份壞檔晚到", () => {
  it("只複製備份、不刪原檔：新畫面存好的對話不會被刪掉", async () => {
    const s = new MemoryStore();
    const ref = { kind: "notes" as const, node: "ch01/s01" };
    const a = await createAttempt(s, "p", ref);
    const dir = attemptDir("p", ref, a.id);
    await s.writeBytes(`${dir}/chat.json`, enc.encode("{壞掉的"));
    // 舊畫面打開時，備份壞檔停在半路
    const { reached, release } = pauseWrite(s, (p) => p.includes(".corrupt-"));
    const oldLoading = loadAttempt(s, "p", ref, a.id);
    await reached;
    // 新畫面存新的對話（第十三輪起備份也排進同一個佇列：存檔排在備份後面，放行後依序寫完）
    const fresh = { ...(await loadAttemptFresh(s, dir, a.id)), chat: [{ role: "user", text: "新的訊息" } as never] };
    const saving = saveAttempt(s, "p", ref, fresh, new Set());
    release();
    await oldLoading;
    await saving;
    expect((await loadAttempt(s, "p", ref, a.id)).chat).toHaveLength(1);
  });
});

/** 新畫面的讀取（避開舊畫面暫停中的備份）：直接讀磁碟上的版本號 */
async function loadAttemptFresh(s: MemoryStore, dir: string, id: string): Promise<Attempt> {
  const meta = (await s.exists(`${dir}/meta.json`)) ? await readJson<{ rev: number }>(s, `${dir}/meta.json`) : { rev: 0 };
  return { ...emptyAttempt(id), rev: meta.rev };
}

describe("#2 再次匯入時完成標記暫時讀不到", () => {
  it("不把完整的暫存當成不完整刪掉：不匯入、保留暫存", async () => {
    const s = new MemoryStore();
    const p = await importPack(s, makePack(), await planImport(s, makePack()));
    const restore = (() => {
      const orig = s.writeBytes.bind(s);
      let broken = true;
      s.writeBytes = async (path: string, data: Uint8Array) => {
        if (broken && path.startsWith(`projects/${p.id}/pack/`)) throw new Error("磁碟暫時壞了");
        return orig(path, data);
      };
      return () => (broken = false);
    })();
    const files = v2Pack();
    await expect(importPack(s, files, await planImport(s, files))).rejects.toThrow(/磁碟暫時壞了/);
    // 準備再次匯入時磁碟還沒好（開啟專案時的自動復原也失敗），之後才恢復
    const plan = await planImport(s, files);
    restore();
    failNextRead(s, "/.staging-complete.json");
    await expect(importPack(s, files, plan)).rejects.toThrow(/完成標記/);
    expect(await s.exists(`projects/${p.id}/pack.next/.staging-complete.json`)).toBe(true);
    // 讀取恢復後：先從暫存復原，再正常匯入
    expect((await importPack(s, files, plan)).pack?.version).toBe("1.1.0");
  });
});

describe("#3 刪除專案失敗", () => {
  it("解除寫入封鎖：專案還在，之後照常可以存檔", async () => {
    const s = new MemoryStore();
    const p = await importPack(s, makePack(), await planImport(s, makePack()));
    // 專案搬不進垃圾桶（第 62 輪起刪除先整個搬走）
    const orig = s.moveDir.bind(s);
    s.moveDir = async (from: string, to: string) => {
      if (from === projectDir(p.id)) throw new Error("刪不掉");
      return orig(from, to);
    };
    await expect(deleteProject(s, p.id)).rejects.toThrow("刪不掉");
    s.moveDir = orig;
    const ref = { kind: "notes" as const, node: "ch01/s01" };
    const a = await createAttempt(s, p.id, ref);
    const base = await loadAttempt(s, p.id, ref, a.id);
    await saveAttempt(s, p.id, ref, { ...base, markdown: "還能存" }, new Set());
    expect((await loadAttempt(s, p.id, ref, a.id)).markdown).toBe("還能存");
  });
});

describe("#4 刪除後不會被匯出前的重存寫回", () => {
  it("刪除一刷：待存稿一起丟掉", async () => {
    const s = new MemoryStore();
    const ref = { kind: "notes" as const, node: "ch03/s01" };
    const a = await createAttempt(s, "p", ref);
    const base = await loadAttempt(s, "p", ref, a.id);
    const fix = brokenWrites(s);
    await expect(saveAttempt(s, "p", ref, { ...base, markdown: "草稿" }, new Set(), { rev: { current: 0 }, closed: () => true })).rejects.toThrow();
    fix();
    await deleteAttempt(s, "p", ref, a.id);
    await saveLeftUnsaved(s);
    expect(await s.exists(attemptDir("p", ref, a.id))).toBe(false);
  });

  it("刪除專案：待存稿不擋匯出，重新匯入後也不會被寫回", async () => {
    const s = new MemoryStore();
    const p = await importPack(s, makePack(), await planImport(s, makePack()));
    const ref = { kind: "notes" as const, node: "ch01/s01" };
    const a = await createAttempt(s, p.id, ref);
    const base = await loadAttempt(s, p.id, ref, a.id);
    const fix = brokenWrites(s);
    await expect(saveAttempt(s, p.id, ref, { ...base, markdown: "草稿" }, new Set(), { rev: { current: 0 }, closed: () => true })).rejects.toThrow();
    fix();
    await deleteProject(s, p.id);
    await saveLeftUnsaved(s); // 不丟出錯誤
    await importPack(s, makePack(), await planImport(s, makePack()));
    await saveLeftUnsaved(s);
    expect(await s.exists(attemptDir(p.id, ref, a.id))).toBe(false);
  });
});

describe("#6 總導師的對話清單暫時讀不到", () => {
  it("建立新對話失敗，不會把清單蓋成只剩新對話", async () => {
    const s = new MemoryStore();
    await createConversation(s, "第一個");
    await createConversation(s, "第二個");
    failNextRead(s, "tutor/conversations/index.json");
    await expect(createConversation(s, "第三個")).rejects.toThrow(/讀不到總導師的對話清單/);
    expect((await listConversations(s)).list.map((c) => c.name).sort()).toEqual(["第一個", "第二個"]);
  });
});

describe("#7 匯出開始後，離開時的存檔才失敗", () => {
  it("匯出前先等排隊中的存檔寫完；失敗的內容重存不成功就不匯出", async () => {
    const s = new MemoryStore();
    const ref = { kind: "notes" as const, node: "ch03/s02" };
    const a = await createAttempt(s, "p", ref);
    const base = await loadAttempt(s, "p", ref, a.id);
    // 離開時的存檔停在半路，放行時失敗
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const orig = s.writeBytes.bind(s);
    let broken = true;
    s.writeBytes = async (path: string, data: Uint8Array) => {
      if (broken && path.endsWith("/saving.json")) {
        await gate;
        throw new Error("磁碟滿了");
      }
      return orig(path, data);
    };
    const leaving = saveAttempt(s, "p", ref, { ...base, markdown: "離開前寫的" }, new Set(), { rev: { current: 0 }, closed: () => true }).catch(() => undefined);
    const exporting = saveLeftUnsaved(s); // 這時候還沒有待存稿
    await tick();
    release();
    await leaving;
    await expect(exporting).rejects.toThrow(/先不匯出/);
    broken = false;
    await saveLeftUnsaved(s);
    expect((await loadAttempt(s, "p", ref, a.id)).markdown).toBe("離開前寫的");
    expect(peekUnsaved(attemptDir("p", ref, a.id), 1)).toBeNull();
  });
});

describe("#9 跨行的行內程式碼、$$ 成對", () => {
  it("跨行的行內程式碼裡的 $$ 不算", () => {
    expect(unpairedDisplayMath("範例：`a\n$$ b` 結束")).toBe(0);
    expect(unpairedDisplayMath("價格 $$ 而已")).toBe(1);
  });

  it("公式區塊：開頭後空一行、結尾的 $$ 縮排四格，和 App 一樣算成對", () => {
    expect(unpairedDisplayMath("$$\n\nx\n    $$\n")).toBe(0);
  });

  it("學習包檢查：跨行行內程式碼裡的 $$ 不報錯", () => {
    const files = makePack();
    setText(files, "ch01/s01/lecture.md", `${dec.decode(files.get("ch01/s01/lecture.md")!)}\n\n範例：\`a\n$$ b\` 結束\n`);
    const errs = validatePack(files).issues.filter((i) => i.level === "error").map((i) => i.message);
    expect(errs.some((m) => m.includes("$$"))).toBe(false);
  });
});

describe("#10 縮排四格的 ``` 不是結尾", () => {
  it("最外層開的區塊，最後一行是縮排四格的 ```：還是沒關閉", () => {
    expect(codeFenceMask(["```", "程式碼", "    ```"]).unclosed).toBe(true);
    expect(codeFenceMask(["```", "程式碼", "```"]).unclosed).toBe(false);
    const files = makePack();
    setText(files, "ch01/s01/lecture.md", `${dec.decode(files.get("ch01/s01/lecture.md")!)}\n\n\`\`\`\n程式碼\n    \`\`\`\n`);
    const errs = validatePack(files).issues.filter((i) => i.level === "error").map((i) => i.message);
    expect(errs.some((m) => m.includes("沒有關閉"))).toBe(true);
  });
});

