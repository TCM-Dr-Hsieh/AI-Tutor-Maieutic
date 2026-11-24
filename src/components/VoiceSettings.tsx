/**
 * 設定頁「🎤 語音與影片」標籤的語音部分（SPEC §12.6、§16.1）：語音輸入（瀏覽器內建／AI 語音辨識、附上前後文）、
 * 語音辨識服務（網址、模型、金鑰；網址空白＝上面的 AI 服務）、LLM 校稿（服務、模型、金鑰、同意、測試）。
 */
import { useState } from "react";
import { isLocalUrl } from "../agent/semantic";
import { listRerankModels } from "../agent/rerank";
import { httpProofread, PROOF_SAMPLE, PROOF_TIMEOUT_MS, VOICE_CONTEXT } from "../agent/voiceServices";
import { isFreeModel } from "../lib/freeModels";
import { asrUsesAiService, DEFAULT_SETTINGS, type Settings } from "../lib/settings";
import { useModelList, type Msg, type Up } from "./SemanticSettings";

export default function VoiceSettings(props: { s: Settings; up: Up }) {
  const { s, up } = props;
  const asr = s.speechMode === "asr";
  return (
    <>
      <fieldset className="speech-group">
        <legend>🎤 語音輸入（白板與對話框）</legend>
        <label className="inline-check">
          <input type="radio" checked={!asr} onChange={() => up("speechMode", "browser")} /> 瀏覽器內建：免費、即時（預設）
        </label>
        <label className="inline-check">
          <input type="radio" checked={asr} onChange={() => up("speechMode", "asr")} /> AI 語音辨識：錄音後送語音辨識服務，比較準
        </label>
        {asr && (
          <label className="inline-check">
            <input type="checkbox" checked={s.asrContext !== false} onChange={(e) => up("asrContext", e.target.checked)} />
            <span>
              附上前後文：把插入位置前後的文字（白板：前 {VOICE_CONTEXT.before} 字、後 {VOICE_CONTEXT.after} 字；對話框：最近兩輪對話和輸入框裡的字）一起送給語音辨識，幫助辨識專有名詞。模型支援時才有效果（OpenRouter 上的 qwen3-asr-1.7b 會忽略）。
            </span>
          </label>
        )}
      </fieldset>
      {(asr || s.videoAsr !== false) && <AsrServiceSettings s={s} up={up} />}
      {asr && <ProofSettings s={s} up={up} />}
    </>
  );
}

/**
 * 語音辨識服務（2026-11-24 合併成一組）：網址空白（或和上面的 AI 服務一樣）＝用上面的 AI 服務，沿用它的金鑰與同意；
 * 有填就是另外的服務（例如自己架的 Qwen3-ASR），金鑰欄這時才出現
 */
function AsrServiceSettings(props: { s: Settings; up: Up }) {
  const { s, up } = props;
  const url = (s.asrUrl ?? "").trim();
  const aiService = asrUsesAiService(s);
  const external = !aiService && !isLocalUrl(url);
  const models = useModelList(() => (aiService ? listRerankModels(s.baseUrl, s.apiKey || undefined) : listRerankModels(url, s.asrKey || undefined)));
  return (
    <fieldset className="speech-group">
      <legend>語音辨識服務（語音輸入、AI 看影片共用）</legend>
      <label>
        網址（OpenAI／OpenRouter 相容的 /audio/transcriptions；空白＝用上面的 AI 服務）
        <input value={s.asrUrl} placeholder="空白＝上面的 AI 服務；自己架的例如 http://127.0.0.1:7100/v1" onChange={(e) => up("asrUrl", e.target.value.trim())} />
      </label>
      <label>
        模型
        <span className="row">
          <input list="asr-models" value={s.asrModel} placeholder={`空白＝${DEFAULT_SETTINGS.asrModel}`} onChange={(e) => up("asrModel", e.target.value.trim())} />
          <button type="button" className="btn small" onClick={() => void models.read()}>
            讀取模型清單
          </button>
        </span>
        {models.models && (
          <datalist id="asr-models">
            {models.models.map((m) => (
              <option key={m} value={m} />
            ))}
          </datalist>
        )}
        {models.msg && <span className="warn small">{models.msg.text}</span>}
      </label>
      {aiService ? (
        <>
          <p className="muted small">用上面的 AI 服務的金鑰與同意（OpenRouter 每分鐘不到 0.0005 美元）。</p>
          {isFreeModel(s.agentModel) && <p className="muted small">免費模式沒有免費的語音辨識模型，會改用瀏覽器內建。</p>}
        </>
      ) : (
        <>
          <label>
            金鑰（選填；本機的服務通常不用。上面的 AI 服務金鑰不會送到這裡）
            <input type="password" value={s.asrKey} autoComplete="off" onChange={(e) => up("asrKey", e.target.value.trim())} />
          </label>
          {external && (
            <label className="inline-check">
              <input type="checkbox" checked={s.asrConsentUrl === url} onChange={(e) => up("asrConsentUrl", e.target.checked ? url : undefined)} />
              <span>我同意把錄音和前後文（白板、對話的內容）送到這個語音辨識服務（不是本機的服務）</span>
            </label>
          )}
          <p className="muted small">模型要填這個服務上的名稱（例如自己架的 qwen3-asr-1.7b）。服務要允許跨來源請求（CORS），App 才連得上。不需要上面的 AI 服務金鑰，免費模式也能用。</p>
        </>
      )}
    </fieldset>
  );
}

