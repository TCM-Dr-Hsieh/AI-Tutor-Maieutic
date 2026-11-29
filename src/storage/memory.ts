// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/** 記憶體版的 FileStore：單元測試與 Node 腳本用。 */
import { NotFoundError, normalizePath, type DirEntry, type FileStore } from "./fs";

export class MemoryStore implements FileStore {
  readonly kind = "memory" as const;
  readonly files = new Map<string, Uint8Array>();

  async readBytes(path: string): Promise<Uint8Array> {
    const data = this.files.get(normalizePath(path));
    if (!data) throw new NotFoundError(path);
    return data.slice();
  }

  async readBlob(path: string, type = ""): Promise<Blob> {
    return new Blob([(await this.readBytes(path)) as BlobPart], { type });
  }

  async writeBytes(path: string, data: Uint8Array): Promise<void> {
    const p = normalizePath(path);
    if (!p) throw new Error("不能寫入根目錄");
    this.files.set(p, data.slice());
  }

  async exists(path: string): Promise<boolean> {
    const p = normalizePath(path);
    if (this.files.has(p)) return true;
    const prefix = `${p}/`;
    for (const k of this.files.keys()) if (k.startsWith(prefix)) return true;
    return false;
  }

  async list(dir: string): Promise<DirEntry[]> {
    const d = normalizePath(dir);
    const prefix = d ? `${d}/` : "";
    const seen = new Map<string, DirEntry["kind"]>();
    for (const k of this.files.keys()) {
      if (!k.startsWith(prefix)) continue;
      const rest = k.slice(prefix.length);
      const i = rest.indexOf("/");
      if (i < 0) seen.set(rest, "file");
      else if (!seen.has(rest.slice(0, i))) seen.set(rest.slice(0, i), "dir");
    }
    return [...seen].map(([name, kind]) => ({ name, kind })).sort((a, b) => a.name.localeCompare(b.name));
  }

  /** 一次搬過去（測試用：和桌面版一樣，整個搬過去或完全沒動） */
  async moveDir(from: string, to: string): Promise<void> {
    const src = normalizePath(from);
    const dst = normalizePath(to);
    const moving = [...this.files.keys()].filter((k) => k.startsWith(`${src}/`));
    if (!moving.length) throw new NotFoundError(from);
    if ([...this.files.keys()].some((k) => k === dst || k.startsWith(`${dst}/`))) throw new Error(`${to} 已經存在`);
    for (const k of moving) {
      this.files.set(dst + k.slice(src.length), this.files.get(k)!);
      this.files.delete(k);
    }
  }

  async remove(path: string): Promise<void> {
    const p = normalizePath(path);
    const prefix = `${p}/`;
    for (const k of [...this.files.keys()]) if (k === p || k.startsWith(prefix)) this.files.delete(k);
  }
}
