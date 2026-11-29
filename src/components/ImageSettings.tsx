// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 設定頁的「🖼 圖片與動畫」標籤（2026-11-26 使用者定案）：
 * - 每一輪的次數上限（1～50）：畫圖（圖形、化學式、標籤）、AI 產圖（產圖、微調）、動畫，三個分開算。
 * - AI 產圖：服務網址（空白＝上面的 AI 服務，沿用它的金鑰與同意；填別的網址＝另外的服務，用自己的金鑰，
 *   不是本機時要另外同意）、格式（OpenRouter／OpenAI）、產圖模型（讀取模型清單）。
 *   寫產圖描述、看圖改描述照舊用上面的 AI 服務與家教模型。
 */
import { listImageModels } from "../agent/openrouter";
import { ROUND_LIMIT_RANGE } from "../agent/roundLimits";
import { isLocalUrl } from "../agent/semantic";
import { imageUsesAiService, isFreeSetup, roundLimits, type Settings } from "../lib/settings";
import { changeServiceUrl, ListPick, useModelList, type Up } from "./SemanticSettings";

type LimitKey = "drawLimit" | "imageLimit" | "animLimit";
const LIMITS: ReadonlyArray<{ key: LimitKey; of: "draw" | "image" | "anim"; label: string; title: string }> = [
  { key: "drawLimit", of: "draw", label: "畫圖", title: "圖形（draw_figure）、化學式、替產圖加標籤：在這台電腦上畫，不花錢" },
  { key: "imageLimit", of: "image", label: "AI 產圖", title: "產圖、微調：用產圖模型，要花錢、比較慢" },
  { key: "animLimit", of: "anim", label: "動畫", title: "會動的圖（含重畫）" },
];

export default function ImageSettings(props: { s: Settings; up: Up }) {
  const { s, up } = props;
  const url = (s.imageUrl ?? "").trim();
  const aiService = imageUsesAiService(s);
  const external = !aiService && !isLocalUrl(url);
  /** 讀模型清單用的網址與金鑰：網址空白時是上面的 AI 服務與它的金鑰 */
  const listBase = aiService ? s.baseUrl : url;
  const listKey = aiService ? s.apiKey || undefined : s.imageKey || undefined;
  const models = useModelList(() => listImageModels(listBase, listKey), JSON.stringify([listBase, listKey ?? ""]));
  const limits = roundLimits(s);
  return (
    <>
      <fieldset className="speech-group">
        <legend>每一輪的次數上限</legend>
        <div className="row">
          {LIMITS.map((l) => (
            <label key={l.key} title={l.title}>
              {l.label}（{ROUND_LIMIT_RANGE.min}～{ROUND_LIMIT_RANGE.max}）
              <input type="number" min={ROUND_LIMIT_RANGE.min} max={ROUND_LIMIT_RANGE.max} value={s[l.key]} onChange={(e) => up(l.key, Number(e.target.value))} onBlur={() => up(l.key, limits[l.of])} />
            </label>
          ))}
        </div>
        <p className="muted small">
          三個分開算：畫圖是圖形、化學式、替產圖加標籤（在這台電腦上畫，不花錢）；AI 產圖是產圖與微調（要花錢、比較慢）；動畫含重畫。次數越多，AI 一輪可能做越久。
        </p>
      </fieldset>
      <fieldset className="speech-group">
        <legend>AI 產圖</legend>
        <label>
          網址（空白＝用上面的 AI 服務）
          <input
            value={s.imageUrl}
            placeholder="空白＝上面的 AI 服務；自己架的例如 http://127.0.0.1:7860/v1"
            // 金鑰跟著網址：換了網址就清掉，不把原本服務的金鑰帶到新的服務（讀模型清單、產圖；複查 P2）
            onChange={(e) => changeServiceUrl(s, up, "imageUrl", "imageKey", e.target.value)}
          />
        </label>
        <label>
          格式
          <select value={s.imageFormat} onChange={(e) => up("imageFormat", e.target.value === "openai" ? "openai" : "openrouter")}>
            <option value="openrouter">OpenRouter（chat/completions）</option>
            <option value="openai">OpenAI（images/generations；有參考圖時 images/edits）</option>
          </select>
        </label>
        <label>
          產圖模型
          <span className="row">
            <input value={s.imageModel} placeholder="（空白：不使用 AI 產圖）" onChange={(e) => up("imageModel", e.target.value.trim())} />
            <ListPick list={models.models} value={s.imageModel} onPick={(v) => up("imageModel", v)} label="從清單選產圖模型" />
            <button type="button" className="btn small" onClick={() => void models.read()}>
              讀取模型清單
            </button>
          </span>
          {models.msg && <span className="warn small">{models.msg.text}</span>}
        </label>
        {aiService ? (
          <p className="muted small">
            {isFreeSetup(s)
              ? "免費模式不能用上面 AI 服務的產圖（沒有免費的產圖模型）；填自己架的產圖服務網址就能用。"
              : "用上面的 AI 服務的金鑰與同意。寫產圖描述、看圖改描述用家教模型。"}
          </p>
        ) : (
          <>
            <label>
              金鑰（選填；本機的服務通常不用。上面的 AI 服務金鑰不會送到這裡；換網址會清掉）
              <input type="password" value={s.imageKey} autoComplete="off" onChange={(e) => up("imageKey", e.target.value.trim())} />
            </label>
            {external && (
              <label className="inline-check">
                <input type="checkbox" checked={s.imageConsentUrl === url} onChange={(e) => up("imageConsentUrl", e.target.checked ? url : undefined)} />
                <span>我同意把產圖的描述與參考圖（白板上的草圖、要微調的圖）送到這個產圖服務（不是本機的服務）</span>
              </label>
            )}
            <p className="muted small">寫產圖描述、看圖改描述照舊用上面的 AI 服務與家教模型；這個網址只用來產圖。服務要允許跨來源請求（CORS），App 才連得上。免費模式也能用。</p>
          </>
        )}
      </fieldset>
    </>
  );
}
