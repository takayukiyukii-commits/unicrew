"use client";
import { useEffect, useState } from "react";
import { isRunKey, RUN_SAVED, savedRoutineStates } from "@/lib/office/store";
import { sameTarget, type RoutineTarget } from "@/lib/routine-target";
import type { Routine } from "@/lib/routines";

type Mark = ReturnType<typeof savedRoutineStates>[number];
type Saved = { conversation: string; row?: Mark; failed?: true };

/** 同じ会話を予定の数だけ読み直さない。送り先が変わっていれば元の履歴は表示しない。 */
export function latestResults(routines: Routine[], targets: RoutineTarget[], active: string | null) {
  const snapshots = new Map<string, Map<string,Mark> | null>();
  const results = new Map<Routine,Saved>();
  for (const routine of routines) {
    const target = routine.target;
    const id = target?.id ?? active;
    const current = targets.filter(t => t.id === id);
    if (!id || current.length !== 1 || (target && !sameTarget(target,current[0]))) continue;
    if (!snapshots.has(id)) {
      try {
        const latest = new Map<string,Mark>();
        for (const row of savedRoutineStates(id)) {
          const existing = latest.get(row.id);
          if (!existing || row.startedAt > existing.startedAt) latest.set(row.id,row);
        }
        snapshots.set(id,latest);
      } catch (error) {
        console.warn("予定の前回結果を読み込めませんでした。",error);
        snapshots.set(id,null);
      }
    }
    const rows = snapshots.get(id);
    if (!rows) results.set(routine,{ conversation:id, failed:true });
    else {
      const row = rows.get(routine.id);
      if (row && row.startedAt >= routine.createdAt) results.set(routine,{ conversation:id, row });
    }
  }
  return results;
}

export function useRoutineResults(open: boolean, routines: Routine[], targets: RoutineTarget[], active: string | null) {
  const [view,setView] = useState(new Map<Routine,Saved>());
  useEffect(() => {
    if (!open) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = () => setView(latestResults(routines,targets,active));
    const schedule = () => {
      if (timer === undefined) timer = setTimeout(() => { timer=undefined; refresh(); },200);
    };
    const changed = (event:StorageEvent) => { if (isRunKey(event.key)) schedule(); };
    refresh();
    window.addEventListener("storage",changed);
    window.addEventListener(RUN_SAVED,schedule);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("storage",changed);
      window.removeEventListener(RUN_SAVED,schedule);
    };
  },[open,routines,targets,active]);
  return view;
}
