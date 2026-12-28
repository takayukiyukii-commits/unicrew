// @vitest-environment node
import { expect, it } from "vitest";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import { emptyRun } from "./engine";
import { conversationMarkdown } from "./conversation-copy";

const labels = { you: "あなた", unknown: "—", sending: "送信中", uncertain: "未確認", stopped: "途中で止めました" };
function sample() {
  const office = buildOffice({ template: OFFICE_TEMPLATES.find((x) => x.id === "site")!,
    workspace: "D:/非公開", name: "発表\n# 計画", provider: "codex" });
  const run = emptyRun(office);
  const lead = office.staff.find((s) => s.lead)!;
  const member = office.staff.find((s) => !s.lead)!;
  const sample = "以前の名前 Claude Code は原文のまま。\n最初の行  \n次の行\n\n```sh\necho ok\n```\n";
  run.log = [
    { id: "1", kind: "boss", at: 1000, text: sample, staffId: null, steering: "unknown" },
    { id: "2", kind: "question", at: 2000, text: "進めますか？", staffId: lead.id, agent: { provider: "claude" } },
    { id: "3", kind: "system", at: 3000, text: "内部の状態", staffId: null, rewindDraft: "非公開" },
    { id: "4", kind: "lead", at: 4000, text: "道具の入力", workOnly: true, staffId: lead.id },
  ];
  run.threads = { [member.id]: [
    { id: "i", role: "in", at: 1000, text: "設計してください", sender: { provider: "claude" },
      agent: { provider: "codex", number: 10 } },
    { id: "d", role: "direct", at: 1500, text: "直接の質問", agent: { provider: "codex", number: 10 } },
    { id: "o", role: "out", at: 2000, text: "回答します", agent: { provider: "codex", number: 10 } },
    { id: "t", role: "tool", at: 3000, text: "非公開のコマンド" },
  ] };
  run.pending = ["預かり中"];
  return { office, run, member, sample };
}

it("開いている会話の発言原文と当時のAI名だけを時刻付きで保存する", () => {
  const { office, run, sample: body } = sample();
  const before = JSON.stringify({ office, run });
  const saved = conversationMarkdown({ office, run, direct: null }, labels);
  expect(saved).toBe("# 発表 \\# 計画\n\n## あなた · 未確認 · 1970-01-01T00:00:01.000Z\n\n" +
    body + "\n\n## Claude · 1970-01-01T00:00:02.000Z\n\n進めますか？\n");
  expect(JSON.stringify({ office, run })).toBe(before);
});

it("直接依頼では主会話を混ぜず、同じAIの欠番と割当履歴を保つ", () => {
  const { office, run, member } = sample();
  const source = { office, run, direct: member };
  const saved = conversationMarkdown(source, labels);
  expect(saved).toContain("Claude → Codex 10");
  expect(saved).toContain("あなた → Codex 10");
  expect(saved).toContain("## Codex 10");
  expect(saved).toContain("回答します");
  expect(saved).not.toMatch(/非公開|最初の行|進めますか|預かり中/);
  expect(conversationMarkdown({ ...source, direct: { ...member, id: "missing" } }, labels)).toBe("");
  expect(conversationMarkdown({ ...source, direct: { ...member, assignment: { provider: "codex", number: 9000 } } }, labels)).toBe("");
  expect(conversationMarkdown({ ...source, run: { ...run, officeId: "another" } }, labels)).toBe("");
});

it("過去の会話は発言とテキスト欄を保存し、添付や過去の作業場所を含めない", () => {
  const saved = conversationMarkdown({ past: {
    id: "old", title: "資料", workspace: "D:/非公開", characterId: "", model: "sonnet", createdAt: 0, updatedAt: 10,
    splitMode: false, conferenceMode: false, conferenceMaxRounds: 3, messages: [
      { role: "user", content: "見せて", id: "a", createdAt: 1 },
      { role: "assistant", content: "", blocks: [{ kind: "text", text: "はい" }], provider: "codex", id: "b", createdAt: 2 },
    ],
  } }, labels);
  expect(saved).toContain("はい");
  expect(saved).toContain("Codex");
  expect(saved).not.toContain("非公開");
});

it.each([
  ["直しました。\n```ts\nconst a = 1;", "直しました。\n```ts\nconst a = 1;\n```"],
  ["~~~~\n```\n中", "~~~~\n```\n中\n~~~~"],
  ["1. 打ちます\n\n   ```sh\n   npm i", "1. 打ちます\n\n   ```sh\n   npm i\n   ```"],
  ["````md\n```\n中", "````md\n```\n中\n````"],
  ["1. ```bash\n   npm i\n   ```\n\n終わりです。", "1. ```bash\n   npm i\n   ```\n\n終わりです。"],
  ["- ```sh\n  npm i", "- ```sh\n  npm i\n  ```"],
  ["1. 手順\n   - 中\n\n     ```sh\n     npm i", "1. 手順\n   - 中\n\n     ```sh\n     npm i\n     ```"],
  ["> ```\n> a", "> ```\n> a\n> ```"],
  ["```\n- ```\n続き", "```\n- ```\n続き\n```"],
  ["```md\n> ```sh\n> ls\n> ```\n```\n続き", "```md\n> ```sh\n> ls\n> ```\n```\n続き"],
  ["> ```\n> a\n\n続き", "> ```\n> a\n\n続き"],
  ["- ```sh\n  ls\n\n続き", "- ```sh\n  ls\n\n続き"],
  ["- ```sh\n  a\n\n  b\n  ```\n続き", "- ```sh\n  a\n\n  b\n  ```\n続き"],
  ["  ```sh\nnpm i", "  ```sh\nnpm i\n  ```"],
  ["```囲みではない``` 行", "```囲みではない``` 行"],
  ["```\n済み\n```\n続き", "```\n済み\n```\n続き"],
])("途中で止めた返事は、開いたままの囲みを閉じ、印を付ける", (text, shown) => {
  const { office, run, member } = sample();
  const stopped = { id: "s", at: 1, text, stopped: true as const };
  for (const direct of [null, member]) {
    const state = direct ? { ...run, threads: { [member.id]: [{ ...stopped, role: "out" as const }, { id: "n", role: "direct" as const, at: 2, text: "次" }] } }
      : { ...run, log: [{ ...stopped, kind: "lead" as const, staffId: null }, { id: "n", kind: "boss" as const, staffId: null, at: 2, text: "次" }] };
    const saved = conversationMarkdown({ office, run: state, direct }, labels);
    expect(saved).toContain(" · 途中で止めました · 1970");
    expect(saved).toContain("\n\n" + shown + "\n\n## ");
  }
});

it("予算などで切れた返事も囲みを閉じる。人が書いた文は変えない", () => {
  const { office, run, member } = sample();
  const text = "```ts\nconst a";
  const log = [{ id: "l", kind: "lead" as const, staffId: null, at: 1, text }, { id: "b", kind: "boss" as const, staffId: null, at: 2, text }];
  const threads = { [member.id]: [{ id: "o", role: "out" as const, at: 1, text }, { id: "d", role: "direct" as const, at: 2, text }] };
  for (const direct of [null, member]) {
    const saved = conversationMarkdown({ office, run: { ...run, log, threads }, direct }, labels);
    expect(saved.split(text).slice(1).map((rest) => rest.startsWith("\n```"))).toEqual([true, false]);
    expect(saved).not.toContain("途中で止めました");
  }
});