/** LLM 校稿：AI 語音辨識的結果，再請 LLM 參考前後文修正聽錯的字 */
function ProofSettings(props: { s: Settings; up: Up }) {
  const { s, up } = props;
  const url = (s.proofUrl ?? "").trim();
  const external = !!url && !isLocalUrl(url);
  const models = useModelList(() => listRerankModels(url, s.proofKey || undefined));
  const [msg, setMsg] = useState<Msg>(null);
  const [busy, setBusy] = useState(false);

  /** 測試校稿：用內建的範例（穴位名稱聽成同音字），不會用到你的學習資料 */
  const test = async () => {
    setBusy(true);
    setMsg(null);
    const t0 = performance.now();
    try {
      const out = await httpProofread({ baseUrl: url, model: s.proofModel, apiKey: s.proofKey || undefined }, PROOF_SAMPLE.context, PROOF_SAMPLE.asr, { signal: AbortSignal.timeout(30_000) });
      const missed = PROOF_SAMPLE.expect.filter((w) => !out.includes(w));
      setMsg({
        ok: !missed.length,
        text: `校稿結果（${Math.round(performance.now() - t0)} 毫秒）：「${out}」。${missed.length ? `還沒改對：${missed.join("、")}。` : `${PROOF_SAMPLE.expect.join("、")}都改對了。`}`,
      });
    } catch (e) {
      setMsg({ ok: false, text: `測試失敗：${(e as Error).name === "TimeoutError" ? "30 秒沒有回應" : (e as Error).message}` });
    } finally {
      setBusy(false);
    }
  };

  return (
    <fieldset className="speech-group">
      <legend>LLM 校稿</legend>
      <label className="inline-check feature-switch">
        <input type="checkbox" checked={!!s.proofEnabled} onChange={(e) => up("proofEnabled", e.target.checked)} />
        <span>
          <b>開啟 LLM 校稿</b>：AI 語音辨識的結果，再請 LLM 參考前後文修正聽錯的字（專有名詞、同音字）。需要另外的 LLM 服務，例如本機的 LM Studio 或自己架的模型；前後文和辨識結果會送過去。白板、對話都還沒有字時不校稿。
        </span>
      </label>
      {s.proofEnabled && (
        <>
          <label>
            校稿服務網址（OpenAI 相容的 /chat/completions）
            <input value={s.proofUrl} placeholder={DEFAULT_SETTINGS.proofUrl} onChange={(e) => up("proofUrl", e.target.value.trim())} />
          </label>
          <label>
            模型（建議用 instruct 的模型；大一點的模型改得比較準）
            <span className="row">
              <input list="proof-models" value={s.proofModel} placeholder="例如 qwen_qwen3-4b-instruct-2507" onChange={(e) => up("proofModel", e.target.value.trim())} />
              <button type="button" className="btn small" onClick={() => void models.read()} disabled={!url}>
                讀取模型清單
              </button>
            </span>
            {models.models && (
              <datalist id="proof-models">
                {models.models.map((m) => (
                  <option key={m} value={m} />
                ))}
              </datalist>
            )}
            {models.msg && <span className="warn small">{models.msg.text}</span>}
          </label>
          <label>
            金鑰（選填；本機的服務通常不用）
            <input type="password" value={s.proofKey} autoComplete="off" onChange={(e) => up("proofKey", e.target.value.trim())} />
          </label>
          {external && (
            <label className="inline-check">
              <input type="checkbox" checked={s.proofConsentUrl === url} onChange={(e) => up("proofConsentUrl", e.target.checked ? url : undefined)} />
              <span>我同意把前後文（白板、對話的內容）和辨識結果送到這個校稿服務（不是本機的服務）</span>
            </label>
          )}
          <p className="muted small">校稿最多等 {PROOF_TIMEOUT_MS / 1000} 秒；沒有完成時用原本的辨識結果，並在旁邊說明。服務要允許跨來源請求（CORS）。</p>
          <p className="row">
            <button type="button" className="btn small" onClick={() => void test()} disabled={busy || !url || !s.proofModel}>
              {busy ? "測試中…" : "測試校稿"}
            </button>
            <span className="muted small">用內建的範例（穴位名稱聽成同音字），不會用到你的學習資料。</span>
          </p>
          {msg && <p className={msg.ok ? "muted small" : "warn small"}>{msg.text}</p>}
        </>
      )}
    </fieldset>
  );
}
