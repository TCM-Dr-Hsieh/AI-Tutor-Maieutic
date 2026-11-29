// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 最外層的錯誤邊界：任何沒預料到的畫面錯誤（例如手動改壞的資料檔讓某個元件出錯）顯示說明與「重新載入」，
 * 不是整個 App 白畫面（2026-11-25 程式複查：原本只有對話框裡每一則訊息有錯誤邊界，其他地方出錯整個畫面卸載）
 */
import { Component, type ReactNode } from "react";
import { t } from "../i18n";
import { saveAfterCrash } from "./crashSave";

interface Props {
  children?: ReactNode;
  /** 重新載入（測試用；預設 window.location.reload） */
  reload?: () => void;
  /** 重新載入前把還沒存的內容存好（測試用；預設 saveAfterCrash）：存好回傳 null，存不好回傳原因 */
  saveAll?: () => Promise<string | null>;
}

interface State {
  error: Error | null;
  /** idle：還沒按；saving：存檔中；unsaved：存不好，問使用者要不要直接重新載入 */
  phase: "idle" | "saving" | "unsaved";
  problem: string | null;
}

export default class AppErrorBoundary extends Component<Props, State> {
  state: State = { error: null, phase: "idle", problem: null };

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error };
  }

  /**
   * 重新載入前先把還沒存的內容存好（和關窗前同一套：等存檔寫完、重存離開的白板）；存不好、超過時間時不重新載入，
   * 告訴使用者還有修改沒存好，讓他決定（2026-11-25 程式複查：原本只等存檔佇列最多 3 秒，存檔失敗、留在記憶體的修改
   * 或還在寫的存檔，重新載入就不見了）
   */
  private tryReload = async () => {
    this.setState({ phase: "saving", problem: null });
    let problem: string | null;
    try {
      problem = await (this.props.saveAll ?? (() => saveAfterCrash()))();
    } catch (e) {
      problem = (e as Error)?.message ?? String(e);
    }
    if (problem) {
      this.setState({ phase: "unsaved", problem });
      return;
    }
    this.reloadNow();
  };

  private reloadNow = () => (this.props.reload ?? (() => window.location.reload()))();

  render() {
    const { error, phase, problem } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="app-crash" role="alert">
        <h2>{t("app.crashTitle")}</h2>
        <p>{t("app.crashBody")}</p>
        <pre className="muted small">{String(error?.message ?? error)}</pre>
        {phase === "unsaved" && <p className="warn">{t("app.crashUnsaved", { reason: problem ?? "" })}</p>}
        <div className="app-crash-actions">
          <button type="button" className="btn primary" disabled={phase === "saving"} onClick={() => void this.tryReload()}>
            {phase === "saving" ? t("app.reloadSaving") : phase === "unsaved" ? t("app.retrySave") : t("app.reload")}
          </button>
          {phase === "unsaved" && (
            <button type="button" className="btn" onClick={this.reloadNow}>
              {t("app.reloadDiscard")}
            </button>
          )}
        </div>
      </div>
    );
  }
}
