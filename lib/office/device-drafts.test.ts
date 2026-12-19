import {afterEach,expect,it,vi} from "vitest";
import {draftKey} from "./composer-drafts";
import {DeviceDrafts,draftOffices} from "./device-drafts";
import {clearDeviceDrafts,draftPrefix} from "../draft-storage";
import {buildOffice,OFFICE_TEMPLATES} from "./templates";
import {updateSettings} from "../settings-store";

afterEach(()=>{localStorage.clear();sessionStorage.clear();vi.restoreAllMocks()});
function setup() {
  const office=buildOffice({template:OFFICE_TEMPLATES[0],name:"資料作成",workspace:"D:/example",now:77});
  const other={...office,id:office.id+".extra"};
  const side=office.staff.find(s=>!s.lead)!;
  side.manual="移さない個別指示";
  const main=draftKey(office),direct=draftKey(office,side),second=draftKey(other);
  const texts={[main]:"  いまの案\n",[direct]:"個別に確認",[second]:"別の会話"};
  return {office,other,main,direct,second,side,texts,offices:[office,other]};
}
it("本人が選ぶ前は保存せず、許可後に本文だけを会話・相手ごとに復元する",()=>{
  const {office,other,main,texts,offices}=setup();
  const win=new DeviceDrafts();
  win.sync(false,offices,texts);
  expect(localStorage.length).toBe(0);
  win.sync(true,offices,texts);
  const back=new DeviceDrafts();
  const empty={};
  expect(back.sync(true,offices,empty).restored).toEqual(texts);
  back.sync(true,offices,empty);
  expect(localStorage.length).toBe(3);
  const saved=JSON.parse(localStorage.getItem(draftPrefix+main)!);
  expect(Object.keys(saved).sort()).toEqual(["scope","text"]);
  expect(JSON.stringify(localStorage)).not.toContain("移さない個別指示");
  expect(draftOffices(offices,texts)).toEqual(new Set([office.id,other.id]));
  expect(draftOffices(offices,{[main]:"\n"}).size).toBe(0);
});
it("別の場所・別人への再割り当ての後には復元しない",()=>{
  const {office,main,direct,side,texts}=setup();
  new DeviceDrafts().sync(true,[office],texts);
  const moved={...office,workspace:"D:/other"};
  const start=new DeviceDrafts();
  expect(start.sync(true,[moved],{}).restored).toEqual({});
  expect(start.sync(true,[moved],{[main]:"変更"}).problem).toBe("changed");
  expect(start.sync(true,[moved],{}).restored).toEqual({});
  const staff=office.staff.map(s=>s===side?{...s,provider:"claude" as const,assignment:{provider:"claude" as const,number:999}}:s);
  const reassigned=new DeviceDrafts().sync(true,[{...office,staff}],{});
  expect(reassigned.restored[direct]).toBeUndefined();
  expect(reassigned.restored[main]).toBe(texts[main]);
});
it("通常の文を秘密扱いの文に変えたり、送信・削除で空になったら保存を取り消す",()=>{
  const {offices,office,main,direct,second,texts}=setup();
  const drafts=new DeviceDrafts();
  drafts.sync(true,offices,texts);
  const clean={...texts,[main]:"",[direct]:"パスワード: テスト用"};
  expect(drafts.sync(true,offices,clean).problem).toBe("private");
  expect(new DeviceDrafts().sync(true,offices,{}).restored).toEqual({[second]:texts[second]});
  drafts.sync(true,offices,texts);
  expect(clearDeviceDrafts(office.id)).toBe(true);
  expect(new DeviceDrafts().sync(true,offices,{}).restored).toEqual({[second]:texts[second]});
  expect(updateSettings({rememberDrafts:true}).ok).toBe(true);
  expect(updateSettings({rememberDrafts:undefined}).ok).toBe(true);
  expect(localStorage.getItem(draftPrefix+second)).toBeNull();
});
it("別窓で先に書き替えた下書きを古い画面から上書きしない",()=>{
  const {main,offices,texts}=setup();
  const a=new DeviceDrafts(),b=new DeviceDrafts();
  a.sync(true,offices,texts);
  b.sync(true,offices,{});
  a.sync(true,offices,{...texts,[main]:"更新"});
  expect(b.sync(true,offices,{...texts,[main]:"競合"}).problem).toBe("changed");
  expect(new DeviceDrafts().sync(true,offices,{}).restored[main]).toBe("更新");
});
it("読めない保存を変更せず、エラー時のログに本文を記録しない",()=>{
  const {main,offices,texts}=setup();
  const log=vi.spyOn(console,"warn").mockImplementation(()=>{});
  localStorage.setItem(draftPrefix+main,"壊れた行");
  const broken=new DeviceDrafts();
  expect(broken.sync(true,offices,texts).problem).toBe("storage");
  expect(localStorage.getItem(draftPrefix+main)).toBe("壊れた行");
  const blocked={getItem:()=>null,setItem:()=>{throw new Error("保存できない本文")},removeItem:vi.fn()};
  expect(new DeviceDrafts().sync(true,offices,texts,blocked).problem).toBe("storage");
  expect(JSON.stringify(log.mock.calls)).not.toMatch(/本文|壊れた|個別/);
});
