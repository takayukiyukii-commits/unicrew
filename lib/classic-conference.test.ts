import { expect, it } from "vitest";
import { canContinueConference, conferenceStatements } from "./classic-conference";
import { addParticipant, effectiveParticipants, entryOf, lineupOf, manualMark, removeParticipant, resumeIdOf, rosterGrew, seatsOfProvider, withResumeId, withSeatBumped } from "./participants";
import { createThread, digest, shortHash } from "./storage";
import type { Message, ParticipantSlot, Thread } from "./types";

let n = 0;
const said = (slot: string | null, content: string, more: Partial<Message> = {}): Message => slot === null
  ? { id: `m${++n}`, role: "user", content, createdAt: n }
  : { id: `m${++n}`, role: "assistant", content, createdAt: n, provider: "codex", participantSlotId: slot, participantRole: "participant", conferenceRound: 0,
    participantSeat: 0, participantCharacterId: "tmpl-codex-normal", ...more };
const slots = (...ids: string[]): ParticipantSlot[] => ids.map((id) => ({ id, provider: "codex", characterId: "tmpl-codex-normal" }));
const meeting = (participants: ParticipantSlot[], messages: Message[], more: Partial<Thread> = {}) =>
  ({ id: "t", title: "相談", characterId: "tmpl-claude-normal", conferenceMode: true, conferenceMaxRounds: 1, participants, messages, ...more }) as Thread;
const texts = (thread: Thread) => Object.fromEntries([...conferenceStatements(thread)].map(([slot, m]) => [slot, m.content]));

it("いちばん新しい依頼への有効な発言だけを数える（前の依頼・審判・失敗・途中で終わった返事・お知らせ・空は数えない）", () => {
  const thread = meeting([...slots("p1", "p2", "p3"), { id: "p4", provider: "claude", characterId: "tmpl-claude-normal", role: "moderator" }], [
    said(null, "案Aを比べて"), said("p1", "A1"), said("p2", "A2"), said("p3", "A3"),
    said(null, "案Bを比べて"), said("p1", "B1"), said("p2", "接続できませんでした", { failed: true }),
    said("p3", "結論はまだ検証中", { partial: true }), said("p3", "お知らせ", { notice: true }), said("p3", "  "),
    said("p4", "総括", { participantRole: "moderator" })]);
  expect(texts(thread)).toEqual({ p1: "B1" });
  expect(canContinueConference(thread)).toBe(false);
});

it("失敗や中断で終わった人がいても、有効な発言が2人ぶんあれば続けられる。その人の前の巡の発言は、その人の最後の有効な発言として使う", () => {
  const thread = meeting(slots("p1", "p2", "p3"), [said(null, "案を比較して"), said("p1", "案A"), said("p2", "案C"), said("p3", "案B"),
    said("p1", "案Aを直す", { conferenceRound: 1 }), said("p2", "opencode ACP error", { conferenceRound: 1, failed: true })]);
  expect(texts(thread)).toEqual({ p1: "案Aを直す", p2: "案C", p3: "案B" });
  expect(canContinueConference(thread)).toBe(true);
  // 誰かが [合意] と言っていれば出さない。会議ではない返事（巡の番号が無い）でも出さない
  expect(canContinueConference(meeting(slots("p1", "p2"), [said(null, "比べて"), said("p1", "[合意] 案Aで"), said("p2", "案B")]))).toBe(false);
  expect(canContinueConference(meeting(slots("p1", "p2"), [said(null, "比べて"), said("p1", "案A", { conferenceRound: undefined }), said("p2", "案B")]))).toBe(false);
  expect(canContinueConference({ ...thread, conferenceMode: false })).toBe(false);
});

it("あとから足した人は発言が無いまま。外した人の発言は数えない。枠の番号が無い古い会話の発言は、どの席の発言か確かめられないので数えない", () => {
  const before = [said(null, "案Aを比べて"), said("p1", "A1"), said("p2", "A2"), said("p3", "A3"), said(null, "案Bを比べて"), said("p1", "B1"), said("p2", "B2"), said("p3", "B3")];
  const added = meeting(slots("p1", "p2", "p3", "p4"), before);
  expect(texts(added)).toEqual({ p1: "B1", p2: "B2", p3: "B3" });
  expect(canContinueConference(added)).toBe(true);
  expect(texts(meeting(slots("p1", "p3"), before))).toEqual({ p1: "B1", p3: "B3" });
  const old = meeting([], [said(null, "比べて"), said("x", "クロードの案", { provider: "claude", participantSlotId: undefined }),
    said("x", "コーデックスの案", { provider: "codex", participantSlotId: undefined })], { participants: undefined, splitMode: true });
  expect(texts(old)).toEqual({});
  expect(canContinueConference({ ...old, conferenceMode: true })).toBe(false);
});

