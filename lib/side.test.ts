import { describe, expect, it } from "vitest";
import type { Message, Thread } from "./types";
import {
  archivedCount,
  conclusionsStale,
  createSideThread,
  isSideThread,
  orderThreadsForSidebar,
  parseSideCommand,
  prependConclusions,
  sideConclusion,
  sideReplyFailed,
  sideReplyPartial,
  withoutConclusions,
  withPendingConclusion,
} from "./side";
import { shortHash } from "./storage";
import { effectiveParticipants } from "./participants";

function msg(id: string, role: Message["role"], content = `msg ${id}`, over: Partial<Message> = {}): Message {
  return { id, role, content, createdAt: 0, ...over };
}
function thread(over: Partial<Thread> = {}): Thread {
  return {
    id: "t1",
    title: "本線",
    characterId: "tmpl-claude-normal",
    model: "claude-sonnet-4-5" as Thread["model"],
    workspace: "D:/repo",
    messages: [],
    createdAt: 0,
    updatedAt: 10,
    splitMode: false,
    conferenceMode: false,
    conferenceMaxRounds: 3,
    ...over,
  };
}

describe("parseSideCommand / createSideThread", () => {
  it("/side と質問を取り出す。質問無しでも可。/sidebar は弾く", () => {
    expect(parseSideCommand("/side この関数の計算量は？")).toEqual({ question: "この関数の計算量は？" });
    expect(parseSideCommand("/side")).toEqual({ question: "" });
    expect(parseSideCommand("/sidebar x")).toBeNull();
    expect(parseSideCommand("普通の発言")).toBeNull();
  });
  it("親のキャラ・作業フォルダ・モデルを引き継ぎ、plan 固定・parentId 付きで作る", () => {
    const p = thread({ participants: [{ id: "p1", provider: "codex", characterId: "tmpl-codex-normal" }] });
    const s = createSideThread(p, "計算量は？");
    expect(isSideThread(s)).toBe(true);
    expect(s.parentId).toBe("t1");
    expect(s.permissionMode).toBe("plan");
    expect(s.characterId).toBe("tmpl-codex-normal");
    expect(s.workspace).toBe("D:/repo");
    expect(s.model).toBe(p.model);
    expect(s.title).toBe("↳ 計算量は？");
    expect(s.id).not.toBe(p.id);
  });
  it("相手は親の先頭の席（審判を除く）の AI。席に残った番号のキャラクターの AI には送らない（第29回監査の指摘1）", () => {
    // Gemini で足した席を Claude に替えた後（番号は tmpl-gemini-normal のまま残る）
    const changed = thread({ participants: [
      { id: "p3", provider: "claude", characterId: "tmpl-gemini-normal" },
      { id: "p4", provider: "codex", characterId: "tmpl-codex-normal" },
    ] });
    const s = createSideThread(changed, "要点をまとめて");
    expect(s.characterId).toBe("tmpl-claude-normal");
    expect(effectiveParticipants(s).map((x) => x.provider)).toEqual(["claude"]);
    // 先頭が審判なら、その次の席
    const judged = thread({ participants: [
      { id: "m", provider: "gemini", characterId: "tmpl-gemini-normal", role: "moderator" },
      { id: "p1", provider: "codex", characterId: "tmpl-claude-normal" },
    ] });
    expect(effectiveParticipants(createSideThread(judged, "")).map((x) => x.provider)).toEqual(["codex"]);
    // 審判しかいない会話では、その席の AI（親に残った番号の AI＝会話にいない AI には送らない・第30回監査）
    const onlyJudge = thread({ characterId: "tmpl-gemini-normal", participants: [
      { id: "m", provider: "codex", characterId: "tmpl-codex-normal", role: "moderator" },
    ] });
    expect(effectiveParticipants(createSideThread(onlyJudge, "")).map((x) => x.provider)).toEqual(["codex"]);
  });
  it("質問が無ければ決まった名前（親の名前を写さない）、長ければ切り詰める", () => {
    expect(createSideThread(thread(), "").title).toBe("↳ サイドチャット");
    expect(createSideThread(thread(), "あ".repeat(30)).title).toBe(`↳ ${"あ".repeat(24)}…`);
  });
});

