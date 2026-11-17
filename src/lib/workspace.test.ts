import { describe, expect, it } from "vitest";
import { addSession, nextSessionName, removeSessionFrom, renameSessionIn, safeFileName } from "./workspace";

describe("practice sessions", () => {
  it("names new sessions 第 N 刷 and makes them active", () => {
    let idx = addSession(null, undefined, "a");
    expect(idx.sessions[0].name).toBe("第 1 刷");
    idx = addSession(idx, undefined, "b");
    expect(idx.sessions[1].name).toBe("第 2 刷");
    expect(idx.activeId).toBe("b");
  });

  it("keeps numbering after renames and custom names", () => {
    const idx = addSession(addSession(null, "王曉明第一刷", "a"), "第 5 刷", "b");
    expect(nextSessionName(idx.sessions)).toBe("第 6 刷");
    expect(nextSessionName([{ id: "x", name: "林妹妹", createdAt: "" }])).toBe("第 2 刷");
  });

  it("renames, ignoring blank names", () => {
    const idx = addSession(null, undefined, "a");
    expect(renameSessionIn(idx, "a", "  林妹妹第5刷 ").sessions[0].name).toBe("林妹妹第5刷");
    expect(renameSessionIn(idx, "a", "   ").sessions[0].name).toBe("第 1 刷");
  });

  it("switches to another session when the active one is deleted", () => {
    const idx = addSession(addSession(addSession(null, undefined, "a"), undefined, "b"), undefined, "c");
    expect(removeSessionFrom({ ...idx, activeId: "c" }, "c")?.activeId).toBe("b");
    expect(removeSessionFrom({ ...idx, activeId: "a" }, "c")?.activeId).toBe("a");
    expect(removeSessionFrom(addSession(null, undefined, "z"), "z")).toBeNull();
  });

  it("makes safe file names", () => {
    expect(safeFileName("王曉明: 第1刷?")).toBe("王曉明_ 第1刷_");
  });
});
