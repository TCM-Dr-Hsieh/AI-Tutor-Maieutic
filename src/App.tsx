/**
 * 版面：左 = 各種選單（題目與刷題紀錄、匯入、版本歷史、匯出、設定）；中 = 題目卡 + 筆記白板；右 = AI 對話。
 * 窄螢幕（直放的平板、手機）時，左右兩欄改成抽屜。
 *
 * 每一題可以有多個「刷題紀錄」（session），各自有白板、圖檔、版本歷史與 AI 對話。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Sidebar from "./components/Sidebar";
import ChatPanel from "./components/ChatPanel";
import ProblemCard from "./components/ProblemCard";
import Whiteboard from "./components/Whiteboard";
import HistoryDialog from "./components/HistoryDialog";
import SettingsDialog from "./components/SettingsDialog";
import ImportDialog from "./components/ImportDialog";
import ConsentDialog from "./components/ConsentDialog";
import type { BoardController, BoardChange } from "./editor/board";
import { blameStats, formatTimelineForAI, type Checkpoint, type LineBlame } from "./lib/history";
import { assetToDataUrl, deleteImportedProblem, findAsset, imagePaths, loadExampleProblems, loadImportedProblems, type Problem } from "./lib/problems";
import { effectiveApiKey, hasAiConsent, loadDevKey, loadSettings, readStoredSettings, sameSettings, saveSettings, SETTINGS_KEY, type Settings } from "./lib/settings";
import {
  addSession,
  appendChatInStorage,
  contentSignature,
  copyName,
  deleteProblemData,
  deleteWorkspace,
  downloadBlob,
  exportWorkspaceZip,
  loadSessionIndex,
  loadWorkspace,
  removeSessionFrom,
  renameSessionIn,
  safeFileName,
  saveWorkspace,
  uid,
  updateSessionIndex,
  ProblemDeletedError,
  type AgentTraceItem,
  type ChatMessage,
  type SessionIndex,
  type Workspace,
} from "./lib/workspace";
import { runAgentTurn, type HistoryTurn } from "./agent/loop";
import { chatCompletion, ensureActive, generateImage, LlmError, type LlmConfig } from "./agent/openrouter";
import type { AgentMode, WhiteboardHost } from "./agent/tools";
import { compressImage, svgToPngDataUrl } from "./figure/browser";
import { stripFigureMeta } from "./figure/svgFile";
import type { FigureAi } from "./figure/FigureEditor";

const LAST_PROBLEM_KEY = "wb.lastProblem";

/** 這一題被刪除後，下次開啟就不要再回到它 */
function forgetLastProblem(pid: string) {
  try {
    if (localStorage.getItem(LAST_PROBLEM_KEY) === pid) localStorage.removeItem(LAST_PROBLEM_KEY);
  } catch {
    /* ignore */
  }
}

/**
 * 一次「打開某一刷」的儲存狀態。每次從資料庫讀進來都是新的一份：
 * 排隊中、屬於上一次打開的儲存用的是上一次的版本號，不會借用這次剛讀到的版本號，把別的分頁存的新版蓋掉。
 */
interface Visit {
  /** 這次打開時讀到、之後這裡存下的版本號 */
  rev: number;
  /** 最後存下（或讀到）的內容指紋：內容沒變就不存，避免推進版本號讓別的分頁誤判衝突 */
  sig: string;
  /** 發生衝突或已被刪除：停止儲存，避免覆蓋別的分頁的內容 */
  blocked: boolean;
  /** 已經離開這次打開（之後才發現存不回去時，自動另存或留給玩家下載） */
  left: boolean;
}

/** 存不回這台裝置的內容（整題已在別的分頁被刪除、或自動另存也失敗）：留在畫面上讓玩家下載 */
interface LostDraft {
  key: string;
  label: string;
  reason: string;
  ws: Workspace;
}

class SessionChangedError extends Error {
  constructor() {
    super("刷題紀錄已經切換，AI 停止修改白板");
    this.name = "SessionChangedError";
  }
}

