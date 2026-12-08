// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
import { useEffect, useRef, useState } from "react";
import SemanticSettings, { ListPick, useModelList } from "./SemanticSettings";
import VoiceSettings from "./VoiceSettings";
import ImageSettings from "./ImageSettings";
import Modal from "./Modal";
import { aiAccessChanged, BREAK_RANGE, breakConfig, CONTEXT_LIMIT_RANGE, contextLimit, DEFAULT_SETTINGS, asrUsesAiService, hasAiConsent, imageUsesAiService, isDefaultEndpoint, isFreeSetup, ttsUsesAiService, MAX_STEPS_RANGE, MAX_TOKENS_RANGE, maxSteps, maxTokens, PYTHON_RUNS_RANGE, PYTHON_TIMEOUT_RANGE, pythonMaxRuns, pythonTimeout, READ_LIMIT_RANGE, readLimit, rerankConcurrency, rerankCount, semanticTopK, type Settings } from "../lib/settings";
import PythonSettings from "../python/PythonSettings";
import ConfirmDialog from "../app/ConfirmDialog";
import { t } from "../i18n";
import { isTauri } from "../lib/secrets";
import { FREE_LIMIT_TEXT, pickFreePreset, type FreePreset, type Probe } from "../lib/freeModels";
import { chatCompletion, chatModelLabel, listChatModels, LlmError, type ChatModelEntry } from "../agent/openrouter";
import AppearanceSettings from "./AppearanceSettings";
import AboutSettings from "./AboutSettings";
import { applyAppearance } from "../lib/theme";

/** 設定頁的標籤（SPEC §16.1） */
export type SettingsTab = "service" | "behavior" | "image" | "semantic" | "media" | "python" | "look" | "about";
export const SETTINGS_TABS: ReadonlyArray<{ id: SettingsTab; label: string }> = [
  { id: "service", label: "🤖 AI 服務" },
  { id: "behavior", label: "🧠 AI 行為" },
  { id: "image", label: "🖼 圖片與動畫" },
  { id: "semantic", label: "🔎 語意搜尋" },
  { id: "media", label: "🎤 語音與影片" },
  { id: "python", label: "🐍 Python" },
  { id: "look", label: "🎨 外觀與休息" },
  // 版本、版權、授權、第三方開源套件（2026-11-29）
  { id: "about", label: "ℹ 關於" },
];
/**
 * 套用一組免費模型（「🆓 使用免費模型」）：家教與各角色換成免費的。用上面的 AI 服務產圖時，沒有免費的產圖模型，
 * 產圖模型留空（產圖停用）；另外填網址的產圖服務（用自己的金鑰）照舊（2026-11-26）
 */
export function withFreePreset(x: Settings, p: FreePreset): Settings {
  return {
    ...x,
    agentModel: p.agentModel,
    redPenModel: p.roles.redPen ?? "",
    assessModel: p.roles.assess ?? "",
    coverageModel: p.roles.coverage ?? "",
    quizModel: p.roles.quiz ?? "",
    reviewModel: p.roles.review ?? "",
    mentorModel: p.roles.mentor ?? "",
    imageModel: imageUsesAiService(x) ? "" : x.imageModel,
  };
}

/**
 * 「還原預設模型」：只換模型——家教與各角色換回預設，上面的 AI 服務的網址換回預設（預設的模型在 OpenRouter）；
 * 產圖用上面的 AI 服務時，產圖模型也換回預設。其他設定（各服務的網址與金鑰、上限、語音、語意搜尋、Python、外觀、
 * 休息提醒）都不動（第四次複查 P2：原本整份設定換回預設，自己架的服務的網址、金鑰、上限都被清掉，儲存時還刪掉那些金鑰）。
 * 金鑰跟著網址：原本是別家的網址時清掉金鑰（subagent 第三輪 P2）；同意只有原本就是預設網址（不管結尾斜線）才保留
 */
