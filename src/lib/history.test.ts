import { describe, expect, it } from "vitest";
import { advanceBlame, blameCheckpoints, blameStats, formatTimelineForAI, makeCheckpoint, type Checkpoint } from "./history";

function build(steps: Array<[string, Checkpoint["source"]]>): Checkpoint[] {
  const cps: Checkpoint[] = [];
  for (const [text, source] of steps) {
    const cp = makeCheckpoint(cps, text, source);
    if (cp) cps.push(cp);
  }
  return cps;
}

describe("checkpoints", () => {
  it("skips a checkpoint when nothing changed", () => {
    const cps = build([
      ["a", "typing"],
      ["a", "typing"],
    ]);
    expect(cps).toHaveLength(1);
  });

  it("keeps the source of untouched lines and re-tags changed lines", () => {
    const cps = build([
      [["我的想法", "第一步"].join("\n"), "typing"],
      [["我的想法", "第一步", "AI 寫的第二步"].join("\n"), "agent"],
      [["我的想法", "第一步（改）", "AI 寫的第二步"].join("\n"), "typing"],
    ]);
    const blame = blameCheckpoints(cps);
    expect(blame.map((b) => b.source)).toEqual(["typing", "typing", "agent"]);
    expect(blame[1].seq).toBe(3);
    expect(blameStats(blame)).toEqual({ typing: 2, agent: 1 });
  });

  it("re-tags an agent line once the student rewrites it", () => {
    const blame0 = advanceBlame([], "x = 1", "agent", 1);
    const blame1 = advanceBlame(blame0, "x = 2", "typing", 2);
    expect(blame1[0].source).toBe("typing");
  });

  it("formats a readable timeline", () => {
    const cps = build([
      ["a", "typing"],
      [["a", "b"].join("\n"), "paste"],
    ]);
    const t = formatTimelineForAI(cps);
    expect(t).toContain("[貼上]");
    expect(t).toContain("+b");
  });
});
