/**
 * AI-Tutor-Maieutic 主程式。
 * 檢查點 1：專案清單、匯入學習包、專案封面、設定。
 * 檢查點 2：專案樹、麵包屑、講義、教學影片。
 * 檢查點 3：教學筆記與經典題目的 session（白板＋AI 家教、多刷）、評分與「已完成(n)」。
 * M3 檢查點 6：學習總導師（左欄最上方；對話、學習者畫像、跳到節點的連結）。
 * 快速學習（SPEC §8.4）：沒有學習包，自訂章節、課程簡介、共用學習資源、學習筆記。
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import ConsentDialog from "../components/ConsentDialog";
import SettingsDialog from "../components/SettingsDialog";
import { LlmError } from "../agent/openrouter";
import { t } from "../i18n";
import { aiAccessChanged, DEFAULT_SETTINGS, effectiveApiKey, hasAiConsent, isDefaultEndpoint, loadDevKey, loadSettings, saveSettings, semanticConfig, type Settings } from "../lib/settings";
import { cancelPackIndex, restartPackIndex, setCurrentSemantic } from "../session/indexJobs";
import { applyAppearance } from "../lib/theme";
import { loadSettingsWithKey, storeApiKey, storeAsrKey, storeEmbeddingKey, storeProofKey, storeRerankKey, storeTtsKey } from "../lib/secrets";
import { setCurrentVoice } from "../attach/voiceGuard";
import { filesFromZip } from "../pack/sources";
import type { PackFiles } from "../pack/validate";
import { loadProjectIndex } from "../projects/projectIndex";
import { deleteProject, listProjects, setLastNav, touchProject, type ProjectInfo } from "../projects/projects";
import { latestScores, loadQuickRecords, loadRecords, type AssessmentRecord } from "../session/analytics";
import QuickView from "../quick/QuickView";
import { collectQuick } from "../quick/export";
import { forgetIntroDraft, hasLeftIntros, resaveLeftIntros } from "../quick/introSave";
import { createChapter, createNote, deleteChapter, deleteNote, listChapters, listNotes, renameChapter, renameNote, type ChapterMeta, type QuickNoteMeta } from "../quick/store";
import { attemptDir, attemptsIndexPath, createAttempt, createAttemptIfEmpty, deleteAttempt, hasLeftToResave, listAttempts, onLeftUnsaved, renameAttempt, resaveLeftUnsaved, setLastAttempt } from "../session/attempts";
import { sessionKey, type AttemptMeta, type SessionRef } from "../session/types";
import { getStore } from "../storage";
import { waitForAllSaves } from "../storage/saveQueue";
import { toError } from "../storage/fs";
import { emptyTrash, finishPendingDeletes, shouldDeferAutoCreate, type DeleteResult } from "../storage/trash";
import { guardClose } from "./closeGuard";
import { flushUntilClean, leaveDeletedConversation, listApplier, openExistingConversation, openMentorConversation, openNewConversation, serialChain, type MentorSwitchDeps } from "./mentorSwitch";
import { saveEverything, type SaveAllDeps } from "./saveEverything";
import { deleteWithView } from "./deleteWithView";
import { ConsentDeclinedError, type AiAccess, type AiConnection } from "./ai";
import AppSidebar, { type QuickTarget } from "./AppSidebar";
import ConfirmDialog from "./ConfirmDialog";
import ExportDialog, { type ExportSource } from "./ExportDialog";
import { scopeLabel } from "../export/paths";
import MentorView from "../mentor/MentorView";
import OrphanView from "./OrphanView";
import { findOrphanSessions, type OrphanSession } from "../session/orphans";
import PaneDivider, { applyLayout, loadLayout, saveLayout } from "./PaneDivider";
import ProfileEditor from "../mentor/ProfileEditor";
import { parseGoLink, parseQuickLink } from "../mentor/data";
import { collectConversation } from "../mentor/export";
import { reportPrompt, type MentorAction } from "../mentor/prompt";
import {
  CONVERSATIONS_INDEX,
  conversationDir,
  createConversation,
  createConversationIfEmpty,
  deleteConversation,
  discardNewConversation,
  listConversations,
  renameConversation,
  setLastConversation,
  shortDate,
  type ConversationMeta,
} from "../mentor/store";
import ImportPackDialog from "./ImportPackDialog";
import { ancestorKeys, buildTree, navKey, parseNavKey, sessionOfTarget, sessionTarget, targetExists, type NavTarget, type ProjectIndex } from "./nav";
import ProjectCover from "./ProjectCover";
import ProjectView from "./ProjectView";
import BreakReminder from "../components/BreakReminder";
import type { HandleOwner, SessionHandle } from "./SessionView";
import "./app.css";

type Dialog =
  | null
  | { kind: "import"; files?: PackFiles }
  | { kind: "settings" }
  | { kind: "export" }
  | { kind: "delete"; project: ProjectInfo }
  | { kind: "deleteAttempt"; session: SessionRef; id: string; name: string }
  | { kind: "deleteConversation"; id: string; name: string }
  | { kind: "deleteChapter"; id: string; name: string }
  | { kind: "deleteNote"; chapterId: string; id: string; name: string };

/** 報告對話的名稱「<專案> 完整分析 11/18」：名稱最多 40 字，太長時縮短專案名稱、保留後面的日期 */
function reportName(title: string, date: string): string {
  const full = t("mentor.reportName", { title, date });
  if (full.length <= 40) return full;
  const room = 40 - (full.length - title.length) - 1;
  return t("mentor.reportName", { title: `${title.slice(0, Math.max(4, room))}…`, date });
}

/** 學習總導師：某個對話，或學習者畫像 */
type MentorTarget = { kind: "conversation"; id: string } | { kind: "profile" };

const HOME: NavTarget = { kind: "project" };

