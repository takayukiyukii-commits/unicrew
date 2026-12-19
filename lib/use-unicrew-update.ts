"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "./i18n";
import { askUser } from "./ask-user";
import { reviewWork, riskLines } from "./quit-review";
import { checkUnicrewUpdate, downloadAndInstallUnicrewUpdate, type UnicrewUpdateInfo } from "./tauri";
import { showToast } from "./toast";

// 呼ぶのは app/page.tsx の1か所だけ。設定を閉じても、確認の結果・ダウンロードの状態を保つ。
export function useUnicrewUpdate() {
  const { t: tr } = useTranslation();
  const [info, setInfo] = useState<UnicrewUpdateInfo | null>(null);
  const [checking, setChecking] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [progress, setProgress] = useState("");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [checkFailed, setCheckFailed] = useState(false);
  const [manual, setManual] = useState(false);
  const checked = useRef(false);
  const busy = useRef(false);
  const requestedNow = useRef(false);
  const current = useRef<Promise<UnicrewUpdateInfo | null> | null>(null);

  const check = useCallback((requested: boolean): Promise<UnicrewUpdateInfo | null> => {
    if (current.current) {
      // 起動時の確認の途中で押されたら、二重に確認せずその結果を見せる。
      if (requested) { requestedNow.current = true; setManual(true); }
      return current.current;
    }
    if (busy.current || (!requested && checked.current)) return Promise.resolve(null);
    checked.current = busy.current = true;
    requestedNow.current = requested;
    setChecking(true);
    setManual(requested);
    setCheckFailed(false);
    setErrorMsg(null);
    setProgress("");
    setInfo(null);
    const run = async () => {
      let result: UnicrewUpdateInfo | null = null;
      try {
        result = await checkUnicrewUpdate();
        setInfo(result);
      } catch (e) {
        console.warn("アプリの更新情報を確認できませんでした", e);
      }
      setCheckFailed(!result && requestedNow.current);
      setChecking(false);
      busy.current = false;
      current.current = null;
      return result;
    };
    return (current.current = run());
  }, []);
  useEffect(() => {
    const timer = setTimeout(() => { void check(false); }, 3000);
    return () => clearTimeout(timer);
  }, [check]);

  /** 入れ替えると途切れるものがあれば、先に知らせる。false なら入れ替えない。 */
  const mayReplace = async () => {
    const stop = (key: string) => { setProgress(tr(key)); showToast(tr(key)); return false; };
    const found = await reviewWork({ editor: true });
    if (found.saving) return stop("update.saving");
    if (!found.risks.length) return true;
    if (!(await askUser(riskLines(found.risks, tr) + "\n\n" + tr("update.confirm"), { ok: tr("update.go"), cancel: tr("update.later") }))) {
      setProgress(tr("update.kept"));
      return false;
    }
    const now = await reviewWork({ editor: true });
    if (now.saving) return stop("update.saving");
    return now.risks.some((risk) => !found.risks.includes(risk)) ? stop("update.changed") : true;
  };

  const onInstall = async () => {
    if (!info?.available || busy.current) return;
    busy.current = true;
    setInstalling(true);
    setErrorMsg(null);
    setProgress(tr("settings.selfUpdate.downloadStart"));
    try {
      // DownloadEvent の型は { event: "Started"|"Progress"|"Finished", data?: any }
      const replaced = await downloadAndInstallUnicrewUpdate(info.__token, (ev) => {
        const e = ev as { event?: string; data?: { chunkLength?: number; contentLength?: number } };
        if (e?.event === "Started") {
          const size = e.data?.contentLength
            ? Math.round(e.data.contentLength / 1024 / 1024) + "MB"
            : tr("settings.selfUpdate.sizeUnknown");
          setProgress(tr("settings.selfUpdate.downloadStartedSize", { size }));
        } else if (e?.event === "Progress") {
          setProgress(tr("settings.selfUpdate.downloading"));
        } else if (e?.event === "Finished") {
          setProgress(tr("settings.selfUpdate.downloadDone"));
        }
      }, mayReplace);
      // ここまで来たら relaunch されているので普通は到達しない
      if (replaced) setProgress(tr("settings.selfUpdate.applied"));
    } catch (e) {
      setProgress("");
      setErrorMsg(e instanceof Error && e.message === "THREAD_SAVE_UNCONFIRMED"
        ? tr("update.threadSave") : e instanceof Error ? e.message : String(e));
    } finally {
      setInstalling(false);
      busy.current = false;
    }
  };

  return {
    info, checking, installing, onCheck: () => check(true), onInstall, errorMsg,
    checkFailed: checkFailed ? tr("appmenu.checkFailed") : null,
    progress: manual && info && !info.available ? tr("settings.selfUpdate.upToDate") : progress,
  };
}

export type UnicrewUpdate = ReturnType<typeof useUnicrewUpdate>;
