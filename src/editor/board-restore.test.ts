// @vitest-environment jsdom
/** 第四輪審查：還原到「全文相同、作者不同」的版本時，作者標記要跟著所選的版本。 */
import { describe, expect, it } from "vitest";
import { BoardController } from "./board";
import type { Checkpoint } from "../lib/history";

const cps: Checkpoint[] = [
  { seq: 1, time: "", source: "typing", text: "A" }, // 學生寫的 A
  { seq: 2, time: "", source: "typing", text: "" },
  { seq: 3, time: "", source: "agent", text: "A" }, // AI 又寫了一樣的 A
];

function makeBoard(): BoardController {
  const parent = document.createElement("div");
  document.body.appendChild(parent);
  return new BoardController({
    parent,
    initialText: "A",
    checkpoints: cps,
    handlers: { resolveAsset: () => undefined, edit: () => undefined },
    onChange: () => undefined,
  });
}

describe("restoring a version with the same text but different authors", () => {
  it("applies the chosen version's authors", () => {
    const board = makeBoard();
    expect(board.currentBlame()[0].source).toBe("agent");
    board.replaceAll("A", "restore", "還原到 #1", { restoredFrom: 1 });
    expect(board.getText()).toBe("A");
    expect(board.currentBlame()[0].source).toBe("typing");
    const last = board.checkpoints[board.checkpoints.length - 1];
    expect(last).toMatchObject({ seq: 4, source: "restore", restoredFrom: 1, text: "A" });
    expect(board.editedSinceLoad).toBe(true);
    board.destroy();
  });

  it("adds nothing when the authors are already the same", () => {
    const board = makeBoard();
    board.replaceAll("A", "restore", "還原到 #3", { restoredFrom: 3 });
    expect(board.checkpoints).toHaveLength(3);
    expect(board.editedSinceLoad).toBe(false);
    board.destroy();
  });
});
