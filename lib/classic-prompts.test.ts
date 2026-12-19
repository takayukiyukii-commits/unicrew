import { expect, it } from "vitest";
import { buildConversationHistoryContext, buildPeekOtherPanesContext, delivered, guardedIds, GUARDED_NOTE, heldBack, keptOnThisPc, legacyHeld, ownWords, placed, PRIVATE_STATEMENT, quotesManual, relayed, releaseRequest, withholdRequest, withLatestMarks } from "./classic-prompts";
import { appendMessage, createThread } from "./storage";
import { saveUserCharacters } from "./characters";
import type { Message, Thread } from "./types";

let n = 0;
/** 発言の見本。AI の返事には、この版が保存する時に付ける「書いたキャラクターの控え」を付ける（控えの無い返事＝前の版が保存した返事は prior で作る）。 */
const said = (role: Message["role"], content: string, more: Partial<Message> = {}): Message =>
  ({ id: `m${++n}`, role, content, createdAt: n, ...(role === "assistant" ? { participantCharacterId: "c" } : {}), ...more });
/** 前の版（0.10.0）が保存した返事。書いたキャラクターの控えが無い。 */
const prior = (content: string, more: Partial<Message> = {}): Message => said("assistant", content, { ...more, participantCharacterId: undefined });

it("外へ送るのを断った依頼は会話に残し、AI を起動し直すときの引き継ぎには入れない", () => {
  const secret = "社内限定の架空案件は春の見本です";
  const asked = said("user", secret);
  const thread = { messages: [said("user", "最初の依頼"), said("assistant", "返事", { provider: "opencode" }), asked] };
  const marked = withholdRequest(thread, asked.id);
  expect(marked.messages.map((m) => m.withheld)).toEqual([undefined, undefined, true]);
  expect(marked.messages[2].content).toBe(secret);
  expect(thread.messages[2].withheld).toBeUndefined();
  // 2回目は同じ物を返す。利用者の発言が無い会話も変えない。
  expect(withholdRequest(marked, asked.id)).toBe(marked);
  const empty = { messages: [said("assistant", "返事")] };
  expect(withholdRequest(empty, asked.id)).toBe(empty);
  // OpenCode を起動し直すときの引き継ぎ。前に OpenCode が答えた依頼は入り、断った依頼は入らない。
  const context = buildConversationHistoryContext(marked.messages, 5, true);
  expect(context).toContain("最初の依頼");
  expect(context).not.toContain(secret);
  expect(context).toContain("外へ送ってよいと答えていない依頼");
  // ほかの AI への引き継ぎには、OpenCode が答えた依頼も入らない。
  const elsewhere = buildConversationHistoryContext(marked.messages, 5);
  expect(elsewhere).not.toContain("最初の依頼");
  expect(elsewhere).not.toContain(secret);
  const other = { id: "b", title: "別の会話", messages: marked.messages } as Thread;
  expect(buildPeekOtherPanesContext("a", ["a", "b"], [other])).not.toContain(secret);
});

it("鍵などを含むかもしれない発言は、別の AI への引き継ぎに入れない", () => {
  const messages = [said("user", "設定を見て"), said("assistant", "次のとおりです。\n認証情報: DEMO-FOR-AUDIT\n以上です。", { provider: "claude" }), said("assistant", "", { provider: "claude" })];
  const context = buildConversationHistoryContext(messages, 5);
  expect(context).toContain("設定を見て");
  expect(context).not.toContain("DEMO-FOR-AUDIT");
  expect(context).toContain("鍵などを含む可能性がある発言");
  expect(context.match(/引き継いでいません/g)).toHaveLength(1);
  const other = { id: "b", title: "別の会話", messages } as Thread;
  expect(buildPeekOtherPanesContext("a", ["a", "b"], [other])).not.toContain("DEMO-FOR-AUDIT");
});

it("長い発言を切るとき、文字の途中で切らない", () => {
  const context = buildConversationHistoryContext([said("user", "あ".repeat(1999) + "𠮷" + "い")], 5);
  expect(context).toContain("あ".repeat(1999) + "…（省略）");
  expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(context)).toBe(false);
  const whole = "あ".repeat(1998) + "𠮷";
  expect(buildConversationHistoryContext([said("user", whole)], 5)).toContain(whole);
});

it("断った依頼の印は、渡したときの発言に付ける。あとから入った別の記録には付けない", () => {
  const secret = "社内限定の案件名は春の見本";
  const asked = said("user", secret);
  const thread = { messages: [asked, said("user", "相互監査を頼みました（差分1ファイル）")] };
  const marked = withholdRequest(thread, asked.id);
  expect(marked.messages.map((m) => m.withheld)).toEqual([true, undefined]);
  expect(buildConversationHistoryContext(marked.messages, 5)).not.toContain(secret);
  // 番号の発言がもう無いときは、ほかの発言に付けない。返事（AI の発言）の番号でも付けない。
  expect(withholdRequest(thread, "gone")).toBe(thread);
  const reply = said("assistant", "返事");
  const mixed = { messages: [asked, reply] };
  expect(withholdRequest(mixed, reply.id)).toBe(mixed);
});