export function withDefaultModels(x: Settings): Settings {
  // 產圖原本是不是用上面的 AI 服務：換網址之前判斷（自己架在 OpenRouter 的產圖服務，換了之後會像是「用上面的」）
  const imageFollowed = imageUsesAiService(x);
  const next: Settings = {
    ...withBaseUrl(x, DEFAULT_SETTINGS.baseUrl),
    apiKey: isDefaultEndpoint(x.baseUrl) ? x.apiKey : "",
    // 只差結尾的斜線也是同一個服務：同意和金鑰一樣保留（第五次複查 P3）
    aiConsent: x.aiConsent && isDefaultEndpoint(x.baseUrl),
    agentModel: DEFAULT_SETTINGS.agentModel,
    redPenModel: DEFAULT_SETTINGS.redPenModel,
    assessModel: DEFAULT_SETTINGS.assessModel,
    coverageModel: DEFAULT_SETTINGS.coverageModel,
    quizModel: DEFAULT_SETTINGS.quizModel,
    reviewModel: DEFAULT_SETTINGS.reviewModel,
    mentorModel: DEFAULT_SETTINGS.mentorModel,
  };
  // 產圖原本用上面的 AI 服務：產圖模型與格式換回預設（預設的產圖模型在 OpenRouter，要用 OpenRouter 的格式；第五次複查 P2）。
  // 自己架的（包括剛好架在 OpenRouter 的）照舊
  return imageFollowed ? { ...next, imageModel: DEFAULT_SETTINGS.imageModel, imageFormat: DEFAULT_SETTINGS.imageFormat } : next;
}

/** 比對網址：去掉前後空白與結尾的斜線 */
const normUrl = (u: string | undefined) => (u ?? "").trim().replace(/\/+$/, "");

/**
 * 換上面的 AI 服務的網址（手動改網址、一鍵連結 OpenRouter、還原預設模型共用；第五、六次複查 P2）：
 * 語音辨識、朗讀、產圖原本跟著上面的服務的（網址空白，或填成和上面一樣），網址留空，照樣跟著新的網址；金鑰跟著網址一起清。
 * 不這樣做的話，填成和舊網址一樣的欄位會被當成「另外的服務」（沒有自己的金鑰與同意而停用），
 * 自己架在新網址的服務反而會被當成「用上面的」。自己架的（網址和上面不一樣）不動；只差結尾的斜線不算換網址
 */
export function withBaseUrl(x: Settings, url: string): Settings {
  if (normUrl(url) === normUrl(x.baseUrl)) return { ...x, baseUrl: url };
  const follow = <U extends "asrUrl" | "ttsUrl" | "imageUrl", K extends "asrKey" | "ttsKey" | "imageKey">(on: boolean, u: U, k: K) =>
    on && (x[u] ?? "").trim() ? { [u]: "", [k]: "" } : {};
  return {
    ...x,
    ...follow(asrUsesAiService(x), "asrUrl", "asrKey"),
    ...follow(ttsUsesAiService(x), "ttsUrl", "ttsKey"),
    ...follow(imageUsesAiService(x), "imageUrl", "imageKey"),
    baseUrl: url,
  };
}

/**
 * 瀏覽器開發模式的一鍵連結（從 OpenRouter 授權頁回來，App.tsx）：金鑰一定是 OpenRouter 的，網址換回預設（withBaseUrl：
 * 跟著上面的服務照樣跟著）。原本就是 OpenRouter（只差結尾斜線也算）而且有同意：同意改綁新網址，不再問一次
 * （第八次複查 P3：原本同意紀錄還綁著 …/v1/，網址換成 …/v1，下次用 AI 又問）；原本是別家：同意要重來
 */
export function withOpenRouterKey(cur: Settings, key: string): Settings {
  const keep = isDefaultEndpoint(cur.baseUrl) && hasAiConsent(cur);
  return { ...withBaseUrl(cur, DEFAULT_SETTINGS.baseUrl), apiKey: key, aiConsent: keep, consentBaseUrl: keep ? DEFAULT_SETTINGS.baseUrl : undefined };
}

/** 上次看的標籤（記在這台裝置） */
const TAB_KEY = "wb.settingsTab.v1";
export function loadSettingsTab(): SettingsTab {
  try {
    const v = localStorage.getItem(TAB_KEY);
    return SETTINGS_TABS.some((x) => x.id === v) ? (v as SettingsTab) : "service";
  } catch {
    return "service";
  }
}
function saveSettingsTab(tab: SettingsTab): void {
  try {
    localStorage.setItem(TAB_KEY, tab);
  } catch {
    /* 存不了：這次有效 */
  }
}

