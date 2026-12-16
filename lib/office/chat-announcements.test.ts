import { beforeEach, expect, it, vi } from "vitest";
import { announcementLevel, briefText, nextReading, titleText, workStatus } from "./chat-announcements";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import { emptyRun, step } from "./engine";
import { applyResets, plannedResets } from "../settings-registry";
import { searchSettings } from "../settings-search";
import { saveChanges, syncLiveSettings } from "../settings-store";
import { loadSettings } from "../storage";

function view() {
  const office = buildOffice({ template: OFFICE_TEMPLATES.find((item) => item.id === "site")!,
    name: "内部の資料", workspace: "D:/private", now: 100 });
  const run = emptyRun(office);
  const lead = office.staff.find((member) => member.lead)!;
  const direct = office.staff.find((member) => !member.lead)!;
  const main = { office, run, direct: null, locale: "ja", level: "messages" } as const;
  return { lead, direct, main };
}

beforeEach(() => localStorage.clear());

it("設定の初期値・保存・検索・別の窓・戻す。未知の範囲では本文を読まない", () => {
  const before = loadSettings();
  expect(announcementLevel(before.readerLevel)).toBe("status");
  expect(announcementLevel("all")).toBe("status");
  expect(before.readerTitle).toBeFalsy();
  for (const [q, key] of [["NVDA", "readerLevel"], ["screen reader announcements", "readerLevel"],
    ["承認待ち", "readerTitle"], ["window title", "readerTitle"]]) {
    expect(searchSettings(q, (item) => [item.id]).map((match) => match.def.id)).toContain(key);
  }
  const saved = { ...before, readerLevel: "everything", readerTitle: true } as const;
  expect(saveChanges(before, saved).ok).toBe(true);
  expect(loadSettings()).toEqual(saved);
  expect(syncLiveSettings(before, saved)).toEqual(saved);
  expect(applyResets(saved, plannedResets(saved, "appearance"))).toEqual(before);
});

it("許可と承認を区別し、同じ種類でも次の依頼を知らせる。題名に本文と場所を入れない", () => {
  const { main, lead } = view();
  const approval = { id: "ask", staffId: lead.id, title: "private", body: "private", at: 2, file: "secret.txt" };
  const ask = { id: "one", requestId: "one", staffId: lead.id, toolName: "Bash", text: "private", at: 3 };
  const run = { ...main.run, approval, busy: true, permissions: [ask] };
  const start = nextReading(main, null);
  const first = nextReading({ ...main, run }, start.current);
  expect(first.status).toBe("許可待ち");
  const again = nextReading({ ...main, run }, first.current);
  expect(again.status).toBe("");
  const second = nextReading({ ...main, run: { ...run, permissions: [{ ...ask, id: "two" }] } }, again.current);
  expect(second.status).toBe("許可待ち");
  const review = nextReading({ ...main, run: { ...run, permissions: [] } }, second.current);
  expect(review.status).toBe("承認待ち");
  expect(titleText(review.current.state.kind, "en")).toBe("Needs approval · UNICREW Beta");
  expect(titleText(null, "ja")).toBe("UNICREW Beta");
  expect(workStatus({ ...main.run, usage: { ...main.run.usage, budgetStopped: true } }).kind).toBe("budget");
});

it("作業の確定分だけを一度知らせる。利用者の入力・途中・以前の会話は読み直さない", () => {
  const { main, lead } = view();
  const { office } = main;
  const ready = nextReading(main, null);
  const sent = step(main.run, office, { t: "boss", text: "秘密の依頼", at: 1 }, "ja").run;
  const start = nextReading({ ...main, run: sent }, ready.current);
  expect(start.status).toBe("作業中");
  expect(start.message).toBe("");
  const writing = step(sent, office, { t: "agent", staffId: lead.id, at: 2,
    ev: { kind: "assistant_text", text: "[[質問]]\n色はどれですか？\n[[/質問]]" } }, "ja").run;
  const pending = nextReading({ ...main, run: writing }, start.current);
  expect(pending.message).toBe("");
  const run = step(writing, office, { t: "agent", staffId: lead.id, at: 3,
    ev: { kind: "result", subtype: "success" } }, "ja").run;
  const reply = nextReading({ ...main, run }, pending.current);
  expect(reply.status).toBe("回答待ち");
  expect(reply.message).toContain("色はどれですか？");
  expect(reply.message).not.toMatch(/秘密|\[\[/);
  for (const current of [null, reply.current, { ...reply.current, scope: "other", tail: null }]) {
    expect(nextReading({ ...main, run }, current).message).toBe("");
  }
  const baseline = nextReading({ ...main, level: "status" }, null);
  const silent = nextReading({ ...main, run, level: "status" }, baseline.current);
  expect(silent.status).toBe("回答待ち");
  expect(silent.message).toBe("");
});

it("直接依頼は開いたAIの新着のみ。入れ替え・履歴の差し替え・読込直後には発言しない", () => {
  const { main, direct } = view();
  const open = { ...main, direct, locale: "en" } as const;
  const start = nextReading(open, null);
  const answer = { id: "out", text: "Keep {cost} literally.", agent: { provider: "codex", number: 8 }, at: 20, role: "out" } as const;
  const run = { ...main.run, threads: { [direct.id]: [
    { ...answer, id: "in", role: "direct" as const, text: "Private draft" },
    { ...answer, id: "work", role: "tool" as const, text: "Private command" }, answer,
  ] } };
  const reply = nextReading({ ...open, run }, start.current);
  expect(reply.message).toBe("Codex 8. Keep {cost} literally.");
  expect(nextReading({ ...main, run }, start.current).message).toBe("");
  expect(nextReading({ ...open, direct: { ...direct, id: "other" }, run }, start.current).reset).toBe(true);
  expect(nextReading({ ...open, run }, { ...start.current, tail: "not-in-this-history" }).message).toBe("");
});

it("作業の種類を伝える時も、外部の道具の名前や引数や、途中の返事は読まない", () => {
  const { main, lead } = view();
  const start = nextReading({ ...main, level: "everything" }, null);
  const task = { name: "Bash", input: { command: "private" }, result: "private", done: false, error: false };
  const run = { ...main.run, busy: true, staff: { [lead.id]: { ...main.run.staff[lead.id], status: "working" as const,
    draft: "private", tools: { t1: task } } } };
  const now = nextReading({ ...main, run, level: "everything" }, start.current);
  expect(now.activity).toBe("コマンドを実行しています");
  expect(now.status + now.message + now.activity).not.toContain("private");
  for (const level of ["messages", "status"] as const) {
    const baseline = nextReading({ ...main, level }, null);
    expect(nextReading({ ...main, run, level }, baseline.current).activity).toBe("");
  }
  expect(nextReading({ ...main, run, level: "everything" }, now.current).activity).toBe("");
});

it("結合文字を途中で切らず、不可視の指示を取り除く", () => {
  expect(briefText("あ\u202eい\u200b  う\nえ")).toBe("あい う え");
  expect(briefText("abか\u3099も", 3)).toBe("ab…");
  const old = Intl.Segmenter;
  vi.stubGlobal("Intl", { ...Intl, Segmenter: undefined });
  try {
    expect(briefText("𠮷野", 1)).toBe("𠮷…");
  } finally {
    vi.unstubAllGlobals();
  }
  expect(Intl.Segmenter).toBe(old);
  expect(briefText("か".repeat(2001))).toBe("か".repeat(2000) + "…");
});
