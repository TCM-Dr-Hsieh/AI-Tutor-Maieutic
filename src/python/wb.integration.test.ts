/**
 * wb 模組（SPEC §12.9）用真的 Pyodide 測：表格轉 Markdown（整數、小數、缺值、index、Series、列數上限）、
 * 圖存成 SVG、執行完自動存沒存的圖。
 * 需要 Pyodide 的檔案才跑：PYODIDE_DIR 指到放了 pyodide.mjs、pyodide.asm.mjs、pyodide.asm.wasm、python_stdlib.zip、
 * pyodide-lock.json 與 numpy、pandas、matplotlib 等套件的資料夾（例如從 jsDelivr 下載的 v314.0.8/full/）。
 */
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { WB_APP_MODULE, WB_MODULE } from "./wbModule";
import { appTaskCode } from "./appTasks";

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
    py.FS.writeFile("/home/pyodide/lib/wb_app.py", WB_APP_MODULE);
    run("import sys\nsys.path.insert(0, '/home/pyodide/lib')\nimport wb, wb_app, json\nimport pandas as pd, numpy as np");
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

  it("wb.image：numpy 陣列、PIL 的圖存成圖片結果（PNG 放在 SVG 裡）；太大的縮到長邊 max_side", () => {
    run("from PIL import Image\nwb.image((np.ones((30, 40, 3)) * 200).astype('uint8'), '灰色')\nwb.image(Image.new('RGB', (3000, 1500), (255, 0, 0)), '紅色', max_side=600)");
    const [a, b] = take();
    expect([a.kind, a.title, b.title]).toEqual(["figure", "灰色", "紅色"]);
    expect(String(a.svg)).toMatch(/^<svg [^>]*width="40" height="30"[^>]*><image href="data:image\/png;base64,/);
    expect(String(b.svg)).toContain('width="600" height="300"');
  });

  it("整理掃描頁：拉直歪掉的頁、灰底變白；深色的頁不刷白；傳進來的檔案用完就刪", () => {
    run(
      [
        "from PIL import Image, ImageDraw",
        "page = Image.new('RGB', (900, 1200), (184, 178, 166))",
        "d = ImageDraw.Draw(page)",
        "for i in range(25):",
        "    d.rectangle([80, 100 + i * 42, 820, 118 + i * 42], fill=(58, 58, 58))",
        "page.rotate(-3, resample=Image.BICUBIC, fillcolor=(184, 178, 166)).save('/tmp/scan.jpg', quality=90)",
        "Image.new('RGB', (600, 400), (48, 64, 96)).save('/tmp/dark.jpg', quality=90)",
        "import io, base64, contextlib",
        "def _clean(p):",
        "    buf = io.StringIO()",
        "    with contextlib.redirect_stdout(buf):",
        "        wb_app.run(wb_app.clean_scan, p)",
        "    r = json.loads(buf.getvalue().strip().splitlines()[-1])",
        "    im = Image.open(io.BytesIO(base64.b64decode(r['data']))).convert('L')",
        "    return r, im",
      ].join("\n"),
    );
    const scan = JSON.parse(String(run("r, im = _clean('/tmp/scan.jpg')\njson.dumps({'angle': r['angle'], 'bg': float(np.asarray(im)[20:60, 400:500].mean()), 'gone': not __import__('os').path.exists('/tmp/scan.jpg')})")));
    expect(Math.abs(scan.angle)).toBeGreaterThanOrEqual(2);
    expect(Math.abs(scan.angle)).toBeLessThanOrEqual(4);
    expect(scan.bg).toBeGreaterThan(235);
    expect(scan.gone).toBe(true);
    const dark = JSON.parse(String(run("r, im = _clean('/tmp/dark.jpg')\njson.dumps({'whitened': r.get('whitened', True), 'bg': float(np.asarray(im).mean())})")));
    expect(dark.whitened).toBe(false);
    expect(dark.bg).toBeLessThan(100);
  });

  it("整理掃描頁給了角度：照這個角度拉直，結果和第一次自己估的一模一樣（重新裁切時範圍對得上）；角度限制在 -5～5", () => {
    const r = JSON.parse(
      String(
        run(
          [
            "from PIL import Image, ImageDraw",
            "import io, contextlib",
            "def _make():",
            "    page = Image.new('RGB', (900, 1200), (184, 178, 166))",
            "    d = ImageDraw.Draw(page)",
            "    for i in range(25):",
            "        d.rectangle([80, 100 + i * 42, 820, 118 + i * 42], fill=(58, 58, 58))",
            "    page.rotate(2.5, resample=Image.BICUBIC, fillcolor=(184, 178, 166)).save('/tmp/again.jpg', quality=90)",
            "def _once(*args):",
            "    _make()",
            "    buf = io.StringIO()",
            "    with contextlib.redirect_stdout(buf):",
            "        wb_app.run(wb_app.clean_scan, '/tmp/again.jpg', *args)",
            "    return json.loads(buf.getvalue().strip().splitlines()[-1])",
            "first = _once()",
            "again = _once(88, first['angle'])",
            "wild = _once(88, 30)",
            "json.dumps({'first': first['angle'], 'again': again['angle'], 'same': first['data'] == again['data'], 'size': [again['width'], again['height']], 'wild': wild['angle']})",
          ].join("\n"),
        ),
      ),
    );
    expect(Math.abs(r.first)).toBeGreaterThanOrEqual(1.5);
    expect(r.again).toBe(r.first);
    expect(r.same).toBe(true);
    expect(r.size).toEqual([900, 1200]);
    expect(r.wild).toBe(5);
  });

  it("App 呼叫 wb_app 的程式：自動載入看得到函式裡的 import；跑完 AI 的變數裡不多出任何名稱（出錯也一樣）", () => {
    const ok = appTaskCode("numpy, PIL", "clean_scan", "/tmp/app-task.jpg");
    const bad = appTaskCode("numpy, PIL", "clean_scan", "/tmp/not-there.jpg");
    const r = JSON.parse(
      String(
        run(
          [
            "from pyodide.code import find_imports",
            "from PIL import Image",
            "import io, contextlib",
            "Image.new('RGB', (300, 200), (230, 230, 230)).save('/tmp/app-task.jpg')",
            `ok_code, bad_code = json.loads(${JSON.stringify(JSON.stringify([ok, bad]))})`,
            "g = {'__name__': '__main__'}",
            "buf = io.StringIO()",
            "with contextlib.redirect_stdout(buf):",
            "    exec(ok_code, g)",
            "after_ok = sorted(k for k in g if k != '__builtins__')",
            "try:",
            "    exec(bad_code, g)",
            "    failed = False",
            "except Exception:",
            "    failed = True",
            "json.dumps({'imports': sorted(find_imports(ok_code)), 'width': json.loads(buf.getvalue().strip().splitlines()[-1])['width'], 'after_ok': after_ok, 'failed': failed, 'after_bad': sorted(k for k in g if k != '__builtins__')})",
          ].join("\n"),
        ),
      ),
    );
    expect(r.imports).toEqual(expect.arrayContaining(["numpy", "PIL", "wb_app"]));
    expect(r.width).toBe(300);
    expect(r.after_ok).toEqual(["__name__"]);
    expect(r.failed).toBe(true);
    expect(r.after_bad).toEqual(["__name__"]);
  });
});
