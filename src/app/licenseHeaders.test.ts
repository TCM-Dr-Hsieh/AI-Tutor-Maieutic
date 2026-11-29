/**
 * 所有程式原始檔開頭寫明授權與額外許可（GPL-3.0 第 7 條：加了額外條款，要在相關的原始檔寫明，或註明到哪裡找；
 * 2026-11-29 使用者決定：所有程式原始檔，不含測試）。新加的檔案也要寫。
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const HEADER = ["// SPDX-License-Identifier: GPL-3.0-only", "// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md"];

function files(dir: string, ok: (name: string) => boolean): string[] {
  return (readdirSync(dir, { recursive: true }) as string[]).map((f) => join(dir, f).replace(/\\/g, "/")).filter((f) => ok(f));
}

const program = (f: string) => /\.(ts|tsx)$/.test(f) && !/\.test\.tsx?$/.test(f);

describe("原始檔的授權註記", () => {
  it("src、scripts 的程式（不含測試）、Rust（含 build.rs）、vite.config.ts 開頭兩行都是 SPDX 與額外許可的位置", () => {
    const all = [...files("src", program), ...files("scripts", program), ...files("src-tauri/src", (f) => f.endsWith(".rs")), "src-tauri/build.rs", "vite.config.ts"];
    expect(all.length).toBeGreaterThan(290);
    const missing = all.filter((f) => {
      const lines = readFileSync(f, "utf8").replace(/\r\n/g, "\n").split("\n");
      return lines[0] !== HEADER[0] || lines[1] !== HEADER[1];
    });
    expect(missing).toEqual([]);
  });

  it("CSS 與 index.html 也寫（另一個 AI 第 6 次複查：所有程式原始檔）；index.html 寫在 <!doctype html> 後面", () => {
    const css = files("src", (f) => f.endsWith(".css"));
    expect(css.length).toBeGreaterThanOrEqual(2);
    const bad = css.filter((f) => {
      const lines = readFileSync(f, "utf8").replace(/\r\n/g, "\n").split("\n");
      return lines[0] !== `/* ${HEADER[0].slice(3)} */` || lines[1] !== `/* ${HEADER[1].slice(3)} */`;
    });
    expect(bad).toEqual([]);
    const html = readFileSync("index.html", "utf8").replace(/\r\n/g, "\n").split("\n");
    expect(html[0].toLowerCase()).toBe("<!doctype html>");
    expect(html[1]).toBe(`<!-- ${HEADER[0].slice(3)} -->`);
    expect(html[2]).toBe(`<!-- ${HEADER[1].slice(3)} -->`);
  });
});
