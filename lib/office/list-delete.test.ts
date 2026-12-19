import { afterEach, expect, it, vi } from "vitest";
import { chatPreferenceHead } from "../project-preferences";
import { officeDraftPrefix } from "../draft-storage";
import { emptyRun } from "./engine";
import { listKey } from "./conversation-list";
import { checkSelection, commitSelection, reviewSelection } from "./list-delete";
import { loadOffices, OFFICES_KEY, PROJECT_RUN, PROJECTS_KEY, RUN_PREFIX, saveOffices } from "./store";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import { stashKey } from "./stash";

afterEach(() => { vi.restoreAllMocks(); localStorage.clear(); });
const snapshot = () => Object.fromEntries(Object.keys(localStorage).sort().map(k=>[k,localStorage.getItem(k)]));
function fixture() {
  const base = buildOffice({ template: OFFICE_TEMPLATES[0], name:"同じ名前", workspace:"D:/one", now:37 });
  const all = ["n","n2","n22"].map(id=>({...base,id}));
  localStorage.setItem(OFFICES_KEY, JSON.stringify([...all,"前の版の読めない行"]));
  expect(saveOffices(all)).toBe(true);
  const list = loadOffices();
  for (const o of list) {
    localStorage.setItem(PROJECT_RUN+o.id, JSON.stringify(emptyRun(o)));
    localStorage.setItem(RUN_PREFIX+o.id, "前の記録");
    localStorage.setItem(chatPreferenceHead(o.id)+"skills", "この会話だけの設定");
    localStorage.setItem(officeDraftPrefix(o.id)+"null]", "書きかけ");
    localStorage.setItem(stashKey(o.id), "脇に置いた文");
    localStorage.setItem(listKey(o), JSON.stringify({tags:["資料"]}));
  }
  const review = reviewSelection(list.slice(0,2));
  return {list, review};
}

it("確認した会話だけをまとめて外し、似たIDの本文・設定と読めない旧版の行は残す", () => {
  const {list,review} = fixture();
  const ok = checkSelection(review, list, ["n","n22"], "n");
  expect(commitSelection(ok, list)).toEqual(list.slice(2));
  expect(loadOffices()).toEqual(list.slice(2));
  expect(JSON.parse(localStorage.getItem(OFFICES_KEY)!)).toEqual([list[2],"前の版の読めない行"]);
  for(const o of list) {
    for(const k of [PROJECT_RUN+o.id,RUN_PREFIX+o.id,chatPreferenceHead(o.id)+"skills",
      officeDraftPrefix(o.id)+"null]",stashKey(o.id),listKey(o)]) {
      expect(localStorage.getItem(k) === null).toBe(o.id !== "n22");
    }
  }
});

it("別の窓で開いている・確認できない時、下書きや本文が変わった時は進めない", () => {
  const {list,review} = fixture();
  const check = (opened?: string[]) => checkSelection(review, list, opened, "n");
  for (const ids of [undefined, [], ["n","n"], ["n","n2"]]) expect(()=>check(ids)).toThrow();
  expect(()=>reviewSelection([list[0],list[0]])).toThrow();
  for (const k of [PROJECT_RUN+"n2",officeDraftPrefix("n2")+'"someone"]',stashKey("n2"),chatPreferenceHead("n")+"mcp"]) {
    const before=localStorage.getItem(k);
    localStorage.setItem(k,"変更");
    expect(()=>check(["n"])).toThrow();
    if(before===null)localStorage.removeItem(k);
    else localStorage.setItem(k,before);
  }
  expect(loadOffices()).toEqual(list);
});

it("下書きの削除が失敗したときは、先に外した分をすべて戻す", () => {
  const {list,review} = fixture();
  const before = snapshot(), remove=Storage.prototype.removeItem;
  vi.spyOn(Storage.prototype,"removeItem").mockImplementation(function (this:Storage,k) {
    if(k===stashKey("n2"))throw Error("failed");
    return remove.call(this,k);
  });
  expect(()=>commitSelection(review,list)).toThrow();
  expect(snapshot()).toEqual(before);
});

it("最後の一覧の保存に失敗したときも、本文・設定・旧版の行に変更は残らない", () => {
  const {list,review} = fixture();
  const before = snapshot(), set=Storage.prototype.setItem;
  vi.spyOn(Storage.prototype,"setItem").mockImplementation(function (this:Storage,k,v) {
    if(k===PROJECTS_KEY)throw new DOMException("容量不足","QuotaExceededError");
    set.call(this,k,v);
  });
  expect(()=>commitSelection(review,list)).toThrow("CLEANUP_STORAGE");
  expect(snapshot()).toEqual(before);
});
