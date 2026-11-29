// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 設定頁的「🔎 語意搜尋」標籤（SPEC §12.8、§16.1）：開關、向量模型（服務、模型、金鑰、查詢前綴、測試連線、同意）、
 * 切段、匯入片段數量、LLM Rerank（服務、模型、金鑰、Rerank 數量、並行數、測試、同意）。
 */
import { useRef, useState } from "react";
import { defaultQueryPrefix, httpEmbed, isLocalUrl, listEmbeddingModels } from "../agent/semantic";
import { httpRerankScore, listRerankModels, RERANK_RANGE, RERANK_SAMPLE, RerankUnavailable } from "../agent/rerank";
import { DEFAULT_SETTINGS, rerankConcurrency, rerankCount, SEMANTIC_RANGE, semanticTopK, type Settings } from "../lib/settings";

export type Up = <K extends keyof Settings>(k: K, v: Settings[K]) => void;
export type Msg = { ok: boolean; text: string } | null;

/** 另外的服務的網址欄位與它的金鑰欄位 */
type ServiceUrl = "imageUrl" | "asrUrl" | "ttsUrl" | "proofUrl" | "semanticUrl" | "rerankUrl";
type ServiceKey = "imageKey" | "asrKey" | "ttsKey" | "proofKey" | "semanticKey" | "rerankKey";

/**
 * 改服務的網址。金鑰跟著網址：網址真的變了（去掉前後空白與結尾的斜線後不同）就清掉這個服務的金鑰，
 * 不把原本服務的金鑰帶到新的服務（讀模型清單、之後的請求；2026-11-26 產圖服務複查 P2，其他服務一起改）
 */
export function changeServiceUrl(s: Settings, up: Up, urlKey: ServiceUrl, keyKey: ServiceKey, raw: string): void {
  const next = raw.trim();
  // 只差結尾的斜線算同一個服務（第六次複查：和上面的 AI 服務的網址一樣）
  if (next.replace(/\/+$/, "") !== (s[urlKey] ?? "").trim().replace(/\/+$/, "") && s[keyKey]) up(keyKey, "");
  up(urlKey, next);
}

/**
 * 服務上的模型清單（讀取按鈕＋ListPick 選單；語音辨識、校稿、朗讀、對齊服務也用；朗讀的聲音清單 what＝「聲音」）。
 * source：清單從哪裡讀的（網址、金鑰；聲音清單再加上模型）。換了來源，舊的清單與說明就不顯示，要重新讀；
 * 換回原本的來源時那份還是對的，照樣顯示。晚回來的回應只用最後一次讀取的（2026-11-26 第一次複查 P2：
 * 原本換了朗讀模型，舊模型的聲音還能選；先讀 A、換成 B 再讀，A 晚回來會蓋掉 B，存成「模型 B＋聲音 A」）
 */
export function useModelList<T = string>(load: () => Promise<T[]>, source: string, what = "模型") {
  const [got, setGot] = useState<{ source: string; models: T[] | null; msg: Msg }>({ source, models: null, msg: null });
  const latest = useRef(0);
  const read = async () => {
    const id = ++latest.current;
    const from = source;
    setGot((g) => ({ source: from, models: g.source === from ? g.models : null, msg: null }));
    try {
      const list = await load();
      if (id !== latest.current) return;
      setGot({ source: from, models: list, msg: list.length ? null : { ok: false, text: `服務沒有回傳任何${what}。` } });
    } catch (e) {
      if (id !== latest.current) return;
      setGot({ source: from, models: null, msg: { ok: false, text: `讀不到${what}清單：${(e as Error).message}` } });
    }
  };
  const current = got.source === source;
  return { models: current ? got.models : null, msg: current ? got.msg : null, read };
}

/**
 * 讀到的清單：欄位旁邊的選單，永遠列出全部，選了就填進欄位；欄位照樣可以自己打（清單上沒有的名稱也行）。
 * 不用輸入框的 datalist（2026-11-26 使用者回報：朗讀 API 的第一個聲音讀不到清單，第 2、3 個可以）：
 * 瀏覽器只列出含有欄位目前內容的選項，欄位已經有值（例如預設的 Kore，自己架的 Qwen3-TTS 沒有）時一個都不列
 */
