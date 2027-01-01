import { vi, expect, it } from "vitest";
import { emptyRun } from "../office/engine";
import { buildOffice, OFFICE_TEMPLATES } from "../office/templates";
import { ownerTarget, type OwnerContext } from "../office/owner-view";
import type { OfficeInput } from "../office/types";
import { fitView, QUESTION_KEEP, relayAccess, relayCommand, relayContextFor, relayJobs, RelayFeed, RelayShare, VIEW_BUDGET, type RelayHost } from "./relay-link";
import { t } from "../i18n";

const bytes = (v: unknown) => new TextEncoder().encode(JSON.stringify(v)).length;
const STAMP = "3f2b8a52-2a0e-4c55-9d5c-6c0f2b7c1a10";

function setup(remote: "off" | "view" | "control" = "control") {
  const office = buildOffice({ template: OFFICE_TEMPLATES[0], name: "PC", workspace: "D:/sample", now: 20 });
  const run = emptyRun(office), sent: OfficeInput[] = [];
  const context: OwnerContext = { office, run, available: true, dispatch: input => { sent.push(input); return true } };
  const share = { id: "share-1", target: ownerTarget(office), terminal: false, access: "x" };
  const calls: { cmd: string; args?: Record<string, unknown> }[] = [];
  const state = {
    context: context as OwnerContext | undefined, limits: { remote } as { remote: "off" | "view" | "control" } | undefined,
    /** Rust の確かめ（remote_relay_check）の答え。onCheck は確かめのあいだに起きること（端末が切れる等）を入れる */
    live: true, onCheck: undefined as (() => void) | undefined, emitFails: false,
  };
  const host: RelayHost = {
    invoke: async <T,>(cmd: string, args?: Record<string, unknown>) => {
      calls.push({ cmd, args });
      if (cmd === "remote_relay_check") { state.onCheck?.(); return state.live as T }
      if (cmd === "remote_relay_emit" && state.emitFails) throw new Error("CONNECTION_REFUSED");
      return undefined as T;
    },
    context: () => state.context,
    limits: () => state.limits,
  };
  const relay = new RelayShare(share, host);
  const last = (cmd: string) => calls.filter(c => c.cmd === cmd).at(-1)?.args;
  return { office, run, context, sent, share, calls, state, relay, last };
}

it("組織の制限は既存と同じに分ける（off は流さない・view は見るだけ・control は操作も）", () => {
  expect(relayAccess(undefined)).toEqual({ share: false, control: false });
  expect(relayAccess({ remote: "off" })).toEqual({ share: false, control: false });
  expect(relayAccess({ remote: "view" })).toEqual({ share: true, control: false });
  expect(relayAccess({ remote: "control" })).toEqual({ share: true, control: true });
});

it("1つの会話だけの共有に RUNner の画面がつながったら、黙らずに「PC で選び直す」と伝える", async () => {
  const { relay, calls } = setup(), line = { scope: "share-1", conn: "c", opened: 7, device: "d" };
  await relay.receive({ ...line, msg: { t: "watch" } });
  expect(calls).toEqual([{ cmd: "remote_relay_desk_send", args: { ...line, msg: { t: "access", state: "single" } } }]);
  // ほかの共有あて・読み足し・共有が終わったあとには、何も返さない
  await relay.receive({ ...line, scope: "other", msg: { t: "watch" } });
  await relay.receive({ ...line, msg: { t: "read" } });
  await relay.stop();
  await relay.receive({ ...line, msg: { t: "watch" } });
  expect(calls.filter(({ cmd }) => cmd === "remote_relay_desk_send")).toHaveLength(1);
});

it("Rust が渡す命令は、既存の DirectCommand の形だけを読む", () => {
  expect(relayCommand({ action: "send", text: "続き", stamp: STAMP })).toEqual({ action: "send", text: "続き", stamp: STAMP });
  expect(relayCommand({ action: "stop", stamp: STAMP })).toEqual({ action: "stop", stamp: STAMP });
  expect(relayCommand({ action: "answer", prompt: STAMP, allow: false })).toEqual({ action: "answer", prompt: STAMP, allow: false });
  for (const bad of [null, "stop", { action: "view" }, { action: "stop" }, { action: "stop", stamp: 1 },
    { action: "stop", stamp: STAMP, extra: 1 }, { action: "answer", prompt: STAMP, allow: "yes" }, { action: "terminal", stamp: STAMP }])
    expect(relayCommand(bad)).toBeUndefined();
});

