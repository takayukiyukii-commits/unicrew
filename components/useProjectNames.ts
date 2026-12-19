"use client";

import { useEffect, useState } from "react";
import { cancelProjectSearch, projectFileNames } from "@/lib/tauri";
import { validProjectFile, type NameChannel, type NameResult } from "@/lib/project-names";

export function useProjectNames(channel: NameChannel, folder: string | null | undefined,
  query: string | undefined, visit: string | number = "") {
  const key = folder && query !== undefined ? JSON.stringify([channel,folder,query,visit]) : null;
  const [response, setResponse] = useState<{key:string; data?:NameResult}>();
  useEffect(() => {
    setResponse(undefined);
    if (!key || !folder || query === undefined) return;
    const requestId = crypto.randomUUID();
    let active = true, started = false;
    const timer = setTimeout(() => {
      started = true;
      void projectFileNames(folder, query, channel, requestId).then(result => {
        if (!active) return;
        if (!Array.isArray(result?.paths)) throw new Error("SEARCH_RESULT");
        const paths = result.paths.filter(validProjectFile).slice(0,100);
        setResponse({key, data:{...result, paths}});
      }).catch(error => {
        if (!active) return;
        console.warn("ファイル名を検索できませんでした", error instanceof Error ? error.name : "search");
        setResponse({key});
      });
    }, 170);
    return () => {
      active = false;
      clearTimeout(timer);
      if (started) void cancelProjectSearch(requestId).catch(error => {
        console.warn("ファイル名検索の停止を確認できませんでした", error instanceof Error ? error.name : "search");
      });
    };
  }, [channel, folder, query, key]);
  const current = key && response?.key === key ? response : undefined;
  return { data: current?.data, pending: !!key && !current, failed: !!current && !current.data };
}
