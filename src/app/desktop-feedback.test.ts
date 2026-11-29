// @vitest-environment jsdom
/**
 * 桌面版實測回饋（2026-11-21）：收起左欄、手寫草稿（滑鼠、圖形編輯、橡皮擦大小）、對話附件的影片、
 * 對話框的橫向分界線、每輪步驟上限、圖案視窗的輔助方格、左欄的專案（一行、收起章節、刪除）。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AppSidebar, { loadFolded, type SidebarMentor } from "./AppSidebar";
import { MessageAttachments } from "./ChatAttachments";
import ConfirmDialog from "./ConfirmDialog";
import PaneDivider, { applyLayout, clampComposer, COMPOSER, ComposerDivider, composerOthers, fitComposer, loadLayout, saveLayout } from "./PaneDivider";
import { emptyAttempt, saveAttemptAt } from "../session/attempts";
import { forgetUnsavedUnder, leftUnsavedEntries } from "../session/unsaved";
import { blockWritesUnder, unblockWritesUnder, WritesBlockedError } from "../storage/saveQueue";
import { MemoryStore } from "../storage/memory";
import { editPointAt, makePolyActions, polyInfo } from "../figure/polyEdit";
import { WbPoly } from "../figure/shapes";
import { GRID_STEP, gridBackgroundSize, loadGridMode } from "../figure/FigureEditor";
import { ERASER_SIZES, eraserCursor } from "../components/SketchPad";
import { DEFAULT_SETTINGS, MAX_STEPS_RANGE, maxSteps } from "../lib/settings";
import type { ProjectInfo } from "../projects/projects";
import type { Attachment } from "../attach/types";
import type { TreeNode } from "./nav";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const css = readFileSync("src/styles.css", "utf8");
const appCss = readFileSync("src/app/app.css", "utf8");
const src = (p: string) => readFileSync(p, "utf8");
const rule = (text: string, selector: string) => {
  const at = text.indexOf(`${selector} {`);
  expect(at, selector).toBeGreaterThanOrEqual(0);
  return text.slice(at, text.indexOf("}", at));
};

let root: Root | null = null;
let host: HTMLDivElement;
beforeEach(() => {
  localStorage.clear();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  document.body.innerHTML = "";
  document.documentElement.removeAttribute("style");
});

describe("左欄", () => {
  it("收起左欄：版面只剩主畫面一欄（不能留一個寬 0 的欄，否則主畫面排進那一欄、整個畫面變白）", () => {
    const r = rule(appCss, ".app.app-shell.side-collapsed");
    expect(r).toContain("grid-template-columns: minmax(0, 1fr);");
    expect(r).not.toMatch(/grid-template-columns: 0 /);
  });

  const project = (id: string, title: string, problem?: string): ProjectInfo =>
    ({ id, meta: null, pack: problem ? null : ({ title, version: "1.0.0", audience: "高年級" } as never), problem }) as ProjectInfo;
  const tree: TreeNode[] = [{ key: "n1", label: "課程總覽", target: { kind: "project" } as never }];
  const mentor: SidebarMentor = { active: null, conversations: [], onOpen() {}, onProfile() {}, onSelect() {}, onNew() {}, onRename() {}, onDelete() {} };
  const render = async (props: Partial<Parameters<typeof AppSidebar>[0]> = {}) => {
    const onDeleteProject = vi.fn();
    await act(async () =>
      root!.render(
        createElement(AppSidebar, {
          projects: [project("a", "很長很長的學習包標題：再生不良性貧血、陰虛與體溫調控、心腦相依"), project("b", "第二個學習包")],
          currentId: "a",
          tree,
          selectedKey: "",
          expanded: new Set<string>(),
          onToggle() {},
          onNavigate() {},
          onSelectProject() {},
          onNewAttempt() {},
          onRenameAttempt() {},
          onDeleteAttempt() {},
          onDeleteProject,
          onImport() {},
          onSettings() {},
          onHome() {},
          mentor,
          ...props,
        }),
      ),
    );
    return { onDeleteProject };
  };

  it("專案只顯示標題一行（版本與適用對象放在滑鼠提示）；學習包有問題時才多一行說明", async () => {
    await render({ projects: [project("a", "標題"), project("c", "", "pack.json 不見")] });
    expect(rule(appCss, ".project-title")).toContain("white-space: nowrap;");
    expect(rule(appCss, ".project-title")).toContain("text-overflow: ellipsis;");
    const metas = [...document.querySelectorAll(".project-meta")].map((e) => e.textContent);
    expect(metas).toEqual(["⚠ pack.json 不見"]);
    expect(document.querySelector(".project-btn")!.getAttribute("title")).toBe("標題（v1.0.0 · 高年級）");
  });

  it("目前的專案可以收起章節樹（只剩一行），記在這台裝置；其他專案沒有收起按鈕", async () => {
    await render();
    expect(document.querySelectorAll("button.project-fold")).toHaveLength(1);
    expect(document.querySelector(".tree")).not.toBeNull();
    await act(async () => document.querySelector<HTMLButtonElement>("button.project-fold")!.click());
    expect(document.querySelector(".tree")).toBeNull();
    expect(document.querySelector("button.project-fold")!.getAttribute("aria-expanded")).toBe("false");
    expect([...loadFolded()]).toEqual(["a"]);
    // 重新開啟（重新渲染）：還是收起來的
    await act(async () => root!.unmount());
    root = createRoot(host);
    await render();
    expect(document.querySelector(".tree")).toBeNull();
    await act(async () => document.querySelector<HTMLButtonElement>("button.project-fold")!.click());
    expect(document.querySelector(".tree")).not.toBeNull();
    expect([...loadFolded()]).toEqual([]);
  });

  it("左欄可以刪除學習包：每個專案都有 🗑，按了交給 App 跳出確認視窗；AI 工作中不能按", async () => {
    const { onDeleteProject } = await render();
    const dels = [...document.querySelectorAll<HTMLButtonElement>(".project-actions button")];
    expect(dels).toHaveLength(2);
    await act(async () => dels[1].click());
    expect(onDeleteProject).toHaveBeenCalledWith(expect.objectContaining({ id: "b" }));
    await act(async () => root!.unmount());
    root = createRoot(host);
    await render({ locked: true });
    expect([...document.querySelectorAll<HTMLButtonElement>(".project-actions button")].every((b) => b.disabled)).toBe(true);
  });

  it("刪除確認：說明學習紀錄全部刪除、總導師的資料保留", () => {
    expect(src("src/i18n/zh-TW.ts")).toMatch(/"cover\.deleteBody": "[^"]*全新的開始[^"]*學習總導師的對話與學習者畫像會保留/);
    expect(src("src/app/App.tsx")).toContain('onDeleteProject={(p) => !aiBusyRef.current && setDialog({ kind: "delete", project: p })}');
  });

  /** App 的「刪除專案」確認處理 */
  const deleteHandler = () => {
    const app = src("src/app/App.tsx");
    const at = app.indexOf('{dialog?.kind === "delete" && (');
    return app.slice(at, app.indexOf('{dialog?.kind === "deleteAttempt"', at));
  };

  it("刪除正在編輯的專案（第二輪審查 1）：先存好、再讓白板停止存檔，才刪除；刪除失敗就恢復畫面的存檔（第 59 輪審查：原本重新載入這一刷）", () => {
    const h = deleteHandler();
    expect(h).toMatch(/await deleteWithView\(\s+h,\s+\(\) => \{\s+cancelPackIndex\(id\);\s+return deleteProject\(store, id\);\s+\},\s+true,\s+\);/);
    expect(h).not.toContain("setSessionNonce");
    const d = src("src/app/deleteWithView.ts");
    const flush = d.indexOf("if (saveFirst) await view.flush().catch(() => undefined);");
    const discard = d.indexOf("await view.discard();");
    const del = d.indexOf("await remove();");
    expect(flush).toBeGreaterThan(0);
    expect(discard).toBeGreaterThan(flush);
    expect(del).toBeGreaterThan(discard);
    expect(d).toMatch(/catch \(e\) \{\s+view\?\.resume\(\);\s+throw e;/);
  });

  it("要停止哪個畫面的存檔，依 handle 自己記的所屬判斷（第三輪審查 1、2）：總導師開著時不會停掉總導師；確認時就取一次", () => {
    const app = src("src/app/App.tsx");
    // 刪除專案：只停止屬於這個專案的某一刷的白板（總導師的 handle 是 conversation，不符合）
    expect(deleteHandler()).toContain('const h = handleFor((o) => o.kind === "attempt" && o.projectId === id);');
    // 刪除一刷：要是那一刷本身開著；總導師開著時只改導覽位置，不關掉總導師
    expect(app).toContain('const h = handleFor((o) => o.kind === "attempt" && o.projectId === projectId && o.attemptId === id && sessionKey(o.session) === sessionKey(s));');
    expect(app).toMatch(/if \(h\) navigate\(next\);\n\s+else retarget\(next\);/);
    // 刪除總導師對話：要是那個對話開著
    expect(app).toContain('const h = handleFor((o) => o.kind === "conversation" && o.id === id);');
    // 不再直接停止「目前的 handle」（等存檔時畫面可能已經換了）
    expect(app).not.toMatch(/sessionHandle\.current\?\.discard\(\)/);
    // 刪除快速學習的章節、筆記（SPEC §8.4.7）：要是那一章（筆記或主頁）、那個筆記開著
    expect(app).toContain('const h = handleFor((o) => (o.kind === "quickNote" || o.kind === "quickChapter") && o.chapterId === id);');
    expect(app).toContain('const h = handleFor((o) => o.kind === "quickNote" && o.noteId === id);');
    // 每個畫面登記 handle 時都附上所屬（白板頁照它屬於學習包的一刷還是快速學習的筆記）
    expect(src("src/app/SessionView.tsx")).toContain("owner: placeOwner(propsRef.current.place)");
    expect(src("src/session/place.ts")).toContain('{ kind: "attempt", projectId: p.projectId, session: p.session, attemptId: p.attempt.id }');
    expect(src("src/quick/ChapterHome.tsx")).toContain('owner: { kind: "quickChapter", chapterId: chapter.id }');
    expect(src("src/mentor/MentorView.tsx")).toContain('owner: { kind: "conversation", id: propsRef.current.conversation.id }');
  });

  it("自動開上次那一刷、建立「第 1 刷」只更新導覽位置，不關掉總導師（第四輪審查 1）", () => {
    const app = src("src/app/App.tsx");
    // retarget：只改導覽位置，不碰總導師與已移除的節點
    const rt = app.slice(app.indexOf("const retarget = useCallback("), app.indexOf("const navigate = useCallback("));
    expect(rt).toContain("setTarget(next);");
    expect(rt).not.toContain("setMentor");
    expect(rt).not.toContain("setOrphanOpen");
    // navigate：使用者點了左欄或連結，才換到課程的畫面
    const nav = app.slice(app.indexOf("const navigate = useCallback("), app.indexOf("const targetKey = navKey(target);"));
    expect(nav).toMatch(/setMentor\(null\);\n\s+setQuick\(null\);\n\s+setOrphanOpen\(null\);\n\s+retarget\(next\);/);
    // 讀各刷的 effect（刪除最後一刷後會自動建立新的一刷）結尾用 retarget
    const effect = app.slice(app.indexOf("const targetKey = navKey(target);"), app.indexOf("const selectProject = "));
    expect(effect).toContain("retarget(sessionTarget(s, lastId ?? list[list.length - 1].id));");
    expect(effect).not.toMatch(/\bnavigate\(/);
  });

  it("處理中的確認視窗：剛按的按鈕被停用後焦點拉回視窗，Tab、Shift+Tab 都留在視窗裡（第四輪審查 2）", async () => {
    const render = (busy: boolean) => root!.render(createElement(ConfirmDialog, { title: "刪除專案", message: "確定？", busy, onConfirm() {}, onCancel() {} }));
    // 背景有一個可以按的按鈕
    const outside = document.createElement("button");
    outside.textContent = "背景";
    document.body.prepend(outside);
    await act(async () => render(false));
    const confirm = [...document.querySelectorAll<HTMLButtonElement>(".modal-foot button")].pop()!;
    confirm.focus();
    await act(async () => render(true));
    const box = document.querySelector<HTMLElement>(".modal")!;
    expect(document.activeElement).toBe(box);
    for (const shiftKey of [false, true]) {
      const e = new KeyboardEvent("keydown", { key: "Tab", shiftKey, cancelable: true });
      await act(async () => window.dispatchEvent(e));
      expect(e.defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(box);
    }
    // 焦點被移到背景（例如程式或輔助工具）：下一個 Tab 拉回視窗
    outside.focus();
    const e = new KeyboardEvent("keydown", { key: "Tab", cancelable: true });
    await act(async () => window.dispatchEvent(e));
    expect(e.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(box);
  });

  it("處理中（例如刪除正在等存檔）的確認視窗不能關：Esc、右上角、點背景都沒有作用（第三輪審查 2）", async () => {
    const onCancel = vi.fn();
    const render = (busy: boolean) => root!.render(createElement(ConfirmDialog, { title: "刪除專案", message: "確定？", busy, onConfirm() {}, onCancel }));
    await act(async () => render(true));
    await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    const close = document.querySelector<HTMLButtonElement>('.modal button[aria-label="關閉"]')!;
    expect(close.disabled).toBe(true);
    await act(async () => close.click());
    await act(async () => document.querySelector(".modal-backdrop")!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })));
    expect(onCancel).not.toHaveBeenCalled();
    // 沒在處理：Esc 照常關閉
    await act(async () => render(false));
    await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("為什麼要先停止存檔：刪除時寫入被擋下，沒有停止的畫面會把最後一筆留成待存稿（重新匯入後被寫回）；停止了就不留", async () => {
    const store = new MemoryStore();
    const dir = "projects/p1/sessions/notes/a1";
    blockWritesUnder("projects/p1");
    try {
      // 沒有停止存檔（舊的做法：刪除後才關閉白板）
      await saveAttemptAt(store, dir, { ...emptyAttempt("a1"), markdown: "舊白板" }, new Set(), { rev: { current: 0 }, closed: () => true }).catch((e: unknown) => {
        expect(e).toBeInstanceOf(WritesBlockedError);
      });
      expect(leftUnsavedEntries().map(([d]) => d)).toContain(dir);
      forgetUnsavedUnder("projects/p1");
      // 先停止存檔（discard 讓 skip() 為 true）：不留下待存稿
      await saveAttemptAt(store, dir, { ...emptyAttempt("a1"), markdown: "舊白板" }, new Set(), { rev: { current: 0 }, skip: () => true, closed: () => true }).catch(() => undefined);
      expect(leftUnsavedEntries().map(([d]) => d)).not.toContain(dir);
    } finally {
      unblockWritesUnder("projects/p1");
      forgetUnsavedUnder("projects/p1");
    }
  });

  it("刪除別的專案（第二輪審查 2）：只從清單拿掉那一筆，不重讀整份清單（目前專案的白板、草稿、復原紀錄都留著）", () => {
    const h = deleteHandler();
    expect(h).toMatch(/if \(isCurrent\) \{\n\s+setCurrentId\(null\);\n\s+setTarget\(HOME\);\n\s+await refresh\(\);\n\s+\} else \{/);
    const other = h.slice(h.indexOf("} else {"));
    expect(other).toContain("setProjects((ps) => ps?.filter((p) => p.id !== id) ?? ps);");
    expect(other.slice(0, other.indexOf("setDialog(null)"))).not.toContain("refresh()");
  });
});

describe("手寫草稿", () => {
  it("筆、橡皮擦：上層（含外框 .sketch-vector）整個不接收指標，滑鼠、觸控筆、手指都落到下層的點陣畫布", () => {
    const pad = src("src/components/SketchPad.tsx");
    // 例外：剛放上去的坐標軸還選著時上層接收（拖曳、縮放；2026-11-23，行為測試在 components/sketchPadAxes.test.ts）
    expect(pad).toContain('className={`sketch-vector ${SHAPES.includes(tool) || sel ? "" : "passive"}`}');
    expect(appCss).toMatch(/\.sketch-vector\.passive,\n\.sketch-vector\.passive \* \{\n {2}pointer-events: none;/);
    // 舊的寫法只改 Fabric 的 canvas-container，外框還是擋住
    expect(pad).not.toContain("wrapper.style.pointerEvents");
  });

  it("形狀的編輯和圖案視窗一樣：按兩下加點／刪點、選取工具列、矩形的斜度把手", () => {
    const pad = src("src/components/SketchPad.tsx");
    expect(pad).toContain("editPointAt(opt.target, pt(opt))");
    expect(pad).toContain("<SelectionBar info={sel} onDelete={deleteSelected} onRegular={pickRegular} poly={polyActions} />");
    expect(pad).toContain("if (obj instanceof Rect) addSlantControl(obj);");
    // 圖案視窗也改用同一份（兩邊不會各改各的）
    const fe = src("src/figure/FigureEditor.tsx");
    expect(fe).toContain("editPointAt(opt.target, pt(opt))");
    expect(fe).toContain("const polyActions = makePolyActions(editPoly);");
  });

  it("editPointAt：在線上按兩下加點、在中間的點上按兩下刪點；兩端不刪；三角形、旋轉縮放模式不處理", () => {
    const line = new WbPoly([{ x: 0, y: 0 }, { x: 200, y: 0 }], { shapeKind: "line" });
    const c = line.getCenterPoint();
    // 線上（畫布座標；正中間是切換直線／曲線的小方塊，按兩下不加點，所以點在旁邊一點）
    expect(editPointAt(line, { x: c.x - 50, y: c.y })).toBe(true);
    expect(line.points).toHaveLength(3);
    // 在剛加的點上按兩下：刪掉
    expect(editPointAt(line, { x: c.x - 50, y: c.y })).toBe(true);
    expect(line.points).toHaveLength(2);
    // 端點不刪（三個點的線，點數夠也不刪兩端）
    const three = new WbPoly([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 200, y: 0 }], { shapeKind: "line" });
    const c3 = three.getCenterPoint();
    expect(editPointAt(three, { x: c3.x - 100, y: c3.y })).toBe(true);
    expect(three.points).toHaveLength(3);
    // 中間的點可以刪
    editPointAt(three, { x: c3.x, y: c3.y });
    expect(three.points).toHaveLength(2);
    const tri = new WbPoly([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 50, y: 80 }], { shapeKind: "triangle", closed: true });
    expect(editPointAt(tri, { x: 50, y: 0 })).toBe(false);
    const boxed = new WbPoly([{ x: 0, y: 0 }, { x: 200, y: 0 }], { shapeKind: "line", boxMode: true });
    expect(editPointAt(boxed, boxed.getCenterPoint())).toBe(false);
  });

  it("選取工具列的動作：增減點、箭頭、畫法", () => {
    const o = new WbPoly([{ x: 0, y: 0 }, { x: 200, y: 0 }], { shapeKind: "line" });
    const actions = makePolyActions((fn) => fn(o));
    actions.addPoint();
    expect(polyInfo(o).points).toBe(3);
    actions.removePoint();
    expect(polyInfo(o).points).toBe(2);
    actions.toggleArrow("end");
    // 只有兩點的線改成曲線：中間自動加一個彎的點（混合線，mixed-shapes.md）
    actions.setAllSegs("curve");
    expect(polyInfo(o)).toMatchObject({ arrowEnd: true, segs: "curve", kind: "line", points: 3 });
  });

  it("橡皮擦有自己的大小（小／中／大），游標是實際大小的圓圈", () => {
    expect(ERASER_SIZES).toEqual([12, 28, 56]);
    const pad = src("src/components/SketchPad.tsx");
    expect(pad).toContain("if (t === \"eraser\") return er;");
    expect(pad).toContain("cursor: eraserCursor(eraser * scale)");
    const cur = eraserCursor(28);
    expect(cur).toMatch(/^url\("data:image\/svg\+xml,/);
    expect(decodeURIComponent(cur)).toContain('r="14"');
    expect(cur).toMatch(/ 16 16, cell$/);
    // 瀏覽器的游標最大 128px：太大的縮到 120
    expect(decodeURIComponent(eraserCursor(500))).toContain('r="60"');
  });
});

describe("對話框", () => {
  it("對話附件的影片放在固定 16:9 的黑框裡：載入前後視窗大小不變（不會閃跳）", async () => {
    const a: Attachment = { id: "v1", name: "lecture.mp4", kind: "video", mime: "video/mp4", size: 1000, path: "attachments/v1.mp4" } as Attachment;
    let resolve!: (u: string) => void;
    const access = { url: () => new Promise<string>((r) => (resolve = r)), text: async () => "" };
    await act(async () => root!.render(createElement(MessageAttachments, { items: [a], access })));
    await act(async () => document.querySelector<HTMLButtonElement>(".msg-doc")!.click());
    // 還沒載入：框已經在了，裡面是「載入中」
    const frame = document.querySelector(".attach-video-frame");
    expect(frame).not.toBeNull();
    expect(frame!.querySelector(".loading")).not.toBeNull();
    await act(async () => resolve("blob:video"));
    expect(document.querySelector(".attach-video-frame")).toBe(frame);
    expect(frame!.querySelector("video")!.getAttribute("src")).toBe("blob:video");
    const r = rule(appCss, ".attach-video-frame");
    expect(r).toContain("aspect-ratio: 16 / 9;");
    expect(rule(appCss, ".attach-video-frame video")).toContain("object-fit: contain;");
  });

  it("橫向分界線：輸入框最矮 44px、對話內容至少留 120px、輸入框最多佔整個對話框的 60%", () => {
    expect(COMPOSER).toEqual({ min: 44, keepList: 120, maxShare: 0.6 });
    // 對話框 800px，標題、快捷按鈕等 300px
    expect(clampComposer(10, 800, 300)).toBe(44);
    expect(clampComposer(200, 800, 300)).toBe(200);
    expect(clampComposer(5000, 800, 300)).toBe(380); // 800 - 300 - 120
    expect(clampComposer(5000, 2000, 300)).toBe(1200); // 2000 × 60%
  });

  /** 假的對話框：各部分的高度（jsdom 沒有版面，用 getBoundingClientRect 模擬） */
  const fakeChat = (h: { chat: number; head: number; list: number; quick: number; pending?: number; textarea: number; composer?: number }) => {
    const chat = document.createElement("aside");
    chat.className = "chat";
    const part = (cls: string, height: number, tag = "div") => {
      const el = document.createElement(tag);
      el.className = cls;
      el.getBoundingClientRect = () => ({ height, width: 300, top: 0, left: 0, right: 300, bottom: height, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
      return el;
    };
    const composer = part("composer", h.composer ?? h.textarea + 20);
    composer.style.padding = "8px 12px 12px"; // 和 styles.css 的 .composer 一樣：上下內距 20
    composer.appendChild(part("", h.textarea, "textarea"));
    const divider = part("chat-divider", 9);
    divider.style.marginBottom = "-5px"; // 和 app.css 的 .chat-divider 一樣：實際佔 4px
    chat.append(part("chat-head", h.head), part("chat-list", h.list), divider, part("quick", h.quick));
    if (h.pending) chat.append(part("pending-files", h.pending));
    chat.append(composer);
    chat.getBoundingClientRect = () => ({ height: h.chat, width: 300, top: 0, left: 0, right: 300, bottom: h.chat, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
    document.body.appendChild(chat);
    return chat;
  };
  const varOf = (el: HTMLElement) => el.style.getPropertyValue("--composer-h");

  it("記住的高度依對話框目前的大小限制（第二輪審查 3）：視窗變小時對話內容至少留 120px；沒有記住就是兩行", () => {
    saveLayout({ ...loadLayout(), composer: 345 });
    // 大視窗：對話框 690px，其他部分 68＋4（分界線 9px、下邊距 −5）＋120＋20（輸入列上下內距）＝212 → 最多 min(414, 690−212−120)＝358，照記住的 345
    const big = fakeChat({ chat: 690, head: 68, list: 0, quick: 120, textarea: 345 });
    fitComposer(big);
    expect(varOf(big)).toBe("345px");
    // 縮小到 390px：輸入框太高、對話內容被擠成 0 也照樣算對（其他部分逐一加總）→ 390−212−120＝58
    const small = fakeChat({ chat: 390, head: 68, list: 0, quick: 120, textarea: 345 });
    expect(composerOthers(small)).toBe(212);
    fitComposer(small);
    expect(varOf(small)).toBe("58px");
    // 輸入框比 📎✏️🎤 那一欄矮（輸入列 114px、輸入框 68px）：輸入列的高度不是「輸入框＋固定值」，只算上下內距
    const tools = fakeChat({ chat: 390, head: 68, list: 0, quick: 120, textarea: 68, composer: 114 });
    expect(composerOthers(tools)).toBe(212);
    // 附件清單出現（多 60px）：再少 60，但不低於 44
    const withFiles = fakeChat({ chat: 390, head: 68, list: 0, quick: 120, pending: 60, textarea: 345 });
    fitComposer(withFiles);
    expect(varOf(withFiles)).toBe("44px");
    // 按兩下還原（沒有記住的高度）：拿掉，回到兩行
    saveLayout({});
    fitComposer(big);
    expect(varOf(big)).toBe("");
    // 寫在對話框上，不寫在 <html>：每個對話框各自限制
    applyLayout({ composer: 345 } as never);
    expect(document.documentElement.style.getPropertyValue("--composer-h")).toBe("");
    const r = rule(css, ".composer textarea");
    expect(r).toContain("height: var(--composer-h, auto);");
    expect(r).toContain("max-height: max(140px, var(--composer-h, 0px));");
    // 分界線在對話內容與快捷按鈕之間（家教與總導師共用同一個 ChatPanel）
    expect(src("src/app/ChatPanel.tsx")).toMatch(/<ComposerDivider \/>\n\s+<div className="quick">/);
  });

  it("打開時就依目前的大小套用；拖曳中被卸載也會清掉拖曳的狀態（第二輪審查 3）", async () => {
    saveLayout({ ...loadLayout(), composer: 345 });
    const chat = fakeChat({ chat: 390, head: 68, list: 0, quick: 120, textarea: 345 });
    const mount = document.createElement("div");
    chat.insertBefore(mount, chat.querySelector(".chat-divider"));
    mount.getBoundingClientRect = () => ({ height: 0 }) as DOMRect;
    const r2 = createRoot(mount);
    await act(async () => r2.render(createElement(ComposerDivider)));
    expect(varOf(chat)).toBe("58px");
    const bar = mount.querySelector<HTMLElement>(".chat-divider")!;
    await act(async () => bar.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, clientY: 300, pointerId: 1, button: 0 })));
    expect(document.body.classList.contains("resizing-v")).toBe(true);
    await act(async () => r2.unmount());
    expect(document.body.classList.contains("resizing-v")).toBe(false);
  });

  it("對話框大小改變（視窗縮放）時重新限制，放大後恢復記住的高度（第二輪審查 3）", async () => {
    saveLayout({ ...loadLayout(), composer: 345 });
    // 假的 ResizeObserver：記下觀察的元素與 callback，測試裡手動觸發（jsdom 沒有）
    const observers: Array<{ cb: () => void; els: Element[] }> = [];
    class FakeRO {
      els: Element[] = [];
      constructor(cb: () => void) {
        observers.push({ cb, els: this.els });
      }
      observe(el: Element) {
        this.els.push(el);
      }
      disconnect() {}
    }
    vi.stubGlobal("ResizeObserver", FakeRO);
    try {
      const size = { chat: 690 };
      const chat = fakeChat({ chat: 690, head: 68, list: 0, quick: 120, textarea: 345 });
      chat.getBoundingClientRect = () => ({ height: size.chat }) as DOMRect;
      const mount = document.createElement("div");
      chat.insertBefore(mount, chat.querySelector(".chat-divider"));
      mount.getBoundingClientRect = () => ({ height: 0 }) as DOMRect;
      const r2 = createRoot(mount);
      await act(async () => r2.render(createElement(ComposerDivider)));
      expect(varOf(chat)).toBe("345px");
      expect(observers[0].els).toContain(chat);
      // 視窗縮小：對話框 390px → 390−212−120＝58
      size.chat = 390;
      observers[0].cb();
      expect(varOf(chat)).toBe("58px");
      // 放大回來：恢復記住的 345（記住的值沒有被改掉）
      size.chat = 690;
      observers[0].cb();
      expect(varOf(chat)).toBe("345px");
      expect(loadLayout().composer).toBe(345);
      await act(async () => r2.unmount());
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("只有實際改了高度才記住（第三輪審查 3）：小視窗裡原地按一下、拖到限制後沒變，都保留原本的值", async () => {
    saveLayout({ ...loadLayout(), composer: 345 });
    // 小視窗：顯示的是限制過的 58px（輸入框量到的高度也是 58）
    const chat = fakeChat({ chat: 390, head: 68, list: 0, quick: 120, textarea: 58 });
    const mount = document.createElement("div");
    chat.insertBefore(mount, chat.querySelector(".chat-divider"));
    mount.getBoundingClientRect = () => ({ height: 0 }) as DOMRect;
    const r2 = createRoot(mount);
    await act(async () => r2.render(createElement(ComposerDivider)));
    expect(varOf(chat)).toBe("58px");
    const bar = mount.querySelector<HTMLElement>(".chat-divider")!;
    const drag = async (from: number, to: number) => {
      await act(async () => bar.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, clientY: from, pointerId: 1, button: 0 })));
      if (to !== from) await act(async () => bar.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientY: to, pointerId: 1 })));
      await act(async () => bar.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, clientY: to, pointerId: 1 })));
    };
    // 原地按一下：不存
    await drag(300, 300);
    expect(loadLayout().composer).toBe(345);
    // 往上拖，但已經是上限（58）：高度沒變，不存
    await drag(300, 100);
    expect(loadLayout().composer).toBe(345);
    // 往下拖到 50：高度真的變了，存成新的偏好
    await drag(300, 308);
    expect(loadLayout().composer).toBe(50);
    await act(async () => r2.unmount());
  });

  it("從沒調整過高度：小視窗裡原地按一下（或手抖 1px）不會存下限制過的高度；真的拖了才存（第四輪審查 3）", async () => {
    saveLayout({});
    // 預設兩行約 65px，小視窗可拖曳的上限是 58px
    const chat = fakeChat({ chat: 390, head: 68, list: 0, quick: 120, textarea: 65 });
    const mount = document.createElement("div");
    chat.insertBefore(mount, chat.querySelector(".chat-divider"));
    mount.getBoundingClientRect = () => ({ height: 0 }) as DOMRect;
    const r2 = createRoot(mount);
    await act(async () => r2.render(createElement(ComposerDivider)));
    expect(varOf(chat)).toBe("");
    const bar = mount.querySelector<HTMLElement>(".chat-divider")!;
    const drag = async (from: number, to: number) => {
      await act(async () => bar.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, clientY: from, pointerId: 1, button: 0 })));
      await act(async () => bar.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientY: to, pointerId: 1 })));
      await act(async () => bar.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, clientY: to, pointerId: 1 })));
    };
    await drag(300, 300);
    expect(loadLayout().composer).toBeUndefined();
    expect(varOf(chat)).toBe("");
    await drag(300, 301);
    expect(loadLayout().composer).toBeUndefined();
    expect(varOf(chat)).toBe("");
    // 往下拖 15px：50px，真的改了畫面上的高度，存起來
    await drag(300, 315);
    expect(loadLayout().composer).toBe(50);
    await act(async () => r2.unmount());
  });

  it("左右分界線拖曳中被卸載，也會清掉 body 的 resizing", async () => {
    await act(async () => root!.render(createElement(PaneDivider, { which: "side" })));
    const bar = document.querySelector<HTMLElement>(".pane-divider")!;
    await act(async () => bar.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, clientX: 200, pointerId: 1, button: 0 })));
    expect(document.body.classList.contains("resizing")).toBe(true);
    await act(async () => root!.unmount());
    root = null;
    expect(document.body.classList.contains("resizing")).toBe(false);
  });

  it("📎 的說明提到影片（MP4、WebM、M4V，500 MB 以內）", () => {
    expect(src("src/app/ChatPanel.tsx")).toContain("附上圖片、文件（PDF、Word、Excel、txt、md）或影片（MP4、WebM、M4V，500 MB 以內）");
  });
});