it("断った依頼のある会話の名前と、鍵などを含むかもしれない名前は、他ペインの参照に出さない", () => {
  const secret = "社内限定の案件名は春の見本";
  const refused = { id: "b", title: secret, messages: [said("user", secret, { withheld: true })] } as Thread;
  const keyed = { id: "c", title: "認証情報: DEMO-FOR-AUDIT", messages: [said("user", "認証情報: DEMO-FOR-AUDIT")] } as Thread;
  const plain = { id: "d", title: "README の見出し", messages: [said("user", "README の見出しを数えて")] } as Thread;
  const context = buildPeekOtherPanesContext("a", ["a", "b", "c", "d"], [refused, keyed, plain]);
  expect(context).not.toContain(secret);
  expect(context).not.toContain("DEMO-FOR-AUDIT");
  expect(context.match(/ペイン「（無題）」/g)).toHaveLength(2);
  expect(context).toContain("ペイン「README の見出し」");
});

it("OpenCode が依頼を受け取る会話は、動いているかどうかによらず、名前も発言も他ペインの参照に入れない", () => {
  const secret = "社内限定の案件名は春の見本";
  const local = { id: "b", title: secret, messages: [said("user", secret), said("assistant", "返事", { provider: "opencode" })] } as Thread;
  const plain = { id: "d", title: "README の見出し", messages: [said("user", "README の見出しを数えて")] } as Thread;
  const context = buildPeekOtherPanesContext("a", ["a", "b", "d"], [local, plain], 3, new Set(["b"]));
  expect(context).not.toContain(secret);
  expect(context).not.toContain("返事");
  expect(context).toContain(`### ペイン「（無題）」\n\n${GUARDED_NOTE}`);
  expect(context).toContain("ペイン「README の見出し」");
  expect(context).toContain("README の見出しを数えて");
  // OpenCode を外したあと（ほかの AI に替えたあと）も、OpenCode が答えた依頼とその返事は入れない。名前も出さない。
  const after = buildPeekOtherPanesContext("a", ["a", "b"], [local]);
  expect(after).not.toContain(secret);
  expect(after).not.toContain("[opencode]\n返事");
  expect(after).toContain("OpenCode の返事のため、ほかの AI には引き継いでいません");
  expect(after).toContain("ペイン「（無題）」");
});

it("OpenCode に渡した依頼とその返事は、許したあとも、ほかの AI への引き継ぎに入れない。OpenCode 自身には入れる", () => {
  const secret = "社内限定の案件名は春の見本";
  const asked = said("user", secret, { openCode: true, withheld: true });
  const reply = said("assistant", "春の見本の返事", { provider: "opencode" });
  const later = said("user", "表を整えて");
  // 利用者が許して、答えが届いた。断った印は外れ、OpenCode に渡した印は残る。
  const allowed = releaseRequest({ messages: [asked, reply, later, said("assistant", "整えました", { provider: "codex" })] }, asked.id);
  expect(allowed.messages[0]).toMatchObject({ withheld: undefined, openCode: true });
  expect([...heldBack(allowed.messages, false)]).toEqual([asked.id, reply.id]);
  expect(heldBack(allowed.messages, true).size).toBe(0);
  const elsewhere = buildConversationHistoryContext(allowed.messages, 5);
  expect(elsewhere).not.toContain("春の見本");
  expect(elsewhere).toContain("OpenCode に渡した依頼のため、ほかの AI には引き継いでいません");
  expect(elsewhere).toContain("OpenCode の返事のため、ほかの AI には引き継いでいません");
  // OpenCode に渡していない依頼と、ほかの AI の返事は入る。
  expect(elsewhere).toContain("表を整えて");
  expect(elsewhere).toContain("整えました");
  const again = buildConversationHistoryContext(allowed.messages, 5, true);
  expect(again).toContain(secret);
  expect(again).toContain("春の見本の返事");
});

it("OpenCode に渡した印は発言と一緒に残る。返事が来る前にアプリが終わっていても、ほかの AI には引き継がない", () => {
  const secret = "社内限定の案件名は春の見本";
  // 返事も「断った印」も無いまま保存された会話（聞かれる前・印を保存する前にアプリが終わった）。
  const saved = [said("user", secret, { openCode: true })];
  expect(buildConversationHistoryContext(saved, 5)).not.toContain(secret);
  expect(buildConversationHistoryContext(saved, 5, true)).toContain(secret);
  const other = { id: "b", title: secret, messages: saved } as Thread;
  const peek = buildPeekOtherPanesContext("a", ["a", "b"], [other]);
  expect(peek).not.toContain(secret);
  // 送り始めた時の発言一覧にも、保存されている印を重ねる。
  const asked = said("user", secret);
  const reply = said("assistant", "返事", { provider: "opencode" });
  expect(withLatestMarks([asked, reply], [{ ...asked, openCode: true }, reply])[0].openCode).toBe(true);
});