export default function SettingsDialog(props: { settings: Settings; hasDevKey?: boolean; devKey?: string; aiBusy?: boolean; onSave(s: Settings): void; onClose(): void }) {
  const [confirmStop, setConfirmStop] = useState<Settings | null>(null);
  const [tab, setTab] = useState<SettingsTab>(loadSettingsTab);
  const pickTab = (next: SettingsTab) => {
    setTab(next);
    saveSettingsTab(next);
  };
  /** 標籤列：上下（左右）方向鍵、Home、End 切換，焦點跟著走 */
  const onTabKey = (e: React.KeyboardEvent<HTMLButtonElement>, id: SettingsTab) => {
    const i = SETTINGS_TABS.findIndex((x) => x.id === id);
    const n = SETTINGS_TABS.length;
    const to = { ArrowDown: i + 1, ArrowRight: i + 1, ArrowUp: i - 1, ArrowLeft: i - 1, Home: 0, End: n - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    const next = SETTINGS_TABS[(to + n) % n].id;
    pickTab(next);
    (e.currentTarget.parentElement?.querySelector(`#settings-tab-${next}`) as HTMLElement | null)?.focus();
  };
  // 勾選框顯示的是「對目前這個 API 網址」的同意
  const [s, setS] = useState<Settings>({ ...props.settings, aiConsent: hasAiConsent(props.settings) });
  const [show, setShow] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [connectMsg, setConnectMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [freeAsk, setFreeAsk] = useState<FreePreset | null>(null);
  const [freeBusy, setFreeBusy] = useState(false);
  const [freeMsg, setFreeMsg] = useState<string | null>(null);
  // 外觀（SPEC §7.5）：點了就先套用看看；按「儲存」才保留，取消或關閉視窗就改回原本的
  const saved = useRef(props.settings);
  saved.current = props.settings;
  useEffect(() => applyAppearance(s), [s.theme, s.fontSize]);
  useEffect(() => () => applyAppearance(saved.current), []);

  /** 🆓 使用免費模型：先查 OpenRouter 上還有哪些模型，再跳出確認視窗（SPEC §16.3） */
  const askFree = async () => {
    setFreeMsg(null);
    setFreeBusy(true);
    try {
      // 已經同意使用 AI 服務、也有金鑰時，實際試送一個很短的請求（只有「hi」，不含學習內容），
      // 跳過被 OpenRouter 隱私設定擋下的模型
      const key = s.apiKey || (props.devKey ?? "");
      const probe: Probe | undefined =
        key && s.aiConsent
          ? async (model) => {
              try {
                await chatCompletion({ apiKey: key, baseUrl: s.baseUrl }, { model, messages: [{ role: "user", content: "hi" }], max_tokens: 1 });
                return "ok";
              } catch (e) {
                const status = e instanceof LlmError ? e.status : 0;
                return status === 404 ? "policy" : status === 429 ? "ok" : "error";
              }
            }
          : undefined;
      setFreeAsk(await pickFreePreset(s.baseUrl, probe));
    } catch (e) {
      setFreeMsg(`查不到免費模型：${(e as Error).message}`);
    } finally {
      setFreeBusy(false);
    }
  };
  const applyFree = (p: FreePreset) => {
    setS((x) => withFreePreset(x, p));
    setFreeAsk(null);
    setFreeMsg("已套用免費模型，按「儲存」後生效。");
  };

  const connect = async () => {
    setConnectMsg(null);
    setConnecting(true);
    try {
      const { connectOpenRouter } = await import("../lib/openrouterConnect");
      const key = await connectOpenRouter();
      if (key) {
        // 一鍵連結的金鑰一定是 OpenRouter：網址改回預設
        // 跟著上面的語音辨識、朗讀、產圖照樣跟著（withBaseUrl；第六次複查 P2）
        setS((x) => ({ ...withBaseUrl(x, DEFAULT_SETTINGS.baseUrl), apiKey: key, aiConsent: isDefaultEndpoint(x.baseUrl) ? x.aiConsent : false }));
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
  /**
   * 家教與各角色模型的清單（2026-11-28 使用者實測 2.3：原本要上 OpenRouter 找名稱複製）：讀 {API 網址}/models，
   * 自己架的服務（OpenAI 標準格式）也讀得到。換了網址或金鑰，舊的清單不顯示，要重新讀
   */
  const chatModels = useModelList<ChatModelEntry>(() => listChatModels(s.baseUrl, s.apiKey || undefined), JSON.stringify([normUrl(s.baseUrl), s.apiKey]));
  /** 只列免費模型（OpenRouter 的清單才有這個選項；預設不勾） */
  const [freeOnly, setFreeOnly] = useState(false);
  const openrouterList = /openrouter\.ai/i.test(s.baseUrl);
  const allModels = chatModels.models;
  const shownModels = allModels && openrouterList && freeOnly ? allModels.filter((m) => m.free) : allModels;
  const modelLabels = new Map((allModels ?? []).map((m) => [m.id, chatModelLabel(m)]));
  /** 模型欄位旁邊的選單；role：角色的欄位，多一個「用家教的模型」（清空） */
  const modelPick = (value: string, onPick: (v: string) => void, label: string, role = false) => (
    <ListPick
      list={shownModels?.map((m) => m.id) ?? null}
      all={allModels?.map((m) => m.id)}
      value={value}
      onPick={onPick}
      label={label}
      optionLabel={(id) => modelLabels.get(id) ?? id}
      clearLabel={role ? "（用家教的模型）" : undefined}
    />
  );
  // 換了 API 網址（資料會送到別的服務）就要重新同意；金鑰跟著網址：網址真的變了就清掉金鑰，不把原本服務的金鑰
  // 帶到新的服務（讀模型清單、之後的 AI 請求；2026-11-26 複查 P2，和其他服務的 changeServiceUrl 一樣）
  /**
   * 這次開始編輯 API 網址欄時的網址（游標進入欄位時記下，離開時清掉）：誰跟著上面的服務照它判斷。
   * 一個字一個字打，打到一半剛好和某個自己架的服務一樣，不會把它當成跟著上面而清掉（subagent P3）；
   * 同一個視窗裡之前改過網址、之後剛設好的服務，照最新的設定判斷，不拿打開視窗時的網址（第七次複查 P2）
   */
  const baseAnchor = useRef<string | null>(null);
  const setBaseUrl = (url: string) =>
    setS((x) => ({
      // 跟著上面的語音辨識、朗讀、產圖照樣跟著新的網址（withBaseUrl；第六次複查 P2）
      ...withBaseUrl({ ...x, baseUrl: baseAnchor.current ?? x.baseUrl }, url),
      // 只差結尾的斜線算同一個服務：金鑰、同意都照草稿裡的（和 withBaseUrl、還原預設模型一樣）。網址真的變了才清：
      // 同意保留使用者在草稿裡的選擇（第七次複查 P2：原本讀回打開視窗前的同意，剛取消的勾選又被恢復）；
      // 換回原本的網址也不自動恢復同意，要自己再勾
      apiKey: normUrl(url) !== normUrl(x.baseUrl) ? "" : x.apiKey,
      aiConsent: normUrl(url) === normUrl(x.baseUrl) ? x.aiConsent : false,
    }));
  // 免費模式：家教 agent 用的是免費模型（對話視窗顯示「🆓 免費模式」）
  const save = () => {
    // 匯入片段數量、Rerank 數量（至少匯入片段數量 + 1）、並行數調回範圍內（SPEC §12.8）
    const next = {
      ...s,
      freeMode: isFreeSetup(s),
      readLimit: readLimit(s),
      contextLimit: contextLimit(s),
      maxTokens: maxTokens(s),
      maxSteps: maxSteps(s),
      pythonTimeout: pythonTimeout(s),
      pythonMaxRuns: pythonMaxRuns(s),
      semanticTopK: semanticTopK(s),
      rerankCount: rerankCount(s),
      rerankConcurrency: rerankConcurrency(s),
      consentBaseUrl: s.aiConsent ? s.baseUrl : undefined,
    };
    // AI 工作中改了金鑰、網址或同意：先問，確認後停止 AI 再儲存
    if (props.aiBusy && aiAccessChanged(props.settings, next)) setConfirmStop(next);
    else props.onSave(next);
  };
  return (
    <Modal
      title="⚙ 設定"
      className="settings-modal"
      onClose={props.onClose}
      footer={
        <>
          <button
            type="button"
            className="btn small"
            onClick={() => {
              setS(withDefaultModels(s));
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
      {freeAsk && (
        <Modal
          title="🆓 使用免費模型"
          onClose={() => setFreeAsk(null)}
          footer={
            <>
              <div className="spacer" />
              <button type="button" className="btn" onClick={() => setFreeAsk(null)}>取消</button>
              <button type="button" className="btn primary" onClick={() => applyFree(freeAsk)}>使用免費模型</button>
            </>
          }
        >
          <p>
            所有角色（家教、紅筆、涵蓋度、口試、評分、內容審查）都會使用：<code>{freeAsk.agentModel}</code>
            {freeAsk.fallback && "（推薦的模型目前不能用，改用 OpenRouter 自動挑選的免費模型，每次可能不同，品質也可能不穩）"}
          </p>
          {!!freeAsk.policyBlocked?.length && (
            <p className="warn small">
              這些推薦的模型被你的 OpenRouter 隱私設定擋下了（供應商可能保留或用你的內容訓練模型）：{freeAsk.policyBlocked.join("、")}。
              {freeAsk.fallback && !freeAsk.allBlocked && "OpenRouter 自動挑選時也可能挑到被擋下的模型，偶爾會失敗，再試一次即可。"}
            </p>
          )}
          {freeAsk.allBlocked && (
            <p className="warn small">
              你的 OpenRouter 隱私設定目前擋下了推薦的免費模型，OpenRouter 自動挑選的免費模型試了兩次也都被擋下，套用之後大概不能用。若能接受供應商可能保留或用你的內容訓練模型，請先到 OpenRouter 網站的 Settings → Privacy 開啟對應的選項，再回來按一次。
            </p>
          )}
          <ul>
            <li>次數限制：{FREE_LIMIT_TEXT}。家教每一輪約呼叫 3～10 次，所以一天大約可以問 5～15 輪；開啟嚴格模式會用得更快。</li>
            <li>隱私：部分免費模型的供應商會保留你送出的內容，甚至拿去訓練模型。請不要在白板或對話中寫姓名、學校、電話等個人資料。</li>
            <li>速度：免費模型通常比較慢，家教回一輪可能要半分鐘到一分鐘以上。</li>
            <li>不能用的功能：用上面的 AI 服務的 AI 產圖、AI 美化、AI 微調（沒有免費的產圖模型；另外填網址的產圖服務照常）；用上面的 AI 服務的朗讀 API（改用系統語音；自己架的朗讀服務照常）。請 AI 重新標註、紅筆、口試等其他功能照常可用。</li>
          </ul>
          <p className="muted small">之後可以按「還原預設模型」換回付費模型。</p>
        </Modal>
      )}
      <div className="settings-layout">
        <div className="settings-tabs" role="tablist" aria-label="設定的分類" aria-orientation="vertical">
          {SETTINGS_TABS.map((x) => (
            <button
              key={x.id}
              type="button"
              role="tab"
              id={`settings-tab-${x.id}`}
              aria-selected={tab === x.id}
              aria-controls={`settings-panel-${x.id}`}
              tabIndex={tab === x.id ? 0 : -1}
              onClick={() => pickTab(x.id)}
              onKeyDown={(e) => onTabKey(e, x.id)}
            >
              {x.label}
            </button>
          ))}
        </div>
        {/* 每個標籤的內容都掛著、只藏起來：切標籤不會中止 Python 的預先下載、清掉測試的結果（第一輪複查） */}
        <div className="settings-panel">
          <div className="form" role="tabpanel" id="settings-panel-service" aria-labelledby="settings-tab-service" hidden={tab !== "service"}>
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
              <input
                value={s.baseUrl}
                onFocus={() => (baseAnchor.current = s.baseUrl)}
                onBlur={() => (baseAnchor.current = null)}
                onChange={(e) => setBaseUrl(e.target.value.trim())}
              />
              <span className="muted small">換成別的服務時，金鑰會清掉（要填那個服務的金鑰），也要重新同意把內容送過去。</span>
            </label>
            <label className="inline-check">
              <input type="checkbox" checked={s.aiConsent} onChange={(e) => up("aiConsent", e.target.checked)} /> 我同意把題目、白板內容與對話送到上面的 AI 服務處理
            </label>
            <label>
              家教 agent 模型（需要能讀圖，最好支援 tools）
              <span className="row">
                <input value={s.agentModel} onChange={(e) => up("agentModel", e.target.value.trim())} />
                {modelPick(s.agentModel, (v) => up("agentModel", v), "從清單選家教模型")}
                <button type="button" className="btn small" onClick={() => void chatModels.read()} disabled={!s.baseUrl.trim()}>
                  讀取模型清單
                </button>
              </span>
              {chatModels.msg && <span className="warn small">{chatModels.msg.text}</span>}
            </label>
            {openrouterList && !!allModels?.length && (
              <label className="inline-check">
                <input type="checkbox" checked={freeOnly} onChange={(e) => setFreeOnly(e.target.checked)} /> 只列免費模型（名稱結尾是 :free，和 openrouter/free；清單上 {allModels.filter((m) => m.free).length} 個；家教與各角色的選單都照這個）
              </label>
            )}
            {!!allModels?.length && <span className="muted small">👁 看圖、🔧 工具：清單上寫了支援的才標（自己架的服務多半沒寫，只列名稱）。</span>}
            <div className="free-row">
              <button type="button" className="btn small" disabled={freeBusy || !isDefaultEndpoint(s.baseUrl)} onClick={() => void askFree()} title={isDefaultEndpoint(s.baseUrl) ? "一次套用整組免費模型" : "只有 OpenRouter 有免費模型"}>
                {freeBusy ? "查詢免費模型中…" : "🆓 使用免費模型"}
              </button>
              <span className="muted small">不用儲值也能用，但有次數限制（{FREE_LIMIT_TEXT}），而且不能用上面 AI 服務的產圖（自己架的產圖服務照常）。</span>
              {freeMsg && <span className="ok-text small">{freeMsg}</span>}
            </div>
            <details className="role-models" open={!!(s.redPenModel || s.assessModel || s.coverageModel || s.quizModel || s.reviewModel || s.mentorModel)}>
              <summary>各角色模型（選填）</summary>
              <p className="muted small">空白表示使用家教 agent 的模型。例如紅筆批改用比較便宜的模型、評分用比較強的模型。</p>
              <label>
                🖍 紅筆批改員
                <span className="row">
                  <input value={s.redPenModel} placeholder={s.agentModel} onChange={(e) => up("redPenModel", e.target.value.trim())} />
                  {modelPick(s.redPenModel, (v) => up("redPenModel", v), "從清單選紅筆批改員的模型", true)}
                </span>
              </label>
              <label>
                🔍 涵蓋度檢查員
                <span className="row">
                  <input value={s.coverageModel} placeholder={s.agentModel} onChange={(e) => up("coverageModel", e.target.value.trim())} />
                  {modelPick(s.coverageModel, (v) => up("coverageModel", v), "從清單選涵蓋度檢查員的模型", true)}
                </span>
              </label>
              <label>
                🙋 口試官
                <span className="row">
                  <input value={s.quizModel} placeholder={s.agentModel} onChange={(e) => up("quizModel", e.target.value.trim())} />
                  {modelPick(s.quizModel, (v) => up("quizModel", v), "從清單選口試官的模型", true)}
                </span>
              </label>
              <label>
                📝 評分員
                <span className="row">
                  <input value={s.assessModel} placeholder={s.agentModel} onChange={(e) => up("assessModel", e.target.value.trim())} />
                  {modelPick(s.assessModel, (v) => up("assessModel", v), "從清單選評分員的模型", true)}
                </span>
              </label>
              <label>
                🛡 內容審查員（嚴格模式用；建議用比較強的模型）
                <span className="row">
                  <input value={s.reviewModel} placeholder={s.agentModel} onChange={(e) => up("reviewModel", e.target.value.trim())} />
                  {modelPick(s.reviewModel, (v) => up("reviewModel", v), "從清單選內容審查員的模型", true)}
                </span>
              </label>
              <label>
                🧭 學習總導師（要讀大量資料做分析；建議用比較強的模型）
                <span className="row">
                  <input value={s.mentorModel} placeholder={s.agentModel} onChange={(e) => up("mentorModel", e.target.value.trim())} />
                  {modelPick(s.mentorModel, (v) => up("mentorModel", v), "從清單選學習總導師的模型", true)}
                </span>
              </label>
            </details>
          </div>
          <div className="form" role="tabpanel" id="settings-panel-behavior" aria-labelledby="settings-tab-behavior" hidden={tab !== "behavior"}>
            <label className="inline-check">
              <input type="checkbox" checked={s.strictMode} onChange={(e) => up("strictMode", e.target.checked)} /> 🛡 嚴格模式：家教寫上白板的內容（文字與圖）先由內容審查員對照講義或詳解檢查，沒通過就重寫或不寫入（每次寫白板多 5～15 秒，費用約多一倍）。AI 做的互動模擬不審查
            </label>
            <div className="row">
              <label>
                工具呼叫協定
                <select value={s.protocol} onChange={(e) => up("protocol", e.target.value as Settings["protocol"])}>
                  <option value="auto">自動（依模型能力）</option>
                  <option value="native">原生 tool calling</option>
                  <option value="json">JSON 協定（相容模式）</option>
                </select>
              </label>
              <label title="AI 每一輪最多做幾步（讀資料、寫白板、畫圖各算一步）；步驟越多，一輪越久、費用越高">
                每輪最多步驟（{MAX_STEPS_RANGE.min}～{MAX_STEPS_RANGE.max}）
                <input
                  type="number"
                  min={MAX_STEPS_RANGE.min}
                  max={MAX_STEPS_RANGE.max}
                  value={s.maxSteps}
                  onChange={(e) => up("maxSteps", Number(e.target.value))}
                  onBlur={() => up("maxSteps", maxSteps(s))}
                />
              </label>
              <label title="AI 每次讀取資料（總導師讀的進度、評分、某一刷的內容，以及對話裡附上的文件）最多幾個字；超過就截斷並註明。實際每一輪不超過上下文壓縮門檻（和模型上下文長度的 80% 取小的）的 1/5，小模型會自動收小；要讀更多，連門檻一起調高。">
                AI 每次讀取的字數上限
                <input
                  type="number"
                  min={READ_LIMIT_RANGE.min}
                  max={READ_LIMIT_RANGE.max}
                  step={1000}
                  value={s.readLimit}
                  onChange={(e) => up("readLimit", Number(e.target.value) || DEFAULT_SETTINGS.readLimit)}
                  onBlur={() => up("readLimit", readLimit(s))}
                />
              </label>
              <label title="同一輪裡 AI 讀進來的資料越積越多時，超過這個門檻的 70% 就把最舊的工具結果換成一行說明。實際門檻取這個值與模型上下文長度 × 80% 的較小者。設大一點 AI 記得更多，但每一步都會整包重送，費用跟著變大。">
                上下文壓縮門檻（token）
                <input
                  type="number"
                  min={CONTEXT_LIMIT_RANGE.min}
                  max={CONTEXT_LIMIT_RANGE.max}
                  step={16000}
                  value={s.contextLimit}
                  onChange={(e) => up("contextLimit", Number(e.target.value) || DEFAULT_SETTINGS.contextLimit)}
                  onBlur={() => up("contextLimit", contextLimit(s))}
                />
              </label>
              <label title="所有語言模型（家教、總導師、各角色、摘要、PDF 轉錄…）每次回應最多寫幾個 token（另外填網址的 LLM 校稿、LLM Rerank 用那個服務的預設）；會思考的模型連思考的部分一起算。這是上限，模型沒寫那麼多就不會多花錢；但 OpenRouter 會先保留最多可能用到的費用，餘額不多時可以調低。模型清單查得到時，實際上限不超過「模型上下文 − 上下文壓縮門檻」與模型每次最多能輸出的量。回應被截斷時會提示怎麼調。">
                每次回應最多幾個 token
                <input
                  type="number"
                  min={MAX_TOKENS_RANGE.min}
                  max={MAX_TOKENS_RANGE.max}
                  step={1000}
                  value={s.maxTokens}
                  onChange={(e) => up("maxTokens", Number(e.target.value) || DEFAULT_SETTINGS.maxTokens)}
                  onBlur={() => up("maxTokens", maxTokens(s))}
                />
              </label>
            </div>
            <label className="inline-check">
              <input type="checkbox" checked={s.pubchem !== false} onChange={(e) => up("pubchem", e.target.checked)} /> 允許用化合物名稱查詢結構（PubChem，只送出化合物名稱）
            </label>
          </div>
          <div className="form" role="tabpanel" id="settings-panel-image" aria-labelledby="settings-tab-image" hidden={tab !== "image"}>
            <ImageSettings s={s} up={up} />
          </div>
          <div className="form" role="tabpanel" id="settings-panel-semantic" aria-labelledby="settings-tab-semantic" hidden={tab !== "semantic"}>
            <SemanticSettings s={s} up={up} />
          </div>
          <div className="form" role="tabpanel" id="settings-panel-media" aria-labelledby="settings-tab-media" hidden={tab !== "media"}>
            <VoiceSettings s={s} up={up} />
            <fieldset className="speech-group">
              <legend>🎬 AI 看影片（學習包的影片、對話附件的影片、白板上的影片）</legend>
              <label className="inline-check">
                <input type="radio" checked={s.videoInput !== "native"} onChange={() => up("videoInput", "frames")} /> 截圖＋字幕：在這台電腦上截圖（一段最多 12 張）並附上字幕，能讀圖的模型都能用（預設）
              </label>
              <label className="inline-check">
                <input type="radio" checked={s.videoInput === "native"} onChange={() => up("videoInput", "native")} /> 直接看影片：把要看的那一段送給模型（一次最多 60 秒；比較長的影片要邊播邊錄，等和那一段一樣長的時間；模型不能看影片時改用截圖）
              </label>
              <label className="inline-check">
                <input type="checkbox" checked={s.videoAsr !== false} onChange={(e) => up("videoAsr", e.target.checked)} /> 沒有字幕時，用語音辨識把那一段的聲音轉成文字（聲音會送到上面的「語音辨識服務」；不附前後文、不校稿）
              </label>
            </fieldset>
          </div>
          <div className="form" role="tabpanel" id="settings-panel-python" aria-labelledby="settings-tab-python" hidden={tab !== "python"}>
            <PythonSettings
              timeout={s.pythonTimeout ?? DEFAULT_SETTINGS.pythonTimeout}
              maxRuns={s.pythonMaxRuns ?? DEFAULT_SETTINGS.pythonMaxRuns}
              timeoutRange={PYTHON_TIMEOUT_RANGE}
              runsRange={PYTHON_RUNS_RANGE}
              onTimeout={(v) => up("pythonTimeout", v)}
              onMaxRuns={(v) => up("pythonMaxRuns", v)}
              onBlurTimeout={() => up("pythonTimeout", pythonTimeout(s))}
              onBlurRuns={() => up("pythonMaxRuns", pythonMaxRuns(s))}
            />
          </div>
          <div className="form" role="tabpanel" id="settings-panel-look" aria-labelledby="settings-tab-look" hidden={tab !== "look"}>
            <AppearanceSettings theme={s.theme} fontSize={s.fontSize} onTheme={(v) => up("theme", v)} onFontSize={(v) => up("fontSize", v)} />
            <fieldset className="speech-group">
              <legend>⏰ 休息提醒</legend>
              <label className="inline-check">
                <input type="checkbox" checked={s.breakEnabled !== false} onChange={(e) => up("breakEnabled", e.target.checked)} /> 用一段時間就提醒休息（只算 App 畫面看得到的時間；離開超過休息時間就重新計時）
              </label>
              {s.breakEnabled !== false && (
                <div className="row">
                  <label>
                    每隔幾分鐘提醒（{BREAK_RANGE.interval.min}～{BREAK_RANGE.interval.max}）
                    <input
                      type="number"
                      min={BREAK_RANGE.interval.min}
                      max={BREAK_RANGE.interval.max}
                      value={s.breakInterval}
                      onChange={(e) => up("breakInterval", Number(e.target.value))}
                      onBlur={() => up("breakInterval", breakConfig({ ...s, breakEnabled: true })!.intervalMin)}
                    />
                  </label>
                  <label>
                    休息幾分鐘（{BREAK_RANGE.length.min}～{BREAK_RANGE.length.max}）
                    <input
                      type="number"
                      min={BREAK_RANGE.length.min}
                      max={BREAK_RANGE.length.max}
                      value={s.breakLength}
                      onChange={(e) => up("breakLength", Number(e.target.value))}
                      onBlur={() => up("breakLength", breakConfig({ ...s, breakEnabled: true })!.lengthMin)}
                    />
                  </label>
                </div>
              )}
            </fieldset>
          </div>
          <div className="form" role="tabpanel" id="settings-panel-about" aria-labelledby="settings-tab-about" hidden={tab !== "about"}>
            {/* 切到這個標籤才掛上：第三方套件清單要讀檔，沒看就不讀 */}
            {tab === "about" && <AboutSettings />}
          </div>
        </div>
      </div>
      {confirmStop && (
        <ConfirmDialog
          title={t("settings.busyTitle")}
          message={t("settings.busyBody")}
          confirmLabel={t("settings.busyConfirm")}
          danger
          onCancel={() => setConfirmStop(null)}
          onConfirm={() => {
            const next = confirmStop;
            setConfirmStop(null);
            props.onSave(next);
          }}
        />
      )}
    </Modal>
  );
}