describe("sideConclusion / withPendingConclusion / prependConclusions", () => {
  it("結論＝最後の AI 発言（監査・空は飛ばす）", () => {
    const s = thread({
      messages: [
        msg("u", "user"),
        msg("a1", "assistant", "結論A"),
        msg("a2", "assistant", "   "),
        msg("a3", "assistant", "監査", { audit: { auditor: "codex", characterId: "x", implementer: null, layer: 1, depth: "quick", sameCompany: false, targetCwd: "" } }),
      ],
    });
    expect(sideConclusion(s)).toBe("結論A");
    expect(sideConclusion(thread())).toBeNull();
  });
  it("失敗の案内は結論にしない。返事がまだ無い依頼に、前の依頼の返事を当てない", () => {
    const before = [msg("u1", "user"), msg("a1", "assistant", "春の見本")];
    const failed = thread({ messages: [...before, msg("u2", "user", "見出しだけにして"), msg("a2", "assistant", "opencode ACP error (-32603)", { failed: true })] });
    expect(sideConclusion(failed)).toBeNull();
    expect(sideReplyFailed(failed)).toBe(true);
    const waiting = thread({ messages: [...before, msg("u2", "user", "見出しだけにして")] });
    expect(sideConclusion(waiting)).toBeNull();
    expect(sideReplyFailed(waiting)).toBe(false);
    expect(sideReplyFailed(thread({ messages: before }))).toBe(false);
    // 失敗のあとに頼み直して返事をもらえば、その返事が結論になる。
    const retried = thread({ messages: [...failed.messages, msg("u3", "user", "もう一度"), msg("a3", "assistant", "見出しは「確認結果」")] });
    expect(sideConclusion(retried)).toBe("見出しは「確認結果」");
  });
  it("親の次の送信に前置きし、前置きしたら消える", () => {
    const p = withPendingConclusion(withPendingConclusion(thread(), "結論1", "single:claude:#0"), "結論2", "single:claude:#0");
    expect(p.pendingSideConclusions).toEqual(["結論1", "結論2"]);
    const r = prependConclusions(p, "本題です");
    expect(r.thread.pendingSideConclusions).toBeUndefined();
    expect(r.text).toContain("## サイドチャットの結論");
    expect(r.text).toContain("結論1\n\n---\n\n結論2");
    expect(r.text.endsWith("[ユーザーからのメッセージ]\n本題です")).toBe(true);
    const none = prependConclusions(thread(), "x");
    expect(none.text).toBe("x");
  });
});

describe("orderThreadsForSidebar / archivedCount", () => {
  const p1 = thread({ id: "p1", updatedAt: 100 });
  const p2 = thread({ id: "p2", updatedAt: 50 });
  const s1 = thread({ id: "s1", kind: "side", parentId: "p1", updatedAt: 200 });
  const s2 = thread({ id: "s2", kind: "side", parentId: "p1", updatedAt: 150, archived: true });
  const orphan = thread({ id: "s3", kind: "side", parentId: "gone", updatedAt: 300 });
  it("本線は更新順、サイドは親の直下に depth 1。親が無いサイドは本線扱い", () => {
    const out = orderThreadsForSidebar([p1, p2, s1, s2, orphan]);
    expect(out.map((e) => [e.thread.id, e.depth])).toEqual([
      ["s3", 0],
      ["p1", 0],
      ["s1", 1],
      ["p2", 0],
    ]);
  });
  it("showArchived でアーカイブ済みも出す", () => {
    const out = orderThreadsForSidebar([p1, s1, s2], true);
    expect(out.map((e) => e.thread.id)).toEqual(["p1", "s1", "s2"]);
    expect(archivedCount([p1, s1, s2])).toBe(1);
  });
});

describe("prependConclusions の only（2026-09-04 監査・キューに積んだ時点の結論だけを付ける）", () => {
  const base = (pending: string[]): Thread =>
    thread({ pendingSideConclusions: pending });

  it("only を渡さなければ全部を前置きして pending を空にする", () => {
    const r = prependConclusions(base(["A", "B"]), "本文");
    expect(r.text).toContain("A");
    expect(r.text).toContain("B");
    expect(r.thread.pendingSideConclusions).toBeUndefined();
  });

  it("only に含まれるものだけを前置きし、後から来た結論は残す", () => {
    // 積んだ時点は A だけ。実行時には B も来ている。
    const r = prependConclusions(base(["A", "B"]), "指示1", ["A"]);
    expect(r.text).toContain("A");
    expect(r.text).not.toContain("B");
    expect(r.thread.pendingSideConclusions).toEqual(["B"]);
  });

  it("積んだ時点で結論が無ければ何も前置きしない", () => {
    const r = prependConclusions(base(["B"]), "指示1", []);
    expect(r.text).toBe("指示1");
    expect(r.thread.pendingSideConclusions).toEqual(["B"]);
  });
});

