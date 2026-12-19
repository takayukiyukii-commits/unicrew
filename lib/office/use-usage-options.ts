"use client";
import {useMemo,useSyncExternalStore} from "react";
import {OPTIONS_CHANGE,OPTIONS_KEY,parseOptions,readOptions,standard} from "./usage-options";

function subscribe(notify:()=>void) {
  const receive=(e:StorageEvent)=>{if(e.key===OPTIONS_KEY||e.key===null)notify()};
  window.addEventListener("storage",receive);
  window.addEventListener(OPTIONS_CHANGE,notify);
  return ()=>{
    window.removeEventListener("storage",receive);
    window.removeEventListener(OPTIONS_CHANGE,notify);
  };
}

export function useUsageOptions(){
  const raw=useSyncExternalStore(subscribe,readOptions,()=>null);
  const saved=useMemo(()=>parseOptions(raw),[raw]);
  return {raw,options:saved??standard,invalid:saved===null};
}
