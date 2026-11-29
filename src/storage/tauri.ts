// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * Tauri（桌面、Android）的 FileStore：app data 目錄下的實際檔案。
 * 寫入時先寫暫存檔再改名，當機時不會留下寫到一半的檔案。
 */
import { BaseDirectory, copyFile, exists, mkdir, readDir, readFile, remove, rename, stat, writeFile } from "@tauri-apps/plugin-fs";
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
    return new Blob([(await this.readBytes(path)) as BlobPart], { type });
  }

  /** asset 協定的網址：影片、音檔直接從磁碟串流（tauri.conf.json 只開放 app data 的 data/ 底下）。 */
  async fileUrl(path: string): Promise<string> {
    const { convertFileSrc } = await import("@tauri-apps/api/core");
    return convertFileSrc(await this.diskPath(path));
  }

  async size(path: string): Promise<number> {
    const full = this.full(path);
    if (!(await exists(full, base))) throw new NotFoundError(path);
    return (await stat(full, base)).size;
  }

  /** 磁碟上的完整路徑（檔案不存在時丟出 NotFoundError） */
  async diskPath(path: string): Promise<string> {
    const { appDataDir, join } = await import("@tauri-apps/api/path");
    const full = this.full(path);
    if (!(await exists(full, base))) throw new NotFoundError(path);
    return join(await appDataDir(), ...full.split("/"));
  }

  /**
   * 先寫暫存檔再改名（當機時不會留下寫到一半的檔案）。寫入或改名失敗（例如磁碟滿了）時刪掉暫存檔，
   * 不留下 .tmp-* 檔（一般的檔案清單看不到它們，會一直佔空間）。
   */
  private async viaTemp(path: string, write: (tmp: string) => Promise<void>): Promise<void> {
    const full = this.full(path);
    await mkdir(this.full(dirname(path)), { ...base, recursive: true });
    const tmp = `${full}.tmp-${Date.now().toString(36)}`;
    try {
      await write(tmp);
      await rename(tmp, full, { oldPathBaseDir: BaseDirectory.AppData, newPathBaseDir: BaseDirectory.AppData });
    } catch (e) {
      await remove(tmp, base).catch(() => undefined);
      throw e;
    }
  }

  async writeBytes(path: string, data: Uint8Array): Promise<void> {
    await this.viaTemp(path, (tmp) => writeFile(tmp, data, base));
  }

  /** 大檔：串流寫入暫存檔再改名（影片不整個讀進記憶體） */
  async writeBlob(path: string, data: Blob): Promise<void> {
    await this.viaTemp(path, (tmp) => writeFile(tmp, data.stream(), base));
  }

  /** App 資料夾裡的複製（學習包的影片 → 這一刷的 media/）：不經過記憶體 */
  async copy(from: string, to: string): Promise<void> {
    const src = this.full(from);
    if (!(await exists(src, base))) throw new NotFoundError(from);
    await this.viaTemp(to, (tmp) => copyFile(src, tmp, { fromPathBaseDir: BaseDirectory.AppData, toPathBaseDir: BaseDirectory.AppData }));
  }

  async exists(path: string): Promise<boolean> {
    return exists(this.full(path), base);
  }

  /** 一次改名：整個搬過去，或完全沒動（Windows 上裡面有檔案被占用時改名失敗） */
  async moveDir(from: string, to: string): Promise<void> {
    const src = this.full(from);
    if (!(await exists(src, base))) throw new NotFoundError(from);
    if (await exists(this.full(to), base)) throw new Error(`${to} 已經存在`);
    await mkdir(this.full(dirname(to)), { ...base, recursive: true });
    await rename(src, this.full(to), { oldPathBaseDir: BaseDirectory.AppData, newPathBaseDir: BaseDirectory.AppData });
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