it("OpenCode が審判だけを務めた会議の依頼は、OpenCode に渡した依頼とは見ない（参加者として答えていれば見る）", () => {
  const asked = said("user", "春の見本の評価軸を並べて");
  const codex = said("assistant", "価格と納期です", { provider: "codex", participantRole: "participant" });
  const minutes = said("assistant", "中立の要約", { provider: "opencode", participantRole: "moderator" });
  const meeting = [asked, codex, minutes];
  expect(heldBack(meeting, false).size).toBe(0);
  expect(buildConversationHistoryContext(meeting, 5)).toContain("春の見本の評価軸を並べて");
  const other = { id: "b", title: "春の見本の評価軸", messages: meeting } as Thread;
  const peek = buildPeekOtherPanesContext("a", ["a", "b"], [other]);
  expect(peek).toContain("春の見本の評価軸を並べて");
  expect(peek).toContain("ペイン「春の見本の評価軸」");
  // 同じ会議で、OpenCode が参加者としても答えていれば、依頼とその返事は入れない（審判の発言は入れる）
  const joined = [asked, codex, said("assistant", "色も見ます", { provider: "opencode", participantRole: "participant" }), minutes];
  expect([...heldBack(joined, false)]).toEqual([asked.id, joined[2].id]);
  expect(buildConversationHistoryContext(joined, 5)).not.toContain("春の見本の評価軸を並べて");
});

it("同じ依頼に OpenCode とほかの AI が答えたとき、ほかの AI の返事は入れ、依頼と OpenCode の返事は入れない", () => {
  const asked = said("user", "社内限定の案件名は春の見本", { openCode: true });
  const messages = [asked, said("assistant", "案Aを推します", { provider: "codex" }), said("assistant", "春の見本は案Bです", { provider: "opencode" })];
  const context = buildConversationHistoryContext(messages, 5);
  expect(context).toContain("案Aを推します");
  expect(context).not.toContain("春の見本");
  // 印ができる前に保存した会話（印が無い）でも、OpenCode が答えていれば同じに扱う。
  const old = [said("user", "社内限定の案件名は春の見本"), said("assistant", "春の見本の返事", { provider: "opencode" })];
  expect(buildConversationHistoryContext(old, 5)).not.toContain("春の見本");
  expect(buildConversationHistoryContext(old, 5, true)).toContain("春の見本の返事");
});

it("脇の相談の名前は、元の会話の名前を出せないときは出さない", () => {
  const secret = "社内限定の案件名は春の見本";
  const side = (parentId: string) => ({ id: `side-${parentId}`, parentId, kind: "side", title: `↳ ${secret}`, messages: [said("user", "表を整えて")] }) as Thread;
  const local = { id: "p1", title: secret, messages: [said("user", secret)] } as Thread;
  const refused = { id: "p2", title: secret, messages: [said("user", secret, { withheld: true })] } as Thread;
  const plain = { id: "p3", title: secret, messages: [said("user", secret)] } as Thread;
  const all = [local, refused, plain, side("p1"), side("p2"), side("p3"), side("gone")];
  const context = buildPeekOtherPanesContext("a", ["a", "side-p1", "side-p2", "side-p3", "side-gone"], all, 3, new Set(["p1"]));
  // 元の会話が OpenCode の会話・断った依頼のある会話・もう無い会話のときは、脇の相談の名前を出さない。発言は入る。
  // 元の会話の名前を写した脇の相談の名前（前の版の形）は、元の会話の名前を出せる時も出さない（第21回 監査）
  expect(context.match(/ペイン「（無題）」/g)).toHaveLength(4);
  expect(context).not.toContain(`ペイン「↳ ${secret}」`);
  expect(context.match(/表を整えて/g)).toHaveLength(4);
  // 自分の最初の依頼から付いた名前と、質問の無い時の決まった名前は、元の会話の名前を出せる時だけ出す
  const asked = { id: "s-asked", parentId: "p3", kind: "side", title: "↳ 表を整えて", messages: [said("user", "表を整えて")] } as Thread;
  const blank = { id: "s-blank", parentId: "p3", kind: "side", title: "↳ サイドチャット", messages: [said("user", "列を足して")] } as Thread;
  const under = { ...asked, id: "s-under", parentId: "p1" } as Thread;
  const shown = buildPeekOtherPanesContext("a", ["a", "s-asked", "s-blank", "s-under"], [...all, asked, blank, under], 3, new Set(["p1"]));
  expect(shown).toContain("ペイン「↳ 表を整えて」");
  expect(shown).toContain("ペイン「↳ サイドチャット」");
  expect(shown.match(/ペイン「（無題）」/g)).toHaveLength(1);
});

it("前の版で、最初の依頼が既定の名前と同じで、引用を添えた次の依頼から名前が付いた会話の名前は出さない", () => {
  const quoteFirst = "## サイドチャットの結論\n\n社外秘原価900円。発送日は未定です。\n\n---\n\n[ユーザーからのメッセージ]\n進め方を確認して";
  const old = { id: "o1", title: "## サイドチャットの結論 社外秘原価900円。", messages: [said("user", "新しい会話"), said("assistant", "はい", { provider: "codex" }), said("user", quoteFirst)] } as Thread;
  const fine = { id: "o2", title: "表を整えて", messages: [said("user", "新しい会話"), said("assistant", "はい", { provider: "codex" }), said("user", "表を整えて")] } as Thread;
  const context = buildPeekOtherPanesContext("a", ["a", "o1", "o2"], [old, fine], 3);
  expect(context).not.toContain("ペイン「## サイドチャットの結論");
  expect(context).toContain("ペイン「表を整えて」");
});

