// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * Python 資料分析（SPEC §12.9）：要下載哪些檔案、從哪裡下載、怎麼檢查。
 * 版本、網址、SHA-256 都固定在這裡；檔案不符就不用。換 Pyodide 版本時整份重新產生（快取名稱跟著換，舊的刪掉）。
 *
 * - Pyodide 核心：官方 CDN（jsDelivr），SHA-256 寫在這裡。
 * - Pyodide 的套件：檔名與 SHA-256 照 pyodide-lock.json（它本身的 SHA-256 寫在這裡），只允許 PYODIDE_ALLOWED 與它們的相依套件。
 * - PyPI 的套件（純 Python）：固定檔案網址與 SHA-256。
 * - 中文字型：思源黑體繁中 Regular（Noto Sans TC），固定 GitHub commit 的檔案與 SHA-256。
 */
export const PYODIDE_VERSION = "314.0.8";
/** Python 版本（顯示用） */
export const PYTHON_VERSION = "3.14.2";
export const PYODIDE_BASE = `https://cdn.jsdelivr.net/pyodide/v${PYODIDE_VERSION}/full/`;
/** Cache Storage 的名稱：換版本時換名稱，舊的整個刪掉 */
export const CACHE_NAME = `wb-python-${PYODIDE_VERSION}`;
export const CACHE_PREFIX = "wb-python-";

/** 一個要下載的檔案 */
export interface PyFile {
  url: string;
  sha256: string;
  /** 大小（位元組；顯示下載進度用） */
  size: number;
}

/** Pyodide 核心：載入器、執行環境、標準函式庫、套件清單 */
export const CORE_FILES: Record<"loader" | "module" | "wasm" | "stdlib" | "lock", PyFile> = {
  loader: { url: `${PYODIDE_BASE}pyodide.mjs`, sha256: "1bb8cc14f9405aaa7cd4e00c12edd0a8539de9cc026618d6ee5a9663f367dc70", size: 17758 },
  module: { url: `${PYODIDE_BASE}pyodide.asm.mjs`, sha256: "22514b8be6980e28a02c8b1d6387ce8dfe666fc4edf8d547cff5dce29ff4d972", size: 1250259 },
  wasm: { url: `${PYODIDE_BASE}pyodide.asm.wasm`, sha256: "e14d49ceca9b4a0e274ea918f3a898de2d3880b6e5573a6cfe1a2267ecc70329", size: 9597892 },
  stdlib: { url: `${PYODIDE_BASE}python_stdlib.zip`, sha256: "2bd3394a145bfbbe5bbc9d9d6ab9136abbb986c6fef6c142b3a2962227aa5c28", size: 2545550 },
  lock: { url: `${PYODIDE_BASE}pyodide-lock.json`, sha256: "5dc2fc119108bc148c7457dc86e7675b5c87e1cafd420b9c34c1eaef7b36c010", size: 119077 },
};

