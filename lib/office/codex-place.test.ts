import { expect, it } from "vitest";
import type { AppSettings } from "../types";
import { agentName, agentSessionKey } from "./agents";
import { codexPlaceFor, isPlaceName, placeBlock } from "./codex-place";
import { emptyRun, reconcileRun, step } from "./engine";
import { relocatedRun } from "./handoff";
import { planSend } from "./runner";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import type { OfficeInput, OfficeRun } from "./types";

const office = () => {
  const made = buildOffice({ template: OFFICE_TEMPLATES[0], name: "試験", workspace: "D:/work", now: 1 });
  for (const staff of made.staff) staff.provider = "codex";
  return made;
};
const wsl = { codexWsl: "Ubuntu" } as AppSettings;

it("場所は Codex だけに、読める名前で渡す", () => {
  for (const name of ["Ubuntu", "Ubuntu-24.04", "my distro", "日本語", "_x"]) expect(codexPlaceFor("codex", name)).toBe(name);
  for (const provider of ["claude", "codex-acp", "cursor", undefined]) expect(codexPlaceFor(provider, "Ubuntu")).toBeUndefined();
  for (const bad of [undefined, null, "", " Ubuntu", "Ubuntu ", "-d", "--exec", "a/b", "a\\b", ".", "..", "a\nb", "a;b", "a\"b", "x".repeat(101), 1, ["Ubuntu"]]) {
    expect(isPlaceName(bad), String(bad)).toBe(false);
    expect(codexPlaceFor("codex", bad)).toBeUndefined();
  }
});

it("WSL で動かせない組み合わせは、理由を1つ返す", () => {
  const plain = office();
  expect(placeBlock(wsl, "codex", plain)).toBeNull();
  expect(placeBlock({} as AppSettings, "codex", { ...plain, workspace: "\\\\wsl.localhost\\Ubuntu\\home" })).toBeNull();
  expect(placeBlock({ codexWsl: "-d" }, "codex", plain)).toBe("invalid");
  expect(placeBlock({ codexWsl: "" }, "codex", plain)).toBe("invalid");
  expect(placeBlock({ ...wsl, conversationTools: true }, "codex", plain)).toBe("tools");
  expect(placeBlock(wsl, "codex", { ...plain, worktree: { source: "D:/src", root: "D:/work", branch: "a" } })).toBe("worktree");
  for (const workspace of ["\\\\wsl.localhost\\Ubuntu\\home\\a", "\\\\wsl$\\Ubuntu\\home", "//wsl.localhost/Ubuntu/home", "\\\\?\\UNC\\wsl.localhost\\Ubuntu"]) {
    expect(placeBlock(wsl, "codex", { ...plain, workspace })).toBe("wslFolder");
  }
  // ほかの AI は、この設定の影響を受けない
  expect(placeBlock({ codexWsl: "-d", conversationTools: true }, "claude", plain)).toBeNull();
});

it("場所が変わったら前の続きからは始めず、同じなら続ける。作業の鍵は変えない", () => {
  const key = agentSessionKey(office(), office().staff[0]);
  const base = { key, rules: "r", provider: "codex", savedKey: key, hasResume: true };
  for (const before of [undefined, "Ubuntu", "Debian"]) for (const now of [undefined, "Ubuntu", "Debian"]) {
    const live = planSend({ ...base, started: true, running: { key, rules: "r", codexPlace: before }, savedPlace: before, codexPlace: now });
    expect(live.restart, `${before}→${now}`).toBe(before !== now);
    expect(live.resume).toBe(false);
    // 開き直したあと（動いている接続が無い）。場所を書いていない前の版の記録は、この PC の物として続ける
    const reopened = planSend({ ...base, started: false, running: null, savedPlace: before, codexPlace: now });
    expect(reopened).toMatchObject({ restart: true, resume: before === now });
  }
  expect(key).not.toContain("Ubuntu");
});

