import { beforeEach, describe, expect, it } from "vitest";
import { MemoryStore } from "../storage/memory";
import { appendRecord, getDeviceId, latestScores, loadRecords, resetDeviceIdCache, type AssessmentRecord } from "./analytics";
import { createAttempt, deleteAttempt, listAttempts, loadAttempt, nextAttemptName, renameAttempt, saveAttempt, setLastAttempt } from "./attempts";
import { sessionKey, type SessionRef } from "./types";

const notes: SessionRef = { kind: "notes", node: "ch01/s01" };
const prob: SessionRef = { kind: "problem", node: "ch01/s01", pid: "p03" };

describe("sessionKey", () => {
  it("教學筆記與題目", () => {
    expect(sessionKey(notes)).toBe("ch01/s01/notes");
    expect(sessionKey(prob)).toBe("ch01/s01/problems/p03");
    expect(sessionKey({ kind: "notes", node: "overview" })).toBe("overview/notes");
  });
});

describe("刷題紀錄", () => {
  let s: MemoryStore;
  beforeEach(() => {
    s = new MemoryStore();
  });

  it("新增、改名、刪除；刪除後編號不重複", async () => {
    const a1 = await createAttempt(s, "p", notes);
    const a2 = await createAttempt(s, "p", notes);
    expect([a1.name, a2.name]).toEqual(["第 1 刷", "第 2 刷"]);
    await renameAttempt(s, "p", notes, a1.id, "  王小明  ");
    await deleteAttempt(s, "p", notes, a2.id);
    const { attempts, lastId } = await listAttempts(s, "p", notes);
    expect(attempts.map((a) => a.name)).toEqual(["王小明"]);
    expect(lastId).toBe(a1.id);
    const a3 = await createAttempt(s, "p", notes);
    expect(a3.name).toBe("第 3 刷");
  });

  it("儲存與讀回；圖檔只寫一次", async () => {
    const a = await createAttempt(s, "p", prob);
    const att = await loadAttempt(s, "p", prob, a.id);
    expect(att.markdown).toBe("");
    att.markdown = "# 筆記\n![圖](figures/f1.svg)";
    att.figures["figures/f1.svg"] = "<svg/>";
    att.chat.push({ id: "m1", role: "user", text: "你好", time: "t" });
    att.checkpoints.push({ seq: 1, time: "t", source: "typing", text: att.markdown });
    const written = new Set<string>();
    att.rev = await saveAttempt(s, "p", prob, att, written);
    expect(written.has("figures/f1.svg")).toBe(true);
    s.files.set("projects/p/sessions/ch01/s01/problems/p03/" + a.id + "/figures/f1.svg", new TextEncoder().encode("<svg>changed</svg>"));
    att.rev = await saveAttempt(s, "p", prob, att, written);
    const back = await loadAttempt(s, "p", prob, a.id);
    expect(back.markdown).toBe(att.markdown);
    expect(back.figures["figures/f1.svg"]).toBe("<svg>changed</svg>"); // 已寫過的圖不再覆寫
    expect(back.chat).toHaveLength(1);
    expect(back.checkpoints).toHaveLength(1);
    expect(back.rev).toBe(2);
  });

  it("記住上次開啟的那一刷", async () => {
    const a1 = await createAttempt(s, "p", notes);
    await createAttempt(s, "p", notes);
    await setLastAttempt(s, "p", notes, a1.id);
    expect((await listAttempts(s, "p", notes)).lastId).toBe(a1.id);
  });

  it("預設名稱", () => {
    expect(nextAttemptName([])).toBe("第 1 刷");
    expect(nextAttemptName([{ id: "a", name: "第 5 刷", createdAt: "" }])).toBe("第 6 刷");
  });
});

describe("評分紀錄", () => {
  beforeEach(() => resetDeviceIdCache());

  const rec = (over: Partial<AssessmentRecord>): AssessmentRecord => ({
    id: "r",
    deviceId: "d",
    projectId: "p",
    packVersion: "1.0.0",
    nodePath: "ch01/s01",
    sessionKind: "problem",
    problemId: "p03",
    attemptId: "a1",
    attemptName: "第 1 刷",
    time: "2026-11-17T10:00:00Z",
    rubric: "problem-v1",
    score: 5,
    breakdown: [],
    strengths: [],
    weaknesses: [],
    suggestions: [],
    stats: {},
    model: "m",
    checkpointSeq: 1,
    ...over,
  });

  it("裝置 id 只產生一次", async () => {
    const s = new MemoryStore();
    const id = await getDeviceId(s);
    resetDeviceIdCache();
    expect(await getDeviceId(s)).toBe(id);
  });

  it("新增、合併各裝置、取最近一次分數", async () => {
    const s = new MemoryStore();
    await appendRecord(s, rec({ id: "1", score: 4, time: "2026-11-17T10:00:00Z" }));
    await appendRecord(s, rec({ id: "2", score: 7, time: "2026-11-17T12:00:00Z" }));
    await appendRecord(s, rec({ id: "3", deviceId: "e", score: 6, time: "2026-11-17T11:00:00Z", attemptId: "a2" }));
    await appendRecord(s, rec({ id: "4", sessionKind: "notes", problemId: undefined, score: 9 }));
    const all = await loadRecords(s, "p");
    expect(all.map((r) => r.id)).toEqual(["1", "4", "3", "2"]);
    const { byAttempt, bySession } = latestScores(all);
    expect(byAttempt.get("ch01/s01/problems/p03@a1")).toBe(7);
    expect(byAttempt.get("ch01/s01/problems/p03@a2")).toBe(6);
    expect(bySession.get("ch01/s01/problems/p03")).toBe(7);
    expect(bySession.get("ch01/s01/notes")).toBe(9);
  });
});
