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
    const live=await open(dev.port,"/ws/"+pc);
    live.send({t:"hello",connId:"c-live",ticket:issued.ticket});
    assert.equal((await live.next(m=>m.t==="hello")).ok,true);
    // PC の前で断った端末は、待ち続けずに取り消しと分かる。つないでいる端末は切れず、許可も残る。
    const guest={pc,publicKey:fresh(),access:"control"};
    const second=await call("relayEnroll",guest);
    await p.next((m)=>m.t==="enroll");
    assert.equal((await call("relayDevice",guest)).reason,"pending");
    p.send({t:"devices",gen:4,owner_seq:3,devices:[registered.device],drop:registered.device});
    p.send({t:"devices",gen:4,owner_seq:3,devices:[registered.device],drop:second.device});
    let told;
    for(let i=0;i<40&&told!=="revoked";i++){await new Promise(r=>setTimeout(r,50));told=(await call("relayDevice",guest)).reason}
    assert.equal(told,"revoked");
    assert.deepEqual((await call("relayList")).list.find((row)=>row.pc===pc).devices.map((d)=>d.id),[registered.device]);
    assert.equal(live.ws.readyState,1);
    assert.equal((await call("relayDevice",input)).ok,true);
    // 3 台を選び直したとき、新しい接続だけを止め、接続中の端末の札は更新する。
    const other=entries.slice(1).map(e=>e.pc);
    const chosen = await call("relayChoose",{pcs:other});
    assert.equal(chosen.ok,true);
    assert.equal(chosen.list.find((row) => row.pc === pc).online, true);
    assert.ok(chosen.list.filter((row) => row.pc !== pc).every((row) => row.online === false));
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

test("PC を外すと無料の枠が空き、4台目が入る。外す知らせが届かなかった PC の分も、枠が足りないときに空く", {skip: !process.env.UC_WRANGLER}, async () => {
  const secret = fresh();
  // 登録の直後を待たずに確かめる（直後の守りは workers.test.mjs で時計を進めて見る）
  const dev = await launchDev({ vars: { RELAY_MANAGEMENT:"1", RELAY_MANAGEMENT_TOKEN:secret, DEV_KEYS:"1", SETTLE_MS:"-1" } });
  const base = "http://127.0.0.1:" + dev.port;
  const { open } = makeKit({slow:5});
  const lines = [];
  try {
    await dev.waitUp(async () => (await fetch(base)).status === 404);
    const owner = fresh();
    const call = async (action,more={}) => (await fetch(base+"/manage",{
      method:"POST", headers:{authorization:"Bearer "+secret,"content-type":"application/json"},
      body: JSON.stringify({owner,runner:false,remote:"control",action,...more}),
    })).json();
    // 外す依頼は、契約や組織の状態を付けずに届く
    const clear = async (more) => (await fetch(base+"/manage",{
      method:"POST", headers:{authorization:"Bearer "+secret,"content-type":"application/json"},
      body: JSON.stringify({action:"relayClear",owner,...more}),
    })).json();
    const make = () => { const publicKey=fresh(); return {publicKey,pc:pcOf(publicKey),binding:fresh()}; };
    const [a,b,c,d,e,f] = Array.from({length:6},make);
    const ids = (...rows) => rows.map((row)=>row.pc);
    const pcs = async () => (await call("relayList")).list.map((row)=>row.pc);
    const first = await call("relayPc",a);
    for (const row of [b,c]) assert.equal((await call("relayPc",row)).ok,true);
    const publicKey = fresh();
    const {device} = await call("relayEnroll",{pc:a.pc,publicKey,access:"control"});
    const line = await open(dev.port,"/pc/"+a.pc);
    lines.push(line);
    line.send({t:"register",ticket:first.ticket,gen:1,owner_seq:2,devices:[device]});
    await line.next((m)=>m.t==="registered");
    const phone = await open(dev.port,"/ws/"+a.pc);
    lines.push(phone);
    phone.send({t:"hello",connId:"c-1",ticket:(await call("relayDevice",{pc:a.pc,publicKey})).ticket});
    assert.equal((await phone.next((m)=>m.t==="hello")).ok,true);
    // 全端末の取り消しだけでは、PC の登録は残る
    assert.deepEqual(await clear({pc:b.pc}),{ok:true});
    assert.equal((await call("relayPc",d)).reason,"capacity");
    // 外す：スマホには取り消しと伝わり、PC の線も閉じ、枠が空く。続けて頼んでも同じ
    assert.deepEqual(await clear({pc:a.pc,remove:true}),{ok:true});
    assert.equal((await phone.whenClosed()).why,"revoked");
    await line.whenClosed();
    assert.deepEqual(await clear({pc:a.pc,remove:true}),{ok:true});
    assert.equal((await call("relayPc",d)).plan.pcs,3);
    assert.deepEqual(await pcs(),ids(b,c,d));
    // 外した登録のままでは戻れない。サインインし直せば、枠があるときに戻れる
    assert.equal((await call("relayPc",a)).reason,"refused");
    assert.equal((await call("relayPc",{...a,binding:fresh()})).reason,"capacity");
    // 届かなかった分：UNIHUB に残っている PC の一覧から、終わった PC が分かる
    assert.equal((await call("relayPc",{...e,live:ids(b,d,e)})).plan.pcs,3);
    assert.deepEqual(await pcs(),ids(b,d,e));
    // RUNner 利用中に増やしてから無料に戻ったとき：残っている PC が3台までなら、選び直しは要らない
    assert.equal((await call("relayPc",{...f,runner:true,live:ids(f)})).plan.pcs,4);
    assert.equal((await call("relayList")).plan.choose,true);
    const back = await call("relayList",{live:ids(d,f)});
    assert.deepEqual([back.plan.choose,back.plan.pcs,back.list.map((row)=>row.pc)],[false,2,ids(d,f)]);
    // 形の違う一覧では、何も外さない
    for (const row of [a,b]) await call("relayPc",{...row,binding:fresh(),runner:true});
    assert.equal((await call("relayList",{live:"none"})).plan.pcs,4);
    assert.equal((await call("relayList",{live:[d.pc,1]})).plan.pcs,4);
  } finally {
    for (const l of lines) l.ws.close();
    await dev.stop();
  }
});