describe("途中で終わった返事・お知らせ・顔ぶれの変わった結論（第14回監査）", () => {
  it("止めた途中の返事（partial）は結論にしない。お知らせ（notice）は返事に数えない", () => {
    const stopped = thread({ messages: [msg("u1", "user"), msg("a1", "assistant", "仮案は対象外、これから確認します", { partial: true })] });
    expect(sideConclusion(stopped)).toBeNull();
    expect(sideReplyPartial(stopped)).toBe(true);
    expect(sideReplyFailed(stopped)).toBe(false);
    const noticed = thread({ messages: [msg("u1", "user"), msg("n1", "assistant", "ネットの無料の AI で動きます", { notice: true })] });
    expect(sideConclusion(noticed)).toBeNull();
    expect(sideReplyPartial(noticed)).toBe(false);
    // お知らせのあとに返事があれば、その返事が結論。前の依頼の返事には戻らない
    const answered = thread({ messages: [msg("u0", "user"), msg("a0", "assistant", "前の返事"), msg("u1", "user"),
      msg("a1", "assistant", "見出しは「確認結果」"), msg("n1", "assistant", "お知らせ", { notice: true })] });
    expect(sideConclusion(answered)).toBe("見出しは「確認結果」");
    expect(sideConclusion(thread({ messages: [msg("u0", "user"), msg("a0", "assistant", "前の返事"), msg("u1", "user"),
      msg("n1", "assistant", "お知らせ", { notice: true })] }))).toBeNull();
  });

  it("控えた結論は、控えた時にいなかった相手がいたら添えない（人が減っただけなら添える）。控えた時の顔ぶれを持たない結論は、宛先を確かめられないので添えない", () => {
    const kept = withPendingConclusion(thread(), "社内限定の案件名は春の見本", "single:opencode:#0");
    expect(kept.pendingSideFor).toBe("single:opencode:#0");
    expect(conclusionsStale(kept, "single:opencode:#0")).toBeNull();
    expect(conclusionsStale(kept, "single:codex:#0")).toBe("changed");
    const pair = withPendingConclusion(thread(), "2人に宛てた結論", "p1:codex:#0|p2:claude:#0");
    expect(conclusionsStale(pair, "p1:codex:#0")).toBeNull();
    expect(conclusionsStale(pair, "p1:codex:#0|p2:claude:#0|p3:gemini:#0")).toBe("changed");
    expect(conclusionsStale(pair, "p1:codex:#0|p2:gemini:#0")).toBe("changed");
    // 空いた枠に同じ AI の別の人が入った（席の番号が進んでいる）ときも、添えない
    expect(conclusionsStale(pair, "p1:codex:#0|p2:claude:#1")).toBe("changed");
    expect(withoutConclusions(kept)).toMatchObject({ pendingSideConclusions: undefined, pendingSideFor: undefined });
    // 前の版で控えた結論（顔ぶれの控えが無い）は、顔ぶれが同じに見えても添えない
    const old = thread({ pendingSideConclusions: ["春の見本の原価は700円"] });
    expect(conclusionsStale(old, "single:claude:#0")).toBe("unknown");
    expect(conclusionsStale(thread({ pendingSideFor: "single:opencode:#0" }), "single:codex:#0")).toBeNull();
    // 宛先の控えは、控えた時の結論の並びに付けたもの。並びが変わっていたら（0.10.0 は、宛先の控えを知らずに結論だけを足す）、宛先を確かめられないので添えない
    const appended = { ...kept, pendingSideConclusions: [...kept.pendingSideConclusions!, "別の相手の時に 0.10.0 で控えた結論"] };
    expect(conclusionsStale(appended, "single:opencode:#0")).toBe("unknown");
    expect(conclusionsStale({ ...kept, pendingSideConclusions: ["書き換えた結論"] }, "single:opencode:#0")).toBe("unknown");
    expect(conclusionsStale({ ...kept, pendingSideMark: undefined }, "single:opencode:#0")).toBe("unknown");
    expect(JSON.stringify(kept.pendingSideMark)).not.toContain("春の見本");
    expect(withoutConclusions(kept).pendingSideMark).toBeUndefined();
    // 使い切ったら、控えた時の顔ぶれも消す（次に控える結論へ持ち越さない）
    expect(prependConclusions(kept, "続けて").thread.pendingSideFor).toBeUndefined();
    const two = withPendingConclusion(kept, "2つ目", "single:opencode:#0");
    const rest = prependConclusions(two, "続けて", ["2つ目"]).thread;
    expect(rest).toMatchObject({ pendingSideConclusions: ["社内限定の案件名は春の見本"], pendingSideFor: "single:opencode:#0" });
    // 一部だけ使った残りも、いまの並びの印に付け直す（次の送信で添えられる）
    expect(conclusionsStale(rest, "single:opencode:#0")).toBeNull();
    expect(prependConclusions(kept, "続けて").thread.pendingSideMark).toBeUndefined();
  });
});

it("控えた結論の並びの印は SHA-256。件数と短い印（32ビット）が同じになる別の結論に入れ替わっていても、宛先を確かめられない結論として添えない（第18回監査）", () => {
  // 第18回監査が挙げた組：JSON にした並びの短い印が同じになる
  const first = "営業部の結論は見本4022044601を使う。", second = "調査部の結論は見本1003284903を使う。";
  expect(shortHash(JSON.stringify([first]))).toBe(shortHash(JSON.stringify([second])));
  const kept = withPendingConclusion(thread(), first, "single:codex:#0@custom-a");
  expect(kept.pendingSideMark).toMatch(/^s2\.1\.[0-9a-f]{64}$/);
  expect(conclusionsStale(kept, "single:codex:#0@custom-a")).toBeNull();
  // 前の版（0.10.0）が、結論を使い切ったあとで別の宛先の結論を1件入れた（宛先と印は、前のまま残る）
  const replaced = { ...kept, pendingSideConclusions: [second] };
  expect(conclusionsStale(replaced, "single:codex:#0@custom-a")).toBe("unknown");
});
