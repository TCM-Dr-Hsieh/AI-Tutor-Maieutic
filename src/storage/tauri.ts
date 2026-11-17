/**
 * Tauri（桌面、Android）的 FileStore：app data 目錄下的實際檔案。
 * 寫入時先寫暫存檔再改名，當機時不會留下寫到一半的檔案。
 */
import { BaseDirectory, exists, mkdir, readDir, readFile, remove, rename, writeFile } from "@tauri-apps/plugin-fs";
import { NotFoundError, dirname, normalizePath, type DirEntry, type FileStore } from "./fs";

const base = { baseDir: BaseDirectory.AppData };

export class TauriStore implements FileStore {
  readonly kind = "tauri" as const;

  constructor(private readonly prefix = "data") {}

  static isAvailable(): boolean {
    return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
  }

  private full(path: string): string {
    const p = normalizePath(path);
    return p ? `${this.prefix}/${p}` : this.prefix;
  }

  async readBytes(path: string): Promise<Uint8Array> {
    const full = this.full(path);
    if (!(await exists(full, base))) throw new NotFoundError(path);
    return readFile(full, base);
  }

  async readBlob(path: string, type = ""): Promise<Blob> {
    // TODO（檢查點 5）：大型影片改用 asset protocol 串流，避免整檔讀進記憶體
    return new Blob([(await this.readBytes(path)) as BlobPart], { type });
  }

  async writeBytes(path: string, data: Uint8Array): Promise<void> {
    const full = this.full(path);
    const parent = this.full(dirname(path));
    await mkdir(parent, { ...base, recursive: true });
    const tmp = `${full}.tmp-${Date.now().toString(36)}`;
    await writeFile(tmp, data, base);
    await rename(tmp, full, { oldPathBaseDir: BaseDirectory.AppData, newPathBaseDir: BaseDirectory.AppData });
  }

  async exists(path: string): Promise<boolean> {
    return exists(this.full(path), base);
  }

  async list(dir: string): Promise<DirEntry[]> {
    const full = this.full(dir);
    if (!(await exists(full, base))) return [];
    const entries = await readDir(full, base);
    return entries
      .filter((e) => !e.name.includes(".tmp-"))
      .map((e) => ({ name: e.name, kind: e.isDirectory ? ("dir" as const) : ("file" as const) }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async remove(path: string): Promise<void> {
    const full = this.full(path);
    if (await exists(full, base)) await remove(full, { ...base, recursive: true });
  }
}