it("顔ぶれの文字は、枠・AI・役・席の番号・キャラクターのどれが変わっても変わる", () => {
  const base = meeting(slots("p1", "p2"), []);
  expect(lineupOf(base)).toBe("p1:codex:#0@tmpl-codex-normal|p2:codex:#0@tmpl-codex-normal");
  // 同じ AI のままキャラクターだけ替えた席も、別の相手（あとから入った相手として数える）
  const recast = meeting([{ ...slots("p1")[0], characterId: "tmpl-claude-normal" }, slots("p2")[0]], []);
  expect(lineupOf(recast)).toBe("p1:codex:#0@tmpl-claude-normal|p2:codex:#0@tmpl-codex-normal");
  expect(rosterGrew(lineupOf(base), lineupOf(recast))).toBe(true);
  expect(lineupOf(meeting([{ ...slots("p1")[0], provider: "opencode" }, slots("p2")[0]], []))).not.toBe(lineupOf(base));
  expect(lineupOf(meeting([slots("p1")[0], { ...slots("p2")[0], role: "moderator" }], []))).not.toBe(lineupOf(base));
  expect(lineupOf(meeting(slots("p1", "p2", "p3"), []))).not.toBe(lineupOf(base));
  expect(lineupOf(withSeatBumped(base, "p2"))).toBe("p1:codex:#0@tmpl-codex-normal|p2:codex:#1@tmpl-codex-normal");
  // あとから入った相手がいるか。人が減っただけなら、いない。
  expect(rosterGrew("p1:codex:#0|p2:codex:#0", "p1:codex:#0|p2:codex:#0")).toBe(false);
  expect(rosterGrew("p1:codex:#0|p2:codex:#0", "p2:codex:#0")).toBe(false);
  expect(rosterGrew("p1:codex:#0|p2:codex:#0", "p1:codex:#0|p2:claude:#0")).toBe(true);
  expect(rosterGrew("p1:codex:#0|p2:codex:#0", "p1:codex:#0|p2:codex:#0|p3:codex:#0")).toBe(true);
  expect(rosterGrew("p1:codex:#0", "p1:codex:moderator#0")).toBe(true);
  expect(rosterGrew("single:opencode:#0", "single:codex:#0")).toBe(true);
});

it("外した枠に同じ AI の別の人を足しても、前の顔ぶれにいた相手とは数えない（席の番号は会話と一緒に保存する）", () => {
  const three = meeting([slots("p1")[0], { id: "p2", provider: "goose", characterId: "調査役" }, { id: "p3", provider: "kiro", characterId: "k" }], []);
  const then = lineupOf(three);
  const removed = removeParticipant(three, "p2");
  expect(rosterGrew(then, lineupOf(removed))).toBe(false);
  const added = addParticipant(removed, { provider: "goose", characterId: "文章担当" });
  expect(added.participants?.map((p) => p.id)).toEqual(["p1", "p3", "p2"]);
  expect(lineupOf(added)).toBe("p1:codex:#0@tmpl-codex-normal|p3:kiro:#0@k|p2:goose:#1@文章担当");
  // 席の番号を進めない版（0.10.0）で同じ入れ替えをしても、キャラクターが違えば別の相手
  const swappedByOld = { ...three, participants: three.participants!.map((slot) => (slot.id === "p2" ? { ...slot, characterId: "文章担当" } : slot)) };
  expect(swappedByOld.seats).toBeUndefined();
  expect(rosterGrew(then, lineupOf(swappedByOld))).toBe(true);
  expect(rosterGrew(then, lineupOf(added))).toBe(true);
  // 保存して開き直しても同じ
  expect(rosterGrew(then, lineupOf(JSON.parse(JSON.stringify(added)) as Thread))).toBe(true);
});

