// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 🧑 學習者畫像（SPEC §12.5）：學習總導師記下的觀察，學生可以查看與修改。
 * 修改後 800 毫秒自動儲存；離開這一頁時立刻存。
 */
import { useEffect, useRef, useState } from "react";
import { t } from "../i18n";
import { renderMarkdown } from "../lib/markdown";
import type { FileStore } from "../storage/fs";
import { PROFILE_LIMIT, readProfile, writeProfile } from "./store";

export default function ProfileEditor(props: { store: FileStore }) {
  const { store } = props;
  const [text, setText] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [state, setState] = useState<"idle" | "saving" | "saved">("idle");
  const [error, setError] = useState<string | null>(null);
  const pending = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    let alive = true;
    readProfile(store)
      .then((s) => alive && setText(s.trim()))
      .catch((e: unknown) => alive && setError((e as Error).message));
    return () => {
      alive = false;
    };
  }, [store]);

  const save = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const v = pending.current;
    if (v === null) return;
    pending.current = null;
    setState("saving");
    writeProfile(store, v)
      .then(() => setState("saved"))
      .catch((e: unknown) => setError((e as Error).message));
  };

  // 離開這一頁時立刻存
  useEffect(
    () => () => {
      if (pending.current !== null) void writeProfile(store, pending.current);
      if (timer.current) clearTimeout(timer.current);
    },
    [store],
  );

  const change = (v: string) => {
    setText(v);
    pending.current = v;
    setState("idle");
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(save, 800);
  };

  if (error) return <p className="warn">{error}</p>;
  if (text === null) return <p className="loading">{t("app.loading")}</p>;
  const n = text.trim().length;

  return (
    <div className="page profile-page">
      <h1 className="page-title">{t("profile.title")}</h1>
      <p className="muted">{t("profile.body")}</p>
      <p className="muted small">{t("profile.privacy")}</p>
      <div className="profile-bar">
        <button type="button" className={`btn small ${editing ? "" : "primary"}`} onClick={() => setEditing(!editing)}>
          {editing ? t("profile.preview") : t("profile.edit")}
        </button>
        <span className={`small ${n > PROFILE_LIMIT ? "warn" : "muted"}`}>
          {t("profile.count", { n, max: PROFILE_LIMIT })}
          {n > PROFILE_LIMIT ? `　${t("profile.over", { max: PROFILE_LIMIT })}` : ""}
        </span>
        {state !== "idle" && <span className="muted small">{state === "saving" ? t("profile.saving") : t("profile.saved")}</span>}
      </div>
      {editing ? (
        <textarea className="profile-text" value={text} onChange={(e) => change(e.target.value)} onBlur={save} spellCheck={false} aria-label={t("profile.title")} />
      ) : text.trim() ? (
        <div className="md profile-view" dangerouslySetInnerHTML={{ __html: renderMarkdown(text) }} />
      ) : (
        <p className="muted profile-view">{t("profile.empty")}</p>
      )}
    </div>
  );
}
