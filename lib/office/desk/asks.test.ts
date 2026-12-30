// 端末に出す問いと、端末からの返事。中身を全部見せられない問いは、PC の前で答えてもらう。
import { afterEach, expect, it } from "vitest";
import { setLocale } from "../../i18n";
import type { OfficeRun, PermissionAsk } from "../types";
import { deskAsks } from "./asks";
import { deskFixture } from "./desk.fixture";

const KEY = "sk-ant-api03-" + "x".repeat(40);
const setup = (patch: object = {}) => {
  const box = deskFixture(), { office, run, lead } = box;
  run.permissions = [{ id: "p1", staffId: lead.id, requestId: "r1", toolName: "Bash", text: "git status", complete: true, at: 7, ...patch } as PermissionAsk];
  return { ...box, item: () => deskAsks(office, run)[0] };
};
afterEach(() => { setLocale("ja"); localStorage.clear(); });

it("許可の問いは、中身を全部見せられるときだけ端末で答えられる", () => {
  const { item, lead } = setup();
  expect(item()).toMatchObject({ key: "p1", ask: { type: "permission", can: true, tool: "Bash", text: "git status", at: 7 } });
  expect(item().input({ kind: "allow" }, 9)).toEqual({ t: "permission", askId: "p1", allow: true, at: 9 });
  expect(item().input({ kind: "deny" }, 9)).toEqual({ t: "permission", askId: "p1", allow: false, at: 9 });
  expect(item().input({ kind: "pick", picks: [] }, 9)).toBeUndefined();
  for (const patch of [{ complete: false }, { complete: undefined }, { toolName: "mcp__docs__write" }, { text: "curl -H " + KEY }, { text: "x".repeat(5501) }, { staffId: "gone" }]) {
    const { ask } = setup(patch).item();
    expect(ask).toMatchObject({ can: false, text: "この内容はPCで確認してください。" });
    expect(JSON.stringify(ask)).not.toContain("sk-ant");
  }
  expect(lead.provider).toBe("claude");
});

it("断るときの指示は、AI がその場で受け取れるときだけ添えられる", () => {
  const { item, run, lead } = setup();
  expect(item().ask).toMatchObject({ note: false });
  expect(item().input({ kind: "deny", note: "別の方法で" }, 9)).toBeUndefined();
  Object.assign(run.staff[lead.id], { status: "waiting", started: true });
  expect(item().ask).toMatchObject({ note: true });
  expect(item().input({ kind: "deny", note: " 別の方法で " }, 9)).toEqual({ t: "permission", askId: "p1", allow: false, note: "別の方法で", at: 9 });
  expect(item().input({ kind: "deny", note: KEY }, 9)).toBeUndefined();
  Object.assign(run.staff[lead.id], { planning: true });
  expect(item().ask).toMatchObject({ note: false });
});

it("質問は、選択肢と自由な答えを、表示した番号のとおりに戻す", () => {
  const { item } = setup({ toolName: "AskUserQuestion", questions: [
    { header: "色", question: "どれにしますか？", multiple: false, write: true, options: [{ label: "赤" }, { label: "青", description: "空の色" }] },
    { header: "", question: "大きさは？", multiple: true, write: false, options: [{ label: "小" }, { label: "大" }] },
  ] as PermissionAsk["questions"] });
  expect(item().ask).toMatchObject({ type: "question", can: true, questions: [
    { key: "0", text: "色\nどれにしますか？", many: false, free: true, options: [{ key: "0", label: "赤" }, { key: "1", label: "青", note: "空の色" }] },
    { key: "1", text: "大きさは？", many: true, free: false },
  ] });
  expect(item().input({ kind: "pick", picks: [{ key: "1", options: ["0", "1"] }, { key: "0", options: ["1"] }] }, 9))
    .toEqual({ t: "provider_answer", askId: "p1", picks: [{ selected: [1] }, { selected: [0, 1] }], at: 9 });
  expect(item().input({ kind: "pick", picks: [{ key: "0", options: [], text: " 緑 " }, { key: "1", options: ["0"] }] }, 9))
    .toMatchObject({ picks: [{ selected: [], text: "緑" }, { selected: [0] }] });
  expect(item().input({ kind: "deny" }, 9)).toEqual({ t: "provider_answer", askId: "p1", picks: null, at: 9 });
  // 出していない番号・足りない答え・1つだけ選ぶ問いへの2つ
  for (const picks of [[{ key: "0", options: ["5"] }, { key: "1", options: ["0"] }], [{ key: "0", options: ["0"] }],
    [{ key: "0", options: ["0", "1"] }, { key: "1", options: ["0"] }], [{ key: "0", options: [] }, { key: "1", options: ["0"] }]])
    expect(item().input({ kind: "pick", picks }, 9)).toBeUndefined();
});

it("鍵に見える選択肢のある質問は、中身を端末に出さない", () => {
  const { item } = setup({ toolName: "AskUserQuestion", questions: [
    { header: "", question: "どの鍵ですか？", multiple: false, write: true, options: [{ label: KEY }, { label: "ほか" }] }] as PermissionAsk["questions"] });
  expect(item().ask).toMatchObject({ can: false, questions: [{ text: "この内容はPCで確認してください。", options: [], free: false }] });
  expect(JSON.stringify(item().ask)).not.toContain("sk-ant");
});

it("確認は、許可の問いのあとに並べる。直しを頼むときは内容が要る", () => {
  const { office, run, lead } = setup();
  run.approval = { id: "a1", staffId: lead.id, title: "この案で進めます", body: "1. 見出し", file: null, at: 8 };
  const items = deskAsks(office, run);
  expect(items.map((item) => item.key)).toEqual(["p1", "a1"]);
  expect(items[1].ask).toMatchObject({ type: "approval", can: true, title: "この案で進めます", body: "1. 見出し" });
  expect(items[1].input({ kind: "allow" }, 9)).toEqual({ t: "approve", approvalId: "a1", ok: true, comment: "", at: 9 });
  expect(items[1].input({ kind: "deny", note: "見出しを短く" }, 9)).toEqual({ t: "approve", approvalId: "a1", ok: false, comment: "見出しを短く", at: 9 });
  expect(items[1].input({ kind: "deny" }, 9)).toBeUndefined();
  // 添付のファイルを見てから決める確認は、PC で見てもらう
  run.approval = { ...run.approval, file: "D:/sample/plan.md" } as OfficeRun["approval"];
  const [, filed] = deskAsks(office, run);
  expect(filed.ask).toMatchObject({ can: false, body: "この内容はPCで確認してください。" });
  expect(filed.mark).not.toBe(items[1].mark);
});