describe("每輪步驟上限", () => {
  it("3～50，超出範圍的調回範圍內；壞掉的值用預設", () => {
    expect(MAX_STEPS_RANGE).toEqual({ min: 3, max: 50 });
    const s = (n: unknown) => maxSteps({ ...DEFAULT_SETTINGS, maxSteps: n as number });
    expect(s(50)).toBe(50);
    expect(s(80)).toBe(50);
    expect(s(1)).toBe(3);
    expect(s("abc")).toBe(DEFAULT_SETTINGS.maxSteps);
    expect(src("src/app/SessionView.tsx")).toContain("maxSteps: maxSteps(conn.settings),");
  });
});

describe("圖案視窗的輔助方格", () => {
  it("關／疏／中／密：間距 80／40／20（畫布寬 860），用百分比跟著畫布縮放", () => {
    expect(GRID_STEP).toEqual({ sparse: 80, medium: 40, dense: 20 });
    expect(gridBackgroundSize("off")).toBeNull();
    expect(gridBackgroundSize("medium")).toBe(`${(40 / 860) * 100}% ${(40 / 560) * 100}%`);
  });

  it("記在這台裝置；不認得的值當作關", () => {
    expect(loadGridMode()).toBe("off");
    localStorage.setItem("wb.figureGrid.v1", "dense");
    expect(loadGridMode()).toBe("dense");
    localStorage.setItem("wb.figureGrid.v1", "huge");
    expect(loadGridMode()).toBe("off");
  });

  it("只在編輯畫面上：放在下層畫布（圖形）與上層畫布之間、不接收滑鼠；匯出只用下層畫布", () => {
    const fe = src("src/figure/FigureEditor.tsx");
    expect(fe).toContain("canvas.wrapperEl.insertBefore(gridEl, canvas.upperCanvasEl);");
    const r = rule(css, ".fe-grid");
    expect(r).toContain("pointer-events: none;");
    expect(r).toContain("display: none;");
  });
});