/** 基本包（第一次就下載）：Pyodide 的套件名稱（相依套件照 pyodide-lock.json 一起下載） */
export const PYODIDE_BASE_PACKAGES = ["numpy", "pandas", "matplotlib"];
/** 允許的 Pyodide 套件（按需下載；相依套件也允許） */
export const PYODIDE_ALLOWED = ["numpy", "pandas", "matplotlib", "scipy", "statsmodels", "scikit-learn", "sympy", "xlrd", "lxml", "beautifulsoup4", "pyyaml", "regex", "networkx", "typing-extensions", "charset-normalizer", "cryptography", "pillow-heif", "opencv-python", "scikit-image"];
/** Pyodide 套件的大小（位元組；pyodide-lock.json 沒有大小，下載前顯示「約幾 MB」用） */
export const PYODIDE_PACKAGE_SIZES: Record<string, number> = {
  "beautifulsoup4": 107721,
  "cffi": 148947,
  "charset-normalizer": 61958,
  "contourpy": 118874,
  "cryptography": 2174338,
  "cycler": 8321,
  "decorator": 9167,
  "fonttools": 1152647,
  "imageio": 317646,
  "joblib": 180317,
  "kiwisolver": 36616,
  "lazy-loader": 8044,
  "lxml": 2145850,
  "matplotlib": 6982033,
  "mpmath": 430985,
  "networkx": 1084840,
  "numpy": 2960568,
  "opencv-python": 10675764,
  "packaging": 95852,
  "pandas": 4177749,
  "patsy": 121050,
  "pillow": 1037806,
  "pillow-heif": 362390,
  "pycparser": 48172,
  "pyparsing": 122781,
  "python-dateutil": 229892,
  "pytz": 510489,
  "pywavelets": 926489,
  "pyyaml": 112901,
  "regex": 203281,
  "scikit-image": 9518861,
  "scikit-learn": 4449204,
  "scipy": 14029750,
  "setuptools": 756856,
  "six": 11050,
  "soupsieve": 37015,
  "statsmodels": 8162663,
  "sympy": 4185567,
  "threadpoolctl": 18638,
  "typing-extensions": 44613,
  "xlrd": 96555,
};