it("表示は1枠に収め、印・確認・送れるかは落とさない（文はサロゲートの途中で切らない）", () => {
  const long = "あ😀".repeat(3000);
  const view = { ok: true as const, stamp: STAMP, title: "t", canSend: true, running: false, lines: Array.from({ length: 40 }, (_, i) => ({ name: "you", text: `${i}:${long}` })),
    question: { id: "q-1", text: long, canAnswer: true }, terminal: long, diff: long, tools: ["a"] };
  const fitted = fitView(view);
  expect(bytes(fitted)).toBeLessThanOrEqual(VIEW_BUDGET);
  expect(fitted.stamp).toBe(STAMP);
  expect(fitted.question?.id).toBe("q-1");
  // 許可の文を切った：端末からは答えられない・切ったことを書く
  expect(fitted.question?.canAnswer).toBe(false);
  expect(fitted.question?.text.endsWith(t("devices.onPc"))).toBe(true);
  expect((fitted as unknown as { canSend: boolean }).canSend).toBe(true);
  // 文字の途中（サロゲートの片方）で切れていない
  expect(JSON.stringify(fitted)).not.toMatch(/\\ud83d(?!\\ude00)/i);
  const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
  for (const l of fitted.lines) expect(lone.test(l.text)).toBe(false);
  expect(lone.test(fitted.question!.text)).toBe(false);
  // 新しい行が残る
  if (fitted.lines.length) expect(fitted.lines.at(-1)!.text.startsWith("39:")).toBe(true);
  // 小さい表示はそのまま
  const small = { ok: true as const, stamp: STAMP, lines: [{ name: "a", text: "b" }] };
  expect(fitView(small)).toEqual(small);
  expect(relayJobs(fitted)).toEqual([STAMP]);
  expect(relayJobs({ ...fitted, question: { id: "q-1", text: "", canAnswer: true } })).toEqual([STAMP, "q-1"]);
});

it("長い許可の文（実測 3,887 字）を切ったら答えさせない。収まる文はそのまま答えられる", () => {
  const permission = "Bash · npm\n" + "rm -rf ./build && ".repeat(215) + "echo 最後の操作";
  expect(Array.from(permission).length).toBeGreaterThan(3800);
  const lines = Array.from({ length: 30 }, (_, i) => ({ name: "ai", text: `${i}:` + "説明".repeat(400) }));
  const view = { ok: true as const, stamp: STAMP, canSend: false, running: false, lines, question: { id: "q-1", text: permission, canAnswer: true } };
  const fitted = fitView(view, 4 * 1024);
  expect(bytes(fitted)).toBeLessThanOrEqual(4 * 1024);
  expect(fitted.question?.canAnswer).toBe(false);
  expect(fitted.question?.text.startsWith(Array.from(permission).slice(0, QUESTION_KEEP).join(""))).toBe(true);
  expect(fitted.question?.text).toContain(t("devices.onPc"));
  expect(fitted.question?.text).not.toContain("最後の操作");
  expect(relayJobs(fitted)).toEqual([STAMP]);
  // 文を切らずに収まる（行を落とすだけで足りる）ときは、答えられるまま
  const short = fitView({ ...view, question: { id: "q-1", text: "Bash · ls", canAnswer: true } }, 4 * 1024);
  expect(short.question).toEqual({ id: "q-1", text: "Bash · ls", canAnswer: true });
  expect(relayJobs(short)).toEqual([STAMP, "q-1"]);
});

it("出来事は前の表示からの差分、まとめは表示全体。変わらなければ流さない", () => {
  const feed = new RelayFeed();
  const a = { ok: true as const, stamp: STAMP, lines: [{ name: "you", text: "1" }] };
  const first = feed.next(a)!;
  expect(first.data).toEqual(first.full);
  expect(feed.next(a)).toBeUndefined();
  const b = { ...a, lines: [...a.lines, { name: "ai", text: "2" }] };
  const second = feed.next(b)!;
  expect(second.data).toMatchObject({ since: (first.full as { mark: string }).mark, lines: [{ name: "ai", text: "2" }] });
  expect(second.full).toMatchObject({ lines: b.lines });
});

