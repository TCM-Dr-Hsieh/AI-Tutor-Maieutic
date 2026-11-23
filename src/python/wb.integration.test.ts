/**
 * wb 模組（SPEC §12.9）用真的 Pyodide 測：表格轉 Markdown（整數、小數、缺值、index、Series、列數上限）、
 * 圖存成 SVG、執行完自動存沒存的圖。
 * 需要 Pyodide 的檔案才跑：PYODIDE_DIR 指到放了 pyodide.mjs、pyodide.asm.mjs、pyodide.asm.wasm、python_stdlib.zip、
 * pyodide-lock.json 與 numpy、pandas、matplotlib 等套件的資料夾（例如從 jsDelivr 下載的 v314.0.8/full/）。
 */
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { WB_MODULE } from "./wbModule";

const DIR = process.env.PYODIDE_DIR;

interface Py {
  runPython(code: string): unknown;
  loadPackage(names: string[]): Promise<unknown>;
  FS: { mkdirTree(p: string): void; writeFile(p: string, d: string): void };
}

describe.skipIf(!DIR)("wb 模組（真的 Pyodide）", () => {
  let py: Py;
  const run = (code: string) => py.runPython(code);

  beforeAll(async () => {
    const { loadPyodide } = (await import(/* @vite-ignore */ pathToFileURL(join(DIR!, "pyodide.mjs")).href)) as { loadPyodide(o: Record<string, unknown>): Promise<Py> };
    py = await loadPyodide({ indexURL: `${DIR}/`, env: { MPLBACKEND: "Agg", HOME: "/home/pyodide" } });
    await py.loadPackage(["pandas", "matplotlib"]);
    py.FS.mkdirTree("/home/pyodide/lib");
    py.FS.writeFile("/home/pyodide/lib/wb.py", WB_MODULE);
    run("import sys\nsys.path.insert(0, '/home/pyodide/lib')\nimport wb, json\nimport pandas as pd, numpy as np");
  }, 180_000);

  const take = () => JSON.parse(String(run("json.dumps(wb._take(), ensure_ascii=False)"))) as Array<Record<string, unknown>>;

  it("表格：只給表頭與儲存格的純文字（Markdown 由 App 產生）；整數不帶 .0、小數最多 10 位有效數字、缺值空白", () => {
    run("wb.table(pd.DataFrame({'名字': ['甲|乙', '丙\\n丁', '![x](https://e.example/a.png)'], '分數': [80.0, 1/3, 2], '備註': [np.nan, None, 'ok']}), '測試')");
    const [r] = take();
    expect(r.kind).toBe("table");
    expect(r.title).toBe("測試");
    expect(r.markdown).toBeUndefined();
    expect(r.header).toEqual(["名字", "分數", "備註"]);
    expect(r.cells).toEqual([
      ["甲|乙", "80", ""],
      ["丙\n丁", "0.3333333333", ""],
      ["![x](https://e.example/a.png)", "2", "ok"],
    ]);
  });

  it("表格：index=True 加上索引欄；Series、dict、list 也可以", () => {
    run("s = pd.Series([1, 2], index=pd.Index(['a', 'b'], name='班'), name='人數')\nwb.table(s, 'S', index=True)\nwb.table({'x': [1]}, 'D')\nwb.table([[1, 2]], 'L')");
    const [s, d, l] = take();
    expect([s.header, s.cells]).toEqual([["班", "人數"], [["a", "1"], ["b", "2"]]]);
    expect([d.header, d.cells]).toEqual([["x"], [["1"]]]);
    expect([l.header, l.cells]).toEqual([["0", "1"], [["1", "2"]]]);
  });

  it("超過 200 列：請先彙總（不存）", () => {
    expect(() => run("wb.table(pd.DataFrame({'x': range(201)}))")).toThrow(/超過 200 列/);
    expect(take()).toEqual([]);
  });

  it("圖：wb.figure 存成 SVG；沒存的圖執行完自動存；取走後清空", () => {
    run("import matplotlib.pyplot as plt\nplt.plot([1, 2], [3, 4])\nwb.figure(title='折線')\nplt.figure()\nplt.bar(['a'], [1])");
    const results = take();
    expect(results.map((r) => [r.kind, r.title])).toEqual([
      ["figure", "折線"],
      ["figure", "圖"],
    ]);
    expect(String(results[0].svg)).toMatch(/<svg[\s\S]*<\/svg>/);
    expect(take()).toEqual([]);
    expect(run("len(plt.get_fignums())")).toBe(0);
  });
});
