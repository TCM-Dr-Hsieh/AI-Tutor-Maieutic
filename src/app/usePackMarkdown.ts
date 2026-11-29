// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 讀取學習包裡的 Markdown 檔並渲染成 HTML：front matter 分開、圖片轉成 object URL。
 */
import { useEffect, useState } from "react";
import { renderMarkdown } from "../lib/markdown";
import { findImages, isExternal, resolveInside, splitFrontMatter } from "../pack/markdown";
import { packPath } from "../projects/projects";
import { readText, type FileStore } from "../storage/fs";

const MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
};

export function mimeOf(path: string): string {
  const i = path.lastIndexOf(".");
  return MIME[path.slice(i).toLowerCase()] ?? "application/octet-stream";
}

export interface PackMarkdown {
  html: string;
  front: Record<string, unknown> | null;
  body: string;
}

/** 讀學習包內 mdPath（相對於學習包根目錄）的檔案；圖片以 object URL 顯示，卸載時釋放。 */
export function usePackMarkdown(store: FileStore, projectId: string, mdPath: string): { data: PackMarkdown | null; error: string | null } {
  const [state, setState] = useState<{ data: PackMarkdown | null; error: string | null }>({ data: null, error: null });

  useEffect(() => {
    let cancelled = false;
    const urls: string[] = [];
    setState({ data: null, error: null });
    (async () => {
      const text = await readText(store, packPath(projectId, mdPath));
      const { front, body } = splitFrontMatter(text);
      const baseDir = mdPath.includes("/") ? mdPath.slice(0, mdPath.lastIndexOf("/")) : "";
      const map = new Map<string, string>();
      for (const [, target] of findImages(body)) {
        if (isExternal(target) || map.has(target)) continue;
        const rel = resolveInside(baseDir, target);
        if (rel === null) continue;
        try {
          const bytes = await store.readBytes(packPath(projectId, rel));
          const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: mimeOf(rel) }));
          urls.push(url);
          map.set(target, url);
        } catch {
          /* 找不到的圖片保持原路徑（顯示為破圖） */
        }
      }
      const html = renderMarkdown(body, (p) => map.get(p));
      if (!cancelled) setState({ data: { html, front, body }, error: null });
    })().catch((e: unknown) => {
      if (!cancelled) setState({ data: null, error: (e as Error).message });
    });
    return () => {
      cancelled = true;
      urls.forEach((u) => URL.revokeObjectURL(u));
    };
  }, [store, projectId, mdPath]);

  return state;
}