it("この版で、引用を添えた依頼が既定の名前と同じ文で、そのあと自分の文から付いた名前は出す", () => {
  const quoted = "## 他ペインの直近の会話（参考情報）\n\n台紙900円\n\n---\n\n[ユーザーからのメッセージ]\n新しい会話";
  const messages = [said("user", "新しい会話", { quotedFor: [] }), said("user", quoted, { quotedFor: ["codex"], own: "新しい会話" }), said("user", "台紙の納期", { quotedFor: [] })];
  const now = { id: "n1", title: "台紙の納期", messages } as Thread;
  const context = buildPeekOtherPanesContext("a", ["a", "n1"], [now], 3);
  expect(context).toContain("ペイン「台紙の納期」");
  // 引用を添えた依頼の、自分で書いた文から名前が付いた時も出す。前の版の本文から付いた名前は出さない
  const named = { id: "n2", title: "見出しを数えて", messages: [said("user", quoted.replace(/新しい会話$/, "見出しを数えて"), { quotedFor: ["codex"], own: "見出しを数えて" })] } as Thread;
  expect(buildPeekOtherPanesContext("a", ["a", "n2"], [named], 3)).toContain("ペイン「見出しを数えて」");
  const old = { id: "n3", title: "## 他ペインの直近の会話（参考情報） 台紙900円", messages: [said("user", "新しい会話"), said("user", quoted)] } as Thread;
  expect(buildPeekOtherPanesContext("a", ["a", "n3"], [old], 3)).not.toContain("900円」");
});

it("送り始めた後に付いた「断った印」を、持ち回っている発言一覧に重ねる", () => {
  const secret = "社内限定の案件名は春の見本";
  const asked = said("user", secret);
  const stale = [said("user", "前の依頼"), asked, said("assistant", "ほかの AI の返事", { provider: "codex" })];
  const latest = stale.map((m) => (m.id === asked.id ? { ...m, withheld: true as const } : m));
  expect(buildConversationHistoryContext(stale, 5)).toContain(secret);
  const marked = withLatestMarks(stale, latest);
  expect(marked.map((m) => m.withheld)).toEqual([undefined, true, undefined]);
  expect(buildConversationHistoryContext(marked, 5)).not.toContain(secret);
  expect(buildConversationHistoryContext(marked, 5)).toContain("ほかの AI の返事");
  expect(stale[1].withheld).toBeUndefined();
  // 印が無ければ同じ物を返す。いまの会話が見つからなくても変えない。
  expect(withLatestMarks(stale, stale)).toBe(stale);
  expect(withLatestMarks(stale, undefined)).toBe(stale);
});

it("許した依頼の印を外す。ほかの発言の印は変えない", () => {
  const thread = { messages: [said("user", "1つ目", { id: "u1", withheld: true }), said("assistant", "返事", { id: "a1" }), said("user", "2つ目", { id: "u2", withheld: true })] };
  const released = releaseRequest(thread, "u1");
  expect(released.messages.map((m) => !!m.withheld)).toEqual([false, false, true]);
  // 印の無い発言・知らない番号・AI の発言の番号では、何も変えない。
  expect(releaseRequest(released, "u1")).toBe(released);
  expect(releaseRequest(released, "none")).toBe(released);
  expect(releaseRequest(released, "a1")).toBe(released);
});

it("OpenCode の会話の脇の相談（孫も）と、元の会話がもう無い脇の相談は、ほかの AI への参照に入れない", () => {
  const thread = (id: string, parentId?: string) => ({ id, title: id, messages: [], ...(parentId ? { parentId, kind: "side" } : {}) }) as unknown as Thread;
  const threads = [thread("oc"), thread("oc-side", "oc"), thread("oc-grand", "oc-side"), thread("plain"), thread("plain-side", "plain"), thread("orphan", "gone")];
  expect([...guardedIds(threads, (t) => t.id === "oc")].sort()).toEqual(["oc", "oc-grand", "oc-side", "orphan"]);
  // 元の会話をたどって一周しても止まる（壊れた保存データ）。
  const loop = [thread("a", "b"), thread("b", "a")];
  expect([...guardedIds(loop, () => false)].sort()).toEqual(["a", "b"]);
});

