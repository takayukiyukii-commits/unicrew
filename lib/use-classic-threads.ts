"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Thread } from "./types";
import { deletePastThread, loadThreads, loadThreadsAsync, mergeLoadedThreads, saveThreads, setThreadsSaveErrorHandler } from "./storage";
import { isTauri } from "./tauri";
import { t } from "./i18n";
import { showToast } from "./toast";

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * 会話の一覧の持ち主（画面に1つだけ）。「過去の会話」と「前のチャット」は同じ一覧を使う。
 *
 * 🚨 読み終わるまで保存しない。読み終わっても、読んだ内容から変わるまでは書かない。
 *    空の一覧や読み込みに失敗した一覧で、保存済みの会話を上書き・削除しないため。
 */
export function useClassicThreads() {
  const [threads, setThreads] = useState<Thread[]>([]);
  const [hydrated, setHydrated] = useState(false);
  /** 読み込んだ時点の一覧。これと同じ物なら、まだ何も変わっていない */
  const loaded = useRef<Thread[] | null>(null);

  useEffect(() => {
    let alive = true;
    void (async () => {
      let found: Thread[];
      try {
        const result = await loadThreadsAsync(isTauri());
        if (!alive) return;
        found = result.threads;
        if (result.migrated > 0) showToast(t("storage.migrated", { count: result.migrated }));
        if (result.broken.length) showToast(t("storage.broken", { count: result.broken.length, names: result.broken.join(", ") }), "error");
        if (result.exitErrors.length) showToast(t("storage.exitErrors", {
          count: result.exitErrors.length,
          names: result.exitErrors.map((item) => found.find((thread) => thread.id === item.id)?.title ?? item.id).join("、"),
        }), "error");
      } catch (error) {
        if (!alive) return;
        console.warn("会話の読み込みに失敗しました", error);
        // ファイルから読めないときは、以前の保存場所の会話を出す
        found = loadThreads();
        showToast(t("past.loadError"), "error");
      }
      loaded.current = found;
      // 読み込み中に作った会話は消さずに足す
      setThreads((current) => mergeLoadedThreads(found, current));
      setHydrated(true);
    })();
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    setThreadsSaveErrorHandler((message, title) => showToast(
      title !== undefined ? t("storage.saveFailedThread", { title, message }) : t("storage.saveFailed", { message }),
      "error",
    ));
    return () => setThreadsSaveErrorHandler(null);
  }, []);

  useEffect(() => {
    if (!hydrated || threads === loaded.current) return;
    loaded.current = null;
    saveThreads(threads);
  }, [threads, hydrated]);

  /** 確認済みの1件を消す。保存先から消えたのを確かめてから一覧から外す。 */
  const remove = useCallback(async (id: string) => {
    try {
      await deletePastThread(id);
    } catch (error) {
      console.warn("会話を削除できませんでした", reason(error));
      throw error;
    }
    setThreads((current) => current.filter((thread) => thread.id !== id));
  }, []);

  return { threads, setThreads, hydrated, remove };
}
