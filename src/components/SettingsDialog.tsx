import { useState } from "react";
import Modal from "./Modal";
import { DEFAULT_SETTINGS, hasAiConsent, isDefaultEndpoint, type Settings } from "../lib/settings";
import { isTauri } from "../lib/secrets";

export default function SettingsDialog(props: { settings: Settings; hasDevKey?: boolean; onSave(s: Settings): void; onClose(): void }) {
  // 勾選框顯示的是「對目前這個 API 網址」的同意
  const [s, setS] = useState<Settings>({ ...props.settings, aiConsent: hasAiConsent(props.settings) });
  const [show, setShow] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [connectMsg, setConnectMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const connect = async () => {
    setConnectMsg(null);
    setConnecting(true);
    try {
      const { connectOpenRouter } = await import("../lib/openrouterConnect");
      const key = await connectOpenRouter();
      if (key) {
        // 一鍵連結的金鑰一定是 OpenRouter：網址改回預設
        setS((x) => ({ ...x, apiKey: key, baseUrl: DEFAULT_SETTINGS.baseUrl, aiConsent: x.baseUrl === DEFAULT_SETTINGS.baseUrl ? x.aiConsent : false }));
        setConnectMsg({ ok: true, text: "已取得你的 OpenRouter 金鑰。按「儲存」後生效。" });
      }
    } catch (e) {
      setConnectMsg({ ok: false, text: (e as Error).message });
    } finally {
      setConnecting(false);
    }
  };
  const cancelConnect = async () => {
    const { cancelDesktop } = await import("../lib/openrouterConnect");
    await cancelDesktop();
  };
  const up = <K extends keyof Settings>(k: K, v: Settings[K]) => setS((x) => ({ ...x, [k]: v }));
  // 換了 API 網址（資料會送到別的服務）就要重新同意
  const setBaseUrl = (url: string) => setS((x) => ({ ...x, baseUrl: url, aiConsent: url === props.settings.baseUrl ? hasAiConsent(props.settings) : false }));
  const save = () => props.onSave({ ...s, consentBaseUrl: s.aiConsent ? s.baseUrl : undefined });
  return (
    <Modal
      title="⚙ 設定"
      onClose={props.onClose}
      footer={
        <>
          <button
            type="button"
            className="btn small"
            onClick={() => {
              const keepConsent = s.aiConsent && s.baseUrl === DEFAULT_SETTINGS.baseUrl;
              setS({ ...DEFAULT_SETTINGS, apiKey: s.apiKey, aiConsent: keepConsent });
            }}
          >
            還原預設模型
          </button>
          <div className="spacer" />
          <button type="button" className="btn" onClick={props.onClose}>取消</button>
          <button type="button" className="btn primary" onClick={save}>儲存</button>
        </>
      }
    >
      <div className="form">
        <label>
          API 金鑰（OpenRouter 或相容服務）
          <div className="row">
            <input type={show ? "text" : "password"} value={s.apiKey} onChange={(e) => up("apiKey", e.target.value.trim())} placeholder="sk-or-..." autoComplete="off" />
            <button type="button" className="btn small" onClick={() => setShow((v) => !v)}>{show ? "隱藏" : "顯示"}</button>
          </div>
          <div className="connect-row">
            <button type="button" className="btn small primary" disabled={connecting} onClick={() => void connect()}>
              {connecting ? "等待你在瀏覽器完成授權…" : "🔗 一鍵連結 OpenRouter"}
            </button>
            {connecting && isTauri() && (
              <button type="button" className="btn small" onClick={() => void cancelConnect()}>
                取消
              </button>
            )}
          </div>
          {connectMsg && <span className={connectMsg.ok ? "ok-text small" : "warn small"}>{connectMsg.text}</span>}
          <span className="muted small">
            一鍵連結會用瀏覽器開啟 OpenRouter，登入並授權後取得「你自己帳號」的金鑰（預填額度上限 5 美元，可以在授權頁修改）。
            {isTauri() ? "金鑰存在 Windows 認證管理員，" : "金鑰只存在這台裝置，"}
            請求直接從這台裝置送到下面的 API 網址，不會經過我們的伺服器。費用由金鑰的擁有者負擔。
          </span>
          {props.hasDevKey && !s.apiKey && (
            <span className="muted small">
              {isDefaultEndpoint(s.baseUrl)
                ? "開發模式：這裡留空時，會使用 .env.local 的開發金鑰（只送到 OpenRouter）。"
                : "開發模式：開發金鑰只會送到 OpenRouter。改用其他 API 網址時，請在這裡填入那個服務的金鑰。"}
            </span>
          )}
        </label>
        <label>
          API 網址
          <input value={s.baseUrl} onChange={(e) => setBaseUrl(e.target.value.trim())} />
          <span className="muted small">換成別的服務時，需要重新同意把內容送過去。</span>
        </label>
        <label>
          家教 agent 模型（需要能讀圖，最好支援 tools）
          <input value={s.agentModel} onChange={(e) => up("agentModel", e.target.value.trim())} />
        </label>
        <label>
          產圖模型
          <input value={s.imageModel} onChange={(e) => up("imageModel", e.target.value.trim())} />
        </label>
        <details className="role-models" open={!!(s.redPenModel || s.assessModel || s.coverageModel || s.quizModel)}>
          <summary>各角色模型（選填）</summary>
          <p className="muted small">空白表示使用家教 agent 的模型。例如紅筆批改用比較便宜的模型、評分用比較強的模型。</p>
          <label>
            🖍 紅筆批改員
            <input value={s.redPenModel} placeholder={s.agentModel} onChange={(e) => up("redPenModel", e.target.value.trim())} />
          </label>
          <label>
            🔍 涵蓋度檢查員
            <input value={s.coverageModel} placeholder={s.agentModel} onChange={(e) => up("coverageModel", e.target.value.trim())} />
          </label>
          <label>
            🙋 口試官
            <input value={s.quizModel} placeholder={s.agentModel} onChange={(e) => up("quizModel", e.target.value.trim())} />
          </label>
          <label>
            📝 評分員
            <input value={s.assessModel} placeholder={s.agentModel} onChange={(e) => up("assessModel", e.target.value.trim())} />
          </label>
        </details>
        <div className="row">
          <label>
            工具呼叫協定
            <select value={s.protocol} onChange={(e) => up("protocol", e.target.value as Settings["protocol"])}>
              <option value="auto">自動（依模型能力）</option>
              <option value="native">原生 tool calling</option>
              <option value="json">JSON 協定（相容模式）</option>
            </select>
          </label>
          <label>
            每輪最多步驟
            <input type="number" min={3} max={20} value={s.maxSteps} onChange={(e) => up("maxSteps", Math.max(3, Math.min(20, Number(e.target.value) || 10)))} />
          </label>
        </div>
        <label className="inline-check">
          <input type="checkbox" checked={s.aiConsent} onChange={(e) => up("aiConsent", e.target.checked)} /> 我同意把題目、白板內容與對話送到上面的 AI 服務處理
        </label>
        <label className="inline-check">
          <input type="checkbox" checked={s.pubchem !== false} onChange={(e) => up("pubchem", e.target.checked)} /> 允許用化合物名稱查詢結構（PubChem，只送出化合物名稱）
        </label>
      </div>
    </Modal>
  );
}
