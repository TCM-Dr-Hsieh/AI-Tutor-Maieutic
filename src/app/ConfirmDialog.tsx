/** App 內的確認視窗（取代瀏覽器的 confirm()，部分 WebView 不支援）。 */
import Modal from "../components/Modal";
import { t } from "../i18n";

export default function ConfirmDialog(props: { title: string; message: string; confirmLabel?: string; danger?: boolean; busy?: boolean; onConfirm(): void; onCancel(): void }) {
  return (
    <Modal
      title={props.title}
      onClose={props.onCancel}
      footer={
        <>
          <button type="button" className="btn" onClick={props.onCancel} disabled={props.busy}>
            {t("common.cancel")}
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
