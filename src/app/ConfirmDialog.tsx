// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/** App 內的確認視窗（取代瀏覽器的 confirm()，部分 WebView 不支援）。 */
import Modal from "../components/Modal";
import { t } from "../i18n";

export default function ConfirmDialog(props: { title: string; message: string; confirmLabel?: string; cancelLabel?: string; danger?: boolean; busy?: boolean; onConfirm(): void; onCancel(): void }) {
  return (
    <Modal
      title={props.title}
      onClose={props.onCancel}
      // 處理中（例如刪除正在等存檔）不能關：關掉後換到別的畫面，處理完才會停錯畫面的存檔
      locked={props.busy}
      footer={
        <>
          <button type="button" className="btn" onClick={props.onCancel} disabled={props.busy}>
            {props.cancelLabel ?? t("common.cancel")}
          </button>
          <button type="button" className={`btn ${props.danger ? "danger" : "primary"}`} onClick={props.onConfirm} disabled={props.busy}>
            {props.confirmLabel ?? t("common.confirm")}
          </button>
        </>
      }
    >
      <p style={{ margin: 0, whiteSpace: "pre-wrap" }}>{props.message}</p>
    </Modal>
  );
}
