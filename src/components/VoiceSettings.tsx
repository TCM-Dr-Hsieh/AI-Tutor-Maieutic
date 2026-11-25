/**
 * 設定頁「🎤 語音與影片」標籤的語音部分（SPEC §12.6、§16.1）：語音輸入（瀏覽器內建／AI 語音辨識、附上前後文）、
 * 語音辨識服務（網址、模型、金鑰；網址空白＝上面的 AI 服務）、LLM 校稿（服務、模型、金鑰、同意、測試）、
 * 朗讀 AI 的回覆（系統語音／朗讀 API、試聽）。
 */
import { useEffect, useState } from "react";
import { isLocalUrl } from "../agent/semantic";
import { listRerankModels } from "../agent/rerank";
import { httpProofread, PROOF_SAMPLE, PROOF_TIMEOUT_MS, VOICE_CONTEXT } from "../agent/voiceServices";
import { isFreeModel } from "../lib/freeModels";
import { asrUsesAiService, DEFAULT_SETTINGS, ttsRate, ttsUsesAiService, type Settings } from "../lib/settings";
import { httpSpeech, listSpeechVoices, pickSystemVoice, systemVoices } from "../lib/tts";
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
      <SpeechSettings s={s} up={up} />
    </>
  );
}

/** 試聽用的句子 */
const SPEECH_SAMPLE = "你好，我是你的 AI 家教。光合作用分成光反應和碳反應。";

/**
 * 朗讀 AI 的回覆（SPEC §12.6）：系統語音（免費）或 API（OpenAI／OpenRouter 相容的 /audio/speech；
 * 網址空白＝上面的 AI 服務，填別的網址例如自己架的 Qwen3-TTS）
 */