it("2人から1人に減って残った人は、AI とキャラクターが同じなら同じ相手。残った人の AI・キャラクターが変わる・審判だけが残ると、別の相手", () => {
  const codex = { id: "p1", provider: "codex" as const, characterId: "tmpl-codex-normal" };
  const pair = meeting([codex, { id: "p2", provider: "goose", characterId: "g" }], []);
  const then = lineupOf(pair);
  const solo = removeParticipant(pair, "p2");
  expect(solo.participants).toBeUndefined();
  expect(solo.soloAs).toBe("p1:codex:#0@tmpl-codex-normal");
  expect(lineupOf(solo)).toBe("p1:codex:#0@tmpl-codex-normal");
  // キャラクターの控えが無い古い形の名前は使わない（同じ相手と確かめられない）
  expect(lineupOf({ ...solo, soloAs: "p1:codex:#0" })).toBe("single:codex:#0@tmpl-codex-normal");
  expect(rosterGrew(then, lineupOf(solo))).toBe(false);
  expect(rosterGrew(then, lineupOf(JSON.parse(JSON.stringify(solo)) as Thread))).toBe(false);
  // 1人になったあとでキャラクターを替えて AI が変わると、別の相手
  const switched = { ...solo, characterId: "tmpl-claude-normal" };
  expect(lineupOf(switched)).toBe("single:claude:#0@tmpl-claude-normal");
  expect(rosterGrew(then, lineupOf(switched))).toBe(true);
  // 1人になったあとで、同じ AI の別のキャラクターに替えても、別の相手
  const claudePair = meeting([{ id: "p1", provider: "claude", characterId: "tmpl-claude-normal" }, { id: "p2", provider: "goose", characterId: "g" }], []);
  const claudeSolo = removeParticipant(claudePair, "p2");
  expect(rosterGrew(lineupOf(claudePair), lineupOf(claudeSolo))).toBe(false);
  expect(lineupOf({ ...claudeSolo, characterId: "tmpl-ceo" })).toBe("single:claude:#0@tmpl-ceo");
  expect(rosterGrew(lineupOf(claudePair), lineupOf({ ...claudeSolo, characterId: "tmpl-ceo" }))).toBe(true);
  // 枠の AI をキャラクターと別にしていた人は、1人に戻るとキャラクターの AI で動く。別の相手
  const otherPair = meeting([{ ...codex, characterId: "tmpl-claude-normal" }, { id: "p2", provider: "goose", characterId: "g" }], []);
  const other = removeParticipant(otherPair, "p2");
  expect(lineupOf(otherPair)).toBe("p1:codex:#0@tmpl-claude-normal|p2:goose:#0@g");
  expect(lineupOf(other)).toBe("single:claude:#0@tmpl-claude-normal");
  expect(rosterGrew(lineupOf(otherPair), lineupOf(other))).toBe(true);
  // 審判だけが残ると、依頼の受け取り方が変わる。別の相手
  const judgePair = meeting([{ ...codex, role: "moderator" }, { id: "p2", provider: "goose", characterId: "g" }], []);
  const judge = removeParticipant(judgePair, "p2");
  expect(judge.soloAs).toBeUndefined();
  expect(rosterGrew(lineupOf(judgePair), lineupOf(judge))).toBe(true);
  // もう一度足した人は、前の枠の番号を使っても別の相手。残っていた人も、枠の番号が変わるので止めて選び直してもらう
  const again = addParticipant(solo, { provider: "goose", characterId: "g2" });
  expect(again.soloAs).toBeUndefined();
  expect(lineupOf(again)).toBe("single:codex:#0@tmpl-codex-normal|p1:goose:#1@g2");
  expect(rosterGrew(then, lineupOf(again))).toBe(true);
});