it("動かした場所を会話に残し、変わったときだけ Codex の利用枠を消す", () => {
  const made = office();
  const id = made.staff[0].id;
  const limits = [{ source: "codex", rows: [] }, { source: "claude", rows: [] }] as unknown as OfficeRun["limits"];
  const go = (run: OfficeRun, input: OfficeInput) => step(run, made, input, "ja").run;
  const first = go({ ...emptyRun(made), limits }, { t: "starting_fresh", staffId: id, sessionKey: "k", at: 1 });
  expect(first.limits).toHaveLength(2);
  const moved = go(first, { t: "starting_fresh", staffId: id, sessionKey: "k", place: "Ubuntu", at: 1 });
  expect(moved.limits!.map((row) => row.source)).toEqual(["claude"]);
  const started = go(moved, { t: "started", staffId: id, sessionKey: "k", place: "Ubuntu" });
  expect(started.staff[id]).toMatchObject({ started: true, cliPlace: "Ubuntu" });
  expect(relocatedRun(started).staff[id].cliPlace).toBeUndefined();
  const back = go(started, { t: "starting_fresh", staffId: id, sessionKey: "k", at: 1 });
  expect(back.staff[id].cliPlace).toBeUndefined();
});

it("場所が変わって続けられなくなったときだけ、どちら向きでも会話に1行残す", () => {
  const made = office();
  const id = made.staff[0].id;
  const told = (from: string | undefined, to: string | undefined, patch: Partial<OfficeRun["staff"][string]> = {}) => {
    const empty = emptyRun(made);
    const run = { ...empty, staff: { ...empty.staff, [id]: { ...empty.staff[id], cliSessionId: "before", sessionKey: "k", cliPlace: from, ...patch } } };
    const next = step(run, made, { t: "starting_fresh", staffId: id, sessionKey: "k", place: to, at: 5 }, "ja").run;
    return next.log.slice(run.log.length).map((row) => [row.kind, row.at, row.text.replace(/、.*?は新しい/, "、…は新しい")]);
  };
  const rest = "ため、…は新しい会話として始めます。前のやりとりは伝わっていません。必要なことは、もう一度伝えてください。";
  expect(told(undefined, "Ubuntu")).toEqual([["system", 5, "Codex を動かす場所を WSL（Ubuntu）に変えた" + rest]]);
  expect(told("Ubuntu", undefined)).toEqual([["system", 5, "Codex を動かす場所をこの PC に変えた" + rest]]);
  expect(told("Ubuntu", "Debian")).toHaveLength(1);
  expect(told("Ubuntu", "Ubuntu")).toEqual([]);
  // 続ける会話がまだ無い・別の AI や別のフォルダに変えたときは、場所のせいとは言わない
  expect(told(undefined, "Ubuntu", { cliSessionId: null })).toEqual([]);
  expect(told(undefined, "Ubuntu", { sessionKey: "other" }).map((row) => row[2])).toEqual(["… は新しい会話として始めます。前のやりとりは伝わっていません。必要なことは、もう一度伝えてください。".replace("… ", agentName(made, made.staff[0]) + " ")]);
});

it("WSL で見つからないときは、その文をそのまま出し、この PC への入れ方は案内しない", () => {
  const made = office();
  const id = made.staff[0].id;
  const message = "WSL の中に Codex が見つかりません。";
  const run = step(emptyRun(made), made, { t: "start_failed", staffId: id, message, at: 1 }, "ja").run;
  const shown = JSON.stringify(run);
  expect(shown).toContain(message);
  expect(shown).not.toContain("インストール状況");
});

