// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 匯入學習包：選 zip 或資料夾 → 格式檢查 → （已有同一個學習包時）確認取代 → 寫入。
 */
import { useEffect, useRef, useState } from "react";
import Modal from "../components/Modal";
import { t } from "../i18n";
import { filesFromFileList, filesFromZip } from "../pack/sources";
import type { PackFiles } from "../pack/validate";
import { importPack, planImport, type ImportPlan, type ProjectInfo } from "../projects/projects";
import type { FileStore } from "../storage/fs";

type Phase =
  | { kind: "pick" }
  | { kind: "busy"; label: string }
  | { kind: "review"; files: PackFiles; plan: ImportPlan }
  | { kind: "error"; message: string };

const MAX_LISTED = 60;

export default function ImportPackDialog(props: { store: FileStore; initialFiles?: PackFiles; onDone(project: ProjectInfo): void; onClose(): void }) {
  const [phase, setPhase] = useState<Phase>({ kind: "pick" });
  const zipInput = useRef<HTMLInputElement>(null);
  const dirInput = useRef<HTMLInputElement>(null);
  const started = useRef(false);

  async function check(files: PackFiles) {
    if (files.size === 0) {
      setPhase({ kind: "error", message: t("import.noFiles") });
      return;
    }
    setPhase({ kind: "busy", label: t("import.checking") });
    const plan = await planImport(props.store, files);
    setPhase({ kind: "review", files, plan });
  }

  async function run(load: () => Promise<PackFiles>) {
    try {
      setPhase({ kind: "busy", label: t("import.reading") });
      await check(await load());
    } catch (e) {
      setPhase({ kind: "error", message: t("import.failed", { message: (e as Error).message }) });
    }
  }

  // 開發模式的測試入口會直接帶入檔案（React 開發模式會執行 effect 兩次，用 started 擋掉第二次）
  useEffect(() => {
    if (!props.initialFiles || started.current) return;
    started.current = true;
    const files = props.initialFiles;
    void run(async () => files);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function confirm(files: PackFiles, plan: ImportPlan) {
    try {
      const project = await importPack(props.store, files, plan, (done, total) => setPhase({ kind: "busy", label: t("import.writing", { done, total }) }));
      props.onDone(project);
    } catch (e) {
      setPhase({ kind: "error", message: t("import.failed", { message: (e as Error).message }) });
    }
  }

  const busy = phase.kind === "busy";
  let footer = (
    <button type="button" className="btn" onClick={props.onClose} disabled={busy}>
      {t("common.close")}
    </button>
  );
  if (phase.kind === "review" && phase.plan.report.ok) {
    const replacing = !!phase.plan.existing;
    footer = (
      <>
        <button type="button" className="btn" onClick={props.onClose}>
          {t("import.cancel")}
        </button>
        <button type="button" className="btn primary" onClick={() => void confirm(phase.files, phase.plan)}>
          {replacing ? t("import.confirmReplace") : t("import.confirm")}
        </button>
      </>
    );
  }

  return (
    <Modal title={t("import.title")} onClose={() => !busy && props.onClose()} footer={footer} wide closeOnBackdrop={false}>
      {phase.kind === "pick" && (
        <div className="import-pick">
          <p className="muted">{t("import.hint")}</p>
          <div className="import-buttons">
            <button type="button" className="btn primary" onClick={() => zipInput.current?.click()}>
              {t("import.pickZip")}
            </button>
            <button type="button" className="btn" onClick={() => dirInput.current?.click()}>
              {t("import.pickFolder")}
            </button>
          </div>
          <input
            ref={zipInput}
            type="file"
            accept=".zip,application/zip"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void run(() => filesFromZip(f));
            }}
          />
          <input
            ref={dirInput}
            type="file"
            hidden
            {...({ webkitdirectory: "", directory: "" } as Record<string, string>)}
            onChange={(e) => {
              const list = e.target.files;
              if (list?.length) void run(() => filesFromFileList(list));
            }}
          />
        </div>
      )}
      {phase.kind === "busy" && <p className="muted">{phase.label}</p>}
      {phase.kind === "error" && <p className="warn">{phase.message}</p>}
      {phase.kind === "review" && <Review plan={phase.plan} />}
    </Modal>
  );
}

function Review({ plan }: { plan: ImportPlan }) {
  const { report, pack, existing, versionDelta } = plan;
  const s = report.stats;
  return (
    <div className="import-review">
      {!report.ok ? (
        <>
          <p className="warn">{t("import.errors", { n: report.errors.length })}</p>
          <IssueList items={report.errors} />
        </>
      ) : (
        <>
          <p className="ok-text">{t("import.ok")}</p>
          {pack && (
            <p>
              {t("import.summary", {
                title: pack.title,
                version: pack.version,
                lectures: s.lectures,
                problems: s.problems,
                videos: s.videos,
                mb: (s.bytes / 1024 / 1024).toFixed(1),
              })}
            </p>
          )}
          {existing?.pack && pack && (
            <div className="import-replace">
              <p>{t("import.replace", { old: existing.pack.version, new: pack.version })}</p>
              {versionDelta !== null && versionDelta < 0 && <p className="warn">{t("import.replaceOlder", { old: existing.pack.version, new: pack.version })}</p>}
              {versionDelta === 0 && <p className="muted small">{t("import.replaceSame", { old: existing.pack.version })}</p>}
            </div>
          )}
        </>
      )}
      {report.warnings.length > 0 && (
        <details>
          <summary>{t("import.warnings", { n: report.warnings.length })}</summary>
          <IssueList items={report.warnings} />
        </details>
      )}
    </div>
  );
}

function IssueList({ items }: { items: Array<{ path: string; message: string }> }) {
  return (
    <ul className="issue-list">
      {items.slice(0, MAX_LISTED).map((i, k) => (
        <li key={k}>
          <code>{i.path}</code>：{i.message}
        </li>
      ))}
      {items.length > MAX_LISTED && <li className="muted">…還有 {items.length - MAX_LISTED} 項</li>}
    </ul>
  );
}
