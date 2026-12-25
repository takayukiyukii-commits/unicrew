import { expect,it,vi } from "vitest";
import { ownerStatus,syncRelayStatus } from "./owner-link";

const f=vi.hoisted(()=>({revision:1,tick:vi.fn(),stop:vi.fn(),unlisten:vi.fn()}));
vi.mock("../tauri",()=>({isTauri:()=>true}));
vi.mock("@tauri-apps/api/core",()=>({invoke:async()=>({active:true,revision:f.revision})}));
vi.mock("@tauri-apps/api/event",()=>({listen:async()=>f.unlisten}));
vi.mock("../remote/relay-link",()=>({
  RELAY_EVENT:"test",RELAY_TICK_MS:5000,
  RelayShare:class {tick=f.tick;stop=f.stop},
}));

it("共有後に線が開いたら結び、同じ世代では重ねず、世代交代と OFF で前の線を外す",async()=>{
  vi.stubGlobal("window",{setInterval:()=>1,clearInterval:vi.fn()});
  const owner=ownerStatus();
  owner.share={id:"one",target:"here",terminal:false};
  const active=()=>syncRelayStatus({active:true,enabled:true,revision:f.revision});
  try{
    active();
    await vi.waitFor(()=>expect(f.tick).toHaveBeenCalledTimes(1));
    active();
    expect(f.stop).not.toHaveBeenCalled();
    f.revision++;
    active();
    await vi.waitFor(()=>expect(f.tick).toHaveBeenCalledTimes(2));
    expect(f.stop).toHaveBeenCalledTimes(1);
    syncRelayStatus({active:false});
    expect(f.stop).toHaveBeenCalledTimes(2);
    expect(f.unlisten).toHaveBeenCalledTimes(2);
  }finally{
    syncRelayStatus({active:false});
    delete owner.share;
    vi.unstubAllGlobals();
  }
});
