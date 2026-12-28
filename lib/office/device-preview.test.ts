import {afterEach,beforeEach,expect,it,vi} from "vitest";
import {askUser} from "../ask-user";
import {buildOffice,OFFICE_TEMPLATES} from "./templates";
import {emptyRun} from "./engine";
import {ownerTarget} from "./owner-view";
import { bindPage,checkPage,collectPage,listPeers,ownerContext,ownerStatus,readPageHere,type Grant,type LinkedPC } from "./owner-link";
import { clearPlaces,serviceLine } from "../preview-places";
import { localPages,maintainPages,pageState,preparePage,printablePage,publishPage,requestPage } from "./device-preview";
import { measureHtml } from "./html-preview";

vi.mock("../ask-user",()=>({askUser:vi.fn()}));
vi.mock("./owner-link",()=>({
  bindPage:vi.fn(()=>()=>{}),onOwnerChange:vi.fn(()=>()=>{}),checkPage:vi.fn(),pairedHere:()=>true,
  listPeers:vi.fn(),ownerContext:vi.fn(),ownerStatus:vi.fn(),readPageHere:vi.fn(),collectPage:vi.fn(),
}));
vi.mock("./html-preview",()=>({measureHtml:vi.fn(async()=>({shot:{data:"/9j/AAA="}}))}));
vi.mock("./owner-view",async load=>({...await load<typeof import("./owner-view")>(),ownerAccess:()=>"policy"}));
const origin="http://127.0.0.1:5792";
const picture={status:"ready" as const,port:5792,image:"/9j/AAA="};
let off:()=>void;
beforeEach(()=>{
  vi.clearAllMocks();
  vi.useFakeTimers();
  localStorage.clear();
  vi.mocked(askUser).mockResolvedValue(true);
  vi.mocked(readPageHere).mockResolvedValue("<p>Development</p>");
  vi.mocked(checkPage).mockResolvedValue(true);
  vi.mocked(collectPage).mockResolvedValue(picture);
  off=maintainPages();
});
afterEach(()=>{
  clearPlaces("D:/private","default");
  off();
  vi.useRealTimers();
});
function setup(){
  const office=buildOffice({name:"ここでだけ見る会話",template:OFFICE_TEMPLATES[0],workspace:"D:/private"});
  office.staff[0].manual="長くても公開しないために個別指示を作成";
  const ctx={office,run:emptyRun(office),available:true,dispatch:vi.fn()};
  const expires=new Date(Date.now()+600000).toISOString();
  const peer:LinkedPC={label:"右のPC",id:crypto.randomUUID(),link:crypto.randomUUID(),expires,state:"active",available:true};
  const grant:Grant={id:peer.link!,name:peer.label,state:"active",access:"transfer",code:"946218",key:"test",expires};
  const profile={host:crypto.randomUUID(),phase:"live" as const,grants:[grant],limits:{remote:"control" as const,askOnly:false,outside:true}};
  const target=ownerTarget(office),share={id:crypto.randomUUID(),access:"policy",target,terminal:false};
  vi.mocked(ownerStatus).mockReturnValue({open:true,profile,share,peers:[peer],source:{title:office.name,label:office.name,target,ready:true}});
  vi.mocked(ownerContext).mockReturnValue(ctx);
  vi.mocked(listPeers).mockResolvedValue([peer]);
  serviceLine("D:/private","ready at "+origin+"/");
  const receive=vi.mocked(bindPage).mock.calls[0][0];
  return {ctx,office,peer,profile,share,grant,receive};
}
it("入力欄・非表示・外部参照を除き、文字参照や分割した手順と鍵を画像にしない",()=>{
  const {office}=setup();
  const page=printablePage(office,'<h1>見出し</h1><a href="https://example.org/">開く</a><form>NO_SHOW</form><input value="NO_SHOW"/><script>NO_SHOW</script><p hidden>NO_SHOW</p>');
  expect(page).toContain("見出し");
  expect(page).not.toMatch(/NO_SHOW|example\.org/);
  for(const doc of ["<p>長くても公開しないた<b>めに個別</b>指示を作成</p>","<p>pass&#119;ord: abc</p>","<script>empty</script>","<p>token: key</p>"])
    expect(printablePage(office,doc)).toBeUndefined();
});
it("この場で選び直した開発ページ以外を読み出さず、承認を変えても自動送信しない",async()=>{
  const {grant,share,receive}=setup();
  expect(localPages()).toEqual([origin]);
  for(const site of [origin+"/",origin+"?query","http://localhost:8080"])await preparePage(grant,site,false);
  vi.mocked(askUser).mockResolvedValueOnce(false);
  await preparePage(grant,origin,false);
  expect(readPageHere).not.toHaveBeenCalled();
  await preparePage(grant,origin,true);
  expect(readPageHere).toHaveBeenCalledWith(grant.id,share.id,origin);
  expect(measureHtml).toHaveBeenCalledWith(expect.stringContaining("Development"),390,844);
  const sample=pageState().sample!;
  vi.mocked(askUser).mockResolvedValueOnce(false);
  await publishPage(sample);
  expect(receive(grant,share.id)).toEqual({status:"missing"});
  await publishPage(sample);
  expect(checkPage).toHaveBeenCalledOnce();
  expect(receive({...grant,id:crypto.randomUUID()},share.id)).toEqual({status:"missing"});
  expect(receive({...grant,access:"control"},share.id)).toEqual({status:"missing"});
  expect(receive(grant,crypto.randomUUID())).toEqual({status:"missing"});
  expect(receive(grant,share.id)).toEqual(picture);
  expect(receive(grant,share.id)).toEqual({status:"missing"});
  expect(pageState().published).toBeUndefined();
  expect(JSON.stringify(localStorage)).not.toContain(picture.image);
});
it.each(["outside","lost","permissions","time","close","clear"])("許可が失われたら相手に何も返さない %s",async why=>{
  const {grant,share,receive,profile,office}=setup();
  await preparePage(grant,origin,false);
  await publishPage(pageState().sample!);
  expect(pageState().published).toBeDefined();
  if(why==="outside")profile.limits.outside=false;
  if(why==="lost")profile.grants=[];
  if(why==="permissions")office.staff[0].manual+="Changed";
  if(why==="time")vi.advanceTimersByTime(90000);
  if(why==="close")ownerStatus().open=false;
  if(why==="clear")clearPlaces("D:/private","default");
  expect(receive(grant,share.id)).toEqual({status:"missing"});
  vi.advanceTimersByTime(1000);
  expect(pageState().published).toBeUndefined();
});
it("受け取り直前に相手を照合し、本人の確認後の一枚だけを3分で消す",async()=>{
  const {peer,ctx}=setup();
  vi.mocked(listPeers).mockResolvedValueOnce([{...peer,link:crypto.randomUUID()}]);
  await requestPage(peer);
  expect(collectPage).not.toHaveBeenCalled();
  await requestPage(peer);
  expect(collectPage).toHaveBeenCalledWith(peer.link);
  expect(pageState().received?.picture).toEqual(picture);
  expect(ctx.dispatch).not.toHaveBeenCalled();
  vi.advanceTimersByTime(180000);
  expect(pageState().received).toBeUndefined();
});
it("読み込み中に共有を切ったら画像化しない",async()=>{
  const {profile,grant}=setup();
  vi.mocked(readPageHere).mockImplementationOnce(async()=>{profile.grants=[];return "<p>hello</p>"});
  await preparePage(grant,origin,true);
  expect(measureHtml).not.toHaveBeenCalled();
});