it("まだ AI に渡していない依頼（送らずに止めた・顔ぶれが変わって送らなかった）は、添えた結論ごと、どの AI への引き継ぎ・参照にも入れない", () => {
  const stopped = said("user", "## サイドチャットの結論\n\n発売日は4月12日\n\n---\n\n[ユーザーからのメッセージ]\n春の見本の原価は700円", { unsent: true });
  const messages = [said("user", "見本1"), said("assistant", "はい", { provider: "goose" }), stopped];
  expect([...heldBack(messages, false)]).toEqual([stopped.id]);
  expect([...heldBack(messages, true)]).toEqual([stopped.id]);
  for (const toOpenCode of [false, true]) {
    const context = buildConversationHistoryContext([...messages, said("user", "今日の日付だけ答えて")], 5, toOpenCode);
    expect(context).toContain("見本1");
    expect(context).not.toContain("700円");
    expect(context).not.toContain("4月12日");
    expect(context).toContain("AI に渡していない依頼のため、引き継いでいません");
  }
  // 他ペインの参照にも、会話の名前にも出さない（名前は最初の依頼から付く）
  const pane = { id: "b", title: "春の見本の原価は700円", messages: [stopped] } as Thread;
  const peek = buildPeekOtherPanesContext("a", ["a", "b"], [pane]);
  expect(peek).not.toContain("700円");
  expect(peek).toContain("（無題）");
  // 最初の1人に渡せたら印を外す。その依頼は普通の発言として引き継ぐ。ほかの発言は変えない
  const sent = delivered({ messages }, stopped.id);
  expect(sent.messages.map((m) => m.unsent)).toEqual([undefined, undefined, undefined]);
  expect(buildConversationHistoryContext(sent.messages, 5)).toContain("700円");
  expect(delivered(sent, stopped.id)).toBe(sent);
  expect(delivered({ messages }, "無い番号").messages).toBe(messages);
});

it("OpenCode の審判のお知らせ・起動の失敗は、依頼を OpenCode に渡した印に数えない（参加者の OpenCode の失敗は数える）", () => {
  const request = said("user", "春の見本の評価軸を並べて");
  const talk = [request, said("assistant", "費用", { provider: "codex", participantSlotId: "p1", participantRole: "participant" }),
    said("assistant", "納期", { provider: "claude", participantSlotId: "p2", participantRole: "participant" })];
  // 役の付いていないお知らせ（この直しより前の保存の形）
  const noticed = [...talk, said("assistant", "ネットの無料の AI で動きます", { provider: "opencode", participantSlotId: "p3", notice: true }),
    said("assistant", "{}", { provider: "opencode", participantSlotId: "p3", participantRole: "moderator" })];
  expect(heldBack(noticed, false).size).toBe(0);
  expect(buildConversationHistoryContext(noticed, 5)).toContain("春の見本の評価軸を並べて");
  const pane = { id: "b", title: "評価軸", messages: noticed } as Thread;
  expect(buildPeekOtherPanesContext("a", ["a", "b"], [pane])).toContain("ペイン「評価軸」");
  // 審判の起動の失敗（役つき）も数えない。参加者の OpenCode の失敗は、渡したかもしれないので数える
  const judge = [...talk, said("assistant", "起動できませんでした", { provider: "opencode", participantSlotId: "p3", participantRole: "moderator", failed: true })];
  expect(heldBack(judge, false).size).toBe(0);
  const member = [...talk, said("assistant", "起動できませんでした", { provider: "opencode", participantSlotId: "p3", participantRole: "participant", failed: true })];
  expect(heldBack(member, false).has(request.id)).toBe(true);
});

it("自作のキャラクターへの個別の指示と同じ行を含む返事は、引き継ぎ・参照・会議の受け渡しに入れない（指示を書き換えたあとも、保存した印で分かる）", () => {
  const line = "未発表の顧客名は北風商事です";
  saveUserCharacters([{ id: "user-a", name: "調査役", provider: "goose", systemPrompt: `あなたは調査役です\n${line}` } as never]);
  try {
    // この版が保存した返事（書いたキャラクターの控えがある）
    const reply = said("assistant", `引継ぎ資料の見本\n- ${line}`, { provider: "goose", participantCharacterId: "user-a" });
    const plain = said("assistant", "見出しは「確認結果」", { provider: "goose", participantCharacterId: "user-a" });
    const messages = [said("user", "引継ぎ資料の見本を書いて"), reply, said("user", "見出しを考えて"), plain];
    expect(quotesManual(reply)).toBe(true);
    expect(quotesManual(plain)).toBe(false);
    // 利用者が自分で書いた依頼は、同じ行があっても利用者の発言
    expect(quotesManual(said("user", line))).toBe(false);
    const context = buildConversationHistoryContext(messages, 5);
    expect(context).not.toContain("北風商事");
    expect(context).toContain("担当への個別の指示と同じ行を含む返事のため、引き継いでいません");
    expect(context).toContain("見出しは「確認結果」");
    const peek = buildPeekOtherPanesContext("a", ["a", "b"], [{ id: "b", title: "資料", messages } as Thread]);
    expect(peek).not.toContain("北風商事");
    expect(relayed(reply)).toBe(PRIVATE_STATEMENT);
    expect(relayed(plain)).toBe("見出しは「確認結果」");
    // 指示を書き換えたあと。保存する時に付けた印があれば入れない。印の無い返事は、いまの指示とだけ比べる
    saveUserCharacters([{ id: "user-a", name: "調査役", provider: "goose", systemPrompt: "あなたは調査役です" } as never]);
    expect(quotesManual(reply)).toBe(false);
    const marked = { ...reply, privateQuote: true as const };
    expect(buildConversationHistoryContext([messages[0], marked], 5)).not.toContain("北風商事");
    expect(relayed(marked)).toBe(PRIVATE_STATEMENT);
  } finally {
    saveUserCharacters([]);
  }
});