/** 「清空」選項的值：名稱都去掉了前後空白，不會是一個空白 */
const CLEAR = " ";

/**
 * 進階（2026-11-28 家教與各角色模型）：optionLabel 選項上的文字（例如標上看圖、工具）；all 完整的清單（list 是篩選過的，
 * 例如只列免費模型時，「清單上沒有這個」照完整的清單判斷）；clearLabel 多一個清空欄位的選項（角色的「用家教的模型」）
 */
export function ListPick(props: { list: string[] | null; value: string; onPick: (v: string) => void; label: string; what?: string; optionLabel?: (v: string) => string; all?: string[]; clearLabel?: string }) {
  const { value, onPick, label, what = "模型", optionLabel = (v: string) => v, clearLabel } = props;
  if (!props.list) return null;
  const list = [...new Set(props.list)];
  const known = props.all ?? list;
  if (!list.length && !known.length) return null;
  const listed = list.includes(value);
  return (
    <>
      <select className="list-pick" aria-label={label} title={label} value={listed ? value : ""} onChange={(e) => e.target.value && onPick(e.target.value === CLEAR ? "" : e.target.value)}>
        <option value="">從清單選（{list.length} 個）</option>
        {clearLabel && <option value={CLEAR}>{clearLabel}</option>}
        {list.map((m) => (
          <option key={m} value={m}>
            {optionLabel(m)}
          </option>
        ))}
      </select>
      {/* 欄位的名稱不在讀到的清單上：提示，照樣可以用（2026-11-26 第二次複查 P3：換了模型，之前選的角色聲音留著，
          要按「測試」才知道；也涵蓋預設的 Kore 不在自己架的服務上）。空白（不用、用預設）不提示 */}
      {value && !known.includes(value) && <span className="warn small list-missing">清單上沒有這個{what}</span>}
    </>
  );
}

