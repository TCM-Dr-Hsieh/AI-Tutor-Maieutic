// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * Ketcher（Apache-2.0）結構編輯器：只用來畫單一分子（或一組分子）。這個檔案很大，只在需要時用 React.lazy 載入。
 * 化學引擎用 ketcher-standalone（瀏覽器內的 Indigo WASM），不需要連網。
 */
import "./processShim";
import { useEffect, useRef } from "react";
import { Editor } from "ketcher-react";
import "ketcher-react/dist/index.css";
// 化學引擎（Indigo）以獨立的 .wasm 檔載入，比內嵌在 JS 裡的預設版本小約四成
import { StandaloneStructServiceProvider } from "ketcher-standalone/dist/binaryWasm";
import type { Ketcher } from "ketcher-core";

let provider: StandaloneStructServiceProvider | null = null;

export interface KetcherHandle {
  getMolfile(): Promise<string>;
  getSmiles(): Promise<string>;
  isEmpty(): boolean;
}

export default function KetcherPane(props: { initial?: string; onReady(h: KetcherHandle): void; onError(message: string): void }) {
  provider ??= new StandaloneStructServiceProvider();
  const propsRef = useRef(props);
  propsRef.current = props;
  const ketcherRef = useRef<Ketcher | null>(null);

  useEffect(
    () => () => {
      ketcherRef.current = null;
    },
    [],
  );

  return (
    <div className="ketcher-host">
      <Editor
        staticResourcesUrl=""
        structServiceProvider={provider}
        disableMacromoleculesEditor
        errorHandler={(message: string) => propsRef.current.onError(String(message))}
        onInit={(ketcher: Ketcher) => {
          ketcherRef.current = ketcher;
          const init = propsRef.current.initial;
          const ready = () =>
            propsRef.current.onReady({
              getMolfile: () => ketcher.getMolfile("v2000"),
              getSmiles: () => ketcher.getSmiles(),
              isEmpty: () => ketcher.editor.struct().isBlank(),
            });
          if (init) void ketcher.setMolecule(init).then(ready, (e: unknown) => {
            propsRef.current.onError((e as Error).message);
            ready();
          });
          else ready();
        }}
      />
    </div>
  );
}
