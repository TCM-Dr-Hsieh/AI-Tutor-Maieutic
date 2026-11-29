// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/** 內建的使用教學（docs/user-guide.md），打包進 App。 */
import text from "../../docs/user-guide.md?raw";
import { parseGuide } from "./guide";

export const GUIDE = parseGuide(text);