it("枠を引き継いだ別の担当は、前の担当の発言を自分の発言に数えない（AI が違う・控えたキャラクターが違う・キャラクターの控えが無い）", () => {
  const talk = [said(null, "案を比較して"), said("p1", "費用を優先", { participantCharacterId: "tmpl-codex-normal" }),
    said("p2", "案Bを支持", { provider: "goose", participantCharacterId: "調査役" }), said("p3", "納期を確認", { participantCharacterId: "tmpl-codex-normal" })];
  const p = (id: string, provider: ParticipantSlot["provider"], characterId: string): ParticipantSlot => ({ id, provider, characterId });
  const same = meeting([p("p1", "codex", "tmpl-codex-normal"), p("p2", "goose", "調査役"), p("p3", "codex", "tmpl-codex-normal")], talk);
  expect(texts(same)).toEqual({ p1: "費用を優先", p2: "案Bを支持", p3: "納期を確認" });
  // p2 を外して、同じ枠に別の AI（Gemini）を入れた
  expect(texts(meeting([p("p1", "codex", "tmpl-codex-normal"), p("p2", "gemini", "文章担当"), p("p3", "codex", "tmpl-codex-normal")], talk)))
    .toEqual({ p1: "費用を優先", p3: "納期を確認" });
  // 同じ AI でも、別のキャラクターを入れた
  expect(texts(meeting([p("p1", "codex", "tmpl-codex-normal"), p("p2", "goose", "文章担当"), p("p3", "codex", "tmpl-codex-normal")], talk)))
    .toEqual({ p1: "費用を優先", p3: "納期を確認" });
  // キャラクターを控えていない古い発言は、いまの席のキャラクターが言ったものか確かめられないので数えない（キャラクターを替えていなくても同じ）
  const old = talk.map((m) => ({ ...m, participantCharacterId: undefined }));
  expect(texts(meeting([p("p1", "codex", "tmpl-codex-normal"), p("p2", "goose", "文章担当"), p("p3", "codex", "tmpl-codex-normal")], old))).toEqual({});
  expect(texts({ ...same, messages: old })).toEqual({});
  expect(canContinueConference({ ...same, messages: old })).toBe(false);
});

// ----- 第16回監査の直し -----
it("枠を外して同じ担当を入れ直したら、前の席の発言を、いまの席の発言に数えない（発言した時の席の番号で見分ける）", () => {
  const p = (id: string, provider: ParticipantSlot["provider"], characterId: string): ParticipantSlot => ({ id, provider, characterId });
  const seat0 = { participantSeat: 0 };
  const talk = [said(null, "案を比較して"), said("p1", "費用を優先", seat0),
    said("p2", "案Bを支持", { provider: "goose", participantCharacterId: "調査役", ...seat0 }), said("p3", "納期を確認", seat0)];
  const before = meeting([p("p1", "codex", "tmpl-codex-normal"), p("p2", "goose", "調査役"), p("p3", "codex", "tmpl-codex-normal")], talk);
  expect(texts(before)).toEqual({ p1: "費用を優先", p2: "案Bを支持", p3: "納期を確認" });
  // p2 を外して、同じ AI・同じキャラクターを入れ直した（枠の番号は同じ p2、席の番号は 0 → 1）
  const again = addParticipant(removeParticipant(before, "p2"), { provider: "goose", characterId: "調査役" });
  expect(again.participants!.map((slot) => slot.id).sort()).toEqual(["p1", "p2", "p3"]);
  expect(again.seats).toEqual({ p2: 1 });
  expect(texts(again)).toEqual({ p1: "費用を優先", p3: "納期を確認" });
  // 入れ直したあとの発言は、いまの席の発言
  const next = said("p2", "案Cを支持", { provider: "goose", participantCharacterId: "調査役", participantSeat: 1 });
  expect(texts({ ...again, messages: [...talk, next] })).toEqual({ p1: "費用を優先", p2: "案Cを支持", p3: "納期を確認" });
  // 席の番号を控えていない発言（0.10.0 が保存したもの）は、どの席でも数えない。0.10.0 は枠を外して入れ直しても席の番号を進めないので、
  // 「席が替わっていない枠の発言」と「0.10.0 で入れ直した別の相手の枠に残った発言」を見分けられない。数えなければ「議論を続ける」は出ず、前の相手の発言が次の相手に渡らない
  const old = talk.map((m) => ({ ...m, participantSeat: undefined }));
  expect(texts({ ...before, messages: old })).toEqual({});
  expect(canContinueConference({ ...before, messages: old })).toBe(false);
  expect(texts({ ...again, messages: old })).toEqual({});
  // 0.10.1 が保存した発言（席の番号あり）と混ざっていれば、番号のある発言だけを数える
  expect(texts({ ...before, messages: [old[0], talk[1], old[2], talk[3]] })).toEqual({ p1: "費用を優先", p3: "納期を確認" });
});

