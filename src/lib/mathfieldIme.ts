// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 修正 MathLive 在「輸入法（IME）」下的錯誤。
 *
 * 台灣的 Windows 使用者通常開著注音輸入法，鍵盤輸入會以 composition 事件送進來。
 * MathLive 在 compositionstart 時會先刪掉目前選取的範圍；而按下 √、次方、分數鍵之後，
 * 選取的正是結構裡的 □ 佔位符——刪掉它會把整個 √ / 次方 / 分數一起刪掉，
 * 接著打的字就落在一般位置（√ 消失、次方變成一般數字、分數散掉）。
 *
 * 做法：在 math-field 外層用 capture 階段攔下 composition 事件（不讓 MathLive 看到），
 * 輸入法確定送出文字（compositionend）後，再用 MathLive 的 typedText 指令插入——
 * 和一般按鍵輸入走同一條路，會正確取代選取中的 □。
 * 輸入法本身的組字（注音選字視窗）不受影響。
 */
import type { MathfieldElement } from "mathlive";

export function patchMathfieldIme(mf: MathfieldElement): () => void {
  const sink = () => mf.shadowRoot?.querySelector<HTMLElement>(".ML__keyboard-sink") ?? null;
  const block = (e: Event) => e.stopImmediatePropagation();
  const onEnd = (e: Event) => {
    e.stopImmediatePropagation();
    const text = (e as CompositionEvent).data ?? "";
    // 等輸入法把最後的 input 事件送完，再清掉暫存的組字並插入
    setTimeout(() => {
      const s = sink();
      if (s) s.textContent = "";
      if (text) mf.executeCommand(["typedText", text, { simulateKeystroke: true, focus: true }]);
    }, 0);
  };
  const onInput = (e: Event) => {
    // 組字過程的 input 事件不交給 MathLive（它會清掉組字中的文字），由 onEnd 統一處理
    if ((e as InputEvent).inputType === "insertCompositionText" || (e as InputEvent).isComposing) e.stopImmediatePropagation();
  };
  mf.addEventListener("compositionstart", block, true);
  mf.addEventListener("compositionupdate", block, true);
  mf.addEventListener("compositionend", onEnd, true);
  mf.addEventListener("input", onInput, true);
  return () => {
    mf.removeEventListener("compositionstart", block, true);
    mf.removeEventListener("compositionupdate", block, true);
    mf.removeEventListener("compositionend", onEnd, true);
    mf.removeEventListener("input", onInput, true);
  };
}
