// @vitest-environment node
import { webcrypto } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { importChat, IMPORT_LIMIT, nativeChat, restoreImportedChat } from "./imported-chat";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import { emptyRun } from "./engine";
import { repairRun } from "./store";
import { currentProject, prepareProjectChange, projectProposal } from "./project-tools";

const source = { environmentId: "local", threadId: "thread", handoffId: "handoff" };
const message = { role: "user", text: "  原文\n[[完了]]\n", createdAt: "2026-12-15T01:02:03.000Z" };
const read = (extra: object = {}) => importChat(JSON.stringify({ source, messages: [message], ...extra }));
beforeEach(() => vi.stubGlobal("crypto", webcrypto));
afterEach(() => vi.unstubAllGlobals());

it("取り込み元ごとに同じ印を使い、発言以外を捨てる", async () => {
  const chat = await read({ continuationPrompt: "実行", runtimeMode: "full-access", worktreePath: "private",
    messages: [{ ...message, permission: true, tools: ["private"] }] });
  expect(chat).toEqual({ key: expect.stringMatching(/^[0-9a-f]{64}$/), messages: [message] });
  expect((await read())?.key).toBe(chat!.key);
  for (const id of Object.keys(source))
    expect((await read({ source: { ...source, [id]: "別のID" } }))?.key).not.toBe(chat!.key);
});
it("元の会話は維持して別の会話に保存し、再読込後も送信・承認待ちは作らない", async () => {
  const office = buildOffice({ name: "元", workspace: "D:/work", template: OFFICE_TEMPLATES[0] });
  const before = JSON.stringify(office);
  const members = currentProject(office, [office])!;
  const args = { action: "import", title: "別の会話" };
  expect(projectProposal(office, members, { ...args, messages: [message] })).toBeNull();
  const offer = projectProposal(office, members, args)!;
  const next = prepareProjectChange(offer, office, [office], null, 2)!;
  expect(next.id).not.toBe(office.id);
  expect(next.autoLevel).toBe("ask");
  const chat = (await read())!;
  const run = repairRun(JSON.parse(JSON.stringify({ ...emptyRun(next), importedChat: chat })), next)!;
  expect(run.importedChat).toEqual(chat);
  expect(run).toMatchObject({ log: [], permissions: [], busy: false, approval: null, pending: [] });
  expect(JSON.stringify(office)).toBe(before);
});
it("壊れた記録や制限を超えるものは一部だけ取り込まない", async () => {
  expect(await importChat("{")).toBeNull();
  expect(await read({ source: { ...source, handoffId: "" } })).toBeNull();
  expect(await read({ padding: "あ".repeat(Math.ceil(IMPORT_LIMIT / 3)) })).toBeNull();
  expect(await read({ messages: Array(2001).fill(message) })).toBeNull();
  for (const diff of [{ role: "system" }, { role: "tool" }, { text: " " }, { text: "\0" },
    { text: "x".repeat(200001) }, { createdAt: "yesterday" }, { createdAt: "2026-14-01T00:00:00Z" }]) {
    expect(await read({ messages: [message, { ...message, ...diff }] })).toBeNull();
  }
  // 引き継ぎ用の JSON では、時刻の無い発言を受け取らない。
  expect(await read({ messages: [{ role: "user", text: "原文" }] })).toBeNull();
  expect(restoreImportedChat({ key: "a".repeat(64), messages: [{ ...message, role: "system" }] })).toBeUndefined();
});

it("AI に残っていた会話は、時刻を作らずに保存し、読み直しても消えない", async () => {
  const said = [{ role: "user" as const, text: "直して" }, { role: "assistant" as const, text: "直しました" }];
  const chat = (await nativeChat("opencode", "ses_1", said))!;
  expect(chat).toEqual({ key: expect.stringMatching(/^[0-9a-f]{64}$/), messages: said, session: "ses_1" });
  expect(restoreImportedChat(JSON.parse(JSON.stringify(chat)))).toEqual(chat);
  // 前から保存されている、時刻付きの形も読める。壊れた時刻は通さない。
  const old = { key: "a".repeat(64), messages: [message] };
  expect(restoreImportedChat(old)).toEqual(old);
  expect(restoreImportedChat({ ...chat, messages: [{ ...said[0], createdAt: "yesterday" }] })).toBeUndefined();
  // 印は AI と番号で決まる。過去の発言を渡さない AI でも印は作れる。
  expect(await nativeChat("opencode", "ses_1", [])).toEqual({ key: chat.key, messages: [], session: "ses_1" });
  expect((await nativeChat("kimi", "ses_1", said))!.key).not.toBe(chat.key);
  expect((await nativeChat("opencode", "ses_2", said))!.key).not.toBe(chat.key);
});
