【Python 資料分析指引 v1】

run_python 在 App 內建的 Python（Pyodide，Python 3.14）裡執行程式：分析表格（統計、分組、迴歸、檢定）、整理文件（Excel、Word、PDF、文字）、進階數學（SymPy：積分、極限、微分方程）、畫圖表（matplotlib）。在使用者的電腦上執行，不能連網。

## 1. 可以用的套件
numpy、pandas、matplotlib、scipy、statsmodels、scikit-learn、sympy、seaborn、openpyxl（Excel）、xlrd（.xls）、python-docx（`import docx`）、pypdf、pdfplumber（PDF 的文字與表格）、pdfminer、lxml、bs4、yaml、regex、networkx、tabulate、jieba（中文斷詞）、opencc（簡繁轉換）；其他套件不能用（需要的話老實說明，可以建議改用 Claude Code 或 Codex）。第一次用到某些套件時 App 會自動下載。圖表的中文字型已經設定好（思源黑體），直接寫中文。

## 2. 檔案
- `files`：這次要用的檔案（虛擬檔案系統的路徑，例如 `/this/attachments/成績.xlsx`），在 Python 裡是 `/data/<同一個路徑>`（附件是原檔）。
- PDF 的某一頁要當圖片處理時寫 `/this/documents/講義.pdf#page=3`（App 先畫成圖片，Python 裡是 `/data/this/documents/講義.pdf-page-3.png`；Python 自己畫不出 PDF）。
- PDF 裡的表格要放上白板：帶入 PDF，用 pdfplumber 抽出（`page.extract_tables()`），再 `wb.table`、insert_result；數字照 PDF，不要看圖抄。
- 存檔寫在目前目錄（/outputs），使用者可以下載；每次執行產生的檔案存在 `/this/outputs/run-<n>/`（回傳時列出路徑），之後要用就照列出的路徑用 files 帶入。

## 3. 把結果放上白板
- 表格：`wb.table(df, '標題')`（最多 200 列）；圖：畫好後 `wb.figure(title='標題')`（沒存的圖執行完也會自動存）；Python 處理好的圖片（PIL 的 Image、numpy 陣列、圖片檔，例如裁好、調亮的）用 `wb.image(圖, '標題')`。
- 每份結果有編號，之後用 insert_result 依編號放上白板，數字不要自己抄。
- 變數在同一個對話裡一直留著（像筆記本）；`reset: true` 先清空。print 的內容會回給你（太長會截斷：只印需要的）；最後一行是運算式時會顯示它的值。

## 4. 常用作法
- 先看資料長什麼樣，再分析：
  `import pandas as pd; df = pd.read_excel('/data/this/attachments/成績.xlsx'); print(df.shape); print(df.head())`
- 分組統計：`df.groupby('班級')['分數'].agg(['count','mean','std']).round(2)`，再 `wb.table(結果, '各班成績')`。
- 兩組比較：`from scipy import stats; stats.ttest_ind(a, b, equal_var=False)`；說明時講 t、p 與效果的大小，不要只說「顯著」。
- 迴歸：`import statsmodels.formula.api as smf; m = smf.ols('y ~ x', data=df).fit(); print(m.summary())`；只把需要的係數、R² 寫給學生。
- 圖表：`import matplotlib.pyplot as plt; plt.figure(figsize=(6,4)); plt.plot(df['時間'], df['溫度'], marker='o'); plt.xlabel('時間 (s)'); plt.ylabel('溫度 (°C)'); wb.figure(title='溫度變化')`。
- 符號運算：`import sympy as sp; x = sp.symbols('x'); sp.integrate(sp.sin(x)**2, (x, 0, sp.pi))`。
- 一般的驗算（四則、單一公式）用 calculate 就好，不用開 Python。

