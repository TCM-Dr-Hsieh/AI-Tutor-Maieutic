// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 桌面版自我測試（AI_TUTOR_SELFTEST=<資料夾> 時執行）：在真正的 WebView2 裡跑一遍原生功能，
 * 結果寫到 <資料夾>/selftest.json，然後結束程式。用來在沒有人看著視窗時驗證安裝版。
 */
import { invoke } from "@tauri-apps/api/core";
import type { PackJson } from "../pack/types";
import { getStore } from "../storage";
import type { CollectedAttempt } from "../export/run";

type Result = { ok: boolean; ms: number; detail?: string };

export async function selftestDir(): Promise<string | null> {
  try {
    return await invoke<string | null>("selftest_dir");
  } catch {
    return null;
  }
}

export async function runSelftest(dir: string): Promise<void> {
  const results: Record<string, Result> = {};
  const step = async (name: string, fn: () => Promise<string | void>) => {
    const t0 = performance.now();
    try {
      const detail = await fn();
      results[name] = { ok: true, ms: Math.round(performance.now() - t0), detail: detail || undefined };
    } catch (e) {
      results[name] = { ok: false, ms: Math.round(performance.now() - t0), detail: String((e as Error)?.message ?? e) };
    }
  };
  const sep = dir.includes("\\") ? "\\" : "/";

  await step("keyring", async () => {
    await invoke("secret_set", { name: "selftest", value: "測試-123" });
    const got = await invoke<string | null>("secret_get", { name: "selftest" });
    await invoke("secret_delete", { name: "selftest" });
    const after = await invoke<string | null>("secret_get", { name: "selftest" });
    if (got !== "測試-123" || after !== null) throw new Error(`讀回 ${got}，刪除後 ${after}`);
  });

  await step("asset-protocol", async () => {
    const store = getStore();
    await store.writeBytes("selftest/hello.txt", new TextEncoder().encode("你好"));
    if (!store.fileUrl) throw new Error("沒有 fileUrl");
    const url = await store.fileUrl("selftest/hello.txt");
    const res = await fetch(url);
    const text = await res.text();
    await store.remove("selftest");
    if (text !== "你好") throw new Error(`HTTP ${res.status}，讀到「${text.slice(0, 60)}」，網址 ${url}`);
    return url.slice(0, 40);
  });

  await step("rdkit", async () => {
    const { renderChem } = await import("../chem/render");
    const r = await renderChem({ items: [{ type: "mol", id: "a", smiles: "CC(=O)O" }] });
    if (r.warnings.length || !r.svg.includes("<svg")) throw new Error(r.warnings.join("；"));
  });

  await step("conformer-3d", async () => {
    const { conformerMolfile } = await import("../chem/conformer");
    const mf = await conformerMolfile("CCO");
    return mf.split("\n")[3].trim();
  });

  await step("ketcher-engine", async () => {
    const { StandaloneStructServiceProvider } = await import("ketcher-standalone/dist/binaryWasm");
    const svc = new StandaloneStructServiceProvider().createStructService({} as never);
    const info = await Promise.race([svc.info(), new Promise((_, rej) => setTimeout(() => rej(new Error("逾時")), 30_000))]);
    return JSON.stringify(info).slice(0, 80);
  });

  const md = ["## 自我測試", "", "$E = mc^2$", "", "```reaction", "CCO --[H2SO4][170 °C]--> C=C + O", "```", "", "```mermaid", "graph LR", "  A[開始] --> B[結束]", "```"].join("\n");

  await step("markdown-export", async () => {
    const [{ FolderSink }, { browserRenderer }, { transformNote }] = await Promise.all([import("../export/sinks"), import("../export/render"), import("../export/markdown")]);
    const sink = new FolderSink(dir);
    const name = await sink.begin("匯出測試");
    const { text, files } = await transformNote(md, {}, browserRenderer);
    await sink.write("note.md", text);
    for (const f of files) await sink.write(f.path, f.data);
    const { exists } = await import("@tauri-apps/plugin-fs");
    const pngs = files.filter((f) => f.path.endsWith(".png")).length;
    if (!(await exists([dir, name, "note.md"].join(sep)))) throw new Error("note.md 沒有寫出來");
    if (pngs < 2) throw new Error(`只有 ${pngs} 張 PNG（${files.map((f) => f.path).join("、")}）`);
    return `${name}：${files.length} 個圖檔`;
  });

  await step("pdf", async () => {
    const { buildPrintRoot, printToPdf } = await import("../export/print");
    const pack = { title: "自我測試", overview: { title: "總覽" }, chapters: [] } as unknown as PackJson;
    const item: CollectedAttempt = {
      unit: { session: { kind: "notes", node: "overview" }, dirs: [], crumbs: ["總覽", "教學筆記"] },
      meta: { id: "a", name: "第 1 刷", createdAt: new Date().toISOString() },
      attempt: { id: "a", markdown: md, figures: {}, checkpoints: [], chat: [], annotations: { version: 1, marks: [], runs: [] }, coverage: null, quizzes: [], updatedAt: new Date().toISOString(), rev: 0 },
      records: [],
    };
    const path = [dir, "selftest.pdf"].join(sep);
    const doc = await buildPrintRoot({ pack, items: [item], full: false, scope: "自我測試" });
    try {
      const how = await printToPdf("自我測試", path);
      if (how !== "saved") throw new Error("沒有直接存檔（改開了列印視窗）");
    } finally {
      doc.dispose();
    }
    const { exists } = await import("@tauri-apps/plugin-fs");
    if (!(await exists(path))) throw new Error("PDF 檔不存在");
    return path;
  });

  const ok = Object.values(results).every((r) => r.ok);
  await invoke("selftest_finish", { report: JSON.stringify({ ok, time: new Date().toISOString(), results }, null, 2), ok });
}
