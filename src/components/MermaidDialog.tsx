// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/** 常用工具圖（Mermaid）：流程圖、心智圖、樹狀圖…… 完成並存檔 → ```mermaid 區塊。 */
import { useEffect, useRef, useState } from "react";
import Modal from "./Modal";
import { renderMermaid } from "../lib/markdown";

const TEMPLATES: Array<{ name: string; code: string }> = [
  {
    name: "流程圖",
    code: `flowchart TD
    A[讀題：找出已知與所求] --> B{需要畫圖嗎？}
    B -- 需要 --> C[畫出示意圖]
    B -- 不需要 --> D[列式]
    C --> D
    D --> E[計算並驗算]`,
  },
  {
    name: "心智圖",
    code: `mindmap
  root((多邊形))
    內角和
      ["(n-2)×180°"]
    外角和
      360°
    正多邊形
      每個內角相等
      每個外角 = 360°/n`,
  },
  {
    name: "樹狀圖",
    code: `flowchart TD
    S[開始] --> A2[甲抽 2]
    S --> A3[甲抽 3]
    S --> A4[甲抽 4]
    A2 --> B23[乙抽 3：和 5]
    A2 --> B24[乙抽 4：和 6]
    A2 --> B25[乙抽 5：和 7]`,
  },
  {
    name: "循環圖",
    code: `flowchart LR
    RA[右心房] --> RV[右心室] --> PA[肺動脈] --> L[肺] --> PV[肺靜脈] --> LA[左心房]
    LA --> LV[左心室] --> AO[主動脈] --> B[全身] --> VC[大靜脈] --> RA`,
  },
  {
    name: "循序圖",
    code: `sequenceDiagram
    participant 學生
    participant 白板
    學生->>白板: 寫下已知條件
    白板-->>學生: 發現缺少的角
    學生->>白板: 補上輔助線`,
  },
  {
    name: "時間軸",
    code: `timeline
    title 地球歷史
    古生代 : 三葉蟲
    中生代 : 恐龍
    新生代 : 哺乳類`,
  },
  {
    name: "圓餅圖",
    code: `pie title 空氣的組成（體積）
    "氮氣" : 78
    "氧氣" : 21
    "其他" : 1`,
  },
  {
    name: "狀態圖",
    code: `stateDiagram-v2
    固態 --> 液態: 熔化
    液態 --> 氣態: 汽化
    氣態 --> 液態: 凝結
    液態 --> 固態: 凝固`,
  },
];

export default function MermaidDialog(props: { initial?: string; onSave(code: string): void; onClose(): void }) {
  const [code, setCode] = useState(props.initial ?? TEMPLATES[0].code);
  const [svg, setSvg] = useState("");
  const [err, setErr] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      renderMermaid(code)
        .then((s) => {
          setSvg(s);
          setErr("");
        })
        .catch((e) => setErr(String((e as Error).message ?? e).slice(0, 300)));
    }, 350);
  }, [code]);

  return (
    <Modal
      title="⧉ 常用工具圖"
      wide
      onClose={props.onClose}
      footer={
        <>
          <a className="muted small" href="https://mermaid.js.org/intro/" target="_blank" rel="noreferrer">
            Mermaid 語法說明
          </a>
          <div className="spacer" />
          <button type="button" className="btn" onClick={props.onClose}>
            取消
          </button>
          <button type="button" className="btn primary" disabled={!!err || !code.trim()} onClick={() => props.onSave(code.trim())}>
            完成並存檔
          </button>
        </>
      }
    >
      <div className="chips">
        {TEMPLATES.map((t) => (
          <button key={t.name} type="button" className="chip" onClick={() => setCode(t.code)}>
            {t.name}
          </button>
        ))}
      </div>
      <div className="split">
        <textarea className="mono code-area" value={code} onChange={(e) => setCode(e.target.value)} spellCheck={false} />
        <div className="mermaid-preview">{err ? <pre className="render-error">{err}</pre> : <div dangerouslySetInnerHTML={{ __html: svg }} />}</div>
      </div>
    </Modal>
  );
}
