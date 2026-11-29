// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 設定的「ℹ 關於」（SPEC §16.1，2026-11-29）：版本與提交編號、版權、原始碼與回報問題、授權（GPL-3.0 的白話說明與全文）、
 * AI 產生的內容、第三方開源套件（打包時產生的清單，scripts/thirdPartyLicenses.ts；開發模式沒有）。
 *
 * GPL-3.0 第 5 條 (d)：有互動介面的程式要顯示版權、不提供保證、可以照這份授權轉送、怎麼看授權全文；
 * 打包進去的 MIT、BSD、Apache 等套件也要求散佈時附上原作者的版權與授權文字。授權全文內建在 App 裡，不連網也看得到。
 */
import { Fragment, useEffect, useState, type ReactNode } from "react";
import { openExternal } from "../platform/openExternal";
import { filterPackages, isLicenseList, LICENSE_LIST_FILE, licenseTexts, type LicenseList, type LicensePkg } from "../lib/thirdPartyLicenses";

export const REPO_URL = "https://github.com/TCM-Dr-Hsieh/AI-Tutor-Maieutic";
export const COPYRIGHT = "© 2026 TCM-Dr-Hsieh (Hong-Wen Hsieh)";

function ExternalLink(props: { url: string; onError(msg: string): void; children: ReactNode }) {
  return (
    <button type="button" className="link-btn" title="用瀏覽器開啟" onClick={() => void openExternal(props.url).catch((e: unknown) => props.onError((e as Error).message))}>
      {props.children}
    </button>
  );
}

/** 展開才載入、才畫出全文（清單有幾百個套件） */
function Lazy(props: { summary: ReactNode; children: () => ReactNode; className?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <details className={props.className} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>{props.summary}</summary>
      {open && props.children()}
    </details>
  );
}

const loadBundledLicense = () => import("../../LICENSE?raw").then((m) => m.default);
const loadBundledException = () => import("../../LICENSE-EXCEPTION.md?raw").then((m) => m.default);

function FullLicense(props: { load: () => Promise<string> }) {
  const [text, setText] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const { load } = props;
  useEffect(() => {
    let alive = true;
    load().then(
      (t) => alive && setText(t),
      () => alive && setFailed(true),
    );
    return () => {
      alive = false;
    };
  }, [load]);
  if (failed) return <p className="warn small">讀不到授權全文。全文也在原始碼的 LICENSE 檔，或 https://www.gnu.org/licenses/gpl-3.0.html。</p>;
  return text == null ? <p className="muted small">載入中…</p> : <pre className="about-license-text">{text}</pre>;
}