/** PyPI 的套件（純 Python 的 wheel） */
export interface PypiPackage extends PyFile {
  name: string;
  version: string;
  /** import 的名稱 */
  imports: string[];
  /** 相依的套件（Pyodide 或 PyPI 的名稱） */
  depends: string[];
  /** 基本包 */
  base: boolean;
  /**
   * PyPI 只有原始碼包（.tar.gz）的純 Python 套件：解開這個資料夾放進 site-packages（例如 jieba-0.42.1/jieba/）。
   * 沒有時是 wheel，用 Pyodide 的 loadPackage 安裝
   */
  sdist?: string;
}
export const PYPI_PACKAGES: PypiPackage[] = [
  {
    name: "et-xmlfile",
    version: "2.0.0",
    imports: ["et_xmlfile"],
    depends: [],
    base: true,
    url: "https://files.pythonhosted.org/packages/c1/8b/5fe2cc11fee489817272089c4203e679c63b570a5aaeb18d852ae3cbba6a/et_xmlfile-2.0.0-py3-none-any.whl",
    sha256: "7a91720bc756843502c3b7504c77b8fe44217c85c537d85037f0f536151b2caa",
    size: 18059,
  },
  {
    name: "openpyxl",
    version: "3.1.5",
    imports: ["openpyxl"],
    depends: ["et-xmlfile"],
    base: true,
    url: "https://files.pythonhosted.org/packages/c0/da/977ded879c29cbd04de313843e76868e6e13408a94ed6b987245dc7c8506/openpyxl-3.1.5-py2.py3-none-any.whl",
    sha256: "5282c12b107bffeef825f4617dc029afaf41d0ea60823bbb665ef3079dc79de2",
    size: 250910,
  },
  {
    name: "python-docx",
    version: "1.2.0",
    imports: ["docx"],
    depends: ["lxml", "typing-extensions"],
    base: false,
    url: "https://files.pythonhosted.org/packages/d0/00/1e03a4989fa5795da308cd774f05b704ace555a70f9bf9d3be057b680bcf/python_docx-1.2.0-py3-none-any.whl",
    sha256: "3fd478f3250fbbbfd3b94fe1e985955737c145627498896a8a6bf81f4baf66c7",
    size: 252987,
  },
  {
    name: "pypdf",
    version: "6.21.4",
    imports: ["pypdf"],
    depends: [],
    base: false,
    url: "https://files.pythonhosted.org/packages/3f/4b/77e8ad4ac42c9d93600f40541a50e9feb3a61d2bbee2d76f659346072051/pypdf-6.21.4-py3-none-any.whl",
    sha256: "33e4fb41ca352810eb4e9838aa0d82d6888a5f8bf682f43e99cce5faa666255c",
    size: 410430,
  },
  {
    name: "pdfminer.six",
    version: "20251230",
    imports: ["pdfminer"],
    depends: ["charset-normalizer", "cryptography"],
    base: false,
    url: "https://files.pythonhosted.org/packages/65/d7/b288ea32deb752a09aab73c75e1e7572ab2a2b56c3124a5d1eb24c62ceb3/pdfminer_six-20251230-py3-none-any.whl",
    sha256: "9ff2e3466a7dfc6de6fd779478850b6b7c2d9e9405aa2a5869376a822771f485",
    size: 6591909,
  },
  {
    name: "tabulate",
    version: "0.10.0",
    imports: ["tabulate"],
    depends: [],
    base: false,
    url: "https://files.pythonhosted.org/packages/99/55/db07de81b5c630da5cbf5c7df646580ca26dfaefa593667fc6f2fe016d2e/tabulate-0.10.0-py3-none-any.whl",
    sha256: "f0b0622e567335c8fabaaa659f1b33bcb6ddfe2e496071b743aa113f8774f2d3",
    size: 39814,
  },
  {
    name: "seaborn",
    version: "0.13.2",
    imports: ["seaborn"],
    depends: ["numpy", "pandas", "matplotlib"],
    base: false,
    url: "https://files.pythonhosted.org/packages/83/11/00d3c3dfc25ad54e731d91449895a79e4bf2384dc3ac01809010ba88f6d5/seaborn-0.13.2-py3-none-any.whl",
    sha256: "636f8336facf092165e27924f223d3c62ca560b1f2bb5dff7ab7fad265361987",
    size: 294914,
  },
  {
    name: "pdfplumber",
    version: "0.11.9",
    imports: ["pdfplumber"],
    depends: ["pdfminer.six", "pillow"],
    base: true,
    url: "https://files.pythonhosted.org/packages/8b/c8/cdbc975f5b634e249cfa6597e37c50f3078412474f21c015e508bfbfe3c3/pdfplumber-0.11.9-py3-none-any.whl",
    sha256: "33ec5580959ba524e9100138746e090879504c42955df1b8a997604dd326c443",
    size: 60045,
  },
  {
    name: "jieba",
    version: "0.42.1",
    imports: ["jieba"],
    depends: [],
    base: false,
    url: "https://files.pythonhosted.org/packages/c6/cb/18eeb235f833b726522d7ebed54f2278ce28ba9438e3135ab0278d9792a2/jieba-0.42.1.tar.gz",
    sha256: "055ca12f62674fafed09427f176506079bc135638a14e23e25be909131928db2",
    size: 19214172,
    sdist: "jieba-0.42.1/jieba/",
  },
  {
    name: "opencc-python-reimplemented",
    version: "0.1.7",
    imports: ["opencc"],
    depends: [],
    base: false,
    url: "https://files.pythonhosted.org/packages/30/6b/055b7806f320cc8f2cdf23c5f70221c0dc1683fca9ffaf76dfc2ad4b91b6/opencc_python_reimplemented-0.1.7-py2.py3-none-any.whl",
    sha256: "41b3b92943c7bed291f448e9c7fad4b577c8c2eae30fcfe5a74edf8818493aa6",
    size: 481813,
  },
];

/** 圖表的中文字型（matplotlib 預設字型沒有中文） */
export const CJK_FONT: PyFile & { family: string; file: string } = {
  url: "https://cdn.jsdelivr.net/gh/notofonts/noto-cjk@165c01b46ea533872e002e0785ff17e44f6d97d8/Sans/SubsetOTF/TC/NotoSansTC-Regular.otf",
  sha256: "5bab0cb3c1cf89dde07c4a95a4054b195afbcfe784d69d75c340780712237537",
  size: 5683368,
  family: "Noto Sans TC",
  file: "NotoSansTC-Regular.otf",
};
