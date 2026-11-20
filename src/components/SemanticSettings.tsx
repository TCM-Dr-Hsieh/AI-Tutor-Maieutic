/** 設定頁的「語意搜尋」（SPEC §12.8）：開關、向量服務、模型、金鑰、切段與 top-k、查詢前綴、測試連線。 */
import { useState } from "react";
import { defaultQueryPrefix, httpEmbed, isLocalUrl, listEmbeddingModels } from "../agent/semantic";
import { DEFAULT_SETTINGS, SEMANTIC_RANGE, type Settings } from "../lib/settings";

export default function SemanticSettings(props: { s: Settings; up<K extends keyof Settings>(k: K, v: Settings[K]): void }) {
  const { s, up } = props;
  const [models, setModels] = useState<string[] | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const url = (s.semanticUrl ?? "").trim();
  const external = !!url && !isLocalUrl(url);
  const prefix = s.semanticPrefix ?? defaultQueryPrefix(s.semanticModel ?? "");
  const perSearch = (Number(s.semanticTopK) || 0) * (Number(s.semanticChunk) || 0);

  const loadModels = async () => {
    setMsg(null);
    try {
      const list = await listEmbeddingModels(url, s.semanticKey || undefined);
      setModels(list);
      if (!list.length) setMsg({ ok: false, text: "服務沒有回傳任何模型。" });
    } catch (e) {
      setMsg({ ok: false, text: `讀不到模型清單：${(e as Error).message}` });
    }
  };
  const test = async () => {
    setBusy(true);
    setMsg(null);
    const t0 = performance.now();
    try {
      const [v] = await httpEmbed({ baseUrl: url, model: s.semanticModel, apiKey: s.semanticKey || undefined })(["測試連線"]);
      setMsg({ ok: true, text: `連線成功：每段 ${v.length} 維，花了 ${Math.round(performance.now() - t0)} 毫秒。` });
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <fieldset className="speech-group">
      <legend>🔎 語意搜尋（用意思找，字面不同也找得到）</legend>
      <label className="inline-check">
        <input type="checkbox" checked={!!s.semanticEnabled} onChange={(e) => up("semanticEnabled", e.target.checked)} /> 開啟語意搜尋（需要一個向量模型服務，例如本機的 LM Studio）
      </label>
      {s.semanticEnabled && (
        <>
          <label>
            向量服務網址（OpenAI 相容的 /embeddings）
            <input value={s.semanticUrl} placeholder={DEFAULT_SETTINGS.semanticUrl} onChange={(e) => up("semanticUrl", e.target.value.trim())} />
          </label>
          <label>
            模型
            <span className="row">
              <input list="semantic-models" value={s.semanticModel} placeholder="例如 text-embedding-qwen3-embedding-4b@q4_k_m" onChange={(e) => up("semanticModel", e.target.value.trim())} />
              <button type="button" className="btn small" onClick={() => void loadModels()} disabled={!url}>
                讀取模型清單
              </button>
            </span>
            {models && (
              <datalist id="semantic-models">
                {models.map((m) => (
                  <option key={m} value={m} />
                ))}
              </datalist>
            )}
          </label>
          <label>
            金鑰（選填；本機的服務通常不用）
            <input type="password" value={s.semanticKey} autoComplete="off" onChange={(e) => up("semanticKey", e.target.value.trim())} />
          </label>
          <div className="row">
            <label>
              每段長度（字）
              <input type="number" min={SEMANTIC_RANGE.chunk.min} max={SEMANTIC_RANGE.chunk.max} step={50} value={s.semanticChunk} onChange={(e) => up("semanticChunk", Number(e.target.value) || DEFAULT_SETTINGS.semanticChunk)} />
            </label>
            <label>
              重疊（字）
              <input type="number" min={0} max={Math.floor((Number(s.semanticChunk) || 500) / 2)} step={10} value={s.semanticOverlap} onChange={(e) => up("semanticOverlap", Math.max(0, Number(e.target.value) || 0))} />
            </label>
            <label>
              最相近的幾段（top-k）
              <input type="number" min={SEMANTIC_RANGE.topK.min} max={SEMANTIC_RANGE.topK.max} value={s.semanticTopK} onChange={(e) => up("semanticTopK", Number(e.target.value) || DEFAULT_SETTINGS.semanticTopK)} />
            </label>
          </div>
          <p className="muted small">每次搜尋大約送給 AI {perSearch.toLocaleString()} 字（top-k × 每段長度），這些內容都會給模型，不受「每次讀取的字數上限」限制。改了模型或切段設定後，各專案的索引要重建。</p>
          <label title="有些向量模型（例如 Qwen3）建議在問題前面加一句檢索指令，找得比較準。">
            查詢前綴（進階）
            <textarea rows={2} value={prefix} onChange={(e) => up("semanticPrefix", e.target.value)} />
          </label>
          {external && (
            <label className="inline-check">
              <input type="checkbox" checked={s.semanticConsentUrl === url} onChange={(e) => up("semanticConsentUrl", e.target.checked ? url : undefined)} /> 我同意把講義、附件、白板與對話送到這個向量服務（不是本機的服務）
            </label>
          )}
          <p className="row">
            <button type="button" className="btn small" onClick={() => void test()} disabled={busy || !url || !s.semanticModel}>
              {busy ? "測試中…" : "測試連線"}
            </button>
          </p>
          {msg && <p className={msg.ok ? "muted small" : "warn small"}>{msg.text}</p>}
        </>
      )}
    </fieldset>
  );
}
