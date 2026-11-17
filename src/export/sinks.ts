/**
 * 匯出的目的地（SPEC §14.2）：
 * - 桌面版：使用者選的資料夾，直接寫入；同名資料夾已存在時改用「名稱（2）」，不覆蓋。
 * - 瀏覽器（開發模式）、Android：打包成 .zip 下載。
 */
import JSZip from "jszip";

export interface ExportSink {
  /** 決定最上層資料夾名稱（可能因為同名而改名），回傳實際名稱 */
  begin(rootName: string): Promise<string>;
  /** path 相對於最上層資料夾，用「/」分隔 */
  write(path: string, data: Uint8Array | string): Promise<void>;
  finish(): Promise<{ location: string; reveal?: () => Promise<void> }>;
}

export class ZipSink implements ExportSink {
  private zip = new JSZip();
  private root = "";

  async begin(rootName: string): Promise<string> {
    this.root = rootName;
    return rootName;
  }

  async write(path: string, data: Uint8Array | string): Promise<void> {
    this.zip.file(`${this.root}/${path}`, data);
  }

  async finish(): Promise<{ location: string }> {
    const blob = await this.zip.generateAsync({ type: "blob", compression: "DEFLATE" });
    const name = `${this.root}.zip`;
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 30_000);
    return { location: name };
  }
}

/** 桌面版：寫進使用者在對話框選的資料夾（對話框授權寫入範圍）。 */
export class FolderSink implements ExportSink {
  private root = "";
  private sep = "\\";
  private made = new Set<string>();

  constructor(private readonly baseDir: string) {}

  async begin(rootName: string): Promise<string> {
    const { exists } = await import("@tauri-apps/plugin-fs");
    const { sep } = await import("@tauri-apps/api/path");
    this.sep = sep();
    let name = rootName;
    for (let n = 2; await exists(this.join(name)); n++) name = `${rootName}（${n}）`;
    this.root = this.join(name);
    return name;
  }

  private join(rel: string): string {
    const base = this.baseDir.replace(/[\\/]+$/, "");
    return [base, ...rel.split("/")].join(this.sep);
  }

  async write(path: string, data: Uint8Array | string): Promise<void> {
    const { mkdir, writeFile, writeTextFile } = await import("@tauri-apps/plugin-fs");
    const full = [this.root, ...path.split("/")].join(this.sep);
    const dir = full.slice(0, full.lastIndexOf(this.sep));
    if (!this.made.has(dir)) {
      await mkdir(dir, { recursive: true });
      this.made.add(dir);
    }
    if (typeof data === "string") await writeTextFile(full, data);
    else await writeFile(full, data);
  }

  async finish(): Promise<{ location: string; reveal: () => Promise<void> }> {
    const root = this.root;
    return {
      location: root,
      reveal: async () => {
        const { revealItemInDir } = await import("@tauri-apps/plugin-opener");
        await revealItemInDir(root);
      },
    };
  }
}