it("前の版が保存した OpenCode の返事は、相手が OpenCode でも引き継がない（OpenCode は設定で PC の中にも外にもつながり、同じ送り先だと確かめられない。第19回監査の指摘3）", () => {
  const old = "見本台紙は北側の棚に置く。", fresh = "見出しは日付だけ";
  const messages = [said("user", "台紙の置き場は", { openCode: true }), prior(old, { provider: "opencode" }),
    said("user", "見出しは", { openCode: true }), said("assistant", fresh, { provider: "opencode", participantCharacterId: "tmpl-opencode-normal" })];
  expect(legacyHeld(messages[1], ["opencode"])).toBe(true);
  expect(legacyHeld(messages[3], ["opencode"])).toBe(false);
  const next = buildConversationHistoryContext(messages, 5, true, ["opencode"]);
  expect(next).not.toContain(old);
  expect(next).toContain("前の版で保存した返事のため");
  // 依頼（利用者が書いた文）と、この版が保存した OpenCode の返事は、これまでどおり OpenCode に引き継ぐ
  expect(next).toContain("台紙の置き場は");
  expect(next).toContain(fresh);
});

it("依頼に自動で添えた引用（ほかのペインの会話・控えた結論）は、引用した時の相手にだけ引き継ぐ。別の AI には、利用者が書いた文だけを引き継ぐ（第19回監査の指摘4）", () => {
  const quote = "### ペイン「別の会話」\n\n[claude]\n見本台紙は北側の棚に置く。", own = "要点を整理して";
  const content = `${quote}\n\n---\n\n[ユーザーからのメッセージ]\n${own}`;
  const asked = said("user", content, { quotedFor: ["claude"], own });
  const messages = [asked, said("assistant", "整理しました", { provider: "claude", participantCharacterId: "tmpl-claude-normal" })];
  // 引用した時と同じ相手だけなら、本文のまま
  expect(ownWords(asked, ["claude"])).toEqual({ text: content, quoted: false });
  expect(buildConversationHistoryContext(messages, 5, false, ["claude"])).toContain("北側の棚");
  // 別の AI・相手が1人でも違う・相手が分からない時は、利用者が書いた文だけ
  for (const to of [["gemini"], ["claude", "gemini"], []] as const) {
    expect(ownWords(asked, to)).toEqual({ text: own, quoted: true });
    const next = buildConversationHistoryContext(messages, 5, false, to);
    expect(next).not.toContain("北側の棚");
    expect(next).toContain(own);
    expect(next).toContain("自動で添えた、ほかの会話からの引用は、引き継いでいません");
    expect(next).toContain("整理しました");
  }
  // ほかのペインからの参照でも同じ
  const pane = { id: "t2", title: "整理", messages } as unknown as Thread;
  expect(buildPeekOtherPanesContext("t1", ["t1", "t2"], [pane], 3, undefined, ["gemini"])).not.toContain("北側の棚");
  expect(buildPeekOtherPanesContext("t1", ["t1", "t2"], [pane], 3, undefined, ["gemini"])).toContain(own);
  expect(buildPeekOtherPanesContext("t1", ["t1", "t2"], [pane], 3, undefined, ["claude"])).toContain("北側の棚");
  // 控えの無い依頼（前の版が保存したもの）は、区切りがあれば、相手が誰でも、最後の区切りのあとだけ
  const legacy = said("user", `## サイドチャットの結論\n\n原価は900円\n\n---\n\n[ユーザーからのメッセージ]\n${content}`);
  expect(ownWords(legacy, ["claude"])).toEqual({ text: own, quoted: true });
  expect(buildConversationHistoryContext([legacy], 5, false, ["claude"])).not.toContain("900円");
  expect(buildConversationHistoryContext([legacy], 5, false, ["claude"])).not.toContain("北側の棚");
  // 引用の無い依頼は、そのまま
  expect(ownWords(said("user", "ふつうの依頼"), ["gemini"])).toEqual({ text: "ふつうの依頼", quoted: false });
  expect(buildConversationHistoryContext([said("user", "ふつうの依頼")], 5, false, ["gemini"])).not.toContain("引き継いでいません");
});

it("個別の指示と同じ行を含む発言を伏せても、冒頭の [合意] は残す（伏せるのは本文だけ。合意の印まで消すと、全員が合意していても会議が次の巡へ進む）", () => {
  const hidden = (content: string) => relayed({ role: "assistant", content, privateQuote: true });
  expect(hidden("[合意] はい、案Aに賛成です")).toBe(`[合意] ${PRIVATE_STATEMENT}`);
  expect(hidden("  [合意] 賛成")).toBe(`[合意] ${PRIVATE_STATEMENT}`);
  expect(hidden("はい。[合意] とはまだ言えません")).toBe(PRIVATE_STATEMENT);
  expect(hidden(`[合意] ${PRIVATE_STATEMENT}`)).not.toContain("賛成");
  expect(relayed({ role: "assistant", content: "[合意] 賛成" })).toBe("[合意] 賛成");
});

