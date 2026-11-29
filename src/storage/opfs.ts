// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 瀏覽器開發模式的 FileStore：Origin Private File System。
 * createWritable() 寫完 close() 時才一次取代舊檔，等同原子寫入。
 */
import { NotFoundError, normalizePath, type DirEntry, type FileStore } from "./fs";

type DirHandle = FileSystemDirectoryHandle & {
  entries(): AsyncIterableIterator<[string, FileSystemHandle]>;
};

export class OpfsStore implements FileStore {
  readonly kind = "opfs" as const;
  private rootPromise: Promise<DirHandle> | null = null;

  constructor(private readonly prefix = "ai-tutor") {}

  static isSupported(): boolean {
    return typeof navigator !== "undefined" && !!navigator.storage?.getDirectory;
  }

  private root(): Promise<DirHandle> {
    this.rootPromise ??= (async () => {
      const top = (await navigator.storage.getDirectory()) as DirHandle;
      return (await top.getDirectoryHandle(this.prefix, { create: true })) as DirHandle;
    })();
    return this.rootPromise;
  }

  private async dir(parts: string[], create: boolean): Promise<DirHandle | null> {
    let d = await this.root();
    for (const p of parts) {
      try {
        d = (await d.getDirectoryHandle(p, { create })) as DirHandle;
      } catch (e) {
        if (!create && isNotFound(e)) return null;
        throw e;
      }
    }
    return d;
  }

  async readBytes(path: string): Promise<Uint8Array> {
    const parts = normalizePath(path).split("/");
    const name = parts.pop()!;
    const d = await this.dir(parts, false);
    if (!d) throw new NotFoundError(path);
    try {
      const fh = await d.getFileHandle(name);
      return new Uint8Array(await (await fh.getFile()).arrayBuffer());
    } catch (e) {
      if (isNotFound(e)) throw new NotFoundError(path);
      throw e;
    }
  }

  async readBlob(path: string, type = ""): Promise<Blob> {
    const parts = normalizePath(path).split("/");
    const name = parts.pop()!;
    const d = await this.dir(parts, false);
    if (!d) throw new NotFoundError(path);
    try {
      const file = await (await d.getFileHandle(name)).getFile();
      return type && file.type !== type ? file.slice(0, file.size, type) : file;
    } catch (e) {
      if (isNotFound(e)) throw new NotFoundError(path);
      throw e;
    }
  }

  /** 大檔：createWritable 一段一段寫（OPFS 的 File 也是直接從磁碟讀），close 時才取代舊檔 */
  async writeBlob(path: string, data: Blob): Promise<void> {
    const parts = normalizePath(path).split("/");
    const name = parts.pop()!;
    if (!name) throw new Error("不能寫入根目錄");
    const d = (await this.dir(parts, true))!;
    const w = await (await d.getFileHandle(name, { create: true })).createWritable();
    try {
      await w.write(data);
      await w.close();
    } catch (e) {
      await w.abort().catch(() => undefined);
      throw e;
    }
  }

  /** OPFS 的 File 只讀檔頭資訊，不讀內容 */
  async size(path: string): Promise<number> {
    return (await this.readBlob(path)).size;
  }

  async copy(from: string, to: string): Promise<void> {
    await this.writeBlob(to, await this.readBlob(from));
  }

  async writeBytes(path: string, data: Uint8Array): Promise<void> {
    const parts = normalizePath(path).split("/");
    const name = parts.pop()!;
    if (!name) throw new Error("不能寫入根目錄");
    const d = (await this.dir(parts, true))!;
    const fh = await d.getFileHandle(name, { create: true });
    const w = await fh.createWritable();
    try {
      await w.write(data as unknown as BufferSource);
      await w.close();
    } catch (e) {
      await w.abort().catch(() => undefined);
      throw e;
    }
  }

  async exists(path: string): Promise<boolean> {
    const parts = normalizePath(path).split("/");
    const name = parts.pop()!;
    const d = await this.dir(parts, false);
    if (!d) return false;
    for (const get of [() => d.getFileHandle(name), () => d.getDirectoryHandle(name)]) {
      try {
        await get();
        return true;
      } catch (e) {
        if (!isNotFound(e) && !isTypeMismatch(e)) throw e;
      }
    }
    return false;
  }

  async list(dir: string): Promise<DirEntry[]> {
    const p = normalizePath(dir);
    const d = await this.dir(p ? p.split("/") : [], false);
    if (!d) return [];
    const out: DirEntry[] = [];
    for await (const [name, handle] of d.entries()) out.push({ name, kind: handle.kind === "directory" ? "dir" : "file" });
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }

  /**
   * OPFS 沒有搬資料夾的方法（Chromium 的資料夾沒有 move()）：整個複製過去再刪掉原本的，不是一次完成。
   * 瀏覽器版只用來開發、測試，也沒有別的程式會占用 OPFS 的檔案
   */
  async moveDir(from: string, to: string): Promise<void> {
    if (!(await this.exists(from))) throw new NotFoundError(from);
    if (await this.exists(to)) throw new Error(`${to} 已經存在`);
    const copyTree = async (src: string, dst: string): Promise<void> => {
      for (const e of await this.list(src)) {
        if (e.kind === "dir") await copyTree(`${src}/${e.name}`, `${dst}/${e.name}`);
        else await this.copy(`${src}/${e.name}`, `${dst}/${e.name}`);
      }
    };
    try {
      await copyTree(normalizePath(from), normalizePath(to));
    } catch (e) {
      await this.remove(to).catch(() => undefined);
      throw e;
    }
    await this.remove(from);
  }

  async remove(path: string): Promise<void> {
    const parts = normalizePath(path).split("/");
    const name = parts.pop()!;
    const d = await this.dir(parts, false);
    if (!d) return;
    try {
      await d.removeEntry(name, { recursive: true });
    } catch (e) {
      if (!isNotFound(e)) throw e;
    }
  }
}

function isNotFound(e: unknown): boolean {
  return e instanceof DOMException && e.name === "NotFoundError";
}

function isTypeMismatch(e: unknown): boolean {
  return e instanceof DOMException && e.name === "TypeMismatchError";
}
