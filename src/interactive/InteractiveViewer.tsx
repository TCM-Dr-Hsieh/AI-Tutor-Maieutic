// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 互動網頁的大視窗（SPEC §9.3 的 ⛶ 放大、§9.4 連結開的網頁）：同一套隔離的區塊，一開始就跑、比較高。
 * 開著時在 BlockRegistry 登記這個嵌入：白板上（即時預覽、閱讀模式）同一個嵌入都停下，關掉後（進度寫進磁碟之後）接著跑。
 */
import { useEffect, useRef } from "react";
import Modal from "../components/Modal";
import { BlockRegistry, buildInteractiveBlock, type InteractiveHost } from "./block";
import type { InteractiveRef } from "./paths";

export interface ViewerTarget {
  ref: InteractiveRef;
  caption: string;
  /** 不存進度（連結開的、不在 interactive/ 的網頁：§9.4） */
  noSave?: boolean;
}

export default function InteractiveViewer(props: { target: ViewerTarget; host: InteractiveHost; onClose(): void }) {
  const boxRef = useRef<HTMLDivElement>(null);
  const { target, host } = props;
  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const key = BlockRegistry.keyOf(target.ref);
    // 先登記（白板上同一個嵌入先停下、寫入進度），大視窗再讀進度開始
    host.registry?.enter(key);
    // 大視窗裡沒有「⛶ 放大」
    const block = buildInteractiveBlock(target.ref, target.caption, { ...host, enlarge: undefined, ...(target.noSave ? { states: undefined } : {}) }, { mode: "large" });
    box.appendChild(block.el);
    return () => {
      block.destroy();
      block.el.remove();
      // 進度寫進磁碟之後，白板上的才接著跑（讀得到最新的進度）
      void (host.states?.flush() ?? Promise.resolve()).then(() => host.registry?.leave(key));
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target]);
  return (
    <Modal title={`🧪 ${target.caption || "互動模擬"}`} onClose={props.onClose} wide className="interactive-modal">
      <div ref={boxRef} className="interactive-viewer" />
    </Modal>
  );
}