export default function App() {
  const [settings, setSettings] = useState<Settings>(() => loadSettings());
  const [problems, setProblems] = useState<Problem[]>(() => loadExampleProblems());
  const [importedLoaded, setImportedLoaded] = useState(false);
  const [problemId, setProblemId] = useState<string | null>(null);
  /** 目前這一題的刷題紀錄索引 */
  const [sessionIndex, setSessionIndex] = useState<(SessionIndex & { problemId: string }) | null>(null);
  /** 目前打開的刷題紀錄 */
  const [current, setCurrent] = useState<{ problemId: string; sessionId: string } | null>(null);
  const [ws, setWs] = useState<Workspace | null>(null);
  const [checkpoints, setCheckpoints] = useState<Checkpoint[]>([]);
  const [blame, setBlame] = useState<LineBlame[]>([]);
  const [busy, setBusy] = useState(false);
  const [liveTrace, setLiveTrace] = useState<AgentTraceItem[]>([]);
  const [dialog, setDialog] = useState<null | "history" | "settings" | "import">(null);
  const [drawer, setDrawer] = useState<null | "menu" | "chat">(null);
  /**
   * 儲存問題：conflict = 別的分頁改過這一刷；deleted = 別的分頁刪了這一刷（這兩種都停止儲存）；
   * notice = 一般提示；error = 瀏覽器儲存空間出錯
   */
  const [storageIssue, setStorageIssue] = useState<null | { kind: "conflict" | "deleted" | "notice" | "error"; message: string }>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  /** 等待玩家回覆的「使用 AI 前同意」視窗 */
  const [consentAsk, setConsentAsk] = useState<null | ((ok: boolean) => void)>(null);
  /** 開發模式的金鑰（只在記憶體；只用在預設的 OpenRouter 網址） */
  const [devKey, setDevKey] = useState("");
  const [lostDrafts, setLostDrafts] = useState<LostDraft[]>([]);

  const boardRef = useRef<BoardController | null>(null);
  const figuresRef = useRef<Record<string, string>>({});
  const figureUrls = useRef<Record<string, string>>({});
  const abortRef = useRef<AbortController | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wsRef = useRef<Workspace | null>(null);
  wsRef.current = ws;
  /** 每一刷目前這一次打開的儲存狀態（key = 題目::刷題紀錄）；每次讀進來換一份新的 */
  const visits = useRef(new Map<string, Visit>());
  /** 儲存排隊（一次只存一個，避免自己跟自己衝突） */
  const saveChain = useRef<Promise<unknown>>(Promise.resolve());
  /** 切換刷題紀錄的過程中，忽略舊白板卸載時送出的變更 */
  const switchingRef = useRef(false);
  const currentKeyRef = useRef<string | null>(null);
  /** 已知在別的分頁被整題刪除的題目：不再替它寫入，離開時沒存下的內容留給玩家下載 */
  const deletedProblems = useRef(new Set<string>());
  /** 自動另存過的刷題紀錄 → 另存出來的那一刷與它的版本號：同一份草稿後來的版本存進同一份，不會另存出好幾份同名紀錄 */
  const rescued = useRef(new Map<string, { id: string; rev: number }>());
  /** AI 家教這一輪已經開始（包括還在等玩家同意）：同一時間只能有一輪 */
  const turnActive = useRef(false);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const devKeyRef = useRef(devKey);
  devKeyRef.current = devKey;
  const consentPending = useRef<Promise<boolean> | null>(null);
  const apiKey = effectiveApiKey(settings, devKey);

  const problem = useMemo(() => problems.find((p) => p.id === problemId) ?? null, [problems, problemId]);
  const problemIdRef = useRef(problemId);
  problemIdRef.current = problemId;
  /** 每一題的標題：題目被刪除、從清單消失後，下載留下的內容時仍用得到 */
  const problemTitles = useRef(new Map<string, string>());
  for (const p of problems) problemTitles.current.set(p.id, p.title);
  const currentKey = current ? `${current.problemId}::${current.sessionId}` : null;
  currentKeyRef.current = currentKey;
  const currentSession = sessionIndex?.sessions.find((s) => s.id === current?.sessionId) ?? null;
  /** 每一刷的名稱（key = 題目::刷題紀錄）：這一刷在別的分頁被刪除、從清單消失後，另存時仍用得到 */
  const sessionNames = useRef(new Map<string, string>());
  if (sessionIndex) for (const s of sessionIndex.sessions) sessionNames.current.set(`${sessionIndex.problemId}::${s.id}`, s.name);
  /**
   * 「另存成新的一刷」、刪除一刷寫入中：暫停切換題目與刷題紀錄。
   * 畫面用 state（按鈕變灰），判斷用 ref（同一瞬間的第二次點擊也擋得住）
   */
  const [navLocked, setNavLocked] = useState(false);
  const navLockRef = useRef(false);
  const lockNav = (on: boolean) => {
    navLockRef.current = on;
    setNavLocked(on);
  };
  const navBusy = busy || navLocked;
  const navBlocked = () => navBusy || navLockRef.current || turnActive.current;

  // ---- 開發模式：向本機開發伺服器拿 .env.local 的金鑰（只有 localhost 拿得到；不寫進設定） ----
  useEffect(() => {
    void loadDevKey().then(setDevKey);
  }, []);

  // ---- 題目載入：等匯入的題目也讀完，才決定要打開哪一題（才能回到上次的匯入題目） ----
  useEffect(() => {
    void loadImportedProblems()
      .then((imported) => setProblems((cur) => [...cur.filter((p) => p.origin === "example"), ...imported]))
      .catch((e) => setLoadError(`讀取匯入的題目失敗：${(e as Error).message}`))
      .finally(() => setImportedLoaded(true));
  }, []);
  useEffect(() => {
    if (!importedLoaded || problems.length === 0) return;
    if (problemId && problems.some((p) => p.id === problemId)) return;
    // 還沒選題，或目前的題目已經不在清單上（例如剛被刪除）：回到上次的題目，沒有就選第一題
    let last: string | null = null;
    try {
      last = localStorage.getItem(LAST_PROBLEM_KEY);
    } catch {
      last = null;
    }
    const next = problems.find((p) => p.id === last)?.id ?? problems[0].id;
    if (problemId) {
      setCurrent(null);
      setSessionIndex(null);
    }
    setProblemId(next);
  }, [problems, problemId, importedLoaded]);

  // ---- 選了題目 → 讀刷題紀錄索引 → 打開上次的那一刷 ----
  useEffect(() => {
    if (!problemId) return;
    let alive = true;
    try {
      localStorage.setItem(LAST_PROBLEM_KEY, problemId);
    } catch {
      /* ignore */
    }
    setLoadError(null);
    const pid = problemId;
    loadSessionIndex(pid)
      .then((idx) => {
        if (!alive) return;
        setSessionIndex({ ...idx, problemId: pid });
        setCurrent({ problemId: pid, sessionId: idx.activeId });
      })
      .catch((e) => {
        if (!alive) return;
        if (e instanceof ProblemDeletedError) {
          // 這一題已在別的分頁刪除：從清單拿掉，選題的 effect 會改開別題
          deletedProblems.current.add(pid);
          forgetLastProblem(pid);
          setProblems((cur) => cur.filter((p) => p.id !== pid));
          setStorageIssue({ kind: "notice", message: "這一題已經在另一個分頁或視窗被刪除，已改開其他題目。" });
          return;
        }
        setLoadError(`讀取刷題紀錄失敗：${(e as Error).message}`);
      });
    return () => {
      alive = false;
    };
  }, [problemId]);

  // ---- 打開某一刷的工作區 ----
  useEffect(() => {
    if (!current) return;
    let alive = true;
    const target = current;
    // 先等排隊中的儲存寫完再讀：讀到的一定包括這個分頁剛才（離開前）存下的內容
    saveChain.current
      .then(() => loadWorkspace(target.problemId, target.sessionId))
      .then(async (w) => {
        if (!alive) return;
        if (!w) {
          // 這一刷已經在別的分頁被刪除：重新整理清單，改開別的紀錄
          const idx = await loadSessionIndex(target.problemId);
          if (!alive) return;
          setSessionIndex({ ...idx, problemId: target.problemId });
          setStorageIssue({ kind: "notice", message: "你選的刷題紀錄已經在另一個分頁或視窗被刪除，已改開其他紀錄。" });
          setCurrent({ problemId: target.problemId, sessionId: idx.activeId === target.sessionId ? idx.sessions[0].id : idx.activeId });
          return;
        }
        for (const url of Object.values(figureUrls.current)) URL.revokeObjectURL(url);
        figureUrls.current = {};
        figuresRef.current = { ...w.figures };
        for (const [path, svg] of Object.entries(w.figures)) figureUrls.current[path] = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
        switchingRef.current = false;
        const key = `${w.problemId}::${w.sessionId}`;
        rescued.current.delete(key);
        visits.current.set(key, { rev: w.rev ?? 0, sig: contentSignature(w), blocked: false, left: false });
        wsRef.current = w;
        // 衝突／已刪除的提示屬於上一刷，換刷時拿掉；一般提示與錯誤（例如自動另存的結果）留著讓玩家看到
        setStorageIssue((cur) => (cur?.kind === "conflict" || cur?.kind === "deleted" ? null : cur));
        setCheckpoints(w.checkpoints);
        setBlame([]);
        setWs(w);
      })
      .catch((e) => alive && setLoadError(`讀取白板失敗：${(e as Error).message}`));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentKey]);

  // ---- 儲存 ----
  /** 存不回這台裝置的內容：留在畫面上讓玩家下載（同一刷只留最新的一份） */
  const keepLostDraft = useCallback((w: Workspace, reason: string) => {
    const key = `${w.problemId}::${w.sessionId}`;
    const name = sessionNames.current.get(key) ?? "刷題紀錄";
    const label = `${problemTitles.current.get(w.problemId) ?? "筆記"}・${name}`;
    setLostDrafts((cur) => [...cur.filter((d) => d.key !== key), { key, label, reason, ws: w }]);
  }, []);

  /** 已經換到別題之後，才發現上一題在別的分頁被整題刪除：從題目清單拿掉（不影響現在開著的題目） */
  const dropDeletedProblem = useCallback((pid: string) => {
    deletedProblems.current.add(pid);
    if (problemIdRef.current === pid) return;
    forgetLastProblem(pid);
    setProblems((cur) => cur.filter((p) => p.id !== pid));
  }, []);

  /**
   * 自動另存：離開一刷之後才發現它在別的分頁被改過或刪掉時，畫面上已經沒有那一刷可以手動另存，
   * 所以自動把這裡的內容存成新的一刷「原名稱（另存）」（已有同名時編號，不覆蓋別的分頁的內容），並提示玩家。
   * 同一份草稿已經另存過（例如等待中的自動儲存先發現衝突），就更新那一份，不再多存一份。
   * 整題已被刪除、或另存失敗時，內容留在畫面上讓玩家下載。
   */
  const rescueDraft = useCallback(
    async (w: Workspace) => {
      const pid = w.problemId;
      const key = `${pid}::${w.sessionId}`;
      const oldName = sessionNames.current.get(key) ?? "刷題紀錄";
      const notice = (name: string) =>
        setStorageIssue({ kind: "notice", message: `「${oldName}」在另一個分頁或視窗被修改或刪除過。你剛才在這裡的內容沒有蓋過去，已另存成「${name}」。` });
      if (deletedProblems.current.has(pid)) {
        keepLostDraft(w, "這一題已經在另一個分頁或視窗被刪除");
        return;
      }
      try {
        const prev = rescued.current.get(key);
        const prevKey = prev ? `${pid}::${prev.id}` : null;
        if (prev && prevKey && prevKey !== currentKeyRef.current) {
          const r = await saveWorkspace({ ...w, sessionId: prev.id }, prev.rev);
          if (r.ok) {
            prev.rev = r.rev;
            notice(sessionNames.current.get(prevKey) ?? `${oldName}（另存）`);
            return;
          }
          if (r.reason === "problemDeleted") throw new ProblemDeletedError();
          // 另存出來的那一份也在別的分頁被改過或刪掉：再另存一份新的
        }
        const id = uid();
        const copy: Workspace = { ...w, sessionId: id, rev: 0 };
        const r = await saveWorkspace(copy, 0);
        if (!r.ok) throw r.reason === "problemDeleted" ? new ProblemDeletedError() : new Error("資料庫拒絕寫入");
        const newKey = `${pid}::${id}`;
        rescued.current.set(key, { id, rev: r.rev });
        let name = `${oldName}（另存）`;
        const idx = await updateSessionIndex(pid, { activeId: id, sessions: [] }, (i) => {
          name = copyName(i.sessions, oldName);
          return { ...addSession(i, name, id), activeId: i.activeId || id };
        });
        sessionNames.current.set(newKey, name);
        setSessionIndex((cur) => (cur?.problemId === pid ? { ...idx, problemId: pid } : cur));
        notice(name);
      } catch (e) {
        if (e instanceof ProblemDeletedError) {
          dropDeletedProblem(pid);
          keepLostDraft(w, "這一題已經在另一個分頁或視窗被刪除");
        } else {
          keepLostDraft(w, `「${oldName}」在另一個分頁或視窗被修改或刪除過，自動另存也失敗了（${(e as Error).message}）`);
        }
      }
    },
    [keepLostDraft, dropDeletedProblem],
  );

  /**
   * 依序儲存（帶版本號檢查）。snapshot 不給的話存目前的工作區。
   * leaving = 正要離開這一刷：這時若發現衝突或已刪除，自動另存，不讓剛才的內容消失。
   */
  const saveNow = useCallback(
    (snapshot?: Workspace, opts: { leaving?: boolean } = {}) => {
      const w = snapshot ?? wsRef.current;
      if (!w) return saveChain.current;
      const toSave: Workspace = snapshot ?? { ...w, figures: figuresRef.current };
      const key = `${toSave.problemId}::${toSave.sessionId}`;
      // 這份內容屬於「這一次打開」：排隊等待期間就算又重新打開同一刷，也用這一次的版本號檢查
      const visit = visits.current.get(key);
      if (!visit) return saveChain.current;
      saveChain.current = saveChain.current
        .then(async () => {
          const sig = contentSignature(toSave);
          if (visit.sig === sig) return; // 內容沒變：不存，也不推進版本號
          // 正要離開、或已經離開這一刷：畫面上沒有「另存」按鈕可按，存不回去時要自動另存。
          // 每次用都重新判斷：等待寫入的期間，玩家可能已經換到別的刷題紀錄
          const away = () => !!opts.leaving || visit.left || key !== currentKeyRef.current;
          if (visit.blocked || deletedProblems.current.has(toSave.problemId)) {
            // 這一刷已停止儲存（衝突、已刪除、整題已刪除）。離開時還有沒存下的內容，就自動另存或留著讓玩家下載
            if (away()) {
              visit.sig = sig;
              await rescueDraft(toSave);
            }
            return;
          }
          let r: Awaited<ReturnType<typeof saveWorkspace>>;
          try {
            r = await saveWorkspace(toSave, visit.rev);
          } catch (e) {
            // 寫不進這台裝置（例如儲存空間不足）
            const detail = (e as Error).message;
            if (away()) {
              // 白板已經關了：留著讓玩家下載，不然這份內容就消失了
              visit.sig = sig;
              keepLostDraft(toSave, `儲存失敗（${detail}，例如儲存空間不足）`);
            } else {
              setStorageIssue({ kind: "error", message: `無法儲存到這台裝置（${detail}）。最近的修改可能沒有存下來，需要的話請用「匯出」保存內容。` });
            }
            return;
          }
          if (r.ok) {
            visit.rev = r.rev;
            visit.sig = sig;
            return;
          }
          visit.blocked = true;
          const left = away();
          if (r.reason === "problemDeleted") {
            if (left) dropDeletedProblem(toSave.problemId);
            else deletedProblems.current.add(toSave.problemId);
          }
          if (left) {
            visit.sig = sig;
            await rescueDraft(toSave);
            return;
          }
          if (r.reason === "problemDeleted") {
            setStorageIssue({ kind: "error", message: "這一題已經在另一個分頁或視窗被刪除，這裡的修改無法再儲存。需要的話請用「匯出」保存內容。" });
            return;
          }
          setStorageIssue(
            r.reason === "deleted"
              ? {
                  kind: "deleted",
                  message: "這一刷已經在另一個分頁或視窗被刪除，這裡的修改不會再存回去。要保留這裡的內容，請另存成新的一刷。",
                }
              : {
                  kind: "conflict",
                  message:
                    "這一刷在另一個分頁或視窗被修改過。為了不覆蓋那邊的內容，這裡已停止儲存。你可以把這裡的內容另存成新的一刷，或重新載入改用那邊的版本（這裡還沒存下的修改會消失）。",
                },
          );
        })
        .catch((e) => setStorageIssue({ kind: "error", message: `無法儲存到這台裝置（${(e as Error).message}）。最近的修改可能沒有存下來。` }));
      return saveChain.current;
    },
    [rescueDraft, dropDeletedProblem, keepLostDraft],
  );

  const scheduleSave = useCallback(() => {
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      if (!switchingRef.current) void saveNow();
    }, 500);
  }, [saveNow]);

  const updateWs = useCallback(
    (fn: (w: Workspace) => Workspace) => {
      const cur = wsRef.current;
      if (!cur) return;
      const next = fn(cur);
      wsRef.current = next;
      setWs(next);
      scheduleSave();
    },
    [scheduleSave],
  );

  /**
   * 立刻存下目前內容（含還沒存成 diff 點的手打內容），直接從白板拿最新文字，不等 React 更新。
   * 載入後完全沒改過白板時，不補 diff 點、只存畫面上已有的變化（例如 AI 對話）：只看不改不會推進版本號。
   */
  const flushNow = useCallback(
    (opts: { leaving?: boolean } = {}) => {
      const board = boardRef.current;
      const w = wsRef.current;
      if (!w || switchingRef.current) return saveChain.current;
      if (saveTimer.current) clearTimeout(saveTimer.current);
      const edited = !!board?.editedSinceLoad;
      if (edited) board!.flushTyping();
      const cur = wsRef.current ?? w;
      const latest: Workspace = {
        ...cur,
        markdown: board && edited ? board.getText() : cur.markdown,
        checkpoints: board && edited ? [...board.checkpoints] : cur.checkpoints,
        figures: figuresRef.current,
      };
      return saveNow(latest, opts);
    },
    [saveNow],
  );

  // 關頁、重新整理、切到背景時立刻存（不等 500 毫秒）
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === "hidden") void flushNow();
    };
    const onPageHide = () => void flushNow();
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", onPageHide);
    };
  }, [flushNow]);

  const onBoardChange = useCallback(
    (c: BoardChange) => {
      if (switchingRef.current) return;
      setCheckpoints([...c.checkpoints]);
      setBlame(c.blame);
      updateWs((w) => ({ ...w, markdown: c.markdown, checkpoints: [...c.checkpoints] }));
    },
    [updateWs],
  );

  const onBoardReady = useCallback((b: BoardController | null) => {
    boardRef.current = b;
    if (b) setBlame(b.currentBlame());
  }, []);

  /** 離開目前的刷題紀錄。save = false 用在「刪除目前這一刷」與「另存成新的一刷」。 */
  const leaveCurrent = (save = true) => {
    if (save) void flushNow({ leaving: true });
    else if (saveTimer.current) clearTimeout(saveTimer.current);
    const key = currentKeyRef.current;
    const visit = key ? visits.current.get(key) : undefined;
    if (visit) visit.left = true;
    switchingRef.current = true;
    wsRef.current = null;
    setWs(null);
  };

  // ---- 圖檔 ----
  const addFigure = useCallback(
    (path: string, svg: string) => {
      figuresRef.current = { ...figuresRef.current, [path]: svg };
      figureUrls.current[path] = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
      updateWs((w) => ({ ...w, figures: figuresRef.current }));
    },
    [updateWs],
  );
  const resolveAsset = useCallback((path: string) => figureUrls.current[path] ?? (problem ? findAsset(problem.assets, path) : undefined), [problem]);
  const getFigure = useCallback((path: string) => figuresRef.current[path], []);

  // ---- 設定：別的分頁改了（撤回同意、換了網址或金鑰）時跟著更新 ----
  /**
   * 以這台裝置上存著的設定為準（別的分頁可能改過）。有變化就更新畫面；
   * 撤回同意、換了網址或金鑰時，正在進行的這一輪立刻停止。cleared = 別的分頁清掉了設定，視同撤回同意。
   */
  const syncSettings = useCallback((cleared = false): Settings => {
    const prev = settingsRef.current;
    const next = cleared ? { ...prev, aiConsent: false } : readStoredSettings();
    if (!next || sameSettings(next, prev)) return prev;
    if (next.baseUrl !== prev.baseUrl || next.apiKey !== prev.apiKey || !hasAiConsent(next)) abortRef.current?.abort();
    settingsRef.current = next;
    setSettings(next);
    return next;
  }, []);
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === SETTINGS_KEY) syncSettings(e.newValue === null);
      else if (e.key === null) syncSettings(true); // 別的分頁清除了網站資料
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [syncSettings]);

  // ---- 使用 AI 前的同意（第一次使用、或換了 API 網址時） ----
  const ensureConsent = useCallback((): Promise<boolean> => {
    if (hasAiConsent(syncSettings())) return Promise.resolve(true);
    // 同時有兩個地方要問（例如對話和產圖）時共用同一個視窗
    consentPending.current ??= new Promise<boolean>((resolve) => setConsentAsk(() => resolve));
    return consentPending.current;
  }, [syncSettings]);

  const answerConsent = (ok: boolean) => {
    const resolve = consentAsk;
    setConsentAsk(null);
    consentPending.current = null;
    if (ok) {
      const base = syncSettings();
      const s = { ...base, aiConsent: true, consentBaseUrl: base.baseUrl };
      settingsRef.current = s;
      setSettings(s);
      saveSettings(s);
    }
    resolve?.(ok);
  };

  // ---- AI ----
  /**
   * 取得這一次請求要用的連線設定：先確認玩家同意，再「當下」讀取設定。
   * 送出的網址與金鑰一定是玩家同意過的那一組（不會沿用舊畫面記住的設定）。
   */
  const consentedSettings = useCallback(
    async (signal?: AbortSignal, purpose = "使用 AI"): Promise<{ settings: Settings; llm: LlmConfig }> => {
      if (!(await ensureConsent())) throw new Error(`需要先同意把內容送給 AI 服務，才能${purpose}。`);
      if (signal?.aborted) throw new DOMException("已取消", "AbortError");
      const s = syncSettings();
      const key = effectiveApiKey(s, devKeyRef.current);
      if (!hasAiConsent(s)) throw new Error(`需要先同意把內容送給 AI 服務，才能${purpose}。`);
      if (!key) throw new Error("尚未設定 API 金鑰：請到「設定」輸入。");
      // 每一個請求送出前再檢查一次：撤回同意、換了網址或金鑰後，這一輪不會再送出下一個請求
      const guard = () => {
        const now = syncSettings(); // 別的分頁剛撤回同意也算
        if (!hasAiConsent(now) || now.baseUrl !== s.baseUrl || effectiveApiKey(now, devKeyRef.current) !== key) {
          throw new LlmError("AI 設定已變更或已撤回同意，已停止送出。");
        }
      };
      return { settings: s, llm: { apiKey: key, baseUrl: s.baseUrl, signal, guard } };
    },
    [ensureConsent, syncSettings],
  );

  const figureAi: FigureAi | null = useMemo(() => {
    if (!apiKey) return null;
    return {
      async expandPrompt(description, subjectHint, signal) {
        const { settings: s, llm } = await consentedSettings(signal, "使用 AI 產圖");
        const res = await chatCompletion(llm, {
          model: s.agentModel,
          temperature: 0.6,
          max_tokens: 800,
          messages: [
            {
              role: "system",
              content:
                "You write prompts for an image-generation model used in a Taiwanese junior-high-school study app. Turn the student's short request (usually Chinese) into ONE complete English prompt: subject, key structures that must be visible, viewpoint, composition, style (clean educational textbook illustration, accurate, soft colors, white background). Always end with: no text, no letters, no numbers, no labels, no watermark. Output only the prompt.",
            },
            { role: "user", content: `科目：${subjectHint}\n需求：${description}` },
          ],
        });
        ensureActive(llm);
        const text = (res.message.content ?? "").trim();
        return text || `${description}. Clean educational textbook illustration, white background, no text, no labels.`;
      },
      async generate(prompt, referencePng, signal) {
        const { settings: s, llm } = await consentedSettings(signal, "使用 AI 產圖");
        const url = await generateImage(llm, s.imageModel, prompt, referencePng ? [referencePng] : []);
        const png = await compressImage(url);
        ensureActive(llm); // 壓縮期間撤回同意或取消：不交給圖案視窗
        return png;
      },
    };
  }, [apiKey, consentedSettings]);

  /**
   * 這一輪 AI 專用的白板介面：只能改「開始這一輪時」的那一刷，切換後一律拒絕；
   * 這一輪被停止（按停止、撤回同意、換了設定）之後也一律拒絕，已經收到的結果不會再寫進白板。
   */
  const makeHost = (turnKey: string, llm: LlmConfig, imageModel: string): WhiteboardHost => {
    const guard = () => {
      ensureActive(llm);
      if (currentKeyRef.current !== turnKey || !boardRef.current) {
        abortRef.current?.abort();
        throw new SessionChangedError();
      }
      return boardRef.current;
    };
    return {
      getMarkdown: () => guard().getText(),
      applyAgentEdit: (md, note) => guard().replaceAll(md, "agent", note),
      saveFigure: (path, svg) => {
        guard();
        addFigure(path, svg);
      },
      getFigure: (path) => figuresRef.current[path],
      svgToPng: (svg) => svgToPngDataUrl(stripFigureMeta(svg)),
      generateImage: async (prompt, ref) => {
        const url = await generateImage(llm, imageModel, prompt, ref ? [ref] : []);
        const png = await compressImage(url);
        ensureActive(llm); // 壓縮期間被停止：不交給工具插入白板
        return png;
      },
      getLineSources: () => guard().currentBlame().map((b) => b.source),
    };
  };

  const send = async (text: string, mode: AgentMode) => {
    // 同一時間只能有一輪：同意視窗還開著時再按一次家教按鈕，不會在按下「我同意」後同時開始兩輪
    if (!problem || !ws || !current || navBlocked()) return;
    if (!apiKey) {
      setDialog("settings");
      return;
    }
    turnActive.current = true;
    const turnKey = `${current.problemId}::${current.sessionId}`;
    const turnTarget = { ...current };
    const controller = new AbortController();
    let conn: { settings: Settings; llm: LlmConfig };
    try {
      conn = await consentedSettings(controller.signal, "使用 AI 家教");
    } catch {
      turnActive.current = false;
      return; // 玩家不同意
    }
    if (currentKeyRef.current !== turnKey) {
      turnActive.current = false;
      return;
    }
    const board = boardRef.current;
    board?.flushTyping();
    const userMsg: ChatMessage = { id: uid(), role: "user", text, mode, time: new Date().toISOString() };
    const history: HistoryTurn[] = [];
    const chat = wsRef.current?.chat ?? ws.chat;
    for (let i = 0; i < chat.length; i++) {
      const m = chat[i];
      const next = chat[i + 1];
      if (m.role === "user" && next?.role === "assistant" && !next.error) {
        history.push({ user: m.text, mode: (m.mode as AgentMode) ?? "chat", reply: next.text, actions: next.actions ?? [] });
        i++;
      }
    }
    updateWs((w) => ({ ...w, chat: [...w.chat, userMsg] }));
    setBusy(true);
    setLiveTrace([]);
    abortRef.current = controller;
    /** 回覆寫回「開始這一輪的那一刷」；若畫面已經換到別的刷題紀錄，直接寫進資料庫 */
    const deliver = (msg: ChatMessage) => {
      if (currentKeyRef.current === turnKey) updateWs((w) => ({ ...w, chat: [...w.chat, msg] }));
      else void appendChatInStorage(turnTarget.problemId, turnTarget.sessionId, msg);
    };
    try {
      const problemImages: Array<{ label: string; dataUrl: string }> = [];
      for (const path of imagePaths(problem.question)) {
        const url = findAsset(problem.assets, path); // 路徑寫成 %20 或空格都找得到
        if (url) problemImages.push({ label: `題目附圖（${path}）`, dataUrl: await assetToDataUrl(url) });
      }
      const res = await runAgentTurn({
        llm: conn.llm,
        model: conn.settings.agentModel,
        protocol: conn.settings.protocol,
        maxSteps: conn.settings.maxSteps,
        problem: { title: problem.title, question: problem.question, answer: problem.answer, meta: problem.meta },
        problemImages,
        history,
        mode,
        userText: text,
        timeline: formatTimelineForAI(board?.checkpoints ?? checkpoints),
        host: makeHost(turnKey, conn.llm, conn.settings.imageModel),
        onTrace: (t) => {
          if (currentKeyRef.current === turnKey) setLiveTrace((cur) => [...cur, t]);
        },
      });
      deliver({ id: uid(), role: "assistant", text: res.reply, time: new Date().toISOString(), trace: res.trace, actions: res.actions });
    } catch (e) {
      const err = e as Error;
      const stopped = err.name === "AbortError" || err instanceof SessionChangedError;
      deliver({
        id: uid(),
        role: "assistant",
        text: err instanceof SessionChangedError ? `（${err.message}）` : stopped ? "（已停止）" : `發生錯誤：${err.message}`,
        time: new Date().toISOString(),
        error: true,
      });
    } finally {
      turnActive.current = false;
      setBusy(false);
      setLiveTrace([]);
      abortRef.current = null;
    }
  };

  // ---- 題目與刷題紀錄 ----
  const selectProblem = (id: string) => {
    if (navBlocked() || id === problemId) {
      setDrawer(null);
      return;
    }
    leaveCurrent();
    setCurrent(null);
    setSessionIndex(null);
    setProblemId(id);
    setDrawer(null);
  };

  /**
   * 修改刷題紀錄清單：畫面先更新，再把同樣的修改套用到資料庫裡的最新清單
   * （不會用這個分頁的舊清單蓋掉別的分頁剛做的新增、改名、刪除）。
   */
  const commitIndex = (change: (idx: SessionIndex) => SessionIndex): SessionIndex | null => {
    if (!problemId || !sessionIndex) return null;
    const pid = problemId;
    const before: SessionIndex = { activeId: sessionIndex.activeId, sessions: sessionIndex.sessions };
    const local = change(before);
    setSessionIndex({ ...local, problemId: pid });
    updateSessionIndex(pid, before, change)
      .then((stored) => setSessionIndex((cur) => (cur?.problemId === pid ? { ...stored, problemId: pid } : cur)))
      .catch((e) => {
        if (e instanceof ProblemDeletedError) {
          // 只影響這一題（失敗時畫面可能已經換到別題，那一題照常儲存）
          if (problemIdRef.current !== pid) {
            dropDeletedProblem(pid);
            setStorageIssue({ kind: "notice", message: `「${problemTitles.current.get(pid) ?? "上一題"}」已經在另一個分頁或視窗被刪除，已從題目清單拿掉。` });
            return;
          }
          deletedProblems.current.add(pid);
          setStorageIssue({ kind: "error", message: "這一題已經在另一個分頁或視窗被刪除，這裡的修改無法再儲存。需要的話請用「匯出」保存內容。" });
          return;
        }
        setStorageIssue({ kind: "error", message: `無法儲存刷題紀錄清單（${(e as Error).message}）` });
      });
    return local;
  };

  const switchSession = (sessionId: string) => {
    if (navBlocked() || !problemId || !sessionIndex || sessionId === current?.sessionId) return;
    leaveCurrent();
    commitIndex((i) => ({ ...i, activeId: sessionId }));
    setCurrent({ problemId, sessionId });
    setDrawer(null);
  };

  const newSession = () => {
    if (navBlocked() || !problemId || !sessionIndex) return;
    leaveCurrent();
    const id = uid();
    commitIndex((i) => addSession(i, undefined, id));
    setCurrent({ problemId, sessionId: id });
    setDrawer(null);
  };

  const renameSession = (sessionId: string, name: string) => {
    commitIndex((i) => renameSessionIn(i, sessionId, name));
  };

  /**
   * 刪除一刷。寫入期間暫停切換題目與刷題紀錄：刪除完成後要打開同一題的另一刷，
   * 不能讓畫面已經換到別題、儲存目標卻被切回這一題。
   */
  const deleteSession = async (sessionId: string) => {
    if (navBlocked() || !problemId || !sessionIndex) return;
    const meta = sessionIndex.sessions.find((s) => s.id === sessionId);
    if (!meta) return;
    if (!confirm(`刪除刷題紀錄「${meta.name}」？\n\n這一刷的白板、圖檔、版本歷史和 AI 對話都會刪除，無法復原。`)) return;
    const pid = problemId;
    const isCurrent = sessionId === current?.sessionId;
    const kept = wsRef.current;
    lockNav(true);
    if (isCurrent) leaveCurrent(false);
    try {
      await saveChain.current.catch(() => undefined);
      await deleteWorkspace(pid, sessionId);
      const fallbackId = uid();
      const idx = commitIndex((i) => removeSessionFrom(i, sessionId) ?? addSession(null, undefined, fallbackId));
      if (isCurrent && idx && problemIdRef.current === pid) setCurrent({ problemId: pid, sessionId: idx.activeId });
    } catch (e) {
      // 刪除失敗：這一刷還在，放回白板
      if (isCurrent && kept && problemIdRef.current === pid) {
        const visit = visits.current.get(`${pid}::${sessionId}`);
        if (visit) visit.left = false;
        wsRef.current = kept;
        switchingRef.current = false;
        setWs(kept);
      }
      setStorageIssue({ kind: "error", message: `刪除失敗（${(e as Error).message}）` });
    } finally {
      lockNav(false);
    }
  };

  /**
   * 衝突或這一刷被刪除時：把這個分頁目前的內容另存成新的一刷（不覆蓋別的分頁的內容）。
   * 先取下內容並關閉白板，寫入期間不能再編輯、也不能切換題目或刷題紀錄，寫完才打開新的一刷。
   */
  const saveAsNewSession = async () => {
    const w = wsRef.current;
    const board = boardRef.current;
    if (!w || !problemId || !sessionIndex || navBlocked()) return;
    const pid = problemId;
    const original = w.sessionId;
    const before: SessionIndex = { activeId: sessionIndex.activeId, sessions: sessionIndex.sessions };
    board?.flushTyping();
    const cur = wsRef.current ?? w;
    const id = uid();
    const oldName = sessionNames.current.get(`${pid}::${original}`) ?? "刷題紀錄";
    const copy: Workspace = {
      ...cur,
      problemId: pid,
      sessionId: id,
      markdown: board?.getText() ?? cur.markdown,
      checkpoints: board ? [...board.checkpoints] : cur.checkpoints,
      figures: figuresRef.current,
      rev: 0,
    };
    leaveCurrent(false);
    lockNav(true);
    try {
      const r = await saveWorkspace(copy, 0);
      if (!r.ok) throw r.reason === "problemDeleted" ? new ProblemDeletedError() : new Error("資料庫拒絕寫入");
      const key = `${pid}::${id}`;
      let name = `${oldName}（另存）`;
      const idx = await updateSessionIndex(pid, before, (i) => {
        name = copyName(i.sessions, oldName);
        return addSession(i, name, id);
      });
      sessionNames.current.set(key, name);
      setSessionIndex({ ...idx, problemId: pid });
      setCurrent({ problemId: pid, sessionId: id });
      setStorageIssue({ kind: "notice", message: `已另存成「${name}」，之後的修改會存在這一刷。` });
    } catch (e) {
      if (e instanceof ProblemDeletedError) deletedProblems.current.add(pid);
      // 另存失敗：把剛才的內容放回白板（原本那一刷仍停止儲存），玩家還可以匯出
      const back: Workspace = { ...copy, sessionId: original, rev: w.rev };
      const visit = visits.current.get(`${pid}::${original}`);
      if (visit) visit.left = false;
      wsRef.current = back;
      switchingRef.current = false;
      setWs(back);
      setStorageIssue({ kind: "error", message: `另存失敗（${(e as Error).message}）。可以先用「匯出」保存內容。` });
    } finally {
      lockNav(false);
    }
  };

  // ---- 其他選單動作 ----
  const exportBaseName = () => safeFileName(`${problem?.title ?? "note"}-${currentSession?.name ?? ""}`);
  const exportMd = () => {
    if (!ws || !problem) return;
    downloadBlob(new Blob([boardRef.current?.getText() ?? ws.markdown], { type: "text/markdown" }), `${exportBaseName()}.md`);
  };
  const exportZip = async () => {
    if (!ws || !problem) return;
    const board = boardRef.current;
    const blob = await exportWorkspaceZip(
      { ...ws, markdown: board?.getText() ?? ws.markdown, checkpoints: board ? [...board.checkpoints] : ws.checkpoints, figures: figuresRef.current },
      `${problem.title}・${currentSession?.name ?? ""}`,
    );
    downloadBlob(blob, `${exportBaseName()}.zip`);
  };
  const downloadLostDraft = async (d: LostDraft) => {
    try {
      downloadBlob(await exportWorkspaceZip(d.ws, d.label), `${safeFileName(d.label)}.zip`);
    } catch (e) {
      setStorageIssue({ kind: "error", message: `下載失敗（${(e as Error).message}）` });
    }
  };
  const discardLostDraft = (d: LostDraft) => {
    if (confirm(`不保存「${d.label}」剛才的內容？\n\n這份內容沒有存在這台裝置上，關掉後就找不回來了。`)) setLostDrafts((cur) => cur.filter((x) => x !== d));
  };
  const clearBoard = () => {
    if (busy) return;
    if (confirm("清空白板？（內容仍保留在版本歷史，可以還原）")) boardRef.current?.replaceAll("", "restore", "清空白板");
  };

  const removeImported = async (id: string) => {
    if (navBlocked()) return; // AI 執行中不能刪題目（回覆會找不到地方放）
    deletedProblems.current.add(id);
    if (problemId === id) {
      leaveCurrent(false);
      setCurrent(null);
      setSessionIndex(null);
      forgetLastProblem(id);
    }
    // 先從清單拿掉：選題的 effect 會改開別的題目（不會再選回這一題）
    setProblems((cur) => cur.filter((p) => p.id !== id));
    try {
      await saveChain.current.catch(() => undefined);
      await deleteProblemData(id); // 這題的所有刷題紀錄
      await deleteImportedProblem(id);
    } catch (e) {
      setStorageIssue({ kind: "error", message: `刪除題目時發生錯誤（${(e as Error).message}）` });
    }
  };

  const stats = useMemo(() => blameStats(blame), [blame]);

  return (
    <div className={`app ${drawer ? `drawer-${drawer}` : ""}`}>
      <Sidebar
        problems={problems}
        currentId={problemId}
        sessions={sessionIndex?.problemId === problemId ? sessionIndex.sessions : []}
        currentSessionId={current?.sessionId ?? null}
        busy={navBusy}
        checkpointCount={checkpoints.length}
        stats={stats}
        onSelect={selectProblem}
        onSelectSession={switchSession}
        onNewSession={newSession}
        onRenameSession={renameSession}
        onDeleteSession={(id) => void deleteSession(id)}
        onImport={() => setDialog("import")}
        onDeleteImported={(id) => void removeImported(id)}
        onHistory={() => setDialog("history")}
        onExportMd={exportMd}
        onExportZip={() => void exportZip()}
        onClear={clearBoard}
        onSettings={() => setDialog("settings")}
        onClose={() => setDrawer(null)}
      />

      <main className="center">
        <div className="mobile-bar">
          <button type="button" className="btn small" onClick={() => setDrawer("menu")}>
            ☰ 選單
          </button>
          <span className="mobile-title">{problem?.title ?? "例題白板"}</span>
          <button type="button" className="btn small primary" onClick={() => setDrawer("chat")}>
            🤖 AI 家教
          </button>
        </div>
        {storageIssue && (
          <div className={`storage-banner ${storageIssue.kind}`} role="alert">
            <span>
              {storageIssue.kind === "notice" ? "ℹ" : "⚠"} {storageIssue.message}
            </span>
            {storageIssue.kind === "conflict" || storageIssue.kind === "deleted" ? (
              <span className="banner-actions">
                <button type="button" className="btn small primary" disabled={navBusy} onClick={() => void saveAsNewSession()}>
                  另存成新的一刷
                </button>
                <button type="button" className="btn small" onClick={() => location.reload()}>
                  重新載入
                </button>
              </span>
            ) : (
              <button type="button" className="btn small" onClick={() => setStorageIssue(null)}>
                知道了
              </button>
            )}
          </div>
        )}
        {lostDrafts.map((d) => (
          <div key={d.key} className="storage-banner error" role="alert">
            <span>
              ⚠ {d.reason}，「{d.label}」剛才的內容無法存回這台裝置。請下載保存（.zip，裡面的 .md 可以用文字編輯器打開）。
            </span>
            <span className="banner-actions">
              <button type="button" className="btn small primary" onClick={() => void downloadLostDraft(d)}>
                下載
              </button>
              <button type="button" className="btn small" onClick={() => discardLostDraft(d)}>
                不需要
              </button>
            </span>
          </div>
        ))}
        {problem && <ProblemCard problem={problem} sessionName={currentSession?.name ?? ""} busy={navBusy} onNewSession={newSession} />}
        {loadError ? (
          <div className="loading error" role="alert">
            ⚠ {loadError}
            <button type="button" className="btn small" onClick={() => location.reload()}>
              重新載入
            </button>
          </div>
        ) : problem && ws && current ? (
          <Whiteboard
            key={currentKey!}
            workspaceKey={currentKey!}
            initialText={ws.markdown}
            initialCheckpoints={ws.checkpoints}
            locked={busy}
            resolveAsset={resolveAsset}
            getFigure={getFigure}
            addFigure={addFigure}
            figureAi={figureAi}
            subjectHint={problem.subject === "math" ? "數學" : problem.subject === "science" ? "自然科學" : problem.subject}
            onChange={onBoardChange}
            onReady={onBoardReady}
          />
        ) : (
          <div className="loading">載入中…</div>
        )}
      </main>

      <ChatPanel
        messages={ws?.chat ?? []}
        busy={busy}
        liveTrace={liveTrace}
        hasKey={!!apiKey}
        onSend={(t, m) => void send(t, m)}
        onStop={() => abortRef.current?.abort()}
        onClose={() => setDrawer(null)}
      />

      {drawer && <div className="drawer-backdrop" onClick={() => setDrawer(null)} />}

      {dialog === "history" && (
        <HistoryDialog
          checkpoints={checkpoints}
          busy={busy}
          onClose={() => setDialog(null)}
          onRestore={(cp) => {
            if (busy) return; // AI 正在用白板：還原會讓它的行號對不上
            boardRef.current?.replaceAll(cp.text, "restore", `還原到 #${cp.seq}`, { restoredFrom: cp.seq });
            setDialog(null);
          }}
        />
      )}
      {dialog === "settings" && (
        <SettingsDialog
          settings={settings}
          hasDevKey={!!devKey}
          onClose={() => setDialog(null)}
          onSave={(s) => {
            const prev = settingsRef.current;
            // 換了 API 網址或金鑰：正在進行的 AI 請求一律停止，不再送到舊的服務
            if (s.baseUrl !== prev.baseUrl || s.apiKey !== prev.apiKey || !hasAiConsent(s)) abortRef.current?.abort();
            settingsRef.current = s;
            setSettings(s);
            saveSettings(s);
            setDialog(null);
          }}
        />
      )}
      {dialog === "import" && (
        <ImportDialog
          onClose={() => setDialog(null)}
          onImported={(p) => {
            setProblems((cur) => [...cur, p]);
            setDialog(null);
            selectProblem(p.id);
          }}
        />
      )}
      {consentAsk && <ConsentDialog baseUrl={settings.baseUrl} onClose={() => answerConsent(false)} onAgree={() => answerConsent(true)} />}
    </div>
  );
}
