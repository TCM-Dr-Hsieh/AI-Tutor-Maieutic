/**
 * Mermaid 12 的預設排版是 ELK（最上層與狀態圖的設定都是 layout: "elk"）；ELK 排版不打包（2026-11-29 使用者決定，
 * src/lib/elkStub.ts），所以改成傳統的 dagre，流程圖、狀態圖照樣畫得出來（瀏覽器實測：沒改時一般的 flowchart 也失敗）。
 * 改的是站台的預設值（mermaidAPI.updateSiteConfig），不是 initialize：initialize 的設定算「使用者指定」，
 * 心智圖看到使用者指定了排版就不用自己的 CoSE Bilkent（另一個 AI 第 6 次複查 P3）。
 */
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

const initialize = vi.fn();
const updateSiteConfig = vi.fn();
vi.mock("mermaid", () => ({ default: { initialize, mermaidAPI: { updateSiteConfig }, render: vi.fn(async () => ({ svg: "<svg></svg>" })) } }));
import { renderMermaid } from "./markdown";

describe("Mermaid 的預設排版", () => {
  it("站台預設值改成 dagre（最上層與狀態圖）；initialize 不帶排版（心智圖照舊用自己的排版）", async () => {
    await renderMermaid("flowchart TD\n  A --> B");
    expect(initialize).toHaveBeenCalledTimes(1);
    const cfg = initialize.mock.calls[0][0] as { layout?: string; state?: unknown };
    expect(cfg.layout).toBeUndefined();
    expect(cfg.state).toBeUndefined();
    expect(updateSiteConfig).toHaveBeenCalledWith({ layout: "dagre", state: { layout: "dagre" } });
    // 先 initialize 再改站台預設值（initialize 會把站台設定整個重建）
    expect(initialize.mock.invocationCallOrder[0]).toBeLessThan(updateSiteConfig.mock.invocationCallOrder[0]);
  });

  it("Mermaid 自己的預設設定裡寫 layout: elk 的只有這兩處；心智圖沒有使用者指定的排版時用 cose-bilkent（改版時要再確認）", () => {
    const dir = "node_modules/mermaid/dist/chunks/mermaid.core";
    const all = readdirSync(dir).filter((f) => f.endsWith(".mjs"));
    const hits = all.flatMap((f) => (readFileSync(`${dir}/${f}`, "utf8").match(/"layout":\s*"elk"/g) ?? []).map(() => f));
    expect(hits).toHaveLength(2);
    const mind = all.filter((f) => f.startsWith("mindmap-definition")).map((f) => readFileSync(`${dir}/${f}`, "utf8")).join("\n");
    expect(mind).toContain("getUserDefinedConfig()");
    expect(mind).toContain('finalConfig.layout = "cose-bilkent"');
  });
});
