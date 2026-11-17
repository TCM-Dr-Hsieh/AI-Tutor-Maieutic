/**
 * AI-Tutor-Maieutic 主程式。
 * 檢查點 1：專案清單、匯入學習包、專案封面、設定。
 * 檢查點 2：專案樹、麵包屑、講義、教學影片。
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import SettingsDialog from "../components/SettingsDialog";
import { t } from "../i18n";
import { loadDevKey, loadSettings, saveSettings, type Settings } from "../lib/settings";
import { filesFromZip } from "../pack/sources";
import type { PackFiles } from "../pack/validate";
import { loadProjectIndex } from "../projects/projectIndex";
import { deleteProject, listProjects, setLastNav, touchProject, type ProjectInfo } from "../projects/projects";
import { getStore } from "../storage";
import AppSidebar from "./AppSidebar";
import ConfirmDialog from "./ConfirmDialog";
import ImportPackDialog from "./ImportPackDialog";
import { ancestorKeys, buildTree, navKey, parseNavKey, targetExists, type NavTarget, type ProjectIndex } from "./nav";
import ProjectCover from "./ProjectCover";
import ProjectView from "./ProjectView";
import "./app.css";

type Dialog = null | { kind: "import"; files?: PackFiles } | { kind: "settings" } | { kind: "delete"; project: ProjectInfo };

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
  const [devKey, setDevKey] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [drawer, setDrawer] = useState(false);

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
  }, [refresh]);

  const current = projects?.find((p) => p.id === currentId) ?? null;
  const pack = current?.pack ?? null;

  // 換專案時讀取專案索引（哪些講有影片、題目標題）
  useEffect(() => {
    setIndex(null);
    if (!currentId || !pack) return;
    let cancelled = false;
    loadProjectIndex(store, currentId, pack)
      .then((ix) => !cancelled && setIndex(ix))
      .catch((e: unknown) => !cancelled && setError((e as Error).message));
    return () => {
      cancelled = true;
    };
  }, [store, currentId, pack]);

  const tree = useMemo(() => (pack && index ? buildTree(pack, index) : null), [pack, index]);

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

  /** 前往某個位置：只展開所在的路徑，並記住位置（「繼續上次的進度」）。 */
  const navigate = useCallback(
    (next: NavTarget) => {
      setTarget(next);
      const keys = new Set(ancestorKeys(next));
      if (next.kind !== "project") keys.add(navKey(next));
      setExpanded(keys);
      closeDrawer();
      if (currentId && next.kind !== "project") void setLastNav(store, currentId, navKey(next));
    },
    [currentId, store],
  );

  const selectProject = (id: string) => {
    setCurrentId(id);
    setTarget(HOME);
    setExpanded(new Set());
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

  return (
    <div className={`app app-shell ${drawer ? "drawer-menu" : ""}`}>
      <AppSidebar
        projects={projects ?? []}
        currentId={currentId}
        tree={tree}
        selectedKey={navKey(target)}
        expanded={expanded}
        onToggle={toggle}
        onNavigate={navigate}
        onSelectProject={selectProject}
        onImport={() => {
          setDialog({ kind: "import" });
          closeDrawer();
        }}
        onSettings={() => {
          setDialog({ kind: "settings" });
          closeDrawer();
        }}
        onHome={() => {
          setCurrentId(null);
          setTarget(HOME);
          closeDrawer();
        }}
        onClose={closeDrawer}
      />
      {drawer && <div className="drawer-backdrop" onClick={closeDrawer} />}
      <main className="main-pane">
        <div className="mobile-bar">
          <button type="button" className="icon-btn" onClick={() => setDrawer(true)} aria-label={t("app.menu")}>
            ☰
          </button>
          <span className="mobile-title">{pack?.title ?? t("app.name")}</span>
        </div>
        {store.kind === "memory" && <div className="storage-banner notice">{t("app.storageMemory")}</div>}
        {error && <div className="storage-banner error">{error}</div>}
        {projects === null ? (
          <p className="loading">{t("app.loading")}</p>
        ) : current && pack ? (
          <ProjectView
            key={current.id}
            store={store}
            project={current}
            pack={pack}
            index={index}
            target={target}
            onNavigate={navigate}
            onStart={start}
            onDelete={() => setDialog({ kind: "delete", project: current })}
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
          }}
        />
      )}
      {dialog?.kind === "settings" && (
        <SettingsDialog
          settings={settings}
          hasDevKey={!!devKey}
          onSave={(s) => {
            saveSettings(s);
            setSettings(s);
            setDialog(null);
          }}
          onClose={() => setDialog(null)}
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
            setBusy(true);
            try {
              await deleteProject(store, dialog.project.id);
              setCurrentId(null);
              setTarget(HOME);
              await refresh();
              setDialog(null);
            } catch (e) {
              setError((e as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        />
      )}
    </div>
  );
}
