// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 設定裡的「🐍 Python 資料分析」（SPEC §12.9）：下載狀態、預先下載完整套件、刪除下載的檔案、
 * 每次執行的時間上限、每輪最多執行次數。
 */
import { useEffect, useRef, useState } from "react";
import { cacheAvailable, cacheUsage, clearPythonCache, missingFiles } from "./cache";
import { CORE_FILES, PYTHON_VERSION, PYODIDE_VERSION } from "./manifest";
import { formatMB } from "./packages";
import { ensureFull, fullFiles } from "./runtime";

type Status = { kind: "none" } | { kind: "partial"; bytes: number; missing: number } | { kind: "full"; bytes: number } | { kind: "unavailable" };

async function readStatus(): Promise<Status> {
  if (!cacheAvailable()) return { kind: "unavailable" };
  const usage = await cacheUsage();
  if (!usage.files) return { kind: "none" };
  // 核心還沒下載完時看不到完整清單（要先有 pyodide-lock.json）
  const core = await missingFiles(Object.values(CORE_FILES));
  if (core.length) return { kind: "partial", bytes: usage.bytes, missing: core.length };
  const missing = await missingFiles(await fullFiles());
  return missing.length ? { kind: "partial", bytes: usage.bytes, missing: missing.length } : { kind: "full", bytes: usage.bytes };
}

export default function PythonSettings(props: {
  timeout: number;
  maxRuns: number;
  timeoutRange: { min: number; max: number };
  runsRange: { min: number; max: number };
  onTimeout(v: number): void;
  onMaxRuns(v: number): void;
  onBlurTimeout(): void;
  onBlurRuns(): void;
}) {
  const [status, setStatus] = useState<Status | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  const refresh = () => void readStatus().then(setStatus, () => setStatus({ kind: "none" }));
  useEffect(() => {
    refresh();
    return () => abort.current?.abort(); // 關掉設定：停止下載（已經下載好的留著）
  }, []);

  const downloadAll = async () => {
    setError(null);
    const ctrl = new AbortController();
    abort.current = ctrl;
    try {
      setBusy("準備下載…");
      await ensureFull((done, total) => setBusy(`下載中 ${formatMB(done)} / ${formatMB(total)}`), ctrl.signal);
    } catch (e) {
      if ((e as Error).name !== "AbortError") setError((e as Error).message);
    } finally {
      setBusy(null);
      abort.current = null;
      refresh();
    }
  };
  const clearAll = async () => {
    setError(null);
    setBusy("刪除中…");
    try {
      await clearPythonCache();
    } finally {
      setBusy(null);
      refresh();
    }
  };

  const text =
    !status ? "讀取中…"
    : status.kind === "unavailable" ? "這個環境不能使用 Python（不支援 Cache Storage）。"
    : status.kind === "none" ? "還沒下載。AI 第一次用到時會自動下載基本套件（約 46 MB）。"
    : status.kind === "full" ? `已下載完整套件（${formatMB(status.bytes)}），離線也能用。`
    : `已下載 ${formatMB(status.bytes)}；其他套件在 AI 用到時再下載。`;

  return (
    <fieldset className="speech-group">
      <legend>🐍 Python 資料分析</legend>
      <p className="muted small">
        AI 在 App 內建的 Python（Pyodide {PYODIDE_VERSION}、Python {PYTHON_VERSION}）裡分析表格、整理文件、做進階數學；在這台電腦上計算，不連網、碰不到 App 的其他資料。
      </p>
      <p className="small">{busy ?? text}</p>
      {error && <p className="warn small">{error}</p>}
      <div className="row">
        <button type="button" className="btn" disabled={!!busy || status?.kind === "unavailable" || status?.kind === "full"} onClick={() => void downloadAll()} title="一次下載所有允許的套件（約 100 MB），之後離線也能用">
          預先下載完整套件
        </button>
        {busy && abort.current && (
          <button type="button" className="btn" onClick={() => abort.current?.abort()}>
            停止下載
          </button>
        )}
        <button type="button" className="btn" disabled={!!busy || !status || status.kind === "none" || status.kind === "unavailable"} onClick={() => void clearAll()} title="刪掉下載的 Python 檔案；之後用到時會重新下載">
          刪除下載的檔案
        </button>
      </div>
      <div className="row">
        <label title="每次執行最多幾秒；超過就停止，Python 的變數清空">
          每次執行的時間上限（秒）
          <input type="number" min={props.timeoutRange.min} max={props.timeoutRange.max} value={props.timeout} onChange={(e) => props.onTimeout(Number(e.target.value))} onBlur={props.onBlurTimeout} />
        </label>
        <label title="每一輪對話裡 AI 最多執行幾次 Python（避免一直重試）">
          每輪最多執行次數
          <input type="number" min={props.runsRange.min} max={props.runsRange.max} value={props.maxRuns} onChange={(e) => props.onMaxRuns(Number(e.target.value))} onBlur={props.onBlurRuns} />
        </label>
      </div>
    </fieldset>
  );
}
