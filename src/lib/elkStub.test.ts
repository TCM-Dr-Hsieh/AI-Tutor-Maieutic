/**
 * ELK 排版不打包（2026-11-29 使用者決定：elkjs 是 EPL-2.0 OR GPL-3.0，和本程式 GPL-3.0 第 7 條的額外許可不相容）：
 * vite.config.ts 把 elkjs 換成空殼；萬一還是用到（fixMermaid 沒改到的寫法），說明怎麼改。
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import ELK, { ELK_UNAVAILABLE } from "./elkStub";

describe("elkjs 的空殼", () => {
  it("layout 回傳錯誤，說明這個 App 沒有 ELK 排版、要怎麼改", async () => {
    await expect(new ELK().layout()).rejects.toThrow(ELK_UNAVAILABLE);
    expect(ELK_UNAVAILABLE).toContain("這個 App 沒有包含 ELK 排版");
    expect(ELK_UNAVAILABLE).toContain("flowchart-elk 改成 flowchart");
  });

  it("vite.config.ts：elkjs（mermaid 用的 elkjs/lib/elk.bundled.js）換成空殼", async () => {
    const { default: config } = await import("../../vite.config");
    const c = await (config as (env: { mode: string; command: string }) => Promise<import("vite").UserConfig> | import("vite").UserConfig)({ mode: "production", command: "build" });
    const alias = (c.resolve?.alias ?? []) as { find: RegExp | string; replacement: string }[];
    const elk = alias.find((a) => a.find instanceof RegExp && a.find.test("elkjs/lib/elk.bundled.js"));
    expect(elk, "elkjs 的 alias").toBeTruthy();
    expect((elk!.find as RegExp).test("elkjs")).toBe(true);
    expect(elk!.replacement.replace(/\\/g, "/")).toMatch(/src\/lib\/elkStub\.ts$/);
    // mermaid 真的是這樣 import 的
    const chunk = readFileSync("node_modules/mermaid/package.json", "utf8");
    expect(JSON.parse(chunk).dependencies).toHaveProperty("elkjs");
  });
});
