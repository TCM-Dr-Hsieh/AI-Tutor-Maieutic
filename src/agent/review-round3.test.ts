/** 第三輪外部審查找到的問題的回歸測試。 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { executeTool, fmtNum, satisfies, type WhiteboardHost } from "./tools";
import { chatCompletion, LlmError } from "./openrouter";
import { blameCheckpoints, makeCheckpoint, type Checkpoint } from "../lib/history";
import { findAsset } from "../lib/problems";
import { decideSave, emptyWorkspace } from "../lib/workspace";

const h = { getMarkdown: () => "" } as unknown as WhiteboardHost;
const calc = async (equations: string[], variables: string[]) =>
  (await executeTool("calculate", { equations, variables }, h, { mode: "hint", boardEdits: 0 })).content;

describe("calculate: what it labels as verified", () => {
  it("does not turn a decimal answer into a square root", async () => {
    const out = await calc(["x = 1.4142135"], ["x"]);
    expect(out).toContain("x = 1.4142135");
    expect(out).not.toContain("sqrt");
  });

  it("shows tiny values instead of rounding them to 0", async () => {
    expect(fmtNum(1e-10)).toBe("1e-10");
    expect(fmtNum(2.5)).toBe("2.5");
    const out = await calc(["x = 1e-10", "y = 2"], ["x", "y"]);
    expect(out).toContain("x = 1e-10");
    expect(out).not.toContain("x = 0");
  });

  it("cancels big constants on both sides before checking", async () => {
    expect(satisfies("x^2 + 1e10 = 1e10 + 2", { x: 2 })).toBe(false);
    expect(satisfies("x^2 + 1e10 = 1e10 + 2", { x: Math.SQRT2 })).toBe(true);
    const out = await calc(["x^2 + 1e10 = 1e10 + 2", "y = 0"], ["x", "y"]);
    expect(out).toContain("x = sqrt(2)");
    expect(out).not.toMatch(/x = 2[、，]/);
  });
});

describe("whole-problem deletion", () => {
  it("refuses to save even a never-saved blank session of a deleted problem", () => {
    const ws = emptyWorkspace("imported/x", "s");
    expect(decideSave(undefined, ws, 0, undefined, true).result).toEqual({ ok: false, reason: "problemDeleted" });
    expect(decideSave(undefined, ws, 0).result.ok).toBe(true);
  });
});

describe("restoring a chosen version", () => {
  function build(steps: Array<[string, Checkpoint["source"], number?]>): Checkpoint[] {
    const cps: Checkpoint[] = [];
    for (const [text, source, from] of steps) {
      const cp = makeCheckpoint(cps, text, source);
      if (!cp) continue;
      if (from != null) cp.restoredFrom = from;
      cps.push(cp);
    }
    return cps;
  }

  it("uses the authors of the version the student picked, even when the text is identical", () => {
    const steps: Array<[string, Checkpoint["source"], number?]> = [
      ["同一句話", "typing"], // #1 學生
      ["", "restore"], // #2 清空
      ["同一句話", "agent"], // #3 AI 寫出同一句
      ["", "restore"], // #4 清空
    ];
    expect(blameCheckpoints(build([...steps, ["同一句話", "restore", 3]]))[0].source).toBe("agent");
    expect(blameCheckpoints(build([...steps, ["同一句話", "restore", 1]]))[0].source).toBe("typing");
  });
});

describe("problem images with encoded paths", () => {
  it("finds the image whether the path is written with %20 or a space", () => {
    expect(findAsset({ "images/b c.png": "u1" }, "images/b%20c.png")).toBe("u1");
    expect(findAsset({ "images/b%20c.png": "u2" }, "images/b c.png")).toBe("u2");
    expect(findAsset({ "images/a.png": "u3" }, "images/a.png")).toBe("u3");
  });
});

describe("withdrawing consent stops further requests", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("does not send a request when the guard refuses", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const cfg = {
      apiKey: "k",
      baseUrl: "https://example.invalid/v1",
      guard: () => {
        throw new LlmError("已撤回同意");
      },
    };
    await expect(chatCompletion(cfg, { model: "m", messages: [] })).rejects.toThrow("已撤回同意");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