it("前の版で話していた会話を新しく始めるときだけ、前の話を引き継いでいないと1回伝える", () => {
  const made = office();
  for (const member of [made.staff[0], made.staff[1]]) {
    const id = member.id;
    const start = (patch: Partial<OfficeRun["staff"][string]>) => {
      const empty = emptyRun(made);
      const run = { ...empty, staff: { ...empty.staff, [id]: { ...empty.staff[id], ...patch } } };
      return step(run, made, { t: "starting_fresh", staffId: id, sessionKey: agentSessionKey(made, member), at: 5 }, "ja").run;
    };
    const told = (run: OfficeRun) => run.log.filter((row) => row.text.includes("前の話を引き継げなかった")).length;
    for (const sessionKey of ["codex|D:/work", undefined]) {
      const run = start({ cliSessionId: "before", sessionKey });
      expect(told(run), String(sessionKey)).toBe(1);
      expect(run.log.at(-1)).toMatchObject({ kind: "system", at: 5 });
      expect((run.threads?.[id] ?? []).length).toBe(member.lead ? 0 : 1);
      // もう一度始めても、番号は外れているので重ねない
      expect(told(step(run, made, { t: "starting_fresh", staffId: id, sessionKey: agentSessionKey(made, member), at: 6 }, "ja").run)).toBe(1);
    }
    // 初めて話す・AI やフォルダをわざと替えた・いまの印のまま始め直すときは増やさない
    for (const patch of [{}, { sessionKey: "codex|D:/work" }, { cliSessionId: "before", sessionKey: "claude|D:/work" },
      { cliSessionId: "before", sessionKey: "codex|D:/old" }, { cliSessionId: "before", sessionKey: agentSessionKey(made, member) },
      { cliSessionId: "before", sessionKey: agentSessionKey({ ...made, workspace: "D:/old" }, member) }]) {
      expect(told(start(patch)), JSON.stringify(patch)).toBe(0);
    }
  }
});

it("開き直したとき、続きから始められる会話だけ「覚えています」と伝える", () => {
  const made = office();
  const lead = made.staff.find((s) => s.lead)!;
  const reopen = (patch: Partial<OfficeRun["staff"][string]>, busy = true) => {
    const empty = emptyRun(made);
    return reconcileRun({ ...empty, busy, staff: { ...empty.staff, [lead.id]: { ...empty.staff[lead.id], ...patch } } }, made, { afterRestart: true, locale: "ja" });
  };
  const key = agentSessionKey(made, lead);
  const good = reopen({ cliSessionId: "now", sessionKey: key });
  expect(good.log.at(-1)!.text).toContain("これまでの話は覚えています");
  expect(good.staff[lead.id].cliSessionId).toBe("now");
  for (const patch of [{ cliSessionId: "before", sessionKey: "codex|D:/work" }, { cliSessionId: "before" }, { sessionKey: key }]) {
    const run = reopen(patch);
    expect(run.log.at(-1)!.text).toContain("引き継いでいません");
    expect(run.log.some((row) => row.text.includes("覚えています"))).toBe(false);
    // 次の依頼で始めるときに、同じ知らせを重ねない
    const next = step(run, made, { t: "starting_fresh", staffId: lead.id, sessionKey: key, at: 9 }, "ja").run;
    expect(next.log).toHaveLength(run.log.length);
  }
  expect(reopen({ cliSessionId: "before", sessionKey: "codex|D:/work" }, false).log).toEqual([]);
});

it("「毎回聞く」でも版や設定により確認が省かれる可能性のある AI を区別して知らせる", () => {
  const made = office();
  const said = (providers: ("claude" | "codex" | "cursor")[], autoLevel: "ask" | "tools") => {
    const team = { ...made, autoLevel, staff: made.staff.map((s, i) => ({ ...s, provider: providers[i % providers.length] })) };
    return step(emptyRun(team), team, { t: "auto", at: 1 }, "ja").run.log.at(-1)!.text;
  };
  expect(said(["codex", "cursor"], "ask")).toMatch(/Codex.*・Cursor.*版や設定によって、許可を求めずに動くことがあります/);
  expect(said(["claude", "codex"], "ask")).toContain("Codex は、版や設定によって、許可を求めずに動くことがあります");
  expect(said(["claude"], "ask")).not.toContain("許可を求めずに");
  expect(said(["codex"], "tools")).not.toContain("許可を求めずに");
});