export default function App() {
  const store = useMemo(() => getStore(), []);
  /** 開啟 App 時先接著辦上次沒做完的刪除（第 63 輪審查）；專案清單、總導師的對話清單、清垃圾桶都等它做完 */
  const ready = useMemo(() => finishPendingDeletes(store), [store]);
  const [projects, setProjects] = useState<ProjectInfo[] | null>(null);
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [target, setTarget] = useState<NavTarget>(HOME);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [index, setIndex] = useState<ProjectIndex | null>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [settings, setSettings] = useState<Settings>(() => loadSettings());
  // 外觀（SPEC §7.5）：色調與字體大小；main.tsx 在第一次畫面前已經套用過，這裡處理之後的改變（設定視窗、別的分頁）
  useEffect(() => applyAppearance(settings), [settings.theme, settings.fontSize]);
  /** 語意搜尋的設定（沒有開啟時是 null）；同一份設定只算一次，封面頁的索引狀態不會一直重讀 */
  const semantic = useMemo(() => semanticConfig(settings), [settings]);
  // 目前的向量服務設定：撤回同意、關閉或換了服務時，用舊設定的索引工作立刻停止（SPEC §12.8）
  useEffect(() => setCurrentSemantic(semantic), [semantic]);
  // 目前的語音辨識、校稿服務設定（SPEC §12.6）：設定改了時，送到一半的請求中止、結果不採用
  useEffect(() => setCurrentVoice(settings), [settings]);
  const [devKey, setDevKey] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [drawer, setDrawer] = useState(false);
  /** 左欄收起（SPEC §7.3；記在這台裝置） */
  const [sideCollapsed, setSideCollapsed] = useState(() => !!loadLayout().collapsed);
  useEffect(() => applyLayout(), []);
  // 已經離開的白板最後一筆沒存成功：提醒（錯誤不能只留在已經關掉的畫面；回到那一刷時會恢復）
  useEffect(() => onLeftUnsaved((message) => setError(t("session.leftUnsaved", { message }))), []);
  const toggleSide = (collapsed: boolean) => {
    setSideCollapsed(collapsed);
    saveLayout({ ...loadLayout(), collapsed });
  };
  /** 目前 session 的各刷 */
  const [attempts, setAttempts] = useState<{ key: string; list: AttemptMeta[] } | null>(null);
  const [records, setRecords] = useState<AssessmentRecord[]>([]);
  /** AI 家教工作中：鎖定切換 */
  const [aiBusy, setAiBusy] = useState(false);
  const aiBusyRef = useRef(false);
  const sessionHandle = useRef<SessionHandle | null>(null);
  /** 關窗時存不好：問使用者（App 內的視窗；Enter 不會按到按鈕，Esc、✕、點背景都是「等一下」：第 49 輪審查） */
  const [closeAsk, setCloseAsk] = useState<{ message: string; answer(discard: boolean): void } | null>(null);
  /** 把還沒存的內容全部存好（關窗前、匯出前同一套：saveEverything） */
  const saveAll = useMemo<SaveAllDeps>(
    () => ({
      flush: () => sessionHandle.current?.flush() ?? Promise.resolve(),
      waitAll: waitForAllSaves,
      pending: () => sessionHandle.current?.pending() ?? false,
      // 已經離開的白板，以及章節主頁的課程簡介（快速學習；第一輪複查）
      saveLeft: async (stopped) => [...(await resaveLeftUnsaved(store, stopped)), ...(await resaveLeftIntros(store, stopped))],
      // 正在刪除、已經刪除的不算（第 58 輪審查）
      leftover: () => hasLeftToResave() || hasLeftIntros(),
    }),
    [store],
  );
  // 上次刪除時沒清掉的垃圾桶（檔案被其他程式占用）：開啟 App 時再清（第 62 輪審查）
  useEffect(() => {
    void ready.then(() => emptyTrash(store));
  }, [ready, store]);
  /**
   * 刪除的提示（失敗的原因、垃圾桶裡剩下的檔案、下次開啟時再搬）：自己一條提示，和其他提示（例如存檔提醒）分開
   * （第 64 輪審查：刪除的提示蓋掉了還有效的存檔提醒）；這一次刪除的結果蓋掉前一次刪除的提示（第 63 輪審查）
   */
  const [deleteNotice, showDeleteNotice] = useState<string | null>(null);
  /** 刪除了：垃圾桶裡有檔案暫時刪不掉（第 62 輪審查）、資料夾下次開啟時再搬（第 64 輪審查）時告訴使用者 */
  const noteLeftover = (r: DeleteResult) =>
    showDeleteNotice(r.deferred ? t("app.deleteDeferred") : r.leftover ? t("app.trashLeft", { count: r.leftover }) : null);
  // 關閉視窗前先存好目前的畫面、等存檔寫完（直接關窗時最後一筆會沒存到：第 47～49 輪審查）
  useEffect(() => {
    if (!("__TAURI_INTERNALS__" in window)) return;
    let off: (() => void) | undefined;
    let gone = false;
    void guardClose(getCurrentWindow(), {
      ...saveAll,
      confirmClose: (message) =>
        new Promise<boolean>((resolve) =>
          setCloseAsk({
            message,
            answer: (discard) => {
              setCloseAsk(null);
              resolve(discard);
            },
          }),
        ),
    }).then((u) => (gone ? u() : (off = u)));
    return () => {
      gone = true;
      off?.();
    };
  }, [saveAll]);
  /**
   * 目前開著、而且屬於 match 的那個畫面的存檔 handle；不是就回傳 null。
   * 刪除時用它決定要停止哪一個畫面的存檔：依 handle 自己記的所屬判斷，不看導覽位置（第三輪審查：
   * 學習總導師開著時導覽位置還是上次的白板）。確認刪除時就取一次，之後存檔、停止都用同一份
   * （等存檔的時候畫面可能已經換了）。
   */
  const handleFor = (match: (o: HandleOwner) => boolean): SessionHandle | null => {
    const h = sessionHandle.current;
    return h && match(h.owner) ? h : null;
  };
  /** 等待使用者回覆的「使用 AI 前同意」 */
  const [consentAsk, setConsentAsk] = useState<null | ((ok: boolean) => void)>(null);
  const consentPending = useRef<Promise<boolean> | null>(null);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const devKeyRef = useRef(devKey);
  devKeyRef.current = devKey;
  /**
   * AI 存取的版本號：撤回或重新同意、換網址或金鑰時加一。每個請求連線時記下，結果回來時版本號不同就不採用
   * （只比對「當下的設定」不夠：撤回後又同意，設定看起來一樣，但撤回前送出的請求不該再被採用）。
   */
  const aiEpoch = useRef(0);
  const updateSettingsRef = (s: Settings) => {
    if (aiAccessChanged(settingsRef.current, s)) aiEpoch.current++;
    settingsRef.current = s;
    // 語音辨識、校稿送資料的對象（含主 API 的同意）：撤回同意、換了服務時，送到一半的請求立刻中止；
    // 同意視窗按了同意也立刻更新（不等畫面更新），剛連上的辨識才不會被當成「設定改了」（SPEC §12.6，第三輪複查）
    setCurrentVoice(s);
  };
  /** 學習總導師：開著的對話或畫像（null = 在專案裡） */
  const [mentor, setMentor] = useState<MentorTarget | null>(null);
  const [conversations, setConversations] = useState<ConversationMeta[]>([]);
  /** 最近一次讀到的對話清單，和正在刪除的對話：切過去之前再看一次還在不在（第 66 輪審查） */
  const conversationsRef = useRef<ConversationMeta[]>([]);
  const removingConversations = useRef(new Set<string>());
  /** 已移除的節點（SPEC §5.8）：清單，以及目前開著的那一刷 */
  const [orphans, setOrphans] = useState<OrphanSession[]>([]);
  const [orphanOpen, setOrphanOpen] = useState<{ o: OrphanSession; attempt: AttemptMeta } | null>(null);
  /** 📋 開的新對話：打開後自動送出的訊息 */
  const [mentorAuto, setMentorAuto] = useState<{ id: string; text: string; mode: MentorAction } | null>(null);
  /** 快速學習開著的畫面（null = 沒有開著；SPEC §8.4） */
  const [quick, setQuick] = useState<QuickTarget | null>(null);
  const [chapters, setChapters] = useState<ChapterMeta[]>([]);
  /** 章節清單讀過了（之前是空的不代表沒有章節） */
  const [chaptersReady, setChaptersReady] = useState(false);
  /** 目前章節的筆記與評分紀錄 */
  const [quickNotes, setQuickNotes] = useState<{ chapterId: string; list: QuickNoteMeta[] } | null>(null);
  const [quickRecords, setQuickRecords] = useState<{ chapterId: string; list: AssessmentRecord[] } | null>(null);
  const quickChapterId = quick?.kind === "chapter" ? quick.id : quick?.kind === "note" ? quick.chapterId : null;
  const quickKey = quick ? `${quick.kind}:${quickChapterId ?? ""}:${quick.kind === "note" ? quick.noteId : ""}` : "";

  const refresh = useCallback(async () => {
    try {
      const list = await listProjects(store);
      setProjects(list);
      return list;
    } catch (e) {
      setError((e as Error).message);
      setProjects([]);
      return [];
    }
  }, [store]);

  useEffect(() => {
    void ready.then(refresh);
    void loadDevKey().then(setDevKey);
    // 桌面版：金鑰在 Windows 認證管理員（舊版存在設定裡的會搬過去）
    loadSettingsWithKey()
      .then((s) => {
        updateSettingsRef(s);
        setSettings(s);
      })
      .catch((e: unknown) => setError(`讀取金鑰失敗：${(e as Error).message}`));
    // 桌面版自我測試（AI_TUTOR_SELFTEST）：跑完原生功能的檢查就結束程式
    if ("__TAURI_INTERNALS__" in window) {
      void import("./selftest").then(async ({ selftestDir, runSelftest }) => {
        const dir = await selftestDir();
        if (dir) await runSelftest(dir);
      });
    }
    // 瀏覽器開發模式：從 OpenRouter 授權頁回來
    import("../lib/openrouterConnect")
      .then(({ finishBrowserConnect }) => finishBrowserConnect())
      .then((key) => {
        if (!key) return;
        // 金鑰是 OpenRouter 的：網址一定改回 OpenRouter；原本用別的服務時要重新同意（不能把金鑰送到舊網址）
        const cur = settingsRef.current;
        const wasDefault = isDefaultEndpoint(cur.baseUrl);
        const s: Settings = { ...cur, apiKey: key, baseUrl: DEFAULT_SETTINGS.baseUrl, aiConsent: wasDefault ? cur.aiConsent : false, consentBaseUrl: wasDefault ? cur.consentBaseUrl : undefined };
        updateSettingsRef(s);
        saveSettings(s);
        setSettings(s);
      })
      .catch((e: unknown) => setError(`連結 OpenRouter 失敗：${(e as Error).message}`));
  }, [refresh]);

  const current = projects?.find((p) => p.id === currentId) ?? null;
  const pack = current?.pack ?? null;

  // 換專案時讀取專案索引（哪些講有影片、題目標題）與評分紀錄
  useEffect(() => {
    setIndex(null);
    setRecords([]);
    if (!currentId || !pack) return;
    let cancelled = false;
    loadProjectIndex(store, currentId, pack)
      .then((ix) => !cancelled && setIndex(ix))
      .catch((e: unknown) => !cancelled && setError((e as Error).message));
    loadRecords(store, currentId)
      .then((r) => !cancelled && setRecords(r))
      .catch((e: unknown) => !cancelled && setError((e as Error).message));
    setOrphans([]);
    setOrphanOpen(null);
    findOrphanSessions(store, currentId, pack)
      .then((o) => !cancelled && setOrphans(o))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [store, currentId, pack]);

  const scores = useMemo(() => latestScores(records), [records]);
  const currentSession = sessionOfTarget(target);
  const treeAttempts = currentSession && attempts?.key === sessionKey(currentSession) ? { session: currentSession, list: attempts.list } : undefined;
  const tree = useMemo(() => (pack && index ? buildTree(pack, index, { scores, attempts: treeAttempts }) : null), [pack, index, scores, treeAttempts?.session, treeAttempts?.list]); // eslint-disable-line react-hooks/exhaustive-deps

  // 開發模式的測試入口：在瀏覽器主控台或自動化測試中，直接用網址匯入學習包
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    (window as unknown as { __aiTutorDev?: unknown }).__aiTutorDev = {
      importZipFromUrl: async (url: string) => {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`下載失敗：${res.status}`);
        setDialog({ kind: "import", files: await filesFromZip(await res.arrayBuffer()) });
      },
      store,
    };
  }, [store]);

  const closeDrawer = () => setDrawer(false);

  /** 記住上次的位置：寫進磁碟，也更新記憶體裡的專案資料（「繼續上次的進度」才不會回到舊位置） */
  const rememberNav = (projectId: string, key: string) => {
    void setLastNav(store, projectId, key);
    setProjects((ps) => ps?.map((p) => (p.id === projectId && p.meta ? { ...p, meta: { ...p.meta, lastNav: key } } : p)) ?? ps);
  };

  /** 前往某個位置：只展開所在的路徑，並記住位置（「繼續上次的進度」）。AI 工作中不能切換。 */
  /**
   * 只更新課程的導覽位置（展開所在的路徑、記住位置），不換前景的畫面：學習總導師、已移除的節點開著時照樣開著。
   * 自動開上次那一刷、建立「第 1 刷」、刪除一刷後換到別的刷都用這個（第四輪審查：原本用 navigate，會關掉總導師、清掉草稿）。
   */
  const retarget = useCallback(
    (next: NavTarget) => {
      setTarget(next);
      const keys = new Set(ancestorKeys(next));
      if (next.kind !== "project") keys.add(navKey(next));
      setExpanded(keys);
      if (currentId && next.kind !== "project") rememberNav(currentId, navKey(next));
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [currentId, store],
  );

  /** 前往某個位置（使用者點了左欄、連結）：換到課程的畫面（關掉總導師、已移除的節點），並更新導覽位置 */
  const navigate = useCallback(
    (next: NavTarget) => {
      if (aiBusyRef.current) return;
      setMentor(null);
      setQuick(null);
      setOrphanOpen(null);
      retarget(next);
      closeDrawer();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [retarget],
  );

  const targetKey = navKey(target);

  /**
   * 畫面每換一次（換專案、換位置、換總導師的對話或畫像、開已移除的節點）就加一。
   * 切換前要先等白板存好：等的時候使用者換了畫面，這次切換就不算數（第 66 輪審查：舊的切換把後來開始的 AI 家教切掉）
   */
  const viewSeq = useRef(0);
  useLayoutEffect(() => {
    viewSeq.current += 1;
  }, [currentId, targetKey, mentor, orphanOpen, quickKey]);
  /**
   * 畫面上開著的總導師對話：刪除後要不要換走、拿掉新對話前還開不開著都看它。
   * 換對話的地方當下就改（排在後面的切換不用等畫面重畫），其他換畫面的地方畫好時改
   */
  const shownConversation = useRef<string | null>(null);
  useLayoutEffect(() => {
    shownConversation.current = mentor?.kind === "conversation" ? mentor.id : null;
  }, [mentor]);
  /** 這一次切換還算數嗎：從現在起畫面沒有換、AI 沒有開始工作 */
  const switchGuard = () => {
    const seq = viewSeq.current;
    return () => viewSeq.current === seq && !aiBusyRef.current;
  };
  /** 離開白板前存好（mentorSwitch.ts 的 flushUntilClean：等存檔時又打的字也存，換到別的白板就停） */
  const flushBoard = () => flushUntilClean(() => sessionHandle.current);

  // 選到 session（教學筆記、某一題）：讀各刷；沒有指定哪一刷就開上次那一刷，一刷都沒有就建立「第 1 刷」
  useEffect(() => {
    const s = sessionOfTarget(target);
    if (!currentId || !s) return;
    const want = target.kind === "notes" || target.kind === "problem" ? target.attempt : undefined;
    const key = sessionKey(s);
    let cancelled = false;
    (async () => {
      // 開啟 App 時接著辦的刪除做完才讀清單（第 65 輪審查）
      await ready;
      let { attempts: list, lastId } = await listAttempts(store, currentId, s);
      if (want && list.some((a) => a.id === want)) {
        if (cancelled) return;
        setAttempts({ key, list });
        if (lastId !== want) await setLastAttempt(store, currentId, s, want);
        return;
      }
      if (!list.length && !(await shouldDeferAutoCreate(store, attemptsIndexPath(currentId, s), "attempts", (id) => attemptDir(currentId, s, id)))) {
        if (cancelled) return;
        const a = await createAttemptIfEmpty(store, currentId, s, () => cancelled);
        if (a) {
          list = [a];
          lastId = a.id;
        } else {
          if (cancelled) return;
          ({ attempts: list, lastId } = await listAttempts(store, currentId, s));
        }
      }
      if (cancelled) return;
      setAttempts({ key, list });
      if (!list.length) return;
      // 只更新導覽位置：總導師開著時（例如刪除了最後一刷）不關掉它
      retarget(sessionTarget(s, lastId ?? list[list.length - 1].id));
    })().catch((e: unknown) => !cancelled && setError((e as Error).message));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store, currentId, targetKey]);

  const selectProject = (id: string) => {
    if (aiBusyRef.current) return;
    setMentor(null);
    setQuick(null);
    setOrphanOpen(null);
    setCurrentId(id);
    setTarget(HOME);
    setExpanded(new Set());
    setAttempts(null);
    closeDrawer();
    void touchProject(store, id);
  };

  const start = () => {
    if (!pack) return;
    const last = current?.meta?.lastNav ? parseNavKey(current.meta.lastNav) : null;
    navigate(last && targetExists(pack, last) ? last : { kind: "lecture", node: "overview" });
  };

  const toggle = (key: string) =>
    setExpanded((s) => {
      const n = new Set(s);
      if (n.has(key)) n.delete(key);
      else n.add(key);
      return n;
    });

  // ---- 各刷：新增、改名、刪除 ----
  /** 畫面上是哪個專案的哪個 session（重讀各刷的結果只放到它還在畫面上的時候） */
  const shownSessionKey = currentId && currentSession ? `${currentId}/${sessionKey(currentSession)}` : null;
  const shownSession = useRef(shownSessionKey);
  useLayoutEffect(() => {
    shownSession.current = shownSessionKey;
  }, [shownSessionKey]);
  const reloadAttempts = async (s: SessionRef) => {
    if (!currentId) return [];
    const projectId = currentId;
    await ready;
    const { attempts: list } = await listAttempts(store, projectId, s);
    // 讀的時候換了專案、換了 session：不蓋掉現在畫面的清單（第 66 輪審查：甲專案的清單蓋掉乙專案同名 session 的清單，乙的白板卸載、AI 回合中止）
    if (shownSession.current === `${projectId}/${sessionKey(s)}`) setAttempts({ key: sessionKey(s), list });
    return list;
  };

  /** 「＋ 新的一刷」進行中：連按時不要同時建立兩刷（兩次都讀到同一份清單，會蓋掉其中一刷） */
  const creatingAttempt = useRef(false);
  const newAttempt = async (s: SessionRef) => {
    if (!currentId || aiBusyRef.current || creatingAttempt.current) return;
    const valid = switchGuard();
    creatingAttempt.current = true;
    try {
      // 先存好白板：等存檔時又打的字、自動存檔排進去的那一筆都等到（第 66 輪審查：原本只存一次，第二筆還在排隊就切走）
      await flushBoard();
      // 等存檔時換了畫面、開始了 AI：不建立、不切走
      if (!valid()) return;
      // 上次打開的等真的切過去時才記下（建立後存不成功、留在原白板時，下次點教學筆記不會開到這張空白刷）
      const a = await createAttempt(store, currentId, s, undefined, { keepLast: true });
      if (!valid()) return;
      await reloadAttempts(s);
      // 建立的時候又打的字也存好才切；存不成功就留在白板上顯示原因（新的一刷是使用者要的，留在清單上）
      await flushBoard();
      if (valid()) navigate(sessionTarget(s, a.id));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      creatingAttempt.current = false;
    }
  };

  const renameAttemptIn = async (s: SessionRef, id: string, name: string) => {
    if (!currentId) return;
    try {
      await renameAttempt(store, currentId, s, id, name);
      await reloadAttempts(s);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const confirmDeleteAttempt = async (s: SessionRef, id: string) => {
    if (!currentId) return;
    const projectId = currentId;
    // 導覽位置指著這一刷（刪除後要換到別的刷）
    const isCurrent = (target.kind === "notes" || target.kind === "problem") && target.attempt === id && sessionKey(s) === sessionKey(currentSession ?? s);
    // 這一刷的白板真的開著（總導師、已移除的節點開著時不是）：先停止它的存檔
    const h = handleFor((o) => o.kind === "attempt" && o.projectId === projectId && o.attemptId === id && sessionKey(o.session) === sessionKey(s));
    setBusy(true);
    try {
      noteLeftover(await deleteWithView(h, () => deleteAttempt(store, projectId, s, id)));
      const list = await reloadAttempts(s);
      if (isCurrent) {
        // 刪掉的是導覽位置的那一刷：改開最後一刷；一刷都不剩就交給 effect 建立新的「第 1 刷」。
        // 白板沒開著（總導師開著）時只改導覽位置，不關掉總導師
        const next = list.length ? sessionTarget(s, list[list.length - 1].id) : sessionTarget(s);
        if (h) navigate(next);
        else retarget(next);
      }
      setDialog(null);
    } catch (e) {
      // 刪除失敗：這一刷還在，畫面已經恢復存檔（deleteWithView）
      showDeleteNotice(toError(e).message);
      setDialog(null);
    } finally {
      setBusy(false);
    }
  };

  // ---- 學習總導師 ----
  /**
   * 讀總導師的對話清單：開啟 App 時接著辦的刪除做完才讀（第 65 輪審查：啟動時點「學習總導師」，唯一一則對話暫時帶著
   * 刪除標記，讀到空清單就多開一則新對話）。點總導師、新增、刪除對話都經過這裡
   */
  /** 讀回來的清單照開始讀的順序放上去，刪掉的不再出現（mentorSwitch.ts 的 listApplier：第 66 輪審查） */
  const [conversationList] = useState(() =>
    listApplier<ConversationMeta>(
      () => removingConversations.current,
      (list) => {
        conversationsRef.current = list;
        setConversations(list);
      },
    ),
  );
  const reloadConversations = useCallback(async () => {
    const seq = conversationList.start();
    await ready;
    const r = await listConversations(store);
    const list = conversationList.finish(seq, r.list);
    return { list, lastId: list.some((c) => c.id === r.lastId) ? r.lastId : list[0]?.id };
  }, [ready, store, conversationList]);

  useEffect(() => {
    void reloadConversations().catch((e: unknown) => setError((e as Error).message));
  }, [reloadConversations]);

  /** 換到總導師的一則對話（白板已經存好、確認這次切換還算數之後才呼叫） */
  const showConversation = (id: string) => {
    shownConversation.current = id;
    setOrphanOpen(null);
    setQuick(null);
    setMentor({ kind: "conversation", id });
    closeDrawer();
    void setLastConversation(store, id);
  };

  /** 切到總導師的動作一次做一個（連點總導師、側邊欄點對話、＋ 新對話依序進行：mentorSwitch.ts，第 66 輪審查） */
  const [inMentorChain] = useState(serialChain);
  /** 這則對話還在清單上、沒有正在刪除（最近一次讀到的清單） */
  const listedConversation = (id: string) => !removingConversations.current.has(id) && conversationsRef.current.some((c) => c.id === id);
  const mentorDeps = (auto?: { text: string; mode: MentorAction }): MentorSwitchDeps => ({
    flushBoard,
    reload: reloadConversations,
    listed: listedConversation,
    // 已經開著的（例如被別的切換打開了）不拿掉：之後寫的筆記才不會存進不在清單上的資料夾（第 66 輪審查）
    discard: (id) => discardNewConversation(store, id, () => shownConversation.current === id),
    show: (id, created) => {
      if (created) setMentorAuto(auto ? { id, ...auto } : null);
      showConversation(id);
    },
  });

  /** 打開一則既有的對話（側邊欄）：先存好白板；等的時候換了畫面、開始了 AI 就不切 */
  const openConversation = (id: string): Promise<void> => {
    if (aiBusyRef.current) return Promise.resolve();
    const valid = switchGuard();
    return inMentorChain(() => openExistingConversation(mentorDeps(), id, valid));
  };

  /** ＋ 新對話、報告：先存好白板再建立；切不過去就拿掉剛建立的對話（連按 ＋：第一次切過去之後畫面換了，後面那一次不算數） */
  const newConversation = async (name?: string, auto?: { text: string; mode: MentorAction }) => {
    if (aiBusyRef.current) return;
    const valid = switchGuard();
    try {
      await inMentorChain(() => openNewConversation(mentorDeps(auto), () => createConversation(store, name, undefined, { keepLast: true }), valid));
    } catch (e) {
      setError((e as Error).message);
    }
  };

  /** 點「🧭 學習總導師」：打開上次的對話；還沒有對話就在寫入佇列內原子地建立第一則 */
  const openMentor = async () => {
    if (aiBusyRef.current) return;
    const valid = switchGuard();
    try {
      await inMentorChain(() =>
        openMentorConversation(mentorDeps(), valid, {
          defer: () => shouldDeferAutoCreate(store, CONVERSATIONS_INDEX, "conversations", conversationDir),
          create: () => createConversationIfEmpty(store),
        }),
      );
    } catch (e) {
      setError((e as Error).message);
    }
  };

  /** 📋：開一個新對話產生這個專案（或快速學習的章節：quick/<章節 id>）的報告（自動命名「<專案> 完整分析 11/18」） */
  const mentorReport = (projectId: string) => {
    const p = projects?.find((x) => x.id === projectId);
    const c = projectId.startsWith("quick/") ? chapters.find((x) => `quick/${x.id}` === projectId) : undefined;
    const title = c?.name ?? p?.pack?.title ?? projectId;
    void newConversation(reportName(title, shortDate(new Date())), { text: reportPrompt(title, projectId), mode: "report" });
  };

  /** 對話裡的連結 #go/<專案 id>/<節點代碼>：切到那個專案、跳到那個位置 */
  const followLink = (href: string) => {
    if (aiBusyRef.current) return;
    // 這是第幾次點連結：快速學習的連結要先讀清單，讀完時後來又點了別的連結就不切過去（照最後點的那一次；第三輪複查）
    const linkTicket = ++linkSeq.current;
    // 快速學習：#quick/<章節 id>（章節主頁）、#quick/<章節 id>/<筆記 id>（筆記；SPEC §8.4.5）
    const q = parseQuickLink(href);
    if (q) {
      // 讀清單的時候換了畫面、開始了 AI：不切過去，也不報錯（第二輪複查：晚到的結果切走了後來打開的章節）
      const valid = switchGuard();
      void (async () => {
        const list = await reloadChapters();
        const found = list.some((c) => c.id === q.chapterId);
        // 正在刪除、已經刪除的筆記不算（第二輪複查：等的時候刪掉了，開到不存在的筆記）
        const notes = found && q.noteId ? (await listNotes(store, q.chapterId)).filter((n) => !removingNotes.current.has(n.id)) : [];
        if (linkTicket !== linkSeq.current || !valid()) return;
        if (!found || (q.noteId && !notes.some((n) => n.id === q.noteId))) throw new Error(t("quick.linkMissing"));
        openQuick(q.noteId ? { kind: "note", chapterId: q.chapterId, noteId: q.noteId } : { kind: "chapter", id: q.chapterId });
        // 讀不到清單也一樣：已經不是最後點的那一次、畫面換了，就不報錯（第四輪複查）
      })().catch((e: unknown) => linkTicket === linkSeq.current && valid() && setError((e as Error).message));
      return;
    }
    const link = parseGoLink(href);
    const p = link && projects?.find((x) => x.id === link.projectId);
    const next = link && parseNavKey(link.code);
    if (!p?.pack || !next || !targetExists(p.pack, next)) {
      setError(t("mentor.linkMissing"));
      return;
    }
    setMentor(null);
    setQuick(null);
    if (p.id !== currentId) {
      setCurrentId(p.id);
      setAttempts(null);
      void touchProject(store, p.id);
    }
    setTarget(next);
    const keys = new Set(ancestorKeys(next));
    if (next.kind !== "project") keys.add(navKey(next));
    setExpanded(keys);
    closeDrawer();
    if (next.kind !== "project") rememberNav(p.id, navKey(next));
  };

  const confirmDeleteConversation = async (id: string) => {
    const isCurrent = mentor?.kind === "conversation" && mentor.id === id;
    // 這個對話真的開著：先停止它的存檔（確認時就取 handle，之後畫面換了也不會停錯）
    const h = handleFor((o) => o.kind === "conversation" && o.id === id);
    // 正在等存檔、要切到這則對話的請求：刪除開始後就不切過去（第 66 輪審查）
    removingConversations.current.add(id);
    let removed = false;
    setBusy(true);
    try {
      // 刪除失敗時對話的畫面恢復存檔（第 59 輪審查：原本一直停用存檔，還能編輯，關窗也不問）
      noteLeftover(await deleteWithView(h, () => deleteConversation(store, id)));
      removed = true;
    } catch (e) {
      showDeleteNotice(toError(e).message);
    } finally {
      // 刪掉了就一直不能切過去（之後重讀清單失敗、清單還是舊的也一樣）；沒刪成才恢復
      if (!removed) {
        removingConversations.current.delete(id);
        // 再讀一次清單把它放回去：刪除進行中讀回來的清單已經把它藏起來，不重讀就一直停在「載入中」（第 66 輪審查）
        void reloadConversations().catch((e: unknown) => setError((e as Error).message));
      }
      setBusy(false);
      setDialog(null);
    }
    if (!removed) return;
    // 刪好了：先從畫面上的清單拿掉，重讀清單失敗也一樣（第 66 輪審查：原本重讀失敗時，停止存檔的白板留在畫面上還能寫，
    // 寫的字存不下來）。開著的那則不再顯示它的白板（畫面先顯示「載入中」，不會露出底下的課程白板）
    conversationsRef.current = conversationsRef.current.filter((c) => c.id !== id);
    setConversations((cs) => cs.filter((c) => c.id !== id));
    // 刪掉的是開著的那則：排在切換的佇列裡再換走，前面還在等存檔的切換先做完（原本直接換到最上面那則，
    // 打開了還沒確定的新對話，原本的請求接著把它拿掉）；已經被換走就不動；讀不到清單也照樣換走
    const after = isCurrent
      ? inMentorChain(() =>
          leaveDeletedConversation(
            { reload: reloadConversations, listed: listedConversation },
            id,
            () => shownConversation.current,
            (next) => {
              shownConversation.current = next;
              setMentor(next ? { kind: "conversation", id: next } : null);
            },
            () => conversationsRef.current,
          ),
        )
      : reloadConversations().then(() => undefined);
    void after.catch((e: unknown) => setError((e as Error).message));
  };

  const currentConversation = mentor?.kind === "conversation" ? conversations.find((c) => c.id === mentor.id) : undefined;

  // ---- 快速學習（SPEC §8.4）----
  /**
   * 正在刪除、已經刪除的章節與筆記：讀回來的清單不放回去；章節清單照開始讀的順序放上去，比較早開始讀的晚回來不蓋掉
   * （第一輪複查：刪除前開始讀的清單比較晚回來，已刪的章節又出現在左欄；做法和總導師的對話清單一樣）
   */
  const removingChapters = useRef(new Set<string>());
  const removingNotes = useRef(new Set<string>());
  const [chapterList] = useState(() =>
    listApplier<ChapterMeta>(
      () => removingChapters.current,
      (list) => {
        setChapters(list);
        setChaptersReady(true);
      },
    ),
  );
  const reloadChapters = useCallback(async () => {
    const seq = chapterList.start();
    await ready;
    return chapterList.finish(seq, await listChapters(store));
  }, [ready, store, chapterList]);
  useEffect(() => {
    void reloadChapters().catch((e: unknown) => setError((e as Error).message));
  }, [reloadChapters]);

  /** 畫面上是哪一章（重讀筆記清單的結果只放到它還在畫面上的時候） */
  const shownChapter = useRef<string | null>(null);
  useLayoutEffect(() => {
    shownChapter.current = quickChapterId;
  }, [quickChapterId]);
  /** 筆記清單：照開始讀的順序放上去（比較早開始讀的晚回來不蓋掉），只放到那一章還在畫面上的時候；刪掉的不放回去 */
  const notesRead = useRef({ started: 0, applied: 0 });
  const readQuickNotes = async (chapterId: string, still: () => boolean = () => true) => {
    const seq = ++notesRead.current.started;
    await ready;
    const list = (await listNotes(store, chapterId)).filter((n) => !removingNotes.current.has(n.id));
    if (still() && seq > notesRead.current.applied && shownChapter.current === chapterId) {
      notesRead.current.applied = seq;
      setQuickNotes({ chapterId, list });
    }
    return list;
  };
  const reloadQuickNotes = (chapterId: string) => readQuickNotes(chapterId);
  // 換章節時讀筆記清單與評分紀錄
  useEffect(() => {
    if (!quickChapterId) return;
    let cancelled = false;
    setQuickNotes((cur) => (cur?.chapterId === quickChapterId ? cur : null));
    readQuickNotes(quickChapterId, () => !cancelled).catch((e: unknown) => !cancelled && setError((e as Error).message));
    loadQuickRecords(store, quickChapterId)
      .then((list) => !cancelled && setQuickRecords({ chapterId: quickChapterId, list }))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [ready, store, quickChapterId]);
  /** 筆記 id → 最近一次的分數 */
  const quickScores = useMemo(() => {
    const m = new Map<string, number>();
    if (quickRecords && quickRecords.chapterId === quickChapterId) for (const r of quickRecords.list) if (r.source === "quick") m.set(r.nodePath, r.score);
    return m;
  }, [quickRecords, quickChapterId]);

  /** 最近一次點的連結（followLink） */
  const linkSeq = useRef(0);

  /** 打開快速學習的某個畫面（使用者點了左欄、連結）：關掉總導師、已移除的節點。AI 工作中不能切換 */
  const openQuick = (next: QuickTarget) => {
    if (aiBusyRef.current) return;
    setMentor(null);
    setOrphanOpen(null);
    setQuick(next);
    closeDrawer();
  };

  /** 「⚡ 快速學習」：打開首頁（說明、章節清單） */
  const openQuickHome = () => {
    openQuick({ kind: "home" });
    void reloadChapters().catch((e: unknown) => setError((e as Error).message));
  };

  /** ＋ 新章節：建立後打開它的主頁 */
  const creatingQuick = useRef(false);
  const newChapter = async () => {
    if (aiBusyRef.current || creatingQuick.current) return;
    const valid = switchGuard();
    creatingQuick.current = true;
    try {
      const c = await createChapter(store);
      await reloadChapters();
      if (valid()) openQuick({ kind: "chapter", id: c.id });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      creatingQuick.current = false;
    }
  };

  /** ＋ 新筆記：建立後打開它 */
  const newNote = async (chapterId: string) => {
    if (aiBusyRef.current || creatingQuick.current) return;
    const valid = switchGuard();
    creatingQuick.current = true;
    try {
      const n = await createNote(store, chapterId);
      await reloadQuickNotes(chapterId);
      if (valid()) openQuick({ kind: "note", chapterId, noteId: n.id });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      creatingQuick.current = false;
    }
  };

  const confirmDeleteChapter = async (id: string) => {
    const isCurrent = quickChapterId === id;
    // 這一章的筆記或主頁開著：先停止它的存檔（確認時就取 handle，之後畫面換了也不會停錯）
    const h = handleFor((o) => (o.kind === "quickNote" || o.kind === "quickChapter") && o.chapterId === id);
    // 刪除開始後讀回來的清單不放回這一章（刪掉了就一直不放；沒刪成才拿掉）
    removingChapters.current.add(id);
    setBusy(true);
    try {
      noteLeftover(await deleteWithView(h, () => deleteChapter(store, id), true));
      forgetIntroDraft(id);
      setChapters((cs) => cs.filter((c) => c.id !== id));
      if (isCurrent) {
        setQuick((cur) => (cur && cur.kind !== "home" ? { kind: "home" } : cur));
        setQuickNotes(null);
      }
      void reloadChapters().catch((e: unknown) => setError((e as Error).message));
    } catch (e) {
      removingChapters.current.delete(id);
      void reloadChapters().catch(() => undefined);
      showDeleteNotice(toError(e).message);
    } finally {
      setBusy(false);
      setDialog(null);
    }
  };

  const confirmDeleteNote = async (chapterId: string, id: string) => {
    const isCurrent = quick?.kind === "note" && quick.noteId === id;
    const h = handleFor((o) => o.kind === "quickNote" && o.noteId === id);
    removingNotes.current.add(id);
    setBusy(true);
    try {
      noteLeftover(await deleteWithView(h, () => deleteNote(store, chapterId, id)));
      setQuickNotes((cur) => (cur?.chapterId === chapterId ? { chapterId, list: cur.list.filter((n) => n.id !== id) } : cur));
      // 刪掉的是開著的筆記：回到章節主頁
      if (isCurrent) setQuick({ kind: "chapter", id: chapterId });
      void reloadQuickNotes(chapterId).catch((e: unknown) => setError((e as Error).message));
    } catch (e) {
      removingNotes.current.delete(id);
      void reloadQuickNotes(chapterId).catch(() => undefined);
      showDeleteNotice(toError(e).message);
    } finally {
      setBusy(false);
      setDialog(null);
    }
  };

  const currentChapter = quickChapterId ? chapters.find((c) => c.id === quickChapterId) : undefined;
  const currentQuickNote = quick?.kind === "note" && quickNotes?.chapterId === quick.chapterId ? quickNotes.list.find((n) => n.id === quick.noteId) : undefined;

  /**
   * 匯出前先把還沒存的內容全部存好（目前這一刷含打字中的內容、剛才離開沒存成功的白板），才不會讀到舊檔；
   * 和關窗前同一套（第 57 輪審查：原本存一次畫面、重存一次就匯出，白板還沒讀完時畫面接手的新行沒存，匯出少了它）
   */
  const flushNow = async () => {
    const problem = await saveEverything(saveAll);
    if (problem) throw new Error(`還有內容沒存好，所以先不匯出（避免匯出舊的內容）：${problem}`);
  };

  /** 匯出的範圍：快速學習的章節或筆記、總導師的對話、已移除的節點的某一刷，或專案裡選取的節點 */
  const quickExport: ExportSource | null = currentChapter
    ? currentQuickNote
      ? {
          title: currentChapter.name,
          scope: `${t("quick.side")}：${currentChapter.name} › ${currentQuickNote.name}`,
          prepare: flushNow,
          collect: () => collectQuick(store, currentChapter, currentQuickNote.id),
          wider: { label: t("quick.exportChapter"), scope: `${t("quick.side")}：${currentChapter.name}`, collect: () => collectQuick(store, currentChapter) },
        }
      : quick?.kind === "chapter"
        ? { title: currentChapter.name, scope: `${t("quick.side")}：${currentChapter.name}`, prepare: flushNow, collect: () => collectQuick(store, currentChapter) }
        : null
    : null;
  const exportSource: ExportSource | null = quick ? quickExport : orphanOpen && current && pack
    ? {
        title: pack.title,
        scope: `${t("orphan.short")}：${orphanOpen.o.label} › ${orphanOpen.attempt.name}`,
        prepare: flushNow,
        collect: async () => (await import("../export/run")).collectOrphan(store, current.id, pack.title, orphanOpen.o, await loadRecords(store, current.id), orphanOpen.attempt.id),
        wider: {
          label: t("orphan.allAttempts"),
          scope: `${t("orphan.short")}：${orphanOpen.o.label}`,
          collect: async () => (await import("../export/run")).collectOrphan(store, current.id, pack.title, orphanOpen.o, await loadRecords(store, current.id)),
        },
      }
    : currentConversation
    ? { title: t("mentor.name"), scope: `${t("mentor.name")}：${currentConversation.name}`, prepare: flushNow, collect: () => collectConversation(store, currentConversation) }
    : !mentor && current && pack && index
      ? {
          title: pack.title,
          scope: scopeLabel(pack, target, index),
          prepare: flushNow,
          collect: async () => (await import("../export/run")).collectAttempts(store, current.id, pack, index, target, await loadRecords(store, current.id)),
          // 選到某一刷時，也可以改成匯出這份教學筆記（或這一題）的所有刷
          ...(sessionOfTarget(target) && (target.kind === "notes" || target.kind === "problem") && target.attempt
            ? (() => {
                const all = sessionTarget(sessionOfTarget(target)!);
                return {
                  wider: {
                    label: target.kind === "notes" ? t("export.allNotes") : t("export.allProblem"),
                    scope: scopeLabel(pack, all, index),
                    collect: async () => (await import("../export/run")).collectAttempts(store, current.id, pack, index, all, await loadRecords(store, current.id)),
                  },
                };
              })()
            : {}),
        }
      : null;

  // ---- AI：設定與同意 ----
  const ensureConsent = useCallback((): Promise<boolean> => {
    if (hasAiConsent(settingsRef.current)) return Promise.resolve(true);
    consentPending.current ??= new Promise<boolean>((resolve) => setConsentAsk(() => resolve));
    return consentPending.current;
  }, []);

  const answerConsent = (ok: boolean) => {
    const resolve = consentAsk;
    setConsentAsk(null);
    consentPending.current = null;
    if (ok) {
      const s = { ...settingsRef.current, aiConsent: true, consentBaseUrl: settingsRef.current.baseUrl };
      updateSettingsRef(s);
      setSettings(s);
      saveSettings(s);
    }
    resolve?.(ok);
  };

  const connect = useCallback(
    async (signal: AbortSignal, purpose: string): Promise<AiConnection> => {
      if (!(await ensureConsent())) throw new ConsentDeclinedError(purpose);
      if (signal.aborted) throw new DOMException("已取消", "AbortError");
      const s = settingsRef.current;
      const apiKey = effectiveApiKey(s, devKeyRef.current);
      if (!hasAiConsent(s)) throw new ConsentDeclinedError(purpose);
      if (!apiKey) throw new Error(t("chat.noKey"));
      // 每一個請求送出前、結果回來後都再檢查一次：撤回同意（即使之後又同意）、換了網址或金鑰，這一輪就停止、結果不採用
      const epoch = aiEpoch.current;
      const guard = () => {
        const now = settingsRef.current;
        if (aiEpoch.current !== epoch || !hasAiConsent(now) || now.baseUrl !== s.baseUrl || effectiveApiKey(now, devKeyRef.current) !== apiKey) {
          throw new LlmError("AI 設定已變更或已撤回同意，已停止送出。");
        }
      };
      return { settings: s, llm: { apiKey, baseUrl: s.baseUrl, signal, guard } };
    },
    [ensureConsent],
  );

  const hasKey = !!effectiveApiKey(settings, devKey);
  const ai: AiAccess = useMemo(
    () => ({ hasKey, settings, connect, openSettings: () => setDialog({ kind: "settings" }) }),
    [hasKey, settings, connect],
  );

  const sessionSupport = {
    attempts,
    scores: scores.bySession,
    ai,
    onBusyChange: (b: boolean) => {
      aiBusyRef.current = b;
      setAiBusy(b);
    },
    onHandle: (h: SessionHandle | null) => {
      sessionHandle.current = h;
    },
    onAssessed: (r: AssessmentRecord) => setRecords((cur) => [...cur, r]),
  };

  return (
    <div className={`app app-shell ${drawer ? "drawer-menu" : ""} ${sideCollapsed ? "side-collapsed" : ""}`}>
      <BreakReminder settings={settings} aiBusy={aiBusy} />
      <AppSidebar
        projects={projects ?? []}
        currentId={currentId}
        tree={tree}
        selectedKey={mentor || orphanOpen || quick ? "" : navKey(target)}
        orphans={{
          list: orphans,
          active: orphanOpen ? `${orphanOpen.o.label}@${orphanOpen.attempt.id}` : undefined,
          onSelect: (o, a) => {
            if (aiBusyRef.current) return;
            setMentor(null);
            setQuick(null);
            setOrphanOpen({ o, attempt: a });
            closeDrawer();
          },
        }}
        expanded={expanded}
        locked={aiBusy}
        onToggle={toggle}
        onNavigate={navigate}
        onSelectProject={selectProject}
        onNewAttempt={(s) => void newAttempt(s)}
        onRenameAttempt={(s, id, name) => void renameAttemptIn(s, id, name)}
        onDeleteAttempt={(s, id, name) => !aiBusyRef.current && setDialog({ kind: "deleteAttempt", session: s, id, name })}
        onDeleteProject={(p) => !aiBusyRef.current && setDialog({ kind: "delete", project: p })}
        onImport={() => {
          setDialog({ kind: "import" });
          closeDrawer();
        }}
        onSettings={() => {
          setDialog({ kind: "settings" });
          closeDrawer();
        }}
        onExport={
          exportSource
            ? () => {
                void sessionHandle.current?.flush().catch(() => undefined);
                setDialog({ kind: "export" });
                closeDrawer();
              }
            : undefined
        }
        mentor={{
          active: mentor ? (mentor.kind === "profile" ? "profile" : mentor.id) : null,
          conversations,
          onOpen: () => void openMentor(),
          onProfile: () => {
            if (aiBusyRef.current) return;
            setOrphanOpen(null);
            setQuick(null);
            setMentor({ kind: "profile" });
            closeDrawer();
          },
          onSelect: (id: string) => void openConversation(id).catch((e: unknown) => setError((e as Error).message)),
          onNew: () => void newConversation(),
          onRename: (id, name) => void renameConversation(store, id, name).then(reloadConversations).catch((e: unknown) => setError((e as Error).message)),
          onDelete: (id, name) => !aiBusyRef.current && setDialog({ kind: "deleteConversation", id, name }),
        }}
        quick={{
          active: quick,
          chapters,
          notes: quickNotes,
          scores: quickScores,
          onOpen: openQuickHome,
          onChapter: (id) => openQuick({ kind: "chapter", id }),
          onNote: (chapterId, noteId) => openQuick({ kind: "note", chapterId, noteId }),
          onNewChapter: () => void newChapter(),
          onNewNote: (chapterId) => void newNote(chapterId),
          onRenameChapter: (id, name) => void renameChapter(store, id, name).then(reloadChapters).catch((e: unknown) => setError((e as Error).message)),
          onDeleteChapter: (id, name) => !aiBusyRef.current && setDialog({ kind: "deleteChapter", id, name }),
          onRenameNote: (chapterId, id, name) =>
            void renameNote(store, chapterId, id, name)
              .then(() => reloadQuickNotes(chapterId))
              .catch((e: unknown) => setError((e as Error).message)),
          onDeleteNote: (chapterId, id, name) => !aiBusyRef.current && setDialog({ kind: "deleteNote", chapterId, id, name }),
        }}
        onHome={() => {
          if (aiBusyRef.current) return;
          setMentor(null);
          setQuick(null);
          setOrphanOpen(null);
          setCurrentId(null);
          setTarget(HOME);
          closeDrawer();
        }}
        onClose={closeDrawer}
        onCollapse={() => toggleSide(true)}
      />
      <PaneDivider which="side" />
      {drawer && <div className="drawer-backdrop" onClick={closeDrawer} />}
      <main className="main-pane">
        {sideCollapsed && (
          <button type="button" className="side-expand" onClick={() => toggleSide(false)} title="展開左欄" aria-label="展開左欄">
            »
          </button>
        )}
        <div className="mobile-bar">
          <button type="button" className="icon-btn" onClick={() => setDrawer(true)} aria-label={t("app.menu")}>
            ☰
          </button>
          <span className="mobile-title">{pack?.title ?? t("app.name")}</span>
        </div>
        {store.kind === "memory" && <div className="storage-banner notice">{t("app.storageMemory")}</div>}
        {error && (
          <div className="storage-banner error" role="alert">
            <span>⚠ {error}</span>
            <button type="button" className="btn small" onClick={() => setError(null)}>
              {t("common.ok")}
            </button>
          </div>
        )}
        {deleteNotice && (
          <div className="storage-banner error" role="alert">
            <span>⚠ {deleteNotice}</span>
            <button type="button" className="btn small" onClick={() => showDeleteNotice(null)}>
              {t("common.ok")}
            </button>
          </div>
        )}
        {orphanOpen && current ? (
          <OrphanView key={`${orphanOpen.o.label}@${orphanOpen.attempt.id}`} store={store} projectId={current.id} session={orphanOpen.o.ref} attempt={orphanOpen.attempt} label={orphanOpen.o.label} />
        ) : mentor?.kind === "profile" ? (
          <ProfileEditor store={store} />
        ) : currentConversation ? (
          <MentorView
            key={currentConversation.id}
            store={store}
            conversation={currentConversation}
            ai={ai}
            projects={[...(projects ?? []).filter((p) => p.pack).map((p) => ({ id: p.id, title: p.pack!.title })), ...chapters.map((c) => ({ id: `quick/${c.id}`, title: `⚡ ${c.name}` }))]}
            autoRun={mentorAuto?.id === currentConversation.id ? mentorAuto : undefined}
            onAutoRunDone={() => setMentorAuto(null)}
            onBusyChange={sessionSupport.onBusyChange}
            onHandle={sessionSupport.onHandle}
            onLink={followLink}
            onReport={mentorReport}
          />
        ) : quick ? (
          <QuickView
            store={store}
            target={quick}
            chapters={chapters}
            chaptersReady={chaptersReady}
            notes={quickNotes && quickNotes.chapterId === quickChapterId ? quickNotes.list : null}
            scores={quickScores}
            ai={ai}
            locked={aiBusy}
            onBusyChange={sessionSupport.onBusyChange}
            onHandle={sessionSupport.onHandle}
            onAssessed={(r) => setQuickRecords((cur) => (cur && cur.chapterId === r.projectId ? { ...cur, list: [...cur.list, r] } : cur))}
            onNotesChanged={(chapterId) => void reloadQuickNotes(chapterId).catch((e: unknown) => setError((e as Error).message))}
            onOpen={openQuick}
            onNewChapter={() => void newChapter()}
            onNewNote={(chapterId) => void newNote(chapterId)}
            onRenameChapter={(id, name) => void renameChapter(store, id, name).then(reloadChapters).catch((e: unknown) => setError((e as Error).message))}
            onDeleteChapter={(id, name) => !aiBusyRef.current && setDialog({ kind: "deleteChapter", id, name })}
          />
        ) : mentor?.kind === "conversation" ? (
          // 總導師指著一則清單上沒有的對話（剛刪掉、正要換到別則）：先顯示「載入中」，不露出底下的課程白板
          // （第 66 輪審查：在那裡開始的 AI 回合會被接著的換走中止）
          <p className="loading">{t("app.loading")}</p>
        ) : projects === null ? (
          <p className="loading">{t("app.loading")}</p>
        ) : current && pack ? (
          <ProjectView
            key={current.id}
            store={store}
            project={current}
            pack={pack}
            index={index}
            target={target}
            session={sessionSupport}
            onNavigate={navigate}
            onStart={start}
            onDelete={() => setDialog({ kind: "delete", project: current })}
            semantic={semantic}
          />
        ) : current ? (
          // 學習包讀不到（匯入未完成、檔案損壞）：封面頁會顯示原因與刪除按鈕
          <ProjectCover store={store} project={current} onStart={() => undefined} onDelete={() => setDialog({ kind: "delete", project: current })} />
        ) : (
          <div className="page home">
            <h1 className="page-title">{t("home.title")}</h1>
            <p>{t("home.body")}</p>
            <button type="button" className="btn primary" onClick={() => setDialog({ kind: "import" })}>
              {t("home.import")}
            </button>
          </div>
        )}
      </main>

      {dialog?.kind === "import" && (
        <ImportPackDialog
          store={store}
          initialFiles={dialog.files}
          onClose={() => setDialog(null)}
          onDone={(p) => {
            setDialog(null);
            void refresh().then(() => selectProject(p.id));
            // 開啟語意搜尋時，匯入或更新學習包後在背景建立索引（SPEC §12.8）
            // 更新學習包時：舊版的工作停下來，再用新版重建
            if (semantic && p.pack) void restartPackIndex(store, p.id, p.pack, semantic);
          }}
        />
      )}
      {dialog?.kind === "settings" && (
        <SettingsDialog
          settings={settings}
          devKey={devKey}
          hasDevKey={!!devKey}
          aiBusy={aiBusy}
          onSave={(s) => {
            // 改了金鑰、網址或同意：停止進行中的 AI 工作（使用者已在設定視窗確認）
            if (aiBusyRef.current && aiAccessChanged(settingsRef.current, s)) sessionHandle.current?.stop();
            // 換了 API 網址、金鑰或撤回同意：進行中的 AI 請求在送出下一個請求前會停止（見 connect 的 guard）
            const keyChanged = s.apiKey !== settingsRef.current.apiKey;
            const embeddingKeyChanged = s.semanticKey !== settingsRef.current.semanticKey;
            const rerankKeyChanged = s.rerankKey !== settingsRef.current.rerankKey;
            const asrKeyChanged = s.asrKey !== settingsRef.current.asrKey;
            const proofKeyChanged = s.proofKey !== settingsRef.current.proofKey;
            const ttsKeyChanged = s.ttsKey !== settingsRef.current.ttsKey;
            // 語音辨識、校稿的服務（updateSettingsRef 裡）：撤回同意或換了服務時，送到一半的請求立刻中止、結果不採用
            updateSettingsRef(s);
            // 撤回向量服務的同意、關閉或換了服務：進行中的索引工作立刻停止，不等畫面更新
            setCurrentSemantic(semanticConfig(s));
            saveSettings(s);
            setSettings(s);
            setDialog(null);
            if (keyChanged) void storeApiKey(s.apiKey).catch((e: unknown) => setError(`儲存金鑰失敗：${(e as Error).message}`));
            if (embeddingKeyChanged) void storeEmbeddingKey(s.semanticKey).catch((e: unknown) => setError(`儲存向量服務的金鑰失敗：${(e as Error).message}`));
            if (rerankKeyChanged) void storeRerankKey(s.rerankKey).catch((e: unknown) => setError(`儲存 Rerank 服務的金鑰失敗：${(e as Error).message}`));
            if (asrKeyChanged) void storeAsrKey(s.asrKey).catch((e: unknown) => setError(`儲存語音辨識服務的金鑰失敗：${(e as Error).message}`));
            if (ttsKeyChanged) void storeTtsKey(s.ttsKey).catch((e: unknown) => setError(`儲存朗讀服務的金鑰失敗：${(e as Error).message}`));
            if (proofKeyChanged) void storeProofKey(s.proofKey).catch((e: unknown) => setError(`儲存校稿服務的金鑰失敗：${(e as Error).message}`));
          }}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === "export" && exportSource && <ExportDialog source={exportSource} onClose={() => setDialog(null)} />}
      {dialog?.kind === "deleteConversation" && (
        <ConfirmDialog
          title={t("mentor.deleteTitle")}
          message={t("mentor.deleteBody", { name: dialog.name })}
          confirmLabel={t("common.delete")}
          danger
          busy={busy}
          onCancel={() => setDialog(null)}
          onConfirm={() => void confirmDeleteConversation(dialog.id)}
        />
      )}
      {dialog?.kind === "delete" && (
        <ConfirmDialog
          title={t("cover.deleteTitle")}
          message={t("cover.deleteBody", { title: dialog.project.pack?.title ?? dialog.project.id })}
          confirmLabel={t("common.delete")}
          danger
          busy={busy}
          onCancel={() => setDialog(null)}
          onConfirm={async () => {
            const id = dialog.project.id;
            const isCurrent = id === currentId;
            // 這個專案的某一刷正開著（從左欄刪除時可能發生）：和刪除正在看的那一刷一樣，先存好最新的內容，
            // 再讓白板停止存檔——否則刪除後關閉白板時，被擋下的最後一筆會留成待存稿，重新匯入後又被寫回。
            // 依 handle 的所屬判斷（總導師開著時不會停掉總導師），確認時就取一次（等存檔時畫面換了也不會停錯）
            const h = handleFor((o) => o.kind === "attempt" && o.projectId === id);
            setBusy(true);
            try {
              const result = await deleteWithView(
                h,
                () => {
                  cancelPackIndex(id);
                  return deleteProject(store, id);
                },
                true,
              );
              noteLeftover(result);
              if (isCurrent) {
                setCurrentId(null);
                setTarget(HOME);
                await refresh();
              } else {
                // 刪的是別的專案：只從清單拿掉這一筆。不重讀整份清單——目前專案的資料物件不變，
                // 索引不會重新載入，白板、對話草稿與復原紀錄都留著
                setProjects((ps) => ps?.filter((p) => p.id !== id) ?? ps);
              }
              setDialog(null);
            } catch (e) {
              // 刪除失敗：專案還在，畫面已經恢復存檔（deleteWithView；第 59 輪審查：原本重新載入這一刷，
              // 還沒存好的新行跟著丟掉，等著關窗的也看不到它）
              showDeleteNotice(toError(e).message);
            } finally {
              setBusy(false);
            }
          }}
        />
      )}
      {dialog?.kind === "deleteChapter" && (
        <ConfirmDialog
          title={t("quick.deleteChapterTitle")}
          message={t("quick.deleteChapterBody", { name: dialog.name })}
          confirmLabel={t("common.delete")}
          danger
          busy={busy}
          onCancel={() => setDialog(null)}
          onConfirm={() => void confirmDeleteChapter(dialog.id)}
        />
      )}
      {dialog?.kind === "deleteNote" && (
        <ConfirmDialog
          title={t("quick.deleteNoteTitle")}
          message={t("quick.deleteNoteBody", { name: dialog.name })}
          confirmLabel={t("common.delete")}
          danger
          busy={busy}
          onCancel={() => setDialog(null)}
          onConfirm={() => void confirmDeleteNote(dialog.chapterId, dialog.id)}
        />
      )}
      {dialog?.kind === "deleteAttempt" && (
        <ConfirmDialog
          title={t("tree.deleteTitle")}
          message={t("tree.deleteBody", { name: dialog.name })}
          confirmLabel={t("common.delete")}
          danger
          busy={busy}
          onCancel={() => setDialog(null)}
          onConfirm={() => void confirmDeleteAttempt(dialog.session, dialog.id)}
        />
      )}
      {closeAsk && (
        <ConfirmDialog
          title={t("app.closeUnsavedTitle")}
          message={t("app.closeUnsaved", { message: closeAsk.message })}
          confirmLabel={t("app.closeDiscard")}
          cancelLabel={t("app.closeWait")}
          danger
          onCancel={() => closeAsk.answer(false)}
          onConfirm={() => closeAsk.answer(true)}
        />
      )}
      {consentAsk && <ConsentDialog baseUrl={settings.baseUrl} onClose={() => answerConsent(false)} onAgree={() => answerConsent(true)} />}
    </div>
  );
}