it("CLI の続きの番号は、同じ AI が1席だけの時にしか持たない。外した人の AI の番号は消す（残った人・あとから入る人が、外した人の CLI の会話の続きから始まらない）", () => {
  const p = (id: string, provider: ParticipantSlot["provider"], more: Partial<ParticipantSlot> = {}): ParticipantSlot => ({ id, provider, characterId: "c", ...more });
  const ids = { codexSessionId: "id-codex", claudeSessionId: "id-claude" };
  const base = meeting([p("p1", "codex"), p("p2", "claude")], [], ids);
  expect([seatsOfProvider(base, "codex"), seatsOfProvider(base, "claude"), seatsOfProvider(base, "goose")]).toEqual([1, 1, 0]);
  // 同じ AI をもう1席足すと、その AI の番号を消す。ほかの AI の番号は残す
  const two = addParticipant(base, { provider: "codex", characterId: "原価役" });
  expect(seatsOfProvider(two, "codex")).toBe(2);
  expect([two.codexSessionId, two.claudeSessionId]).toEqual([undefined, "id-claude"]);
  // 審判は、依頼を受け取る席に数えない
  const judged = addParticipant(base, { provider: "codex", characterId: "審判", role: "moderator" });
  expect(seatsOfProvider(judged, "codex")).toBe(1);
  expect(judged.codexSessionId).toBe("id-codex");
  // 外した人の AI の番号は消す。残った人の番号は残す（3人から2人・2人から1人のどちらでも）
  const three = meeting([p("p1", "codex"), p("p2", "claude"), p("p3", "gemini")], [], ids);
  expect([removeParticipant(three, "p1").codexSessionId, removeParticipant(three, "p1").claudeSessionId]).toEqual([undefined, "id-claude"]);
  expect([removeParticipant(base, "p2").codexSessionId, removeParticipant(base, "p2").claudeSessionId]).toEqual(["id-codex", undefined]);
  // 審判を外しても、同じ AI の参加者の番号は消さない
  const withJudge = meeting([p("p1", "codex"), p("p2", "claude"), p("p3", "codex", { role: "moderator" })], [], ids);
  expect(removeParticipant(withJudge, "p3").codexSessionId).toBe("id-codex");
});

it("画面から足した参加者（役が participant）も、2人から1人に減って残ったら同じ相手として扱う", () => {
  const pair = meeting([{ id: "p1", provider: "codex", characterId: "tmpl-codex-normal", role: "participant" }, { id: "p2", provider: "goose", characterId: "g", role: "participant" }], []);
  const then = lineupOf(pair);
  const solo = removeParticipant(pair, "p2");
  expect(solo.soloAs).toBe("p1:codex:participant#0@tmpl-codex-normal");
  expect(rosterGrew(then, lineupOf(solo))).toBe(false);
});