it("共有中の会話だけを紐付け、表示が変わると出来事を流す。共有が違えば紐付けを外す", async () => {
  const { relay, calls, last, state, run } = setup();
  await relay.tick();
  const shared = last("remote_relay_share")!.shared as { conv: string; jobs: string[]; control: boolean }[];
  expect(shared).toHaveLength(1);
  expect(shared[0].conv).toBe("share-1");
  expect(shared[0].control).toBe(true);
  expect(shared[0].jobs).toHaveLength(1);
  expect(last("remote_relay_emit")!.conv).toBe("share-1");
  const emits = () => calls.filter(c => c.cmd === "remote_relay_emit").length;
  await relay.tick();
  expect(emits()).toBe(1);
  run.log.push({ kind: "boss", staffId: null, id: "1", at: 30, text: "資料の確認" });
  await relay.tick();
  expect(emits()).toBe(2);
  expect(JSON.stringify(last("remote_relay_emit"))).toContain("資料の確認");
  // 共有が違う（owner-link.ts の確かめを通らない）・組織の制限が off：この共有の紐付けだけを外し、出来事を流さない
  const unshares = () => calls.filter(c => c.cmd === "remote_relay_unshare").length;
  state.context = undefined;
  await relay.tick();
  expect(last("remote_relay_unshare")).toEqual({ conv: "share-1" });
  expect(unshares()).toBe(1);
  expect(emits()).toBe(2);
  state.context = setup().context;
  state.limits = { remote: "off" };
  await relay.tick();
  // 外したままなら、同じ外し方を何度も送らない
  expect(unshares()).toBe(1);
  // 外すときに、ほかの共有の紐付けまで消す呼び方（空の一覧）はしない
  expect(calls.some(c => c.cmd === "remote_relay_share" && (c.args!.shared as unknown[]).length === 0)).toBe(false);
  // 見るだけ：紐付けは操作なし
  state.limits = { remote: "view" };
  state.context = undefined;
  const again = setup("view");
  await again.relay.tick();
  expect((again.last("remote_relay_share")!.shared as { control: boolean }[])[0].control).toBe(false);
});

it("端末の命令は既存の RemoteView.act の決まりで入れ、入れたかどうかだけを返す", async () => {
  const { relay, calls, last, sent, run, state } = setup();
  run.busy = false;
  await relay.tick();
  const stamp = (last("remote_relay_share")!.shared as { jobs: string[] }[])[0].jobs[0];
  const reply = () => (last("remote_relay_reply") as { reply: { ok: boolean } }).reply.ok;
  // 古い印・別の共有・形の違う命令は入れない
  await relay.receive({ ticket: "t1", scope: "share-1", request: { action: "send", text: "続き", stamp: STAMP } });
  expect(reply()).toBe(false);
  await relay.receive({ ticket: "t2", scope: "share-2", request: { action: "send", text: "続き", stamp } });
  expect(reply()).toBe(false);
  await relay.receive({ ticket: "t3", scope: "share-1", request: { action: "send", text: "続き", stamp, extra: true } });
  expect(reply()).toBe(false);
  // スラッシュで始まる文は、既存の決まりどおり入れない
  await relay.receive({ ticket: "t4", scope: "share-1", request: { action: "send", text: "/clear", stamp } });
  expect(reply()).toBe(false);
  expect(sent).toHaveLength(0);
  // 見るだけの共有では入れない
  state.limits = { remote: "view" };
  await relay.receive({ ticket: "t5", scope: "share-1", request: { action: "send", text: "続き", stamp } });
  expect(reply()).toBe(false);
  state.limits = { remote: "control" };
  // 今の印・確認なし・受けられる：入れる
  await relay.receive({ ticket: "t6", scope: "share-1", request: { action: "send", text: "続き", stamp } });
  expect(reply()).toBe(true);
  expect(sent).toEqual([expect.objectContaining({ t: "boss", text: "続き" })]);
  expect(calls.filter(c => c.cmd === "remote_relay_reply").map(c => c.args!.ticket)).toEqual(["t1", "t2", "t3", "t4", "t5", "t6"]);
  // 入れたあとは印が新しくなる（同じ印の2回目は入れない）
  await new Promise(r => setTimeout(r, 0));
  await relay.receive({ ticket: "t7", scope: "share-1", request: { action: "send", text: "続き", stamp } });
  expect(reply()).toBe(false);
  // 止めるのは動いているときだけ
  await relay.tick();
  const next = (last("remote_relay_share")!.shared as { jobs: string[] }[])[0].jobs[0];
  await relay.receive({ ticket: "t8", scope: "share-1", request: { action: "stop", stamp: next } });
  expect(reply()).toBe(false);
  expect(sent).toHaveLength(1);
});

it("止めたあとは紐付けを外し、命令を入れない", async () => {
  const { relay, last, sent } = setup();
  await relay.tick();
  const stamp = (last("remote_relay_share")!.shared as { jobs: string[] }[])[0].jobs[0];
  await relay.stop();
  expect(last("remote_relay_unshare")).toEqual({ conv: "share-1" });
  await relay.receive({ ticket: "t1", scope: "share-1", request: { action: "send", text: "続き", stamp } });
  expect((last("remote_relay_reply") as { reply: { ok: boolean } }).reply.ok).toBe(false);
  expect(sent).toHaveLength(0);
});

