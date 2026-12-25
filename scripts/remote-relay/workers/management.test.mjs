// 合成の鍵と手元の Workers だけで、開発用の操作の口を閉じたまま試す。
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, createHash } from "node:crypto";
import { makeKit } from "../testkit.mjs";
import { launchDev } from "./driver.mjs";
import { trustFrom, verifyTicket } from "../ticket.mjs";

const fresh = () => randomBytes(32).toString("base64url");
const pcOf = (key) => createHash("sha256").update(Buffer.from(key, "base64url")).digest("base64url");

test("管理の本人ごとの登録・区分・選択・端末の許可・解除と再確認", {skip: !process.env.UC_WRANGLER}, async () => {
  const secret = fresh();
  const dev = await launchDev({ vars: { RELAY_MANAGEMENT:"1", RELAY_MANAGEMENT_TOKEN:secret, DEV_KEYS:"1" } });
  const base = "http://127.0.0.1:" + dev.port;
  const { open } = makeKit({slow:5});
  let p;
  try {
    await dev.waitUp(async () => (await fetch(base)).status === 404);
    const owner = fresh();
    const post = (action,more={},token=secret) => fetch(base+"/manage",{
      method:"POST", headers:{authorization:"Bearer "+token,"content-type":"application/json"},
      body: JSON.stringify({owner,runner:false,remote:"control",action,...more}),
    });
    const call = async (action,more) => (await post(action,more)).json();
    assert.equal((await post("relayList",{},fresh())).status,401);
    assert.equal((await fetch(base+"/dev/op")).status,404);
    const entries=Array.from({length:4},()=>{
      const publicKey=fresh();
      return {publicKey,pc:pcOf(publicKey),binding:fresh()};
    });
    const {pc}=entries[0];
    const before=Date.now();
    const first=await call("relayPc",entries[0]);
    assert.equal(first.ok,true);
    const checked=verifyTicket(trustFrom(first.jwks),first.ticket,{now:Date.now(),relay:first.relayId,gen:0});
    assert.equal(checked.ok,true);
    assert.ok(checked.claims.exp >= before + 300_000 - 250 && checked.claims.exp <= Date.now() + 300_000 + 250);
    assert.equal((await call("relayPc",{...entries[0],owner:fresh()})).ok,false);
    assert.equal((await call("relayRemove",{pc,owner:fresh()})).ok,false);
    for(const entry of entries.slice(1,3))assert.equal((await call("relayPc",entry)).ok,true);
    assert.equal((await call("relayPc",entries[3])).reason,"capacity");
    assert.equal((await call("relayPc",{...entries[3],runner:true})).plan.limit,null);
    assert.equal((await call("relayList")).plan.choose,true);
    const pcs=entries.slice(0,3).map((v)=>v.pc);
    assert.equal((await call("relayChoose",{pcs:[pc,pc,pc]})).ok,false);
    assert.equal((await call("relayChoose",{pcs:[pc,fresh(),pcs[2]]})).ok,false);
    assert.equal((await call("relayChoose",{pcs})).list.filter((v)=>v.usable).length,3);
    const publicKey=fresh();
    const input={pc,publicKey,access:"control"};
    assert.equal((await call("relayEnroll",{...input,remote:"view"})).ok,false);
    assert.equal((await call("relayEnroll",{...input,pc:entries[3].pc})).ok,false);
    const registered=await call("relayEnroll",input);
    assert.equal(registered.device,pcOf(publicKey));
    assert.equal((await call("relayDevice",input)).reason,"offline");
    p=await open(dev.port,"/pc/"+pc);
    p.send({t:"register",ticket:first.ticket,gen:4,owner_seq:2,devices:[registered.device]});
    await p.next((m)=>m.t==="registered");
    const issued=await call("relayDevice",input);
    assert.equal(issued.ok,true);
    assert.equal(verifyTicket(trustFrom(first.jwks),issued.ticket,{now:Date.now(),relay:first.relayId,gen:4}).ok,true);
    // 3 台を選び直したとき、新しい接続だけを止め、接続中の端末の札は更新する。
    const live=await open(dev.port,"/ws/"+pc);
    live.send({t:"hello",connId:"c-live",ticket:issued.ticket});
    assert.equal((await live.next(m=>m.t==="hello")).ok,true);
    const other=entries.slice(1).map(e=>e.pc);
    assert.equal((await call("relayChoose",{pcs:other})).ok,true);
    const renewal=await call("relayDevice",input);
    assert.equal(renewal.ok,true,"選び直し後も接続中の札を発行する");
    live.send({t:"ticket",ticket:renewal.ticket});
    assert.equal((await live.next(m=>m.t==="ticket")).ok,true);
    const extra=await open(dev.port,"/ws/"+pc);
    extra.send({t:"hello",connId:"c-extra",ticket:renewal.ticket});
    assert.equal((await extra.next(m=>m.t==="hello")).why,"choose_pcs");
    extra.ws.close();
    live.ws.close();
    await live.whenClosed();
    assert.equal((await call("relayDevice",input)).reason,"choose_pcs","閉じた線は更新しない");
    assert.equal((await call("relayRevoke",{pc,device:registered.device})).ok,true);
    assert.equal((await call("relayDevice",input)).reason,"revoked");
    assert.equal((await call("relayRemove",{pc})).ok,true);
    assert.equal((await call("relayPc",entries[0])).ok,false);
    assert.equal((await call("relayRemove",{pc:pcs[2]})).ok,true);
    assert.equal((await call("relayPc",{...entries[0],binding:fresh()})).ok,true);
  } finally {
    p?.ws.close();
    await dev.stop();
  }
});
