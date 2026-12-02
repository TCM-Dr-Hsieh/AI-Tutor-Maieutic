// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 匯出（SPEC §14）：範圍依左欄目前選取的節點；Markdown（資料夾或 .zip）或一份合成的 PDF；精簡或完整版。
 */
import { useState } from "react";
import Modal from "../components/Modal";
import { t } from "../i18n";
import { safeName } from "../export/paths";
import type { CollectedAttempt } from "../export/run";

type Format = "md" | "pdf";

const isTauri = () => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/** 要匯出什麼：專案裡選取的範圍，或學習總導師的某個對話 */
export interface ExportSource {
  /** PDF 的標題；Markdown 最外層的資料夾沒有另外給時也用它 */
  title: string;
  /** Markdown 最外層的資料夾名稱：選取的節點（SPEC §14.1）；沒給時用 title */
  folder?: string;
  /** 範圍的說明 */
  scope: string;
  /** 匯出前要做的事（把目前這一刷存好） */
  prepare?(): Promise<void>;
  collect(): Promise<CollectedAttempt[]>;
  /** 選到某一刷時：也可以改成匯出這個 session 的所有刷 */
  wider?: { label: string; scope: string; collect(): Promise<CollectedAttempt[]> };
}

/** 「給 Obsidian 用」記在這台裝置 */
const OBSIDIAN_KEY = "wb.exportObsidian.v1";

export function loadObsidianExport(): boolean {
  try {
    return localStorage.getItem(OBSIDIAN_KEY) === "1";
  } catch {
    return false;
  }
}

function saveObsidianExport(on: boolean): void {
  try {
    localStorage.setItem(OBSIDIAN_KEY, on ? "1" : "0");
  } catch {
    /* 存不了：這次有效 */
  }
}

export default function ExportDialog(props: { source: ExportSource; onClose(): void }) {
  const { source } = props;
  const pack = { title: source.title };
  /** 只匯出這一刷，或這個 session 的所有刷 */
  const [useWider, setUseWider] = useState(false);
  const scope = useWider && source.wider ? source.wider.scope : source.scope;
  const [format, setFormat] = useState<Format>("md");
  const [full, setFull] = useState(false);
  /** Markdown 給 Obsidian 用：影片直接嵌入播放、附件用 Obsidian 的連結（SPEC §14.2） */
  const [obsidian, setObsidian] = useState(loadObsidianExport);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const [result, setResult] = useState<{ text: string; reveal?: () => Promise<void>; warnings?: string[] } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = async () => {
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const { exportMarkdown, loadWarnings } = await import("../export/run");
      setProgress(t("export.collecting"));
      await source.prepare?.();
      const items = await (useWider && source.wider ? source.wider.collect() : source.collect());
      if (!items.length) throw new Error(t("export.nothing"));
      if (format === "md") {
        const [{ browserRenderer }, sinks] = await Promise.all([import("../export/render"), import("../export/sinks")]);
        let sink;
        if (isTauri()) {
          const { open } = await import("@tauri-apps/plugin-dialog");
          const dir = await open({ directory: true, recursive: true, title: t("export.pickFolder") });
          if (!dir || Array.isArray(dir)) return;
          sink = new sinks.FolderSink(dir);
        } else sink = new sinks.ZipSink();
        const r = await exportMarkdown({
          pack,
          root: source.folder,
          items,
          full,
          sink,
          renderer: browserRenderer,
          obsidian,
          onProgress: (d, n) => setProgress(t("export.progress", { done: d, total: n })),
        });
        setResult({ text: t("export.doneMd", { n: r.attempts, location: r.location }), reveal: r.reveal, warnings: r.warnings });
      } else {
        const { buildPrintRoot, printToPdf } = await import("../export/print");
        let path: string | null = null;
        if (isTauri()) {
          const { save } = await import("@tauri-apps/plugin-dialog");
          path = await save({ defaultPath: `${safeName(pack.title)}.pdf`, filters: [{ name: "PDF", extensions: ["pdf"] }], title: t("export.pickPdf") });
          if (!path) return;
        }
        setProgress(t("export.layout", { n: items.length }));
        const doc = await buildPrintRoot({ pack, items, full, scope });
        try {
          setProgress(t("export.printing"));
          const how = await printToPdf(pack.title, path);
          if (how === "saved" && path) {
            const saved = path;
            setResult({
              text: t("export.donePdf", { n: items.length, location: saved }),
              reveal: async () => {
                const { revealItemInDir } = await import("@tauri-apps/plugin-opener");
                await revealItemInDir(saved);
              },
              warnings: loadWarnings(items),
            });
          } else setResult({ text: t("export.printDialog"), warnings: loadWarnings(items) });
        } finally {
          doc.dispose();
        }
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };

  return (
    <Modal
      title={t("export.title")}
      onClose={() => !busy && props.onClose()}
      footer={
        <>
          <div className="spacer" />
          <button type="button" className="btn" disabled={busy} onClick={props.onClose}>
            {t("common.close")}
          </button>
          <button type="button" className="btn primary" disabled={busy} onClick={() => void run()}>
            {busy ? t("export.running") : t("export.start")}
          </button>
        </>
      }
    >
      {source.wider ? (
        <fieldset className="export-group">
          <legend>{t("export.scope")}</legend>
          <label className="inline-check">
            <input type="radio" checked={!useWider} onChange={() => setUseWider(false)} /> {t("export.onlyThis")}（{source.scope}）
          </label>
          <label className="inline-check">
            <input type="radio" checked={useWider} onChange={() => setUseWider(true)} /> {source.wider.label}（{source.wider.scope}）
          </label>
        </fieldset>
      ) : (
        <p>
          {t("export.scope")}：<b>{scope}</b>
        </p>
      )}
      <p className="muted small">{t("export.scopeHint")}</p>
      <fieldset className="export-group">
        <legend>{t("export.format")}</legend>
        <label className="inline-check">
          <input type="radio" checked={format === "md"} onChange={() => setFormat("md")} /> {t("export.md")}
        </label>
        <label className="inline-check">
          <input type="radio" checked={format === "pdf"} onChange={() => setFormat("pdf")} /> {t("export.pdf")}
        </label>
        {format === "md" && (
          <label className="inline-check" title={t("export.obsidianTip")}>
            <input
              type="checkbox"
              checked={obsidian}
              onChange={(e) => {
                setObsidian(e.target.checked);
                saveObsidianExport(e.target.checked);
              }}
            />{" "}
            {t("export.obsidian")}
          </label>
        )}
      </fieldset>
      <fieldset className="export-group">
        <legend>{t("export.content")}</legend>
        <label className="inline-check">
          <input type="radio" checked={!full} onChange={() => setFull(false)} /> {t("export.lean")}
        </label>
        <label className="inline-check">
          <input type="radio" checked={full} onChange={() => setFull(true)} /> {t("export.full")}
        </label>
      </fieldset>
      {progress && <p className="muted">{progress}</p>}
      {error && <p className="warn">{error}</p>}
      {result && (
        <p className="ok-text">
          ✓ {result.text}{" "}
          {result.reveal && (
            <button type="button" className="btn small" onClick={() => void result.reveal!()}>
              {t("export.reveal")}
            </button>
          )}
        </p>
      )}
      {!!result?.warnings?.length && (
        <div className="warn small">
          <p>{t("export.warnings", { n: result.warnings.length })}</p>
          <ul>
            {result.warnings.map((w, i) => (
              <li key={i}>{w}</li>
            ))}
          </ul>
        </div>
      )}
    </Modal>
  );
}
