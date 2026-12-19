import { describe, it, expect, vi, afterEach } from "vitest";
import { WorkDestinations, workNotice, openWorkNotice, registerWorkJumps } from "./work-jump";
import { dismissNotice, getNotices, runNoticeAction } from "./notices";

const dest = { kind: "chat" as const, id: "office", staffId: "writer" };

afterEach(() => { for (const n of getNotices()) dismissNotice(n.id); });

describe("完了・確認待ちの知らせの行き先", () => {
  it("保存数と期限に上限を設ける。承認や拒否では移動しない", () => {
    const links = new WorkDestinations();
    for (let i=0;i<=100;i++) links.put("n"+i, dest, 100);
    const tag = "n1";
    expect(links.find({ tag:"n0", action:"" }, 101)).toBeNull();
    for (const action of ["allow","deny","ok","open-other"]) expect(links.find({tag, action},101)).toBeNull();
    expect(links.find({tag, action:"open"},101)).toEqual(dest);
    expect(links.find({tag, action:""},102)).toEqual(dest);
    expect(links.find({tag, action:""},100 + 12*60*60*1000)).toBeNull();
  });
  it("OSの通知本文とアプリ内のボタンは同じ会話・担当へ。許可ボタンは作り替えない", () => {
    const open = vi.fn(() => true);
    const dispose = registerWorkJumps({ open, visible: () => false });
    try {
      const ask = { tag: "perm:x", actions: [{ id:"allow",label:"許可" }] };
      expect(workNotice(dest, "確認待ち", true, ask)).toBe(ask);
      openWorkNotice({ tag:ask.tag, action:"allow" });
      expect(open).not.toHaveBeenCalled();
      runNoticeAction(getNotices()[0].id, 0);
      expect(open).toHaveBeenCalledWith(dest);
      openWorkNotice({ tag:ask.tag, action:"" });
      expect(open).toHaveBeenCalledTimes(2);
      const second=workNotice({kind:"terminal",id:"pane-one"}, "停止", true);
      expect(second.tag).not.toContain("pane-one");
      openWorkNotice({ tag:second.tag, action:"open" });
      expect(open).toHaveBeenLastCalledWith({ kind:"terminal", id:"pane-one" });
    } finally { dispose(); }
  });
  it("いま見ている仕事は二重に知らせず、古い通知で別の場所を開かない", () => {
    const open = vi.fn(() => true);
    const dispose = registerWorkJumps({ open, visible: () => true });
    try {
      workNotice(dest,"この仕事",true);
      expect(getNotices()).toHaveLength(0);
      openWorkNotice({tag:"nonce-missing",action:"open"});
      expect(open).not.toHaveBeenCalled();
      expect(getNotices()[0].kind).toBe("error");
    } finally { dispose(); }
  });
});