export default function SemanticSettings(props: { s: Settings; up: Up }) {
  const { s, up } = props;
  const url = (s.semanticUrl ?? "").trim();
  const external = !!url && !isLocalUrl(url);
  const prefix = s.semanticPrefix ?? defaultQueryPrefix(s.semanticModel ?? "");
  const topK = semanticTopK(s);
  const perSearch = topK * (Number(s.semanticChunk) || 0);
  const embedModels = useModelList(() => listEmbeddingModels(url, s.semanticKey || undefined), JSON.stringify([url, s.semanticKey ?? ""]));
  const [msg, setMsg] = useState<Msg>(null);
  const [busy, setBusy] = useState(false);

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
    <>
      <label className="inline-check feature-switch">
        <input type="checkbox" checked={!!s.semanticEnabled} onChange={(e) => up("semanticEnabled", e.target.checked)} />
        <span>
          <b>開啟語意搜尋</b>：用意思找，字面不同也找得到（例如問「為什麼血球會變少」，找到寫「造血功能低下」的段落）。需要一個向量模型服務，例如本機的 LM Studio。
        </span>
      </label>
      {s.semanticEnabled && (
        <>
          <fieldset className="speech-group">
            <legend>向量模型</legend>
            <label>
              向量服務網址（OpenAI 相容的 /embeddings）
              <input value={s.semanticUrl} placeholder={DEFAULT_SETTINGS.semanticUrl} onChange={(e) => changeServiceUrl(s, up, "semanticUrl", "semanticKey", e.target.value)} />
            </label>
            <label>
              模型
              <span className="row">
                <input value={s.semanticModel} placeholder="例如 text-embedding-qwen3-embedding-4b@q4_k_m" onChange={(e) => up("semanticModel", e.target.value.trim())} />
                <ListPick list={embedModels.models} value={s.semanticModel} onPick={(v) => up("semanticModel", v)} label="從清單選向量模型" />
                <button type="button" className="btn small" onClick={() => void embedModels.read()} disabled={!url}>
                  讀取模型清單
                </button>
              </span>
              {embedModels.msg && <span className="warn small">{embedModels.msg.text}</span>}
            </label>
            <label>
              金鑰（選填；本機的服務通常不用；換網址會清掉）
              <input type="password" value={s.semanticKey} autoComplete="off" onChange={(e) => up("semanticKey", e.target.value.trim())} />
            </label>
            <label title="有些向量模型（例如 Qwen3）建議在問題前面加一句檢索指令，找得比較準。">
              查詢前綴（進階）
              <textarea rows={2} value={prefix} onChange={(e) => up("semanticPrefix", e.target.value)} />
            </label>
            {external && (
              <label className="inline-check">
                <input type="checkbox" checked={s.semanticConsentUrl === url} onChange={(e) => up("semanticConsentUrl", e.target.checked ? url : undefined)} />
                <span>我同意把講義、附件、白板與對話送到這個向量服務（不是本機的服務）</span>
              </label>
            )}
            <p className="row">
              <button type="button" className="btn small" onClick={() => void test()} disabled={busy || !url || !s.semanticModel}>
                {busy ? "測試中…" : "測試連線"}
              </button>
            </p>
            {msg && <p className={msg.ok ? "muted small" : "warn small"}>{msg.text}</p>}
          </fieldset>

          <fieldset className="speech-group">
            <legend>切段與匯入</legend>
            <div className="row">
              <label>
                每段長度（字）
                <input type="number" min={SEMANTIC_RANGE.chunk.min} max={SEMANTIC_RANGE.chunk.max} step={50} value={s.semanticChunk} onChange={(e) => up("semanticChunk", Number(e.target.value) || DEFAULT_SETTINGS.semanticChunk)} />
              </label>
              <label>
                重疊（字）
                <input type="number" min={0} max={Math.floor((Number(s.semanticChunk) || 500) / 2)} step={10} value={s.semanticOverlap} onChange={(e) => up("semanticOverlap", Math.max(0, Number(e.target.value) || 0))} />
              </label>
              <label title="每次搜尋給 AI 幾段（最符合的那幾段）">
                匯入片段數量（{SEMANTIC_RANGE.topK.min}～{SEMANTIC_RANGE.topK.max}）
                <input
                  type="number"
                  min={SEMANTIC_RANGE.topK.min}
                  max={SEMANTIC_RANGE.topK.max}
                  value={s.semanticTopK}
                  onChange={(e) => up("semanticTopK", Number(e.target.value) || DEFAULT_SETTINGS.semanticTopK)}
                  onBlur={() => up("semanticTopK", semanticTopK(s))}
                />
              </label>
            </div>
            <p className="muted small">
              每次搜尋大約送給 AI {perSearch.toLocaleString()} 字（匯入片段數量 × 每段長度），這些內容都會給模型，不受「每次讀取的字數上限」限制。改了模型或切段設定後，各專案的索引要重建。
            </p>
          </fieldset>

          <RerankSettings s={s} up={up} />
        </>
      )}
    </>
  );
}