function SpeechSettings(props: { s: Settings; up: Up }) {
  const { s, up } = props;
  const api = s.ttsService === "api";
  const url = (s.ttsUrl ?? "").trim();
  const aiService = ttsUsesAiService(s);
  const external = !aiService && !isLocalUrl(url);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[] | null>(null);
  const [msg, setMsg] = useState<Msg>(null);
  const [busy, setBusy] = useState(false);
  const apiVoices = useModelList(() => listSpeechVoices(aiService ? s.baseUrl : url, s.ttsModel.trim(), aiService ? s.apiKey || undefined : s.ttsKey || undefined));
  useEffect(() => {
    let alive = true;
    void systemVoices().then((v) => alive && setVoices(v));
    return () => {
      alive = false;
    };
  }, []);

  /** 試聽：系統語音直接唸；API 送一句範例（不用學習資料）。網址空白時用上面的 AI 服務的金鑰 */
  const preview = async () => {
    setMsg(null);
    if (!api) {
      if (!("speechSynthesis" in window)) return setMsg({ ok: false, text: "這個環境沒有系統語音。" });
      const v = pickSystemVoice(voices ?? (await systemVoices()), s.ttsSystemVoice);
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(SPEECH_SAMPLE);
      if (v) u.voice = v;
      u.lang = v?.lang ?? "zh-TW";
      u.rate = ttsRate(s);
      window.speechSynthesis.speak(u);
      setMsg({ ok: true, text: `用「${v?.name ?? "預設的聲音"}」試聽。` });
      return;
    }
    setBusy(true);
    const t0 = performance.now();
    try {
      const blob = await httpSpeech(
        { baseUrl: aiService ? s.baseUrl : url, apiKey: aiService ? s.apiKey || undefined : s.ttsKey || undefined, model: s.ttsModel.trim(), voice: s.ttsVoice.trim(), instructions: s.ttsInstructions },
        SPEECH_SAMPLE,
        { signal: AbortSignal.timeout(60_000) },
      );
      const audio = new Audio(URL.createObjectURL(blob));
      audio.onended = () => URL.revokeObjectURL(audio.src);
      await audio.play();
      setMsg({ ok: true, text: `產生了 ${Math.round(blob.size / 1024)} KB 的聲音，花了 ${((performance.now() - t0) / 1000).toFixed(1)} 秒。` });
    } catch (e) {
      setMsg({ ok: false, text: `試聽失敗：${(e as Error).name === "TimeoutError" ? "60 秒沒有回應" : (e as Error).message}` });
    } finally {
      setBusy(false);
    }
  };

  return (
    <fieldset className="speech-group">
      <legend>🔊 朗讀 AI 的回覆（對話裡每一則回覆下方的「🔊 朗讀」）</legend>
      <label className="inline-check">
        <input type="radio" checked={!api} onChange={() => up("ttsService", "system")} /> 系統語音：免費，用這台電腦內建的聲音（預設）
      </label>
      {!api && (
        <div className="row">
          <label>
            聲音
            <select value={s.ttsSystemVoice} onChange={(e) => up("ttsSystemVoice", e.target.value)}>
              <option value="">自動（中文（台灣），自然語音優先）</option>
              {(voices ?? []).map((v) => (
                <option key={v.name} value={v.name}>
                  {v.name}（{v.lang}）
                </option>
              ))}
            </select>
          </label>
          <label>
            語速
            <select value={String(ttsRate(s))} onChange={(e) => up("ttsRate", Number(e.target.value))}>
              {[0.75, 1, 1.25, 1.5, 1.75, 2].map((r) => (
                <option key={r} value={r}>
                  {r}×
                </option>
              ))}
            </select>
          </label>
        </div>
      )}
      <label className="inline-check">
        <input type="radio" checked={api} onChange={() => up("ttsService", "api")} /> 朗讀 API：OpenAI／OpenRouter 相容的 /audio/speech（例如 OpenRouter 的 Gemini 朗讀，或自己架的 Qwen3-TTS）
      </label>
      {api && (
        <>
          <label>
            網址（空白＝用上面的 AI 服務）
            <input value={s.ttsUrl} placeholder="空白＝上面的 AI 服務；自己架的例如 http://127.0.0.1:7300/v1" onChange={(e) => up("ttsUrl", e.target.value.trim())} />
          </label>
          <label>
            模型
            <input value={s.ttsModel} placeholder={DEFAULT_SETTINGS.ttsModel} onChange={(e) => up("ttsModel", e.target.value.trim())} />
          </label>
          <label>
            聲音
            <span className="row">
              <input list="tts-voices" value={s.ttsVoice} placeholder={DEFAULT_SETTINGS.ttsVoice} onChange={(e) => up("ttsVoice", e.target.value.trim())} />
              <button type="button" className="btn small" onClick={() => void apiVoices.read()} disabled={!aiService && !url}>
                讀取聲音清單
              </button>
            </span>
            {apiVoices.models && (
              <datalist id="tts-voices">
                {apiVoices.models.map((m) => (
                  <option key={m} value={m} />
                ))}
              </datalist>
            )}
            {apiVoices.msg && <span className="warn small">{apiVoices.msg.text}</span>}
          </label>
          <label>
            語氣指示（選填）
            <input value={s.ttsInstructions} placeholder="例如：溫和清楚，適合教學" onChange={(e) => up("ttsInstructions", e.target.value)} />
          </label>
          {aiService ? (
            <p className="muted small">用上面的 AI 服務的金鑰與同意。OpenRouter 的 Gemini 朗讀每分鐘約 0.01 美元。</p>
          ) : (
            <>
              <label>
                金鑰（選填；本機的服務通常不用。上面的 AI 服務金鑰不會送到這裡）
                <input type="password" value={s.ttsKey} autoComplete="off" onChange={(e) => up("ttsKey", e.target.value.trim())} />
              </label>
              {external && (
                <label className="inline-check">
                  <input type="checkbox" checked={s.ttsConsentUrl === url} onChange={(e) => up("ttsConsentUrl", e.target.checked ? url : undefined)} />
                  <span>我同意把要朗讀的 AI 回覆送到這個朗讀服務（不是本機的服務）</span>
                </label>
              )}
              <p className="muted small">服務要允許跨來源請求（CORS），App 才連得上。</p>
            </>
          )}
        </>
      )}
      <p className="row">
        <button type="button" className="btn small" onClick={() => void preview()} disabled={busy || (api && (!s.ttsModel.trim() || (!aiService && !url)))}>
          {busy ? "產生中…" : "試聽"}
        </button>
        <span className="muted small">{api ? "用一句範例（不用學習資料）；用上面的 AI 服務時會用它的金鑰。" : "唸一句範例。"}</span>
      </p>
      {msg && <p className={msg.ok ? "muted small" : "warn small"}>{msg.text}</p>}
    </fieldset>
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