/** 一個套件展開後：原始碼連結（GPL-3.0 §6 的對應原始碼）與授權全文 */
function PackageDetails(props: { list: LicenseList; p: LicensePkg; onError(msg: string): void }) {
  const { p } = props;
  return (
    <>
      {!!p.source?.length && (
        <p className="small">
          原始碼：
          {p.source.map((u, i) => (
            <Fragment key={u}>
              {i ? "、" : ""}
              <ExternalLink url={u} onError={props.onError}>
                {u.replace(/^https?:\/\//, "")}
              </ExternalLink>
            </Fragment>
          ))}
        </p>
      )}
      {p.files.length ? (
        licenseTexts(props.list, p).map((f) => (
          <div key={f.name}>
            <div className="muted small">{f.name}</div>
            <pre className="about-license-text">{f.text}</pre>
          </div>
        ))
      ) : (
        <p className="muted small">套件裡沒有附授權全文。</p>
      )}
    </>
  );
}

function PackageGroup(props: { title: string; list: LicenseList; pkgs: LicensePkg[]; query: string; onError(msg: string): void }) {
  const shown = filterPackages(props.pkgs, props.query);
  // 網頁版沒有 Rust 程式：空的那一組不顯示
  if (!props.pkgs.length) return null;
  return (
    <>
      <h4 className="about-group">
        {props.title}
        {props.pkgs.length} 個{props.query.trim() ? `，符合 ${shown.length} 個` : ""}
      </h4>
      {shown.map((p) => (
        <Lazy key={`${p.name}@${p.version}`} className="about-pkg" summary={`${[p.name, p.version].filter(Boolean).join(" ")}${p.license ? ` — ${p.license}` : ""}`}>
          {() => <PackageDetails list={props.list} p={p} onError={props.onError} />}
        </Lazy>
      ))}
    </>
  );
}

type ListState = { kind: "loading" } | { kind: "ok"; list: LicenseList } | { kind: "none" };

function ThirdParty() {
  const [state, setState] = useState<ListState>({ kind: "loading" });
  const [query, setQuery] = useState("");
  const [linkError, setLinkError] = useState("");
  useEffect(() => {
    let alive = true;
    fetch(`${import.meta.env.BASE_URL}${LICENSE_LIST_FILE}`)
      .then(async (r) => {
        if (!r.ok) throw new Error(String(r.status));
        // 開發伺服器找不到檔案時回傳首頁（HTML），json() 會失敗
        const j: unknown = await r.json();
        if (!isLicenseList(j)) throw new Error("格式不對");
        return j;
      })
      .then(
        (list) => alive && setState({ kind: "ok", list }),
        () => alive && setState({ kind: "none" }),
      );
    return () => {
      alive = false;
    };
  }, []);
  if (state.kind === "loading") return <p className="muted small">載入中…</p>;
  if (state.kind === "none") return <p className="muted small">{import.meta.env.DEV ? "開發模式沒有這份清單（打包時才產生）。" : "讀不到第三方套件清單。"}</p>;
  const { list } = state;
  return (
    <>
      <input type="search" className="about-search" placeholder="搜尋套件名稱或授權" aria-label="搜尋套件名稱或授權" value={query} onChange={(e) => setQuery(e.target.value)} />
      {linkError && (
        <p className="warn small" role="alert">
          {linkError}
        </p>
      )}
      <div className="about-pkgs">
        <PackageGroup title="網頁介面（JavaScript）" list={list} pkgs={list.npm} query={query} onError={setLinkError} />
        <PackageGroup title="桌面程式（Rust）" list={list} pkgs={list.cargo} query={query} onError={setLinkError} />
      </div>
    </>
  );
}

/** props 給測試用：預設是打包時的版本、提交編號（vite.config.ts 的 define）與內建的 LICENSE */
export default function AboutSettings(props: { version?: string; commit?: string; loadLicense?: () => Promise<string> }) {
  const [linkError, setLinkError] = useState("");
  const version = props.version ?? __APP_VERSION__;
  const commit = props.commit ?? __APP_COMMIT__;
  const loadLicense = props.loadLicense ?? loadBundledLicense;
  return (
    <>
      <fieldset className="speech-group about">
        <legend>ℹ AI-Tutor-Maieutic</legend>
        <p>
          版本 {version}
          {commit && (
            <>
              （提交{" "}
              <ExternalLink url={`${REPO_URL}/commit/${commit}`} onError={setLinkError}>
                {commit}
              </ExternalLink>
              ）
            </>
          )}
        </p>
        <p>{COPYRIGHT}</p>
        <p className="about-links">
          <ExternalLink url={REPO_URL} onError={setLinkError}>
            原始碼（GitHub）
          </ExternalLink>
          <ExternalLink url={`${REPO_URL}/issues`} onError={setLinkError}>
            回報問題
          </ExternalLink>
        </p>
        {linkError && (
          <p className="warn small" role="alert">
            {linkError}
          </p>
        )}
      </fieldset>
      <fieldset className="speech-group about">
        <legend>📜 授權</legend>
        <p>本程式以 GNU 通用公共授權第 3 版（GPL-3.0）發布：可以免費使用、修改、轉送；轉送時（不論有沒有修改）都要照 GPL-3.0，並讓對方取得原始碼。</p>
        <p>
          在法律允許的範圍內，<strong>本程式不提供任何保證</strong>，作者也不負損害賠償責任（授權條款第 15、16 條）。
        </p>
        <Lazy summary="看完整授權條款（英文）">{() => <FullLicense load={loadLicense} />}</Lazy>
        {/* 2026-11-29 使用者決定：只有二進位檔、或對不到確切原始碼版本的元件，用 GPL-3.0 §7 的額外許可（另一個 AI 第 4 次複查） */}
        <p className="small">
          另外附有 GPL-3.0 第 7 條的額外許可：允許本程式和 Microsoft WebView2 SDK 的載入器、pdf.js 附的預先編譯圖片解碼器（JBIG2、OpenJPEG、QCMS）結合後散佈，不必提供這幾個元件的原始碼。
        </p>
        <Lazy summary="看額外許可全文">{() => <FullLicense load={loadBundledException} />}</Lazy>
        <p className="muted small">「AI-Tutor-Maieutic」名稱與圖示不在開源授權範圍內。學習包格式與 AI 家教 skill：MIT 授權。</p>
      </fieldset>
      <fieldset className="speech-group about">
        <legend>🤖 AI 產生的內容</legend>
        <p>AI 的講解、批改、評分可能有錯，請對照講義自己判斷。</p>
        <p>白板與對話會送到你在「🤖 AI 服務」選的服務商處理，費用與資料的處理方式依該服務商的條款。</p>
      </fieldset>
      <fieldset className="speech-group about">
        <legend>📦 第三方開源套件</legend>
        <p className="small">安裝檔包含下列開源套件與元件，謝謝這些作者。點一下可以看授權全文。</p>
        <ThirdParty />
        {/* GPL-3.0 §6：散佈執行檔時，對應原始碼涵蓋打包進去的程式庫（另一個 AI 第 2、3 次複查 P2） */}
        <p className="muted small">
          原始碼：每個套件展開後有原始碼的連結（套件的 repository，以及 npm、docs.rs 上這一版的檔案），版本照本程式原始碼裡的 package-lock.json、src-tauri/Cargo.lock。轉譯或預先編譯的元件（openchemlib、RDKit、ketcher 附的 Indigo、pdf.js 的 wasm）連到對應版本的上游原始碼與建置方式，清單也在 README。
        </p>
        <p className="muted small">使用時才從網路下載，不包含在安裝檔裡：Pyodide（MPL-2.0）與 Python 功能需要的套件（NumPy、OpenCV 等，各自的授權）。</p>
      </fieldset>
    </>
  );
}
