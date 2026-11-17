import { describe, expect, it } from "vitest";
import type { PackJson } from "../pack/types";
import { ancestorKeys, breadcrumb, buildTree, navKey, parseNavKey, targetExists, type NavTarget, type ProjectIndex } from "./nav";

const pack = {
  title: "測試",
  overview: { title: "課程總覽" },
  chapters: [
    {
      id: "ch01",
      title: "第 1 章",
      intro: { title: "第 1 章總論" },
      sections: [
        { id: "s01", number: "1-1", title: "第一節", problems: ["p01", "p02"] },
        { id: "s02", number: "1-2", title: "第二節" },
      ],
    },
  ],
} as unknown as PackJson;

const index: ProjectIndex = { videos: new Set(["overview", "ch01/s01"]), problemTitles: new Map([["ch01/s01/p01", "題目一"]]) };

describe("導覽鍵", () => {
  const targets: NavTarget[] = [
    { kind: "project" },
    { kind: "chapter", chapterId: "ch01" },
    { kind: "lecture", node: "ch01/s01" },
    { kind: "video", node: "overview" },
    { kind: "notes", node: "ch01/intro" },
    { kind: "problems", node: "ch01/s01" },
    { kind: "problem", node: "ch01/s01", pid: "p02" },
  ];
  it("轉成字串再轉回來不變", () => {
    for (const tg of targets) expect(parseNavKey(navKey(tg))).toEqual(tg);
  });
  it("不合法的鍵回傳 null", () => {
    expect(parseNavKey("lecture:")).toBeNull();
    expect(parseNavKey("weird:x")).toBeNull();
    expect(parseNavKey("problem:noslash")).toBeNull();
  });
});

describe("專案樹", () => {
  const tree = buildTree(pack, index);
  it("課程總覽在最前面，有影片與筆記", () => {
    expect(tree[0].key).toBe("lecture:overview");
    expect(tree[0].children?.map((c) => c.key)).toEqual(["video:overview", "notes:overview"]);
  });
  it("章底下先是總論，再是各節；沒有影片的節不顯示影片", () => {
    const ch = tree[1];
    expect(ch.children?.map((c) => c.key)).toEqual(["lecture:ch01/intro", "lecture:ch01/s01", "lecture:ch01/s02"]);
    expect(ch.children?.[0].children?.map((c) => c.key)).toEqual(["notes:ch01/intro"]);
    expect(ch.children?.[2].children?.map((c) => c.key)).toEqual(["notes:ch01/s02"]);
  });
  it("節的經典題目：有標題用標題，沒有用 id", () => {
    const sec = tree[1].children![1];
    const probs = sec.children!.find((c) => c.key === "problems:ch01/s01")!;
    expect(probs.label).toBe("經典題目（2）");
    expect(probs.children?.map((c) => c.label)).toEqual(["1. 題目一", "2. p02"]);
  });
});

describe("自動展開的路徑", () => {
  it("題目：章 → 節 → 經典題目", () => {
    expect(ancestorKeys({ kind: "problem", node: "ch01/s01", pid: "p01" })).toEqual(["chapter:ch01", "lecture:ch01/s01", "problems:ch01/s01"]);
  });
  it("課程總覽的影片：只有總覽", () => {
    expect(ancestorKeys({ kind: "video", node: "overview" })).toEqual(["lecture:overview"]);
  });
  it("章與專案：沒有上層", () => {
    expect(ancestorKeys({ kind: "chapter", chapterId: "ch01" })).toEqual([]);
  });
});

describe("麵包屑", () => {
  it("題目", () => {
    const crumbs = breadcrumb(pack, { kind: "problem", node: "ch01/s01", pid: "p01" }, index);
    expect(crumbs.map((c) => c.label)).toEqual(["測試", "第 1 章", "1-1 第一節", "經典題目（2）", "題目一"]);
  });
  it("課程總覽的影片", () => {
    expect(breadcrumb(pack, { kind: "video", node: "overview" }, index).map((c) => c.label)).toEqual(["測試", "課程總覽", "教學影片"]);
  });
});

describe("目標是否存在（學習包更新後）", () => {
  it("存在與不存在", () => {
    expect(targetExists(pack, { kind: "lecture", node: "ch01/intro" })).toBe(true);
    expect(targetExists(pack, { kind: "lecture", node: "ch02/s01" })).toBe(false);
    expect(targetExists(pack, { kind: "problem", node: "ch01/s01", pid: "p09" })).toBe(false);
    expect(targetExists(pack, { kind: "problems", node: "ch01/s02" })).toBe(false);
  });
});

describe("刷題紀錄與分數", () => {
  const notes = { kind: "notes" as const, node: "ch01/s01" };
  const prob = { kind: "problem" as const, node: "ch01/s01", pid: "p01" };
  it("含刷 id 的導覽鍵轉回來不變", () => {
    const targets: NavTarget[] = [
      { kind: "notes", node: "overview", attempt: "abc123" },
      { kind: "problem", node: "ch01/s01", pid: "p02", attempt: "x9" },
    ];
    for (const tg of targets) expect(parseNavKey(navKey(tg))).toEqual(tg);
    expect(navKey({ kind: "problem", node: "ch01/s01", pid: "p02", attempt: "x9" })).toBe("problem:ch01/s01/p02@x9");
  });
  it("選到的 session 底下展開各刷與「新的一刷」；分數標籤", () => {
    const tree = buildTree(pack, index, {
      attempts: { session: prob, list: [{ id: "a1", name: "第 1 刷", createdAt: "" }] },
      scores: { byAttempt: new Map([["ch01/s01/problems/p01@a1", 7]]), bySession: new Map([["ch01/s01/problems/p01", 7], ["ch01/s01/notes", 9]]) },
    });
    const sec = tree[1].children![1];
    const notesNode = sec.children!.find((c) => c.key === "notes:ch01/s01")!;
    expect(notesNode.badge).toBe("已完成(9)");
    expect(notesNode.children).toBeUndefined();
    const p1 = sec.children!.find((c) => c.key === "problems:ch01/s01")!.children![0];
    expect(p1.badge).toBe("已完成(7)");
    expect(p1.children?.map((c) => [c.key, c.label, c.badge])).toEqual([
      ["problem:ch01/s01/p01@a1", "第 1 刷", "已完成(7)"],
      ["problem:ch01/s01/p01@+", "＋ 新的一刷", undefined],
    ]);
    expect(p1.children?.[1].newAttempt).toEqual(prob);
    void notes;
  });
  it("某一刷：展開到 session，麵包屑最後是刷的名稱", () => {
    expect(ancestorKeys({ ...notes, attempt: "a1" })).toEqual(["chapter:ch01", "lecture:ch01/s01", "notes:ch01/s01"]);
    expect(ancestorKeys({ ...prob, attempt: "a1" })).toEqual(["chapter:ch01", "lecture:ch01/s01", "problems:ch01/s01", "problem:ch01/s01/p01"]);
    const crumbs = breadcrumb(pack, { ...prob, attempt: "a1" }, index, "第 1 刷");
    expect(crumbs.map((c) => c.label)).toEqual(["測試", "第 1 章", "1-1 第一節", "經典題目（2）", "題目一", "第 1 刷"]);
    expect(crumbs[4].target).toEqual(prob);
  });
});
