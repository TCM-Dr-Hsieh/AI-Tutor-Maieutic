/**
 * AI-Tutor-Maieutic 主程式（M2 檢查點 1）：專案清單、匯入學習包、專案封面、設定。
 * 章節樹、講義、session 等在後續檢查點加入。
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import SettingsDialog from "../components/SettingsDialog";
import { t } from "../i18n";
import { loadDevKey, loadSettings, saveSettings, type Settings } from "../lib/settings";
import { filesFromZip } from "../pack/sources";
import type { PackFiles } from "../pack/validate";
import { deleteProject, listProjects, touchProject, type ProjectInfo } from "../projects/projects";
import { getStore } from "../storage";
import AppSidebar from "./AppSidebar";
import ConfirmDialog from "./ConfirmDialog";
import ImportPackDialog from "./ImportPackDialog";
import ProjectCover from "./ProjectCover";
import "./app.css";

type Dialog = null | { kind: "import"; files?: PackFiles } | { kind: "settings" } | { kind: "delete"; project: ProjectInfo };

export default function App() {
  const store = useMemo(() => getStore(), []);
  const [projects, setProjects] = useState<ProjectInfo[] | null>(null);
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [settings, setSettings] = useState<Settings>(() => loadSettings());
  const [devKey, setDevKey] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [drawer, setDrawer] = useState(false);

  const refresh = useCallback(async () => {
    try {
      setProjects(await listProjects(store));
    } catch (e) {
      setError((e as Error).message);
      setProjects([]);
    }
  }, [store]);

  useEffect(() => {
    void refresh();
    void loadDevKey().then(setDevKey);
  }, [refresh]);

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

  const select = (id: string) => {
    setCurrentId(id);
    void touchProject(store, id);
  };

  const current = projects?.find((p) => p.id === currentId) ?? null;
  // 窄螢幕：左欄是抽屜，選了東西就收起來
  const closeDrawer = () => setDrawer(false);

  return (
    <div className={`app app-shell ${drawer ? "drawer-menu" : ""}`}>
      <AppSidebar
        projects={projects ?? []}
        currentId={currentId}
        onSelect={(id) => {
          select(id);
          closeDrawer();
        }}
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
          <span className="mobile-title">{current?.pack?.title ?? t("app.name")}</span>
        </div>
        {store.kind === "memory" && <div className="storage-banner notice">{t("app.storageMemory")}</div>}
        {error && <div className="storage-banner error">{error}</div>}
        {projects === null ? (
          <p className="loading">{t("app.loading")}</p>
        ) : current ? (
          <ProjectCover key={current.id} store={store} project={current} onDelete={() => setDialog({ kind: "delete", project: current })} />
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
            void refresh().then(() => select(p.id));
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
