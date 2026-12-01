import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InteractiveStates, MAX_STATE_BYTES, parseStateFile } from "./state";

function memIo(init: Record<string, string> = {}) {
  const files = new Map(Object.entries(init));
  const writes: Array<[string, string]> = [];
  let queue = Promise.resolve();
  const io = {
    files,
    writes,
    queued: 0,
    read: async (p: string) => files.get(p) ?? null,
    write: async (p: string, t: string) => {
      writes.push([p, t]);
      files.set(p, t);
    },
    run(job: () => Promise<void>) {
      io.queued++;
      const next = queue.then(job);
      queue = next.catch(() => undefined);
      return next;
    },
  };
  return io;
}

describe("互動網頁的存進度（SPEC §9.3）", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("讀網頁旁邊的 .state.json；照起始值分開記；沒有、壞掉當成沒有", async () => {
    const io = memIo({ "interactive/a.state.json": JSON.stringify({ v: 1, entries: { "": { A: 1 }, "k=8": { A: 2 } } }), "interactive/b.state.json": "{壞掉" });
    const s = new InteractiveStates(io);
    expect(await s.load("interactive/a.html", "")).toEqual({ A: 1 });
    expect(await s.load("interactive/a.html", "k=8")).toEqual({ A: 2 });
    expect(await s.load("interactive/a.html", "k=9")).toBeNull();
    expect(await s.load("interactive/b.html", "")).toBeNull();
    expect(await s.has("interactive/a.html", "k=8")).toBe(true);
  });

  it("寫進磁碟最多每秒一次、只寫最新的；排進資料夾的存檔佇列", async () => {
    let now = 0;
    const io = memIo();
    const s = new InteractiveStates(io, () => now);
    expect(await s.save("interactive/a.html", "", '{"A":1}')).toBe("saved");
    await vi.advanceTimersByTimeAsync(0);
    expect(io.writes.length).toBe(1);
    now = 100;
    await s.save("interactive/a.html", "", '{"A":2}');
    await s.save("interactive/a.html", "", '{"A":3}');
    await vi.advanceTimersByTimeAsync(500);
    expect(io.writes.length).toBe(1);
    now = 1000;
    await vi.advanceTimersByTimeAsync(500);
    expect(io.writes.length).toBe(2);
    expect(JSON.parse(io.writes[1][1])).toEqual({ v: 1, entries: { "": { A: 3 } } });
    expect(io.writes.every(([p]) => p === "interactive/a.state.json")).toBe(true);
    expect(io.queued).toBe(2);
  });

  it("flush 馬上寫（停掉、放大、換刷時）；沒有要寫的直接完成", async () => {
    let now = 0;
    const io = memIo();
    const s = new InteractiveStates(io, () => now);
    await s.save("interactive/a.html", "", "1");
    await vi.advanceTimersByTimeAsync(0);
    now = 10;
    await s.save("interactive/a.html", "", "2");
    await s.flush();
    expect(io.writes.length).toBe(2);
    expect(JSON.parse(io.writes[1][1]).entries[""]).toBe(2);
    await s.flush();
    expect(io.writes.length).toBe(2);
  });

  it("太大（超過 100 KB）、不是 JSON 的不存", async () => {
    const io = memIo();
    const s = new InteractiveStates(io);
    expect(await s.save("interactive/a.html", "", `"${"x".repeat(MAX_STATE_BYTES)}"`)).toBe("too-large");
    expect(await s.save("interactive/a.html", "", "{不是")).toBe("invalid");
    await s.flush();
    expect(io.writes).toEqual([]);
  });

  it("↻ 重新開始清掉這一個嵌入的進度、馬上寫；別的起始值留著", async () => {
    const io = memIo({ "interactive/a.state.json": JSON.stringify({ v: 1, entries: { "": 1, "k=8": 2 } }) });
    const s = new InteractiveStates(io);
    await s.clear("interactive/a.html", "");
    expect(JSON.parse(io.files.get("interactive/a.state.json")!)).toEqual({ v: 1, entries: { "k=8": 2 } });
    await s.clear("interactive/a.html", "沒有");
    expect(io.writes.length).toBe(1);
  });

  it("清掉之前送來、還在讀檔的存檔：清掉之後不留下（照呼叫的順序）", async () => {
    let release: (v: string | null) => void = () => undefined;
    const reading = new Promise<string | null>((r) => (release = r));
    const writes: string[] = [];
    const s = new InteractiveStates({ read: () => reading, write: async (_p, t) => void writes.push(t) });
    const late = s.save("interactive/a.html", "", '{"A":9}');
    const clear = s.clear("interactive/a.html", "");
    release(JSON.stringify({ v: 1, entries: { "": { A: 1 } } }));
    await late;
    await clear;
    await s.flush();
    expect(await s.load("interactive/a.html", "")).toBeNull();
    expect(await s.save("interactive/a.html", "", '{"A":2}')).toBe("saved");
    expect(await s.load("interactive/a.html", "")).toEqual({ A: 2 });
  });

  it("寫不進去、排不進佇列（這一刷正在刪除）：不是必要的資料，不丟出錯誤", async () => {
    const s = new InteractiveStates({ read: async () => null, write: async () => Promise.reject(new Error("磁碟滿了")) });
    await s.save("interactive/a.html", "", "1");
    await expect(s.flush()).resolves.toBeUndefined();
    const t = new InteractiveStates({ read: async () => null, write: async () => undefined, run: () => Promise.reject(new Error("正在刪除")) });
    await t.save("interactive/a.html", "", "1");
    await expect(t.flush()).resolves.toBeUndefined();
    // 之後還能再排
    expect(await t.save("interactive/a.html", "", "2")).toBe("saved");
  });

  it("檔案的內容：版本、形狀不對當成沒有；太大的一份不用", () => {
    expect(parseStateFile(null)).toEqual({ v: 1, entries: {} });
    expect(parseStateFile('{"v":2,"entries":{"":1}}')).toEqual({ v: 1, entries: {} });
    expect(parseStateFile('{"v":1,"entries":[1]}')).toEqual({ v: 1, entries: {} });
    expect(parseStateFile(JSON.stringify({ v: 1, entries: { a: "x".repeat(MAX_STATE_BYTES + 10), b: 1 } }))).toEqual({ v: 1, entries: { b: 1 } });
  });
});
