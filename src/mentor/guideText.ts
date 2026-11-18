/** 內建的使用教學（docs/user-guide.md），打包進 App。 */
import text from "../../docs/user-guide.md?raw";
import { parseGuide } from "./guide";

export const GUIDE = parseGuide(text);
