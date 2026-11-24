import { useEffect, useRef, useState } from "react";
import SemanticSettings from "./SemanticSettings";
import Modal from "./Modal";
import { aiAccessChanged, BREAK_RANGE, breakConfig, CONTEXT_LIMIT_RANGE, contextLimit, DEFAULT_SETTINGS, hasAiConsent, isDefaultEndpoint, isFreeSetup, MAX_STEPS_RANGE, maxSteps, PYTHON_RUNS_RANGE, PYTHON_TIMEOUT_RANGE, pythonMaxRuns, pythonTimeout, READ_LIMIT_RANGE, readLimit, rerankConcurrency, rerankCount, semanticTopK, type Settings } from "../lib/settings";
import PythonSettings from "../python/PythonSettings";
import ConfirmDialog from "../app/ConfirmDialog";
import { t } from "../i18n";
import { isTauri } from "../lib/secrets";
import { FREE_LIMIT_TEXT, isFreeModel, pickFreePreset, type FreePreset, type Probe } from "../lib/freeModels";
import { chatCompletion, LlmError } from "../agent/openrouter";
import AppearanceSettings from "./AppearanceSettings";
import { applyAppearance } from "../lib/theme";

/** 設定頁的標籤（SPEC §16.1） */
export type SettingsTab = "service" | "behavior" | "semantic" | "media" | "python" | "look";
export const SETTINGS_TABS: ReadonlyArray<{ id: SettingsTab; label: string }> = [
  { id: "service", label: "🤖 AI 服務" },
  { id: "behavior", label: "🧠 AI 行為" },
  { id: "semantic", label: "🔎 語意搜尋" },
  { id: "media", label: "🎤 語音與影片" },
  { id: "python", label: "🐍 Python" },
  { id: "look", label: "🎨 外觀與休息" },
];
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
    setS((x) => ({
      ...x,
      agentModel: p.agentModel,
      redPenModel: p.roles.redPen ?? "",
      assessModel: p.roles.assess ?? "",
      coverageModel: p.roles.coverage ?? "",
      quizModel: p.roles.quiz ?? "",
      reviewModel: p.roles.review ?? "",
      mentorModel: p.roles.mentor ?? "",
      // 沒有免費的產圖模型：留空，產圖功能停用
      imageModel: "",
    }));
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
  // 免費模式：家教 agent 用的是免費模型（對話視窗顯示「🆓 免費模式」）
  const save = () => {
    // 匯入片段數量、Rerank 數量（至少匯入片段數量 + 1）、並行數調回範圍內（SPEC §12.8）
    const next = {
      ...s,
      freeMode: isFreeSetup(s),
      readLimit: readLimit(s),
      contextLimit: contextLimit(s),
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
              const keepConsent = s.aiConsent && s.baseUrl === DEFAULT_SETTINGS.baseUrl;
              // 外觀不算模型，保留目前選的
              setS({ ...DEFAULT_SETTINGS, apiKey: s.apiKey, aiConsent: keepConsent, theme: s.theme, fontSize: s.fontSize });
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
            <li>不能用的功能：AI 產圖、AI 美化、AI 微調（沒有免費的產圖模型）。請 AI 重新標註、紅筆、口試等其他功能照常可用。</li>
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
              <input value={s.baseUrl} onChange={(e) => setBaseUrl(e.target.value.trim())} />
              <span className="muted small">換成別的服務時，需要重新同意把內容送過去。</span>
            </label>
            <label className="inline-check">
              <input type="checkbox" checked={s.aiConsent} onChange={(e) => up("aiConsent", e.target.checked)} /> 我同意把題目、白板內容與對話送到上面的 AI 服務處理
            </label>
            <label>
              家教 agent 模型（需要能讀圖，最好支援 tools）
              <input value={s.agentModel} onChange={(e) => up("agentModel", e.target.value.trim())} />
            </label>
            <label>
              產圖模型
              <input value={s.imageModel} placeholder="（空白：不使用 AI 產圖）" onChange={(e) => up("imageModel", e.target.value.trim())} />
            </label>
            <div className="free-row">
              <button type="button" className="btn small" disabled={freeBusy || !isDefaultEndpoint(s.baseUrl)} onClick={() => void askFree()} title={isDefaultEndpoint(s.baseUrl) ? "一次套用整組免費模型" : "只有 OpenRouter 有免費模型"}>
                {freeBusy ? "查詢免費模型中…" : "🆓 使用免費模型"}
              </button>
              <span className="muted small">不用儲值也能用，但有次數限制（{FREE_LIMIT_TEXT}），而且不能用 AI 產圖。</span>
              {freeMsg && <span className="ok-text small">{freeMsg}</span>}
            </div>
            <details className="role-models" open={!!(s.redPenModel || s.assessModel || s.coverageModel || s.quizModel || s.reviewModel || s.mentorModel)}>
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
              <label>
                🛡 內容審查員（嚴格模式用；建議用比較強的模型）
                <input value={s.reviewModel} placeholder={s.agentModel} onChange={(e) => up("reviewModel", e.target.value.trim())} />
              </label>
              <label>
                🧭 學習總導師（要讀大量資料做分析；建議用比較強的模型）
                <input value={s.mentorModel} placeholder={s.agentModel} onChange={(e) => up("mentorModel", e.target.value.trim())} />
              </label>
            </details>
          </div>
          <div className="form" role="tabpanel" id="settings-panel-behavior" aria-labelledby="settings-tab-behavior" hidden={tab !== "behavior"}>
            <label className="inline-check">
              <input type="checkbox" checked={s.strictMode} onChange={(e) => up("strictMode", e.target.checked)} /> 🛡 嚴格模式：家教寫上白板的內容（文字與圖）先由內容審查員對照講義或詳解檢查，沒通過就重寫或不寫入（每次寫白板多 5～15 秒，費用約多一倍）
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
              <label title="AI 每次讀取資料（總導師讀的進度、評分、某一刷的內容，以及對話裡附上的文件）最多幾個字；超過就截斷並註明。模型的上下文更大時可以拉高。">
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
            </div>
            <label className="inline-check">
              <input type="checkbox" checked={s.pubchem !== false} onChange={(e) => up("pubchem", e.target.checked)} /> 允許用化合物名稱查詢結構（PubChem，只送出化合物名稱）
            </label>
          </div>
          <div className="form" role="tabpanel" id="settings-panel-semantic" aria-labelledby="settings-tab-semantic" hidden={tab !== "semantic"}>
            <SemanticSettings s={s} up={up} />
          </div>
          <div className="form" role="tabpanel" id="settings-panel-media" aria-labelledby="settings-tab-media" hidden={tab !== "media"}>
            <fieldset className="speech-group">
              <legend>🎤 語音輸入（白板與對話框）</legend>
              <label className="inline-check">
                <input type="radio" checked={s.speechMode !== "asr"} onChange={() => up("speechMode", "browser")} /> 瀏覽器內建：免費、即時（預設）
              </label>
              <label className="inline-check">
                <input type="radio" checked={s.speechMode === "asr"} onChange={() => up("speechMode", "asr")} /> AI 語音辨識：錄音後送語音辨識模型，比較準（每分鐘不到 0.0005 美元；錄音會送到上面的 AI 服務）
              </label>
              {s.speechMode === "asr" && (
                <label>
                  語音辨識模型
                  <input value={s.asrModel} placeholder={DEFAULT_SETTINGS.asrModel} onChange={(e) => up("asrModel", e.target.value.trim())} />
                </label>
              )}
              {s.speechMode === "asr" && isFreeModel(s.agentModel) && <p className="muted small">免費模式沒有免費的語音辨識模型，會改用瀏覽器內建。</p>}
            </fieldset>
            <fieldset className="speech-group">
              <legend>🎬 AI 看影片（學習包的影片、對話附件的影片、白板上的影片）</legend>
              <label className="inline-check">
                <input type="radio" checked={s.videoInput !== "native"} onChange={() => up("videoInput", "frames")} /> 截圖＋字幕：在這台電腦上截圖（一段最多 12 張）並附上字幕，能讀圖的模型都能用（預設）
              </label>
              <label className="inline-check">
                <input type="radio" checked={s.videoInput === "native"} onChange={() => up("videoInput", "native")} /> 直接看影片：模型支援影片輸入時，把整支影片送給模型（20 MB 以內；比較貴，其他情況仍用截圖）
              </label>
              <label className="inline-check">
                <input type="checkbox" checked={s.videoAsr !== false} onChange={(e) => up("videoAsr", e.target.checked)} /> 沒有字幕時，用語音辨識模型把那一段的聲音轉成文字（聲音會送到上面的 AI 服務；費用很低）
              </label>
              {s.videoAsr !== false && s.speechMode !== "asr" && (
                <label>
                  語音辨識模型
                  <input value={s.asrModel} placeholder={DEFAULT_SETTINGS.asrModel} onChange={(e) => up("asrModel", e.target.value.trim())} />
                </label>
              )}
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
