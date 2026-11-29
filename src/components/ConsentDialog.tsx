// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/** 第一次使用 AI 前的告知與同意（App Store 5.1.2 要求：把個人資料送給第三方 AI 前要明確告知並取得同意）。 */
import Modal from "./Modal";

export default function ConsentDialog(props: { baseUrl: string; onAgree(): void; onClose(): void }) {
  let host = props.baseUrl;
  try {
    host = new URL(props.baseUrl).host;
  } catch {
    /* 保留原字串 */
  }
  return (
    <Modal
      title="使用 AI 之前"
      onClose={props.onClose}
      closeOnBackdrop={false}
      footer={
        <>
          <div className="spacer" />
          <button type="button" className="btn" onClick={props.onClose}>不同意</button>
          <button type="button" className="btn primary" onClick={props.onAgree}>我同意</button>
        </>
      }
    >
      <p>使用 AI 家教時，下列內容會從這台裝置直接送到 <strong>{host}</strong>（以及它轉交的模型供應商）處理：</p>
      <ul>
        <li>學習包的講義、題目、參考答案與圖片</li>
        <li>你的白板內容（含圖）與修改紀錄</li>
        <li>你在對話框輸入的文字、附上的圖片與文件（含手寫草稿）</li>
        <li>選用「AI 語音辨識」時，你的錄音</li>
      </ul>
      <p className="muted small">請不要在白板或對話中寫入姓名、學校、電話等個人資料。費用由你設定的 API 金鑰擁有者負擔。你可以隨時在「設定」取消同意。</p>
    </Modal>
  );
}
