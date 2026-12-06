// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 快速學習的章節主頁（SPEC §8.4.2）：名稱、科目與程度、課程簡介（自動存檔）、共用學習資源、學習筆記清單。
 *
 * 課程簡介停止打字 1 秒後存；離開、切到背景、關窗前也存（和白板一樣交出存檔 handle，關窗時等它存好）。
 * 讀不到原本的簡介時不能編輯（免得自動存檔蓋掉原本的內容）。
 * 每一次修改有號碼，比已經寫進去的新才寫；沒存成功的留成待存稿：還開著自己再試，離開了交給新打開的主頁或關窗前重存
 * （introSave.ts；第一輪複查：原本離開後舊頁面照樣重試，蓋掉新頁面存好的內容）。
 * 開啟語意搜尋時，共用資源下面是整章的語意搜尋索引（IndexPanel；共用資源改了、背景算完向量時重讀狀態；
 * 課程簡介停止存檔 5 秒後才重讀：重讀要讀整章的文字，邊打字邊重讀會卡（第一輪複查 P3）。筆記清單讀好才顯示，免得一打開就讀兩次）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { attachmentUi, savePending } from "../attach/browser";
import { checkFile } from "../attach/store";
import { attachmentLabel, classifyFile, pageRanges, type Attachment } from "../attach/types";
import { Vfs } from "../agent/vfs";
import { t, tOr } from "../i18n";
import { readLimit, semanticConfig } from "../lib/settings";
import { boardPdf, heicConverter } from "../pdf/boardPdf";
import { MAX_PDF_BYTES } from "../pdf/documents";
import { AppPython } from "../python/appTasks";
import { cacheAvailable as pythonAvailable } from "../python/cache";
import { loadQuickRecords } from "../session/analytics";
import { guardedEmbed } from "../session/indexJobs";
import { warmVectors } from "../session/semanticIndex";
import type { FileStore } from "../storage/fs";
import { WritesBlockedError } from "../storage/saveQueue";
import type { AiAccess } from "../app/ai";
import { nextIntroSeq, rememberIntro, saveIntro, takeIntroDraft } from "./introSave";
import type { SemanticConfig } from "../agent/semantic";
import { AttachmentViewer, KIND_ICON, type PendingFile } from "../app/ChatAttachments";
import ConfirmDialog from "../app/ConfirmDialog";
import IndexPanel, { type IndexTarget } from "../app/IndexPanel";
import type { SessionHandle } from "../app/SessionView";
import { RESOURCES_ROOT } from "./material";
import {
  appendResources,
  AUDIENCE_LIMIT,
  chapterDir,
  INTRO_LIMIT,
  listResources,
  NAME_LIMIT,
  readChapterSettings,
  readIntro,
  removeResource,
  saveChapterSettings,
  SUBJECTS,
  type ChapterMeta,
  type ChapterSettings,
  type QuickNoteMeta,
} from "./store";
import { chapterMount } from "./vfs";

/** 檔案大小：1 MB 以下用 KB */
const fileSize = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

type IntroState = { kind: "loading" } | { kind: "error"; message: string } | { kind: "ready" };

