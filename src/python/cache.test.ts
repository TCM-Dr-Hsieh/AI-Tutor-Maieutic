/**
 * 交給 Python 沙盒前的快取檢查（SPEC §12.9）：每個檔案都檢查完，壞掉的（刪掉）、不見的一次全部列出，
 * 重新下載時一起補齊。Cache Storage 用假的（記憶體裡的 Map）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CachedFileError, readVerified, sha256Hex } from "./cache";
import type { PyFile } from "./manifest";

const enc = new TextEncoder();
let store: Map<string, Uint8Array>;

beforeEach(() => {
  store = new Map();
  const cache = {
    match: async (url: string) => (store.has(url) ? new Response(store.get(url) as BodyInit) : undefined),
    delete: async (url: string) => store.delete(url),
  };
  vi.stubGlobal("caches", { open: async () => cache });
});
afterEach(() => vi.unstubAllGlobals());

async function file(name: string, content: string): Promise<PyFile> {
  const bytes = enc.encode(content);
  return { url: `https://cdn.example/${name}`, sha256: await sha256Hex(bytes), size: bytes.length };
}

describe("交給 Python 沙盒前的快取檢查", () => {
  it("都正常：照順序讀出內容與類型", async () => {
    const a = await file("pyodide.mjs", "export {}");
    const b = await file("pyodide-lock.json", "{}");
    store.set(a.url, enc.encode("export {}"));
    store.set(b.url, enc.encode("{}"));
    const out = await readVerified([a, b]);
    expect(out.map((f) => [f.url.split("/").pop(), f.type, new TextDecoder().decode(f.bytes)])).toEqual([
      ["pyodide.mjs", "text/javascript", "export {}"],
      ["pyodide-lock.json", "application/json", "{}"],
    ]);
  });

  it("同時壞了好幾個、不見一個：全部檢查完，壞的都刪掉，一次列出（重新下載時一起補齊）", async () => {
    const loader = await file("pyodide.mjs", "export {}");
    const wasm = await file("pyodide.asm.wasm", "wasm");
    const lock = await file("pyodide-lock.json", "{}");
    const stdlib = await file("python_stdlib.zip", "zip");
    store.set(loader.url, enc.encode("壞掉"));
    store.set(wasm.url, enc.encode("wasm"));
    store.set(lock.url, enc.encode("{壞掉"));
    // 不見的放最前面：後面的照樣檢查
    const err = await readVerified([stdlib, loader, wasm, lock]).catch((e: Error) => e);
    expect(err).toBeInstanceOf(CachedFileError);
    expect((err as Error).message).toBe("已下載的 Python 檔案檢查不符（pyodide.mjs、pyodide-lock.json），已刪除；缺少（python_stdlib.zip）。請重新執行一次（會重新下載）");
    expect([...store.keys()]).toEqual([wasm.url]);
  });

  it("按了停止：不再讀下去", async () => {
    const a = await file("a.whl", "a");
    store.set(a.url, enc.encode("a"));
    const ac = new AbortController();
    ac.abort();
    await expect(readVerified([a], ac.signal)).rejects.toMatchObject({ name: "AbortError" });
  });
});
