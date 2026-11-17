import { describe, expect, it } from "vitest";
import { applyLineOps, checkMarkdownStructure, numberLines } from "./lineOps";

const doc = ["a", "b", "c"].join("\n");

describe("applyLineOps", () => {
  it("uses original line numbers for every operation in one batch", () => {
    const r = applyLineOps(doc, [
      { op: "delete", line: 1 },
      { op: "replace", line: 3, content: "C" },
      { op: "insert", line: 2, content: "x" },
    ]);
    expect(r.ok && r.text).toBe(["x", "b", "C"].join("\n"));
  });

  it("appends with line = total + 1 and keeps the order of inserts at one line", () => {
    const r = applyLineOps(doc, [
      { op: "insert", line: 4, content: "d" },
      { op: "insert", line: 4, content: "e" },
    ]);
    expect(r.ok && r.text).toBe(["a", "b", "c", "d", "e"].join("\n"));
  });

  it("treats an empty board as zero lines", () => {
    const r = applyLineOps("", [{ op: "insert", line: 1, content: "first" }]);
    expect(r.ok && r.text).toBe("first");
    expect(numberLines("")).toContain("空的");
  });

  it("splits multi-line content", () => {
    const r = applyLineOps(doc, [{ op: "replace", line: 2, content: "b1\nb2" }]);
    expect(r.ok && r.text).toBe(["a", "b1", "b2", "c"].join("\n"));
  });

  it("refuses out-of-range lines and double edits of one line", () => {
    expect(applyLineOps(doc, [{ op: "delete", line: 4 }]).ok).toBe(false);
    expect(applyLineOps(doc, [{ op: "insert", line: 5, content: "z" }]).ok).toBe(false);
    expect(
      applyLineOps(doc, [
        { op: "delete", line: 2 },
        { op: "replace", line: 2, content: "q" },
      ]).ok,
    ).toBe(false);
  });

  it("accepts string line numbers from sloppy models", () => {
    const r = applyLineOps(doc, [{ op: "replace", line: "1" as unknown as number, content: "A" }]);
    expect(r.ok && r.text).toBe(["A", "b", "c"].join("\n"));
  });

  it("refuses an edit that leaves a code fence open", () => {
    const r = applyLineOps(doc, [{ op: "insert", line: 2, content: "```mermaid\nflowchart TD" }]);
    expect(r.ok).toBe(false);
  });
});

describe("checkMarkdownStructure", () => {
  it("finds an unclosed $$ block", () => {
    expect(checkMarkdownStructure(["$$", "x^2"].join("\n"))).toHaveLength(1);
    expect(checkMarkdownStructure(["$$", "x^2", "$$"].join("\n"))).toHaveLength(0);
  });

  it("ignores $$ inside code fences", () => {
    expect(checkMarkdownStructure(["```", "$$", "```"].join("\n"))).toHaveLength(0);
  });
});