export default function ChapterHome(props: {
  store: FileStore;
  chapter: ChapterMeta;
  /** 這一章的筆記（讀取中是 null） */
  notes: QuickNoteMeta[] | null;
  /** 筆記 id → 最近一次的分數 */
  scores: Map<string, number>;
  ai: AiAccess;
  /** 語意搜尋的設定（沒有開啟、沒有同意時是 null：不顯示索引的區塊） */
  semantic?: SemanticConfig | null;
  /** AI 工作中：不能切換 */
  locked?: boolean;
  onRename(name: string): void;
  onOpenNote(id: string): void;
  onNewNote(): void;
  onDelete(): void;
  onHandle(h: SessionHandle | null): void;
}) {
  const { store, chapter } = props;
  const dir = chapterDir(chapter.id);
  const [state, setState] = useState<IntroState>({ kind: "loading" });
  const [intro, setIntro] = useState("");
  const [saveStatus, setSaveStatus] = useState<"saved" | "saving" | "dirty">("saved");
  const [notice, setNotice] = useState<string | null>(null);
  const [settings, setSettings] = useState<ChapterSettings | null>(null);
  const [audience, setAudience] = useState("");
  const [resources, setResources] = useState<Attachment[] | null>(null);
  const [importing, setImporting] = useState(false);
  const [viewing, setViewing] = useState<Attachment | null>(null);
  const [removing, setRemoving] = useState<Attachment | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  /** 語意搜尋索引要重讀狀態（課程簡介存好、共用資源改了、背景算完向量） */
  const [indexTick, setIndexTick] = useState(0);
  /** 課程簡介存好之後，等一下再重讀索引的狀態（一直在打字就一直延後） */
  const introIndexTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (introIndexTimer.current) clearTimeout(introIndexTimer.current);
    },
    [],
  );
  const indexTarget = useMemo<IndexTarget>(() => ({ kind: "quick", chapter: { id: chapter.id, name: chapter.name } }), [chapter.id, chapter.name]);

  const introRef = useRef("");
  /** 目前這一份簡介的號碼（introSave.ts） */
  const seqRef = useRef(0);
  const dirty = useRef(false);
  const discarded = useRef(false);
  /** 這個頁面已經離開：存不成功時不自己重試 */
  const closed = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastJob = useRef<Promise<void> | null>(null);
  const saveCount = useRef(0);
  const appPython = useRef<AppPython | null>(null);
  const ui = useMemo(() => attachmentUi(store, dir), [store, dir]);
  useEffect(() => () => ui.dispose(), [ui]);
  useEffect(
    () => () => {
      appPython.current?.close();
      appPython.current = null;
    },
    [],
  );
  /** HEIC 照片轉 JPEG：App 自己的 Python（和白板一樣；不能用 Python 時沒有） */
  const heic = useMemo(() => heicConverter(boardPdf({ store, dir, chat: () => [], python: () => (pythonAvailable() ? (appPython.current ??= new AppPython()) : null) })), [store, dir]);

  // ---- 讀取 ----
  useEffect(() => {
    let alive = true;
    readIntro(store, chapter.id)
      .then((text) => {
        if (!alive) return;
        // 上次離開這一章時最後的修改沒存成功：接手（用它、拿新的號碼再存；舊頁面晚到的存檔不會蓋掉它）
        const left = takeIntroDraft(chapter.id);
        const shown = left ?? text;
        introRef.current = shown;
        setIntro(shown);
        setState({ kind: "ready" });
        if (left !== null) {
          seqRef.current = nextIntroSeq();
          dirty.current = true;
          setSaveStatus("dirty");
          setNotice(t("quick.introRestored"));
          timer.current = setTimeout(() => void flushRef.current().catch(() => undefined), 300);
        }
      })
      .catch((e: unknown) => alive && setState({ kind: "error", message: (e as Error).message }));
    readChapterSettings(store, chapter.id)
      .then((s) => {
        if (!alive) return;
        setSettings(s);
        setAudience(s.audience);
      })
      .catch(() => alive && setSettings({ subjectProfile: "general", audience: "" }));
    return () => {
      alive = false;
    };
  }, [store, chapter.id]);

  const reloadResources = useCallback(async () => {
    try {
      setResources(await listResources(store, chapter.id));
    } catch (e) {
      setNotice((e as Error).message);
      setResources((r) => r ?? []);
    }
  }, [store, chapter.id]);
  useEffect(() => {
    void reloadResources();
  }, [reloadResources]);

  // ---- 課程簡介的存檔 ----
  const flush = useCallback((): Promise<void> => {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    if (discarded.current || !dirty.current) return (lastJob.current ?? Promise.resolve()).catch(() => undefined);
    dirty.current = false;
    setSaveStatus("saving");
    const text = introRef.current;
    const seq = seqRef.current;
    const job = saveIntro(store, chapter.id, text, seq).then(
      () => {
        if (!dirty.current) setSaveStatus("saved");
        if (introIndexTimer.current) clearTimeout(introIndexTimer.current);
        introIndexTimer.current = setTimeout(() => setIndexTick((n) => n + 1), 5000);
      },
      (e: unknown) => {
        // 正在刪除這一章：不用存
        if (e instanceof WritesBlockedError) throw e;
        // 沒存成功：記成待存稿。已經離開就不自己重試（新打開的主頁接手，或關窗、匯出前重存）
        rememberIntro(chapter.id, text, seq, closed.current);
        if (closed.current || discarded.current) throw e;
        // 還開著：保留「還沒存」，5 秒後再試（關窗時會問）
        dirty.current = true;
        setSaveStatus("dirty");
        setNotice(t("quick.introError", { message: (e as Error).message }));
        timer.current = setTimeout(() => void flushRef.current().catch(() => undefined), 5000);
        throw e;
      },
    );
    lastJob.current = job;
    saveCount.current += 1;
    return job;
  }, [store, chapter.id]);
  const flushRef = useRef(flush);
  flushRef.current = flush;

  useEffect(() => {
    const handle: SessionHandle = {
      flush: () => flushRef.current(),
      discard: () => {
        discarded.current = true;
        if (timer.current) clearTimeout(timer.current);
        return (lastJob.current ?? Promise.resolve()).catch(() => undefined);
      },
      resume: () => {
        discarded.current = false;
        if (dirty.current) void flushRef.current().catch(() => undefined);
      },
      stop: () => undefined,
      owner: { kind: "quickChapter", chapterId: chapter.id },
      pending: () => dirty.current && !discarded.current,
      saves: () => saveCount.current,
    };
    props.onHandle(handle);
    const onHide = () => {
      if (document.visibilityState === "hidden") void flushRef.current().catch(() => undefined);
    };
    const onPageHide = () => void flushRef.current().catch(() => undefined);
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", onPageHide);
      // 離開：最後存一次；之後存不成功也不再自己重試
      closed.current = true;
      void flushRef.current().catch(() => undefined);
      props.onHandle(null);
    };
    // 父元件以章節 id 當 key：掛載期間不變
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const editIntro = (raw: string) => {
    let text = raw;
    if (text.length > INTRO_LIMIT) {
      text = text.slice(0, INTRO_LIMIT);
      setNotice(t("quick.introTruncated", { max: INTRO_LIMIT.toLocaleString() }));
    }
    introRef.current = text;
    seqRef.current = nextIntroSeq();
    setIntro(text);
    dirty.current = true;
    setSaveStatus("dirty");
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void flushRef.current().catch(() => undefined), 1000);
  };

  // ---- 科目、程度 ----
  const saveSettings = (next: ChapterSettings) => {
    setSettings(next);
    void saveChapterSettings(store, chapter.id, next).catch((e: unknown) => setNotice((e as Error).message));
  };

  // ---- 共用學習資源 ----
  /** 一個一個匯入（有一個不行，其他照樣匯入）；不收影片 */
  const importFiles = async (files: File[]) => {
    if (!files.length || importing) return;
    setImporting(true);
    setNotice(null);
    const problems: string[] = [];
    let added = 0;
    for (const f of files) {
      if (classifyFile(f.name, f.type) === "video") {
        problems.push(t("quick.noVideo", { name: f.name }));
        continue;
      }
      const why = checkFile(f.name, f.type, f.size, { pdfMaxBytes: MAX_PDF_BYTES });
      if (why) {
        problems.push(why);
        continue;
      }
      try {
        const pending: PendingFile = { id: `${Date.now()}-${added}`, name: f.name, type: f.type, blob: f };
        const saved = await savePending(store, dir, [pending], { heicToJpeg: heic, pdfMaxBytes: MAX_PDF_BYTES });
        await appendResources(store, chapter.id, saved);
        added += saved.length;
      } catch (e) {
        problems.push((e as Error).message);
      }
    }
    await reloadResources();
    setImporting(false);
    if (added) setIndexTick((n) => n + 1);
    if (problems.length) setNotice(problems.join(" "));
    // 語意搜尋開啟時：在背景先算好向量（失敗不影響，查詢時再補算；SPEC §8.4.4）
    const sem = semanticConfig(props.ai.settings);
    if (added && sem) {
      const vfs = new Vfs([chapterMount({ store, chapter, records: () => loadQuickRecords(store, chapter.id) })], readLimit(props.ai.settings));
      void warmVectors(store, vfs, RESOURCES_ROOT, sem, guardedEmbed(sem)).then(() => setIndexTick((n) => n + 1));
    }
  };

  const confirmRemove = async (a: Attachment) => {
    try {
      await removeResource(store, chapter.id, a.id);
    } catch (e) {
      setNotice((e as Error).message);
    }
    setRemoving(null);
    await reloadResources();
    setIndexTick((n) => n + 1);
  };

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    void importFiles([...e.dataTransfer.files]);
  };
  const onPaste = (e: React.ClipboardEvent) => {
    const files = [...e.clipboardData.files];
    if (!files.length) return;
    e.preventDefault();
    void importFiles(files);
  };

  const notes = props.notes;
  return (
    <div className="page quick-chapter">
      <div className="cover-head">
        <div className="cover-kicker">{t("quick.homeTitle")}</div>
        {renaming !== null ? (
          <input
            className="quick-rename"
            autoFocus
            value={renaming}
            maxLength={NAME_LIMIT}
            aria-label={t("quick.renameChapterLabel")}
            onChange={(e) => setRenaming(e.target.value)}
            onBlur={() => {
              if (renaming.trim() && renaming.trim() !== chapter.name) props.onRename(renaming);
              setRenaming(null);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) (e.target as HTMLInputElement).blur();
              if (e.key === "Escape") setRenaming(null);
            }}
          />
        ) : (
          <h1 className="page-title">
            {chapter.name}{" "}
            <button type="button" className="icon-btn small" title={t("quick.renameChapter")} aria-label={`${t("quick.renameChapter")}：${chapter.name}`} disabled={props.locked} onClick={() => setRenaming(chapter.name)}>
              ✎
            </button>
          </h1>
        )}
        <div className="quick-settings">
          <label>
            {t("quick.subject")}
            <select value={settings?.subjectProfile ?? "general"} disabled={!settings} onChange={(e) => settings && saveSettings({ ...settings, subjectProfile: e.target.value })}>
              {SUBJECTS.map((s) => (
                <option key={s} value={s}>
                  {tOr(`subject.${s}`, s)}
                </option>
              ))}
            </select>
          </label>
          <label className="quick-audience">
            {t("quick.audience")}
            <input
              value={audience}
              maxLength={AUDIENCE_LIMIT}
              disabled={!settings}
              placeholder={t("quick.audiencePlaceholder")}
              onChange={(e) => setAudience(e.target.value)}
              onBlur={() => settings && audience.trim() !== settings.audience && saveSettings({ ...settings, audience: audience.trim() })}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) (e.target as HTMLInputElement).blur();
              }}
            />
          </label>
        </div>
      </div>

      {notice && (
        <div className="storage-banner error" role="alert">
          <span>⚠ {notice}</span>
          <button type="button" className="btn small" onClick={() => setNotice(null)}>
            {t("common.ok")}
          </button>
        </div>
      )}

      <section className="cover-section">
        <h2>
          {t("quick.intro")}
          <span className="muted small quick-count">
            {t("quick.introCount", { n: intro.length.toLocaleString(), max: INTRO_LIMIT.toLocaleString() })}
            {state.kind === "ready" && (saveStatus === "saving" ? `　${t("quick.introSaving")}` : saveStatus === "saved" && intro ? `　${t("quick.introSaved")}` : "")}
          </span>
        </h2>
        <p className="muted small">{t("quick.introHint")}</p>
        {state.kind === "error" ? (
          <p className="warn">{t("quick.loadError", { message: state.message })}</p>
        ) : (
          <textarea
            className="quick-intro"
            value={intro}
            disabled={state.kind !== "ready"}
            placeholder={state.kind === "ready" ? t("quick.introPlaceholder") : t("app.loading")}
            aria-label={t("quick.intro")}
            rows={10}
            onChange={(e) => editIntro(e.target.value)}
          />
        )}
      </section>

      <section
        className={`cover-section quick-resources ${dragOver ? "drag-over" : ""}`}
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes("Files")) {
            e.preventDefault();
            setDragOver(true);
          }
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={onDrop}
        onPaste={onPaste}
        tabIndex={-1}
      >
        <h2>{t("quick.resources")}</h2>
        <p className="muted small">{t("quick.resourcesHint")}</p>
        <div className="quick-import-row">
          <label className={`btn small ${importing ? "disabled" : ""}`}>
            {importing ? t("quick.importing") : t("quick.import")}
            <input
              type="file"
              multiple
              hidden
              disabled={importing}
              accept="image/*,.heic,.heif,application/pdf,.pdf,.docx,.xlsx,.xls,.xlsm,.ods,.csv,.txt,.md,.markdown"
              onChange={(e) => {
                const files = [...(e.target.files ?? [])];
                e.target.value = "";
                void importFiles(files);
              }}
            />
          </label>
          <span className="muted small">{t("quick.importDrop")}</span>
        </div>
        {resources === null ? (
          <p className="loading">{t("app.loading")}</p>
        ) : !resources.length ? (
          <p className="muted small">{t("quick.noResources")}</p>
        ) : (
          <ul className="quick-resource-list">
            {resources.map((a) => (
              <li key={a.id}>
                <button type="button" className="tree-label" title={t("quick.resourceView")} onClick={() => setViewing(a)}>
                  {KIND_ICON[a.kind]} {attachmentLabel(a)}
                  <span className="muted small">　{fileSize(a.size)}</span>
                  {!!a.blankPages?.length && <span className="warn small">　第 {pageRanges(a.blankPages)} 頁沒有文字</span>}
                </button>
                <button type="button" className="icon-btn small" title={t("common.delete")} aria-label={`${t("common.delete")}：${a.name}`} onClick={() => setRemoving(a)}>
                  🗑
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {props.semantic && notes && (
        <IndexPanel store={store} cfg={props.semantic} target={indexTarget} refresh={`${indexTick}|${notes.map((n) => `${n.id}:${n.name}`).join("|")}`} />
      )}

      <section className="cover-section">
        <h2>{t("quick.notes")}</h2>
        {notes === null ? (
          <p className="loading">{t("app.loading")}</p>
        ) : !notes.length ? (
          <p className="muted small">{t("quick.noNotes")}</p>
        ) : (
          <ul className="quick-note-list">
            {notes.map((n) => {
              const score = props.scores.get(n.id);
              return (
                <li key={n.id}>
                  <button type="button" className="tree-label" disabled={props.locked} onClick={() => props.onOpenNote(n.id)}>
                    ✎ {n.name}
                    {score !== undefined && <span className="tree-badge">{t("tree.done", { n: score })}</span>}
                    {n.objectives?.length ? <span className="muted small">　{n.objectives.length} 個學習目標</span> : null}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        <button type="button" className="btn small" disabled={props.locked} onClick={props.onNewNote}>
          {t("quick.newNote")}
        </button>
      </section>

      <div className="cover-foot">
        <button type="button" className="btn small danger-text" disabled={props.locked} onClick={props.onDelete}>
          🗑 {t("quick.deleteChapter")}
        </button>
      </div>

      {viewing && <AttachmentViewer a={viewing} access={ui} onClose={() => setViewing(null)} />}
      {removing && (
        <ConfirmDialog
          title={t("quick.deleteResourceTitle")}
          message={t("quick.deleteResourceBody", { name: removing.name })}
          confirmLabel={t("common.delete")}
          danger
          onCancel={() => setRemoving(null)}
          onConfirm={() => void confirmRemove(removing)}
        />
      )}
    </div>
  );
}

/** 快速學習的首頁：說明怎麼用、章節清單、＋ 新章節（SPEC §8.4.1） */
export function QuickHome(props: { chapters: ChapterMeta[]; locked?: boolean; onOpen(id: string): void; onNew(): void }) {
  return (
    <div className="page quick-home">
      <h1 className="page-title">{t("quick.homeTitle")}</h1>
      <p>{t("quick.homeBody")}</p>
      <ol className="quick-steps">
        {t("quick.homeSteps")
          .split("\n")
          .map((s) => (
            <li key={s}>{s.replace(/^\d+\.\s*/, "")}</li>
          ))}
      </ol>
      <section className="cover-section">
        <h2>{t("quick.chapters")}</h2>
        {props.chapters.length ? (
          <ul className="quick-note-list">
            {props.chapters.map((c) => (
              <li key={c.id}>
                <button type="button" className="tree-label" disabled={props.locked} onClick={() => props.onOpen(c.id)}>
                  📂 {c.name}
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted small">{t("quick.homeEmpty")}</p>
        )}
        <button type="button" className="btn primary" disabled={props.locked} onClick={props.onNew}>
          {t("quick.newChapter")}
        </button>
      </section>
    </div>
  );
}