it("前の版が保存した返事（書いたキャラクターの控えが無い）は、書いた AI と別の AI には引き継がない・参照に入れない。自分で作ったキャラクターを全部消したあとも同じ（第18回・第19回監査）", () => {
  const old = "見本台紙は北側の棚に置く。", fresh = "見出しは日付だけ";
  const messages = [said("user", "台紙の置き場は"), prior(old, { provider: "claude" }),
    said("user", "見出しは"), said("assistant", fresh, { provider: "claude", participantCharacterId: "custom-a" })];
  const pane = { id: "t2", title: "別の会話", messages } as unknown as Thread;
  const note = "前の版で保存した返事のため";
  try {
    // 自分で作ったキャラクターを全部消したあとでも伏せる（消した指示は、もう比べられない。第19回監査の指摘2）
    saveUserCharacters([]);
    expect(legacyHeld(messages[1], ["gemini"])).toBe(true);
    expect(buildConversationHistoryContext(messages, 5, false, ["gemini"])).not.toContain(old);
    expect(buildConversationHistoryContext(messages, 5, false, ["gemini"])).toContain(fresh);
    expect(buildConversationHistoryContext(messages, 5, false, ["claude"])).toContain(old);
    expect(buildPeekOtherPanesContext("t1", ["t1", "t2"], [pane], 3, undefined, ["claude", "gemini"])).not.toContain(old);
    // いまの指示は書き換えたあと（前の指示の文は、どこにも残っていない）
    saveUserCharacters([{ id: "custom-a", name: "自作", provider: "claude", systemPrompt: "見出しには日付だけを入れる。" } as never]);
    // 別の AI へ：前の版の返事は伏せ、この版が保存した返事は入れる
    const other = buildConversationHistoryContext(messages, 5, false, ["gemini"]);
    expect(other).not.toContain(old);
    expect(other).toContain(note);
    expect(other).toContain(fresh);
    // 書いた AI と同じ AI へは入れる（その AI は、もう受け取っている）
    expect(buildConversationHistoryContext(messages, 5, false, ["claude"])).toContain(old);
    // 相手が分からない時・書いた AI が分からない時は伏せる
    expect(buildConversationHistoryContext(messages, 5, false)).not.toContain(old);
    expect(legacyHeld({ role: "assistant", content: old } as Message, ["claude"])).toBe(true);
    expect(legacyHeld({ role: "assistant", content: old } as Message, [])).toBe(true);
    expect(buildConversationHistoryContext([said("user", "台紙の置き場は"), prior(old)], 5, false, ["claude"])).not.toContain(old);
    // お知らせの行と、この版が保存した返事は対象にしない
    expect(legacyHeld({ ...messages[1], notice: true }, ["gemini"])).toBe(false);
    expect(legacyHeld(messages[3], ["gemini"])).toBe(false);
    // 他ペインの参照は、いまの会話の全員に渡る。1人でも別の AI がいれば伏せる
    expect(buildPeekOtherPanesContext("t1", ["t1", "t2"], [pane], 3, undefined, ["claude", "gemini"])).not.toContain(old);
    expect(buildPeekOtherPanesContext("t1", ["t1", "t2"], [pane], 3, undefined, ["claude", "gemini"])).toContain(fresh);
    expect(buildPeekOtherPanesContext("t1", ["t1", "t2"], [pane], 3, undefined, ["claude"])).toContain(old);
  } finally {
    saveUserCharacters([]);
  }
});

it("引用を添えていない依頼には空の控えが付く。利用者が区切りと同じ文を書いていても、本文の全部を引き継ぐ（第20回監査の指摘5）", () => {
  const typed = "次の形で書いて\n\n---\n\n[ユーザーからのメッセージ]\n見本は青い台紙";
  // この版が保存した、引用の無い依頼（空の控え・own は無い）
  const plain = said("user", typed, { quotedFor: [] });
  for (const to of [["claude"], ["gemini"], []] as const) {
    expect(ownWords(plain, to)).toEqual({ text: typed, quoted: false });
    const next = buildConversationHistoryContext([plain], 5, false, to);
    expect(next).toContain("次の形で書いて");
    expect(next).toContain("見本は青い台紙");
    expect(next).not.toContain("引き継いでいません");
  }
  // 控えの無い依頼（前の版が保存したもの）は、これまでどおり、最後の区切りのあとだけ（誰に宛てた引用かを確かめられない）
  expect(ownWords(said("user", typed), ["claude"])).toEqual({ text: "見本は青い台紙", quoted: true });
  // 引用を添えた依頼（own がある）は、これまでどおり。利用者の文が空でも、引用つきとして読む
  expect(ownWords(said("user", `引用\n\n---\n\n[ユーザーからのメッセージ]\n`, { quotedFor: [], own: "" }), ["claude"])).toEqual({ text: "", quoted: true });
});