// ----- 第17回に向けた直し：CLI の続きの番号の持ち主 -----
it("CLI の続きの番号は、どの席の・どの会話の・どの指示で始めたものかを一緒に控え、全部が控えと同じ時だけ続きから始める", () => {
  const p = (id: string, provider: ParticipantSlot["provider"], characterId = "c", more: Partial<ParticipantSlot> = {}): ParticipantSlot => ({ id, provider, characterId, ...more });
  const base = meeting([p("p1", "codex", "設計役"), p("p2", "gemini")], []);
  const kept = withResumeId(base, base.participants![0], "id-p1", "");
  expect(kept).toMatchObject({ codexSessionId: "id-p1", resumeFor: { codex: { id: "id-p1", as: "p1:codex:#0@設計役", in: base.id, manual: manualMark("") } } });
  expect(entryOf(kept, kept.participants![0])).toBe("p1:codex:#0@設計役");
  expect(resumeIdOf(kept, kept.participants![0], "")).toBe("id-p1");
  // 保存して開き直しても同じ
  const reopened = JSON.parse(JSON.stringify(kept)) as Thread;
  expect(resumeIdOf(reopened, reopened.participants![0], "")).toBe("id-p1");
  // 個別の指示を渡して始めた CLI の会話は、同じ指示のときだけ続きから。指示を書き換えた・消したあとは新しく始める（前の指示を持った会話に戻らない）。指示の文は保存しない
  const taught = withResumeId(base, base.participants![0], "id-p1", "未発表の顧客名は北風商事です");
  expect(JSON.stringify(taught)).not.toContain("北風商事");
  expect(resumeIdOf(taught, taught.participants![0], "未発表の顧客名は北風商事です")).toBe("id-p1");
  expect(resumeIdOf(taught, taught.participants![0], "公開文だけ書く")).toBeNull();
  expect(resumeIdOf(taught, taught.participants![0], "")).toBeNull();
  expect(resumeIdOf(kept, kept.participants![0], "あとから足した指示")).toBeNull();
  // 会話を写して別の会話にしたもの（復元など）は、元の会話の CLI の続きから始めない
  expect(resumeIdOf({ ...kept, id: `${kept.id}-r1` }, kept.participants![0], "")).toBeNull();
  // 会話の番号・指示の印を持たない控え（公開していない途中の組み立てのもの）は使わない
  expect(resumeIdOf({ ...kept, resumeFor: { codex: { id: "id-p1", as: "p1:codex:#0@設計役" } } }, kept.participants![0], "")).toBeNull();
  // 控えを知らない版（0.10.0）で、席の人を入れ替えた（番号・席の番号・控えはそのまま）。入れ替わった人は、前の人の会話の続きから始めない
  const swapped = { ...kept, participants: [p("p1", "codex", "原価役"), p("p2", "gemini")] };
  expect(resumeIdOf(swapped, swapped.participants[0], "")).toBeNull();
  // 控えを知らない版が、番号だけ書き換えた。誰の会話か確かめられないので使わない
  expect(resumeIdOf({ ...kept, codexSessionId: "id-by-old-version" }, kept.participants![0], "")).toBeNull();
  // 席の番号が進んだ（外して入れ直した）・役が変わった席も、続きからは始めない
  expect(resumeIdOf(withSeatBumped(kept, "p1"), kept.participants![0], "")).toBeNull();
  expect(resumeIdOf(kept, { ...kept.participants![0], role: "moderator" }, "")).toBeNull();
  // 控えの無い番号（0.10.0 が保存したもの）は、どの席の・どの指示で始めた会話か確かめられないので使わない。1人だけの会話でも同じ
  const old = { ...kept, resumeFor: undefined };
  expect(resumeIdOf(old, old.participants![0], "")).toBeNull();
  const solo = { ...meeting([], [], { participants: undefined, conferenceMode: false }), characterId: "tmpl-codex-normal", codexSessionId: "id-solo" } as Thread;
  const single: ParticipantSlot = { id: "single", provider: "codex", characterId: "tmpl-codex-normal" };
  expect(resumeIdOf(solo, single, "")).toBeNull();
  expect(resumeIdOf(withResumeId(solo, single, "id-solo", ""), single, "")).toBe("id-solo");
  // 同じ AI がもう1席いる間は、控えが合っていても使わない（届いた番号を置く場所が AI ごとに1つしか無く、次の番号を覚えられない）
  const twoSeats = { ...kept, participants: [...kept.participants!, p("p3", "codex", "原価役")] };
  expect(resumeIdOf(twoSeats, twoSeats.participants[0], "")).toBeNull();
  // 番号を消す時は、控えも消す。Codex・Claude 以外の番号は置かない
  expect(withResumeId(kept, kept.participants![0], undefined, "")).toMatchObject({ codexSessionId: undefined, resumeFor: { codex: undefined } });
  expect(withResumeId(kept, kept.participants![1], "id-gemini", "")).toBe(kept);
  expect(resumeIdOf(kept, kept.participants![1], "")).toBeNull();
});

it("個別の指示の印は SHA-256。文字数と短い印（32ビット）が同じになる別の指示でも、印は別になり、続きからは始めない（第18回監査）", () => {
  // 第18回監査が挙げた組：どちらも 18 文字で、前の作り方（長さと短い印）では同じ印になった
  const before = "調査部の見本番号は003925です。", after = "営業部の見本番号は036500です。";
  expect([before.length, shortHash(before)]).toEqual([after.length, shortHash(after)]);
  expect(manualMark(before)).toMatch(/^s2\.[0-9a-f]{64}$/);
  expect(manualMark(before)).not.toBe(manualMark(after));
  // 印の中身は SHA-256（文字は UTF-16 の並びのまま）。空の文は、よく知られた値になる
  expect(digest("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  expect(digest("\ud800")).not.toBe(digest("\udbff"));
  const base: Thread = { ...createThread({}), characterId: "tmpl-codex-normal" };
  const slot = effectiveParticipants(base)[0];
  const kept = withResumeId(base, slot, "codex-1", before);
  expect(resumeIdOf(kept, slot, before)).toBe("codex-1");
  expect(resumeIdOf(kept, slot, after)).toBeNull();
  // 前の作り方の印（未公開の組み立てが保存したもの）は、同じ指示でも合わない
  const old = { ...kept, resumeFor: { codex: { ...kept.resumeFor!.codex!, manual: `${before.length}.${shortHash(before)}` } } };
  expect(resumeIdOf(old, slot, before)).toBeNull();
});