it("流してよいのは、始めたときと同じ共有・同じ会話・同じ設定のときだけ（既存の receive と同じ確かめ）", () => {
  const { context, share } = setup();
  const access = () => "x";
  expect(relayContextFor(share, share, context, access)).toBe(context);
  // 共有が終わった・別の共有に替わった
  expect(relayContextFor(share, undefined, context, access)).toBeUndefined();
  expect(relayContextFor(share, { ...share }, context, access)).toBeUndefined();
  // 画面が読めない
  expect(relayContextFor(share, share, undefined, access)).toBeUndefined();
  // 別の会話へ移った
  expect(relayContextFor({ ...share, target: "other" }, undefined, context, access)).toBeUndefined();
  const moved = { ...share, target: "other" };
  expect(relayContextFor(moved, moved, context, access)).toBeUndefined();
  // 実際に効く設定が変わった・設定が読めない
  expect(relayContextFor(share, share, context, () => "y")).toBeUndefined();
  const none = { ...share, access: "" };
  expect(relayContextFor(none, none, context, () => "")).toBeUndefined();
});

it("会話へ入れる直前に Rust へ確かめ、通らなければ入れない（確かめのあいだに端末が切れた・共有が替わった）", async () => {
  const { relay, calls, last, sent, run, state } = setup();
  run.busy = false;
  await relay.tick();
  const stamp = (last("remote_relay_share")!.shared as { jobs: string[] }[])[0].jobs[0];
  const reply = () => (last("remote_relay_reply") as { reply: { ok: boolean } }).reply.ok;
  // 端末が切れた（Rust の確かめが通らない）：入れない
  state.live = false;
  await relay.receive({ ticket: "t1", scope: "share-1", request: { action: "send", text: "続き", stamp } });
  expect(reply()).toBe(false);
  expect(sent).toHaveLength(0);
  expect(calls.filter(c => c.cmd === "remote_relay_check").map(c => c.args)).toEqual([{ ticket: "t1" }]);
  // 確かめを待つあいだに共有が替わった：確かめが通っても入れない（確かめのあとに読み直す）
  state.live = true;
  state.onCheck = () => { state.context = undefined };
  await relay.receive({ ticket: "t2", scope: "share-1", request: { action: "send", text: "続き", stamp } });
  expect(reply()).toBe(false);
  expect(sent).toHaveLength(0);
  // 確かめを待つあいだに止めた：入れない
  const again = setup();
  again.run.busy = false;
  await again.relay.tick();
  const s2 = (again.last("remote_relay_share")!.shared as { jobs: string[] }[])[0].jobs[0];
  again.state.onCheck = () => { void again.relay.stop() };
  await again.relay.receive({ ticket: "t3", scope: "share-1", request: { action: "send", text: "続き", stamp: s2 } });
  expect((again.last("remote_relay_reply") as { reply: { ok: boolean } }).reply.ok).toBe(false);
  expect(again.sent).toHaveLength(0);
  // 形の違う命令・別の共有・見るだけ：Rust へ確かめるまでもなく入れない（札を使わない）
  const checks = again.calls.filter(c => c.cmd === "remote_relay_check").length;
  await again.relay.receive({ ticket: "t4", scope: "share-2", request: { action: "stop", stamp: s2 } });
  expect(again.calls.filter(c => c.cmd === "remote_relay_check").length).toBe(checks);
});

it("承認・却下は、端末から答えられるとして紐付けた確認にだけ入れる", async () => {
  const { relay, last, sent, state } = setup();
  await relay.tick();
  // 紐付けた確認が無い（答えられる確認が無い・文を切った）：Rust の確かめが通っても入れない
  await relay.receive({ ticket: "t1", scope: "share-1", request: { action: "answer", prompt: STAMP, allow: true } });
  expect((last("remote_relay_reply") as { reply: { ok: boolean } }).reply.ok).toBe(false);
  expect(sent).toHaveLength(0);
  expect(state.live).toBe(true);
});

