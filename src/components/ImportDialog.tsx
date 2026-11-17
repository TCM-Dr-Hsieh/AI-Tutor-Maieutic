/**
 * 匯入題目：
 * 1. 選擇資料夾（內含 question.md、answer.md、images/），格式與 example/ 相同
 * 2. 或直接貼上題目與答案的 Markdown，再附上圖片
 */
import { useState } from "react";
import Modal from "./Modal";
import { filesToProblemInput, saveImportedProblem, type Problem } from "../lib/problems";
import { renderMarkdown } from "../lib/markdown";

export default function ImportDialog(props: { onImported(p: Problem): void; onClose(): void }) {
  const [tab, setTab] = useState<"folder" | "paste">("folder");
  const [question, setQuestion] = useState("---\ntitle: \nsubject: math\n---\n\n");
  const [answer, setAnswer] = useState("");
  const [images, setImages] = useState<File[]>([]);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  const importFiles = async (files: File[]) => {
    setErr("");
    setBusy(true);
    try {
      const input = await filesToProblemInput(files);
      props.onImported(await saveImportedProblem(input));
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const importPasted = async () => {
    setErr("");
    if (!question.replace(/---[\s\S]*?---/, "").trim()) {
      setErr("請輸入題目內容");
      return;
    }
    setBusy(true);
    try {
      const files: Record<string, Blob> = {};
      for (const f of images) files[`images/${f.name}`] = f;
      props.onImported(await saveImportedProblem({ questionRaw: question, answerRaw: answer, files }));
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="📥 匯入題目" wide onClose={props.onClose}>
      <div className="tabs">
        <button type="button" className={tab === "folder" ? "on" : ""} onClick={() => setTab("folder")}>
          選擇題目資料夾
        </button>
        <button type="button" className={tab === "paste" ? "on" : ""} onClick={() => setTab("paste")}>
          貼上 Markdown
        </button>
      </div>
      {tab === "folder" ? (
        <div className="import-folder">
          <p>
            資料夾格式與 <code>example/</code> 相同：
          </p>
          <pre className="mono small">{`我的題目/\n  question.md   ← 題目（玩家看得到）\n  answer.md     ← 答案與詳解（只有 AI 看得到，可省略）\n  images/fig1.png`}</pre>
          <p className="muted small">question.md 開頭可以寫 front matter：title、subject（math / science）、grade、unit、source。圖片在題目中用 ![圖一](images/fig1.png) 引用。</p>
          <div className="row">
            <label className="btn primary file">
              選擇資料夾…
              {/* @ts-expect-error webkitdirectory 是非標準屬性 */}
              <input type="file" webkitdirectory="" multiple hidden onChange={(e) => e.target.files && void importFiles(Array.from(e.target.files))} />
            </label>
            <label className="btn file">
              或選擇多個檔案…
              <input type="file" multiple accept=".md,image/*" hidden onChange={(e) => e.target.files && void importFiles(Array.from(e.target.files))} />
            </label>
          </div>
        </div>
      ) : (
        <div className="import-paste">
          <div className="split">
            <label>
              題目（question.md）
              <textarea className="mono" rows={12} value={question} onChange={(e) => setQuestion(e.target.value)} />
            </label>
            <div className="md preview-box" dangerouslySetInnerHTML={{ __html: renderMarkdown(question.replace(/^---[\s\S]*?---\n/, "")) }} />
          </div>
          <label>
            答案與詳解（answer.md，只有 AI 看得到，可省略）
            <textarea className="mono" rows={6} value={answer} onChange={(e) => setAnswer(e.target.value)} />
          </label>
          <label>
            圖片（題目中用 ![說明](images/檔名) 引用）
            <input type="file" multiple accept="image/*" onChange={(e) => setImages(Array.from(e.target.files ?? []))} />
          </label>
          <div className="row end">
            <button type="button" className="btn primary" disabled={busy} onClick={() => void importPasted()}>
              匯入
            </button>
          </div>
        </div>
      )}
      {err && <div className="fe-error">{err}</div>}
    </Modal>
  );
}
