// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 快速學習的主畫面（SPEC §8.4）：首頁、章節主頁，或某個筆記（和教學筆記同一個白板頁，上方是麵包屑）。
 */
import { lazy, Suspense } from "react";
import type { SemanticConfig } from "../agent/semantic";
import { t } from "../i18n";
import type { AiAccess } from "../app/ai";
import type { QuickTarget } from "../app/AppSidebar";
import type { SessionHandle } from "../app/SessionView";
import type { AssessmentRecord } from "../session/analytics";
import { placeKey, type SessionPlace } from "../session/place";
import type { FileStore } from "../storage/fs";
import ChapterHome, { QuickHome } from "./ChapterHome";
import type { ChapterMeta, QuickNoteMeta } from "./store";

/** 白板頁打開筆記時才載入（和專案的白板頁一樣） */
const SessionView = lazy(() => import("../app/SessionView"));

export default function QuickView(props: {
  store: FileStore;
  target: QuickTarget;
  chapters: ChapterMeta[];
  /** 章節清單讀過了：之後找不到章節就說明，不一直顯示「載入中」 */
  chaptersReady: boolean;
  /** 目前章節的筆記（讀取中是 null） */
  notes: QuickNoteMeta[] | null;
  /** 筆記 id → 最近一次的分數 */
  scores: Map<string, number>;
  ai: AiAccess;
  /** 語意搜尋的設定（章節主頁的語意搜尋索引；沒有開啟時是 null） */
  semantic?: SemanticConfig | null;
  locked: boolean;
  onBusyChange(busy: boolean): void;
  onHandle(h: SessionHandle | null): void;
  onAssessed(record: AssessmentRecord): void;
  /** 筆記清單上的內容改了（筆記裡存了學習目標）：重讀清單，章節主頁、左欄跟著更新 */
  onNotesChanged(chapterId: string): void;
  onOpen(target: QuickTarget): void;
  onNewChapter(): void;
  onNewNote(chapterId: string): void;
  onRenameChapter(id: string, name: string): void;
  onDeleteChapter(id: string, name: string): void;
}) {
  const { target } = props;
  if (target.kind === "home") return <QuickHome chapters={props.chapters} locked={props.locked} onOpen={(id) => props.onOpen({ kind: "chapter", id })} onNew={props.onNewChapter} />;
  const chapterId = target.kind === "chapter" ? target.id : target.chapterId;
  const chapter = props.chapters.find((c) => c.id === chapterId);
  // 清單讀到了還找不到（例如刪掉了）：說明，可以回去（第二輪複查：原本一直停在「載入中」）
  if (!chapter) return props.chaptersReady ? <Missing text={t("quick.chapterMissing")} back={t("quick.backTo", { name: t("quick.side") })} onBack={() => props.onOpen({ kind: "home" })} /> : <p className="loading">{t("app.loading")}</p>;
  if (target.kind === "chapter")
    return (
      <ChapterHome
        key={chapter.id}
        store={props.store}
        chapter={chapter}
        notes={props.notes}
        scores={props.scores}
        ai={props.ai}
        semantic={props.semantic}
        locked={props.locked}
        onRename={(name) => props.onRenameChapter(chapter.id, name)}
        onOpenNote={(id) => props.onOpen({ kind: "note", chapterId: chapter.id, noteId: id })}
        onNewNote={() => props.onNewNote(chapter.id)}
        onDelete={() => props.onDeleteChapter(chapter.id, chapter.name)}
        onHandle={props.onHandle}
      />
    );
  const note = props.notes?.find((n) => n.id === target.noteId);
  if (!note)
    return props.notes ? (
      <Missing text={t("quick.noteMissing")} back={t("quick.backTo", { name: chapter.name })} onBack={() => props.onOpen({ kind: "chapter", id: chapter.id })} />
    ) : (
      <p className="loading">{t("app.loading")}</p>
    );
  const place: SessionPlace = { kind: "quick", chapter: { id: chapter.id, name: chapter.name }, note };
  return (
    <div className="page page-session">
      <nav className="crumbs" aria-label="麵包屑">
        <span className="crumb">
          <button type="button" className="crumb-link" onClick={() => props.onOpen({ kind: "home" })}>
            {t("quick.side")}
          </button>
        </span>
        <span className="crumb">
          <span className="crumb-sep">›</span>
          <button type="button" className="crumb-link" onClick={() => props.onOpen({ kind: "chapter", id: chapter.id })}>
            {chapter.name}
          </button>
        </span>
        <span className="crumb">
          <span className="crumb-sep">›</span>
          <span className="crumb-current">{note.name}</span>
        </span>
      </nav>
      <Suspense fallback={<p className="loading">{t("app.loading")}</p>}>
        {/* 換筆記就重新掛載；改名、改學習目標（清單重讀）不重新掛載 */}
        <SessionView
          key={placeKey(place)}
          store={props.store}
          place={place}
          ai={props.ai}
          onBusyChange={props.onBusyChange}
          onHandle={props.onHandle}
          onAssessed={props.onAssessed}
          onQuickNoteChanged={() => props.onNotesChanged(chapter.id)}
        />
      </Suspense>
    </div>
  );
}

/** 找不到章節、筆記（可能已經刪除了） */
function Missing(props: { text: string; back: string; onBack(): void }) {
  return (
    <div className="page">
      <p className="warn">{props.text}</p>
      <button type="button" className="btn" onClick={props.onBack}>
        {props.back}
      </button>
    </div>
  );
}