it("出来事を渡せなかった（本体の取り消しで紐付けが外れた）ら、次の確かめで紐付けから渡し直す", async () => {
  const { relay, calls, run, state } = setup();
  await relay.tick();
  const shares = () => calls.filter(c => c.cmd === "remote_relay_share").length;
  expect(shares()).toBe(1);
  state.emitFails = true;
  run.log.push({ kind: "boss", staffId: null, id: "1", at: 30, text: "資料の確認" });
  await relay.tick();
  // 会話が進むと表示の印が変わるので、ここでも紐付けは渡す。数えるのは渡せなかったあと
  const failed = shares();
  state.emitFails = false;
  await relay.tick();
  expect(shares()).toBe(failed + 1);
  // 紐付けを渡してから出来事を渡す（端末が新しい表示を受けたときには紐付けがある）
  expect(calls.slice(-2).map(c => c.cmd)).toEqual(["remote_relay_share", "remote_relay_emit"]);
  // 渡せたあとは、変わらなければ何も渡さない
  const before = calls.length;
  await relay.tick();
  expect(calls.length).toBe(before);
  const emits = calls.filter(c => c.cmd === "remote_relay_emit");
  // 渡し直す出来事は差分ではなく表示全体（端末はまとめから組み立て直せる）
  expect(emits.at(-1)!.args!.data).toEqual(emits.at(-1)!.args!.full);
});

it("文を切った許可には、Rust の確かめが通っても窓が答えない。切らずに収まる許可には答えられる", async () => {
  const { relay, last, sent, run, office } = setup();
  const staff = office.staff[0];
  const reply = () => (last("remote_relay_reply") as { reply: { ok: boolean } }).reply.ok;
  const ask = { staffId: staff.id, requestId: "r1", toolName: "Bash", at: 25, complete: true as const };
  run.permissions = [{ ...ask, id: "ask-1", text: "安全な操作を続けます。".repeat(450) }];
  await relay.tick();
  const long = last("remote_relay_emit")!.full as { question?: { id: string; canAnswer: boolean; text: string } };
  expect(long.question?.canAnswer).toBe(false);
  expect(long.question?.text).toContain(t("devices.onPc"));
  await relay.receive({ ticket: "t1", scope: "share-1", request: { action: "answer", prompt: long.question!.id, allow: true } });
  expect(reply()).toBe(false);
  expect(sent).toHaveLength(0);
  run.permissions = [{ ...ask, id: "ask-2", text: "echo ok" }];
  await relay.tick();
  const short = last("remote_relay_emit")!.full as { question?: { id: string; canAnswer: boolean } };
  expect(short.question?.canAnswer).toBe(true);
  await relay.receive({ ticket: "t2", scope: "share-1", request: { action: "answer", prompt: short.question!.id, allow: true } });
  expect(reply()).toBe(true);
  expect(sent).toEqual([expect.objectContaining({ t: "permission", askId: "ask-2", allow: true })]);
});

it("画面の時計を止めても合図だけで次の会話差分を一度送る",async()=>{
  const {relay,run,calls,last}=setup();
  const {relayClock}=await import("../office/owner-link");
  let work:Promise<void>|undefined;
  const clock=relayClock(()=>{work=relay.tick()});
  vi.useFakeTimers({toFake:["performance","setTimeout","clearTimeout","setInterval","clearInterval"]});
  try{
    clock.pulse();await work;
    run.log.push({kind:"boss",staffId:null,id:"2",at:40,text:"合図だけの変更"});
    vi.advanceTimersByTime(1000);
    clock.pulse();await work;
    expect(JSON.stringify(last("remote_relay_emit"))).toContain("合図だけの変更");
    clock.backup();await work;
    expect(calls.filter(c=>c.cmd==="remote_relay_emit")).toHaveLength(2);
  }finally{vi.useRealTimers()}
});

it("鍵の話をしている報告は中継へ流し、会話へ入れたあとに共有が終わっても「入れた」と返す", async () => {
  const { relay, last, sent, run, state, context } = setup();
  const talk = "パスワードの入力欄を直しました";
  run.log.push({ kind: "boss", staffId: null, id: "1", at: 30, text: talk });
  run.log.push({ kind: "boss", staffId: null, id: "2", at: 31, text: "api_key=abcdef" });
  await relay.tick();
  const lines = (last("remote_relay_emit")!.full as { lines: { text: string }[] }).lines.map(l => l.text);
  expect(lines).toEqual([talk, t("devices.hiddenLine")]);
  // 入れた直後に共有が終わる（会話を切り替えた等）：断ったと返すと、同じ依頼がもう一度送られる
  context.dispatch = input => { sent.push(input); state.context = undefined; return true };
  const stamp = (last("remote_relay_share")!.shared as { jobs: string[] }[])[0].jobs[0];
  await relay.receive({ ticket: "t1", scope: "share-1", request: { action: "send", text: talk, stamp } });
  expect(sent).toHaveLength(1);
  expect((last("remote_relay_reply") as { reply: { ok: boolean } }).reply.ok).toBe(true);
});
