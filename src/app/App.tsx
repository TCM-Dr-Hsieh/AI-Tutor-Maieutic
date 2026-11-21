/**
 * AI-Tutor-Maieutic 主程式。
 * 檢查點 1：專案清單、匯入學習包、專案封面、設定。
 * 檢查點 2：專案樹、麵包屑、講義、教學影片。
 * 檢查點 3：教學筆記與經典題目的 session（白板＋AI 家教、多刷）、評分與「已完成(n)」。
 * M3 檢查點 6：學習總導師（左欄最上方；對話、學習者畫像、跳到節點的連結）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import ConsentDialog from "../components/ConsentDialog";
import SettingsDialog from "../components/SettingsDialog";
import { LlmError } from "../agent/openrouter";
import { t } from "../i18n";
import { aiAccessChanged, DEFAULT_SETTINGS, effectiveApiKey, hasAiConsent, isDefaultEndpoint, loadDevKey, loadSettings, saveSettings, semanticConfig, type Settings } from "../lib/settings";
import { cancelPackIndex, restartPackIndex, setCurrentSemantic } from "../session/indexJobs";
import { applyAppearance } from "../lib/theme";
import { loadSettingsWithKey, storeApiKey, storeEmbeddingKey } from "../lib/secrets";
import { filesFromZip } from "../pack/sources";
import type { PackFiles } from "../pack/validate";
import { loadProjectIndex } from "../projects/projectIndex";
import { deleteProject, listProjects, setLastNav, touchProject, type ProjectInfo } from "../projects/projects";
import { latestScores, loadRecords, type AssessmentRecord } from "../session/analytics";
import { createAttempt, deleteAttempt, listAttempts, onLeftUnsaved, renameAttempt, saveLeftUnsaved, setLastAttempt } from "../session/attempts";
import { sessionKey, type AttemptMeta, type SessionRef } from "../session/types";
import { getStore } from "../storage";
import { ConsentDeclinedError, type AiAccess, type AiConnection } from "./ai";
import AppSidebar from "./AppSidebar";
import ConfirmDialog from "./ConfirmDialog";
import ExportDialog, { type ExportSource } from "./ExportDialog";
import { scopeLabel } from "../export/paths";
import MentorView from "../mentor/MentorView";
import OrphanView from "./OrphanView";
import { findOrphanSessions, type OrphanSession } from "../session/orphans";
import PaneDivider, { applyLayout, loadLayout, saveLayout } from "./PaneDivider";
import ProfileEditor from "../mentor/ProfileEditor";
import { parseGoLink } from "../mentor/data";
import { collectConversation } from "../mentor/export";
import { reportPrompt, type MentorAction } from "../mentor/prompt";
import {
  createConversation,
  deleteConversation,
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
  | { kind: "deleteConversation"; id: string; name: string };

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
  const [sessionNonce, setSessionNonce] = useState(0);
  const sessionHandle = useRef<SessionHandle | null>(null);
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
  };
  /** 同一個 session 同時只建立一次「第 1 刷」（開發模式的 StrictMode 會執行 effect 兩次） */
  const creating = useRef(new Map<string, Promise<AttemptMeta>>());
  /** 學習總導師：開著的對話或畫像（null = 在專案裡） */
  const [mentor, setMentor] = useState<MentorTarget | null>(null);
  const [conversations, setConversations] = useState<ConversationMeta[]>([]);
  /** 已移除的節點（SPEC §5.8）：清單，以及目前開著的那一刷 */
  const [orphans, setOrphans] = useState<OrphanSession[]>([]);
  const [orphanOpen, setOrphanOpen] = useState<{ o: OrphanSession; attempt: AttemptMeta } | null>(null);
  /** 📋 開的新對話：打開後自動送出的訊息 */
  const [mentorAuto, setMentorAuto] = useState<{ id: string; text: string; mode: MentorAction } | null>(null);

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
    void refresh();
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
      setOrphanOpen(null);
      retarget(next);
      closeDrawer();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [retarget],
  );

  // 選到 session（教學筆記、某一題）：讀各刷；沒有指定哪一刷就開上次那一刷，一刷都沒有就建立「第 1 刷」
  const targetKey = navKey(target);
  useEffect(() => {
    const s = sessionOfTarget(target);
    if (!currentId || !s) return;
    const want = target.kind === "notes" || target.kind === "problem" ? target.attempt : undefined;
    const key = sessionKey(s);
    let cancelled = false;
    (async () => {
      let { attempts: list, lastId } = await listAttempts(store, currentId, s);
      if (want && list.some((a) => a.id === want)) {
        if (cancelled) return;
        setAttempts({ key, list });
        if (lastId !== want) await setLastAttempt(store, currentId, s, want);
        return;
      }
      if (!list.length) {
        const ck = `${currentId}/${key}`;
        let p = creating.current.get(ck);
        if (!p) {
          p = createAttempt(store, currentId, s);
          creating.current.set(ck, p);
          void p.finally(() => creating.current.delete(ck));
        }
        const a = await p;
        list = [a];
        lastId = a.id;
      }
      if (cancelled) return;
      setAttempts({ key, list });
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
  const reloadAttempts = async (s: SessionRef) => {
    if (!currentId) return [];
    const { attempts: list } = await listAttempts(store, currentId, s);
    setAttempts({ key: sessionKey(s), list });
    return list;
  };

  /** 「＋ 新的一刷」進行中：連按時不要同時建立兩刷（兩次都讀到同一份清單，會蓋掉其中一刷） */
  const creatingAttempt = useRef(false);
  const newAttempt = async (s: SessionRef) => {
    if (!currentId || aiBusyRef.current || creatingAttempt.current) return;
    creatingAttempt.current = true;
    try {
      await sessionHandle.current?.flush();
      const a = await createAttempt(store, currentId, s);
      await reloadAttempts(s);
      navigate(sessionTarget(s, a.id));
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
      if (h) await h.discard();
      await deleteAttempt(store, projectId, s, id);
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
      setError((e as Error).message);
      if (h) setSessionNonce((n) => n + 1); // 刪除失敗：重新載入這一刷（恢復儲存）
      setDialog(null);
    } finally {
      setBusy(false);
    }
  };

  // ---- 學習總導師 ----
  const reloadConversations = useCallback(async () => {
    const r = await listConversations(store);
    setConversations(r.list);
    return r;
  }, [store]);

  useEffect(() => {
    void reloadConversations().catch((e: unknown) => setError((e as Error).message));
  }, [reloadConversations]);

  const openConversation = (id: string) => {
    if (aiBusyRef.current) return;
    setOrphanOpen(null);
    setMentor({ kind: "conversation", id });
    closeDrawer();
    void setLastConversation(store, id);
  };

  const creatingConversation = useRef(false);
  const newConversation = async (name?: string, auto?: { text: string; mode: MentorAction }) => {
    if (aiBusyRef.current || creatingConversation.current) return;
    creatingConversation.current = true;
    try {
      await sessionHandle.current?.flush();
      const c = await createConversation(store, name);
      await reloadConversations();
      setMentorAuto(auto ? { id: c.id, ...auto } : null);
      openConversation(c.id);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      creatingConversation.current = false;
    }
  };

  /** 點「🧭 學習總導師」：打開上次的對話；還沒有對話就開一個新的 */
  const openMentor = async () => {
    if (aiBusyRef.current) return;
    try {
      const { list, lastId } = await reloadConversations();
      if (!list.length) await newConversation();
      else openConversation(lastId ?? list[0].id);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  /** 📋：開一個新對話產生這個專案的報告（自動命名「<專案> 完整分析 11/18」） */
  const mentorReport = (projectId: string) => {
    const p = projects?.find((x) => x.id === projectId);
    const title = p?.pack?.title ?? projectId;
    void newConversation(reportName(title, shortDate(new Date())), { text: reportPrompt(title, projectId), mode: "report" });
  };

  /** 對話裡的連結 #go/<專案 id>/<節點代碼>：切到那個專案、跳到那個位置 */
  const followLink = (href: string) => {
    if (aiBusyRef.current) return;
    const link = parseGoLink(href);
    const p = link && projects?.find((x) => x.id === link.projectId);
    const next = link && parseNavKey(link.code);
    if (!p?.pack || !next || !targetExists(p.pack, next)) {
      setError(t("mentor.linkMissing"));
      return;
    }
    setMentor(null);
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
    setBusy(true);
    try {
      if (h) await h.discard();
      await deleteConversation(store, id);
      const { list } = await reloadConversations();
      if (isCurrent) setMentor(list.length ? { kind: "conversation", id: list[0].id } : null);
      setDialog(null);
    } catch (e) {
      setError((e as Error).message);
      setDialog(null);
    } finally {
      setBusy(false);
    }
  };

  const currentConversation = mentor?.kind === "conversation" ? conversations.find((c) => c.id === mentor.id) : undefined;

  /** 匯出前先把目前這一刷（含打字中的內容）存好，才不會讀到舊檔 */
  const flushNow = async () => {
    try {
      await sessionHandle.current?.flush();
    } catch (e) {
      throw new Error(`目前這一刷還沒存好，所以沒有匯出（避免匯出舊的內容）：${(e as Error).message}`);
    }
    // 剛才離開、最後的內容沒存成功的白板：先重存，存不成功就不匯出
    await saveLeftUnsaved(store);
  };

  /** 匯出的範圍：總導師的對話、已移除的節點的某一刷，或專案裡選取的節點 */
  const exportSource: ExportSource | null = orphanOpen && current && pack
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
    nonce: sessionNonce,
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
        selectedKey={mentor || orphanOpen ? "" : navKey(target)}
        orphans={{
          list: orphans,
          active: orphanOpen ? `${orphanOpen.o.label}@${orphanOpen.attempt.id}` : undefined,
          onSelect: (o, a) => {
            if (aiBusyRef.current) return;
            setMentor(null);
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
            setMentor({ kind: "profile" });
            closeDrawer();
          },
          onSelect: openConversation,
          onNew: () => void newConversation(),
          onRename: (id, name) => void renameConversation(store, id, name).then(reloadConversations).catch((e: unknown) => setError((e as Error).message)),
          onDelete: (id, name) => !aiBusyRef.current && setDialog({ kind: "deleteConversation", id, name }),
        }}
        onHome={() => {
          if (aiBusyRef.current) return;
          setMentor(null);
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
            projects={(projects ?? []).filter((p) => p.pack).map((p) => ({ id: p.id, title: p.pack!.title }))}
            autoRun={mentorAuto?.id === currentConversation.id ? mentorAuto : undefined}
            onAutoRunDone={() => setMentorAuto(null)}
            onBusyChange={sessionSupport.onBusyChange}
            onHandle={sessionSupport.onHandle}
            onLink={followLink}
            onReport={mentorReport}
          />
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
            updateSettingsRef(s);
            // 撤回向量服務的同意、關閉或換了服務：進行中的索引工作立刻停止，不等畫面更新
            setCurrentSemantic(semanticConfig(s));
            saveSettings(s);
            setSettings(s);
            setDialog(null);
            if (keyChanged) void storeApiKey(s.apiKey).catch((e: unknown) => setError(`儲存金鑰失敗：${(e as Error).message}`));
            if (embeddingKeyChanged) void storeEmbeddingKey(s.semanticKey).catch((e: unknown) => setError(`儲存向量服務的金鑰失敗：${(e as Error).message}`));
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
              if (h) {
                await h.flush().catch(() => undefined);
                await h.discard();
              }
              cancelPackIndex(id);
              await deleteProject(store, id);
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
              setError((e as Error).message);
              // 刪除失敗：專案還在，重新載入這一刷（恢復存檔；內容在刪除前已經存好）
              if (h) setSessionNonce((n) => n + 1);
            } finally {
              setBusy(false);
            }
          }}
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
      {consentAsk && <ConsentDialog baseUrl={settings.baseUrl} onClose={() => answerConsent(false)} onAgree={() => answerConsent(true)} />}
    </div>
  );
}
