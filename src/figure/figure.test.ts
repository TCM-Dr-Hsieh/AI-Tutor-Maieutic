import { describe, expect, it } from "vitest";
import { renderFigure, splitTex } from "./dsl";
import { readFigureMeta, stripFigureMeta, wrapFigure } from "./svgFile";

describe("renderFigure", () => {
  it("resolves named points and warns about unknown ones", () => {
    const r = renderFigure({
      elements: [
        { type: "point", at: [0, 0], name: "A" },
        { type: "segment", from: "A", to: "Z" },
      ],
    });
    expect(r.svg).toContain("<circle");
    expect(r.warnings.join()).toContain("Z");
  });

  it("renders LaTeX labels as vector paths", () => {
    const r = renderFigure({ elements: [{ type: "text", at: [0, 0], text: "角 $60^\\circ$" }] });
    expect(r.svg).toContain("<path");
    expect(r.svg).toContain("角");
  });

  it("reports a bad function expression instead of throwing", () => {
    const r = renderFigure({ elements: [{ type: "function", expr: "2x+" }] });
    expect(r.warnings.length).toBeGreaterThan(0);
  });

  it("splits text into plain and TeX pieces", () => {
    expect(splitTex("a $x$ b")).toEqual([
      { tex: false, text: "a " },
      { tex: true, text: "x" },
      { tex: false, text: " b" },
    ]);
  });
});

describe("figure file metadata", () => {
  it("round-trips metadata and stores embedded images only once", () => {
    const img = `data:image/png;base64,${"A".repeat(400)}`;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><image href="${img}"/></svg>`;
    const wrapped = wrapFigure(svg, { format: "wb-figure", version: 1, origin: "editor", fabric: { objects: [{ src: img }] }, createdBy: "student", createdAt: "x" });
    expect(wrapped.split(img).length - 1).toBe(1);
    const meta = readFigureMeta(wrapped);
    expect((meta?.fabric as { objects: Array<{ src: string }> }).objects[0].src).toBe(img);
    expect(stripFigureMeta(wrapped)).not.toContain("wb-figure");
  });
});
