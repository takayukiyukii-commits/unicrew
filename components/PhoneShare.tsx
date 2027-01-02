"use client";

import { useMemo, useState, useSyncExternalStore } from "react";
import { Bell, ChevronDown, CirclePause, Copy, LoaderCircle, MonitorCheck, QrCode, RefreshCw, Smartphone, Square } from "lucide-react";
import { ApprovedDevices, DeskAuto, type RelayOwnerView } from "./DeviceRelayOwner";
import QRCode from "qrcode";
import { useTranslation } from "@/lib/i18n";
import { onOwnerChange, ownerStatus, setDeskAuto, shareAwake, shareNotifications, stopSharing } from "@/lib/office/owner-link";

/** devices＝許可した端末の数。1台も無いうち（一覧を読み終わる前も）は「使えます」と言わない */
export function phoneStatusKey(state:ReturnType<typeof ownerStatus>,devices?:number){
  return state.relayClosed?"devices.phoneClosed":state.retrying?"devices.phoneRetrying":!state.relayReady?"devices.phoneStarting":
    devices?"devices.phoneSharing":"devices.phoneReady";
}

// 余白を6セル取り、テーマにかかわらず白地に黒を保つ。URL に含めるのは PC の番号だけ。
function PhoneCode({url}:{url:string}){
  const {size,path}=useMemo(()=>{
    const grid=QRCode.create(url).modules;
    let path="";
    for(let y=0;y<grid.size;y++)for(let x=0;x<grid.size;x++){
      if(grid.get(y,x))path+="M"+(x+6)+" "+(y+6)+"h1v1h-1z";
    }
    return {size:grid.size+12,path};
  },[url]);
  return <svg data-phone-qr="" aria-hidden viewBox={"0 0 "+size+" "+size} width={size*4} height={size*4}
    shapeRendering="crispEdges" className="mx-auto max-w-full rounded-lg">
    <rect width={size} height={size} fill="white"/><path d={path} fill="black"/>
  </svg>;
}

function PhoneInvite({url,folded}:{url:string;folded:boolean}){
  const {t}=useTranslation();
  const [expanded,setExpanded]=useState(false);
  const [copy,setCopy]=useState("");
  return <div className="phone-box">
    {folded&&<button type="button" data-phone-more="" className="phone-more" aria-expanded={expanded}
      onClick={()=>setExpanded(!expanded)}>
      <QrCode size={18} aria-hidden/>{t("devices.phoneMore")}<ChevronDown size={16} aria-hidden/>
    </button>}
    {(!folded||expanded)&&<div className="phone-invite">
      <PhoneCode url={url}/>
      <p>{t("devices.phoneScan")}</p>
      <div className="phone-address">
        <bdi data-phone-url="" className="select-all">{url}</bdi>
        <button type="button" data-phone-copy="" className="phone-button" onClick={async()=>{
          try{await navigator.clipboard.writeText(url);setCopy(t("devices.copied"))}
          catch{setCopy(t("devices.problem"))}
        }}><Copy size={14} aria-hidden/>{t("devices.copy")}</button>
      </div>
      <span role="status">{copy}</span>
    </div>}
  </div>;
}

export function PhoneShare({view,ready,reload}:{view?:RelayOwnerView;ready:boolean;reload:()=>Promise<void>}){
  const {t}=useTranslation();
  const state=useSyncExternalStore(onOwnerChange,ownerStatus,ownerStatus);
  const {profile,notify,awake,awakeFailed,busy,relayClosed,relayReady,retrying}=state;
  const [saving,setSaving]=useState(false);
  if(!profile)return null;
  const url="https://hub.uni-core.jp/connect/unicrew?pc="+encodeURIComponent(profile.host);
  const phase=view?.enrollments.length?"pending-"+view.enrollments.length:view?.devices?.length?"paired":"invite";
  const Icon=relayClosed?CirclePause:retrying?RefreshCw:relayReady?Smartphone:LoaderCircle;
  return <section data-phone-card="" className="phone-group">
    <div className="phone-line phone-state" data-phone-closed={relayClosed?"":undefined}>
      <span className="phone-tile" data-online={!!relayReady}><Icon size={19} aria-hidden/></span>
      <div className="phone-identity" role="status">
        <h3 data-phone-state="">{t(phoneStatusKey(state,view?.devices?.length))}</h3>
        {relayClosed&&<p>{t("devices.phoneResume")}</p>}
      </div>
      <button type="button" data-device-stop="" className="phone-button" onClick={()=>void stopSharing()}>
        <Square size={13} aria-hidden/>{t("devices.stop")}
      </button>
    </div>
    <ApprovedDevices view={view} ready={ready} reload={reload}/>
    {!relayClosed&&!state.share?.desk&&<PhoneInvite key={phase} url={url} folded={phase!=="invite"}/>}
    <div className="phone-box">
      {!state.share?.desk&&<label className="phone-option"><Bell size={17} aria-hidden/>{t("devices.phoneNotifications")}
        <input type="checkbox" role="switch" data-share-alert=""
          checked={!!notify} disabled={!!busy||saving} onChange={async e=>{
            setSaving(true);
            try{await shareNotifications(e.target.checked)}finally{setSaving(false)}
          }}/></label>}
      {/* 許可を聞いている間は、聞いている所の同じ切り替えだけにする。次の許可で使う印と、いまの設定とで、オンとオフが並んでしまう */}
      {state.share?.desk&&!!view?.devices?.length&&!state.deskAsk&&!view.enrollments.length&&
        <DeskAuto checked={!!state.deskAuto} onChange={on=>setDeskAuto(on,view.gen)}/>}
      <label className="phone-option"><MonitorCheck size={17} aria-hidden/>{t("devices.phoneAwake")}
        <input data-share-awake="" type="checkbox" role="switch" checked={!!awake} onChange={e=>shareAwake(e.target.checked)}/></label>
      {awake&&awakeFailed&&<p role="alert">{t("devices.phoneAwakeFailed")}</p>}
    </div>
  </section>;
}