/** LLM Rerank（SPEC §12.8）：先照向量相似度取「Rerank 數量」段，請 LLM 打分，取分數最高的「匯入片段數量」段 */
function RerankSettings(props: { s: Settings; up: Up }) {
  const { s, up } = props;
  const url = (s.rerankUrl ?? "").trim();
  const external = !!url && !isLocalUrl(url);
  const topK = semanticTopK(s);
  const count = Number(s.rerankCount);
  const tooFew = Number.isFinite(count) && count <= topK;
  const models = useModelList(() => listRerankModels(url, s.rerankKey || undefined), JSON.stringify([url, s.rerankKey ?? ""]));
  const [msg, setMsg] = useState<Msg>(null);
  const [busy, setBusy] = useState(false);

  /** 測試 Rerank：用內建的範例（不用學習資料）各打一次分 */
  const test = async () => {
    setBusy(true);
    setMsg(null);
    const score = httpRerankScore({ baseUrl: url, model: s.rerankModel, apiKey: s.rerankKey || undefined });
    const parts: string[] = [];
    try {
      for (const p of RERANK_SAMPLE.passages) {
        const t0 = performance.now();
        const v = await score(RERANK_SAMPLE.query, p.text);
        parts.push(`${p.label} ${v === null ? "（沒有回數字）" : v.toFixed(2)}（${Math.round(performance.now() - t0)} 毫秒）`);
      }
      setMsg({ ok: true, text: `範例問題「${RERANK_SAMPLE.query}」：${parts.join("、")}。三段的分數應該是由高到低。` });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof RerankUnavailable ? e.message : `測試失敗：${(e as Error).message}` });
    } finally {
      setBusy(false);
    }
  };

  return (
    <fieldset className="speech-group">
      <legend>LLM Rerank</legend>
      <label className="inline-check feature-switch">
        <input type="checkbox" checked={!!s.rerankEnabled} onChange={(e) => up("rerankEnabled", e.target.checked)} />
        <span>
          <b>開啟 LLM Rerank</b>：先照向量相似度取「Rerank 數量」段，每段請 LLM 打一個 0～1 的分數，再把分數最高的「匯入片段數量」段給 AI。找得比較準，但每次搜尋要多花幾秒。
        </span>
      </label>
      {s.rerankEnabled && (
        <>
          <label>
            Rerank 服務網址（OpenAI 相容的 /chat/completions）
            <input value={s.rerankUrl} placeholder={DEFAULT_SETTINGS.rerankUrl} onChange={(e) => changeServiceUrl(s, up, "rerankUrl", "rerankKey", e.target.value)} />
          </label>
          <label>
            模型（建議用 instruct 的模型，不要用 thinking 的）
            <span className="row">
              <input value={s.rerankModel} placeholder="例如 qwen_qwen3-4b-instruct-2507" onChange={(e) => up("rerankModel", e.target.value.trim())} />
              <ListPick list={models.models} value={s.rerankModel} onPick={(v) => up("rerankModel", v)} label="從清單選 Rerank 模型" />
              <button type="button" className="btn small" onClick={() => void models.read()} disabled={!url}>
                讀取模型清單
              </button>
            </span>
            {models.msg && <span className="warn small">{models.msg.text}</span>}
          </label>
          <label>
            金鑰（選填；本機的服務通常不用；換網址會清掉）
            <input type="password" value={s.rerankKey} autoComplete="off" onChange={(e) => up("rerankKey", e.target.value.trim())} />
          </label>
          <div className="row">
            <label title="先照向量相似度取幾段來打分；要大於匯入片段數量">
              Rerank 數量（{topK + 1}～{RERANK_RANGE.count.max}）
              <input type="number" min={topK + 1} max={RERANK_RANGE.count.max} value={s.rerankCount} onChange={(e) => up("rerankCount", Number(e.target.value))} onBlur={() => up("rerankCount", rerankCount(s))} />
            </label>
            <label title="同時送出幾段；本機的服務同時送比較快，服務撐不住（很多段失敗）時調回 1">
              並行數（{RERANK_RANGE.concurrency.min}～{RERANK_RANGE.concurrency.max}）
              <input
                type="number"
                min={RERANK_RANGE.concurrency.min}
                max={RERANK_RANGE.concurrency.max}
                value={s.rerankConcurrency}
                onChange={(e) => up("rerankConcurrency", Number(e.target.value))}
                onBlur={() => up("rerankConcurrency", rerankConcurrency(s))}
              />
            </label>
          </div>
          {tooFew && <p className="warn small">Rerank 數量要大於匯入片段數量（{topK}），儲存時會調成 {topK + 1}。</p>}
          <p className="muted small">
            每次搜尋多送 {rerankCount(s)} 個請求給 Rerank 服務（每段一個，同時送 {rerankConcurrency(s)} 個）。AI 對話的步驟紀錄會寫花了幾秒、失敗幾段：很多段失敗時把並行數調低。
          </p>
          {external && (
            <label className="inline-check">
              <input type="checkbox" checked={s.rerankConsentUrl === url} onChange={(e) => up("rerankConsentUrl", e.target.checked ? url : undefined)} />
              <span>我同意把搜尋的問題與找到的片段（講義、附件、白板、對話的內容）送到這個 Rerank 服務（不是本機的服務）</span>
            </label>
          )}
          <p className="row">
            <button type="button" className="btn small" onClick={() => void test()} disabled={busy || !url || !s.rerankModel}>
              {busy ? "測試中…" : "測試 Rerank"}
            </button>
            <span className="muted small">用內建的範例（一段答得到、一段有關、一段無關），不會用到你的學習資料。</span>
          </p>
          {msg && <p className={msg.ok ? "muted small" : "warn small"}>{msg.text}</p>}
        </>
      )}
    </fieldset>
  );
}