it("会話の名前は、利用者が自分で書いた文から付ける。前の版が引用から付けた名前は、ほかのペインへの参照に出さない（第20回監査の指摘2）", () => {
  const quote = "## サイドチャットの結論\n\n社内限定の案件名は春の見本", own = "この結論で進めて";
  const content = `${quote}\n\n---\n\n[ユーザーからのメッセージ]\n${own}`;
  // この版：最初の依頼に引用が添えてあっても、名前は利用者の文から付く
  const fresh = appendMessage(createThread({}), said("user", content, { quotedFor: ["claude"], own }));
  expect(fresh.title).toBe(own);
  expect(fresh.title).not.toContain("サイドチャット");
  // 引用の無い依頼は、本文から付く（これまでどおり）
  expect(appendMessage(createThread({}), said("user", "見出しを数えて", { quotedFor: [] })).title).toBe("見出しを数えて");
  const peek = (t: Thread) => buildPeekOtherPanesContext("t1", ["t1", t.id], [t], 3, undefined, ["gemini"]);
  expect(peek({ ...fresh, id: "t2" })).toContain(`ペイン「${own}」`);
  // 前の版：引用ごとの本文から付いた名前（控えのある依頼・控えの無い依頼のどちらでも）は出さない
  for (const first of [said("user", content, { quotedFor: ["claude"], own }), said("user", content)]) {
    const old = { ...createThread({}), id: "t3", title: "## サイドチャットの結論 社内限定の案件名は春の…", messages: [first] } as Thread;
    expect(peek(old)).toContain("ペイン「（無題）」");
    expect(peek(old)).not.toContain("社内限定");
    expect(peek(old)).toContain(own);
    // 利用者が自分で付け直した名前は出す
    expect(peek({ ...old, title: "春の計画", titleEdited: true })).toContain("ペイン「春の計画」");
  }
  // 引用の無い最初の依頼から付いた名前は、これまでどおり出す（控えの無い依頼も）
  const plain = { ...createThread({}), id: "t4", title: "README の見出し", messages: [said("user", "README の見出しを数えて")] } as Thread;
  expect(peek(plain)).toContain("ペイン「README の見出し」");
});

it("OpenCode とのやり取りが、この PC の中の AI とのものかを数える。確かめられない返事は、あるとみなす（第20回監査の指摘3）", () => {
  const reply = (more: Partial<Message> = {}) => said("assistant", "返事", { provider: "opencode", ...more });
  // PC の中の AI に渡した依頼・PC の中の AI が書いた返事
  expect(keptOnThisPc([said("user", "依頼", { onThisPc: true })])).toBe(true);
  expect(keptOnThisPc([reply({ onThisPc: true })])).toBe(true);
  expect(keptOnThisPc([reply({ onThisPc: true, failed: true })])).toBe(true);
  // 外の AI とのものと確かめたやり取りだけなら、無い
  expect(keptOnThisPc([said("user", "依頼", { onThisPc: false, openCode: true }), reply({ onThisPc: false })])).toBe(false);
  // 控えの無い依頼は数えない（会話を開く前に終わった依頼・ほかの AI への依頼）。控えの無い OpenCode の返事は数える
  expect(keptOnThisPc([said("user", "依頼", { openCode: true })])).toBe(false);
  expect(keptOnThisPc([reply()])).toBe(true);
  // この版の失敗の行（起動できなかった・会話を開けなかった）と、お知らせの行は数えない
  expect(keptOnThisPc([reply({ failed: true }), reply({ notice: true })])).toBe(false);
  // 前の版が保存した OpenCode の返事（書いたキャラクターの控えが無い）は、失敗の行も数える
  expect(keptOnThisPc([prior("返事", { provider: "opencode" })])).toBe(true);
  expect(keptOnThisPc([prior("途中まで", { provider: "opencode", failed: true })])).toBe(true);
  // ほかの AI の返事は数えない
  expect(keptOnThisPc([said("user", "依頼"), reply({ provider: "claude" }), prior("返事", { provider: "codex" })])).toBe(false);
});

it("依頼に、OpenCode のどちらの AI に渡したかを控える。PC の中の AI に渡した控えは、あとで外の AI に渡しても消さない", () => {
  const asked = said("user", "依頼");
  const thread = { messages: [asked, said("assistant", "返事", { provider: "opencode" })] };
  const away = placed(thread, asked.id, false);
  expect(away.messages[0].onThisPc).toBe(false);
  expect(thread.messages[0].onThisPc).toBeUndefined();
  expect(placed(away, asked.id, false)).toBe(away);
  const here = placed(away, asked.id, true);
  expect(here.messages[0].onThisPc).toBe(true);
  expect(placed(here, asked.id, false)).toBe(here);
  // 返事の行・無い番号は変えない
  expect(placed(thread, thread.messages[1].id, true)).toBe(thread);
  expect(placed(thread, "none", true)).toBe(thread);
});
