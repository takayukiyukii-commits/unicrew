import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { StaffThread } from "@/components/office/CrewChat";
import { BossDesk, useDeskEdits } from "@/components/office/OfficePanels";
import { MessageItem } from "@/components/MessageItem";
import { emptyRun, step } from "@/lib/office/engine";
import { buildOffice, OFFICE_TEMPLATES } from "@/lib/office/templates";
import { officeTheme } from "@/lib/office/themes";
import { loadRemarkPlugins } from "@/lib/remark-plugins";
import { loadSettings } from "@/lib/storage";
import type { Message } from "@/lib/types";

// 返事が1文字ずつ届く間に、済んだ返事まで解析し直すと、長い会話で画面が止まる。解析した回数を文ごとに数える。
const parsed = vi.hoisted(() => new Map<string, number>());
vi.mock("react-markdown", async (original) => {
  const real = await original<typeof import("react-markdown")>();
  return { ...real, default: (props: Parameters<typeof real.default>[0]) => {
    const text = String(props.children ?? "");
    parsed.set(text, (parsed.get(text) ?? 0) + 1);
    return real.default(props);
  } };
});
vi.mock("@/lib/ask-user", () => ({ askUser: vi.fn() }));
vi.mock("@/lib/tauri", () => ({ isTauri: () => true, avatarSrc: async () => "", referenceNames: async () => ({ entries: [], truncated: false }) }));
vi.mock("@/components/VoiceInputButton", () => ({ VoiceInputButton: () => null }));

const office = buildOffice({ template: OFFICE_TEMPLATES[0], name: "制作", workspace: "D:/sample", now: 1 });
const [lead, member] = office.staff;
const settings = loadSettings();
const noop = () => {};
let box: HTMLDivElement, root: ReturnType<typeof createRoot>;
// 記法の部品は後から読み込まれ、1回だけ描き直す。数える前に済ませる
beforeAll(async () => { await loadRemarkPlugins(); });
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  parsed.clear();
  box = document.body.appendChild(document.createElement("div"));
  root = createRoot(box);
});
afterEach(async () => { await act(async () => root.unmount()); box.remove(); vi.unstubAllGlobals(); });

function Desk({ run }: { run: ReturnType<typeof emptyRun> }) {
  const edits = useDeskEdits(office.id, run.approval);
  return <BossDesk edits={edits} office={office} run={run} theme={officeTheme(office.theme)} text="" setText={noop}
    settings={settings} picked={null} setPicked={noop} onSend={() => true} canSteer={false} onSteer={() => true} onRevise={noop}
    onApprove={noop} onPermission={noop} onStop={noop} onOpenFile={noop} onPickWorkspace={noop} onSide={noop} />;
}

it.each(["メイン", "担当"])("%sの会話で返事が届き続けても、済んだ返事は解析し直さない", async (where) => {
  const who = where === "メイン" ? lead : member;
  const ask = where === "メイン" ? { t: "boss" as const } : { t: "direct" as const, staffId: member.id };
  let run = emptyRun(office), at = 1;
  const write = (text: string) => { run = step(run, office, { t: "agent", staffId: who.id, ev: { kind: "assistant_text", text }, at: ++at }).run; };
  const draw = () => act(async () => root.render(where === "メイン" ? <Desk run={run} />
    : <StaffThread office={office} run={run} staff={member} draft="" setDraft={noop} onEdit={noop} onBackToLead={noop} onOrganize={noop}
      settings={settings} picked={null} setPicked={noop} onDirect={() => true} />));
  run = step(run, office, { ...ask, text: "1つ目", at: ++at }).run;
  write("済んだ返事");
  // 担当の返事は、メインが読み終わってから次を頼める
  for (const id of new Set([who.id, lead.id])) run = step(run, office, { t: "agent", staffId: id, ev: { kind: "result", subtype: "success" }, at: ++at }).run;
  run = step(run, office, { ...ask, text: "2つ目", at: ++at }).run;
  await draw();
  const first = parsed.get("済んだ返事");
  expect(first).toBeGreaterThan(0);
  for (const text of ["続き", "の", "文"]) { write(text); await draw(); }
  expect(run.staff[who.id].draft).toBe("続きの文");
  expect(parsed.get("済んだ返事")).toBe(first);
});

it("前のチャットで描き直しても、済んだ返事の中身は付け直さない。コマンドは、いちばん新しい渡し先で動く", async () => {
  const text = "選んでいる文。`D:/sample/memo.md` を見る。\n\n```bash\nnpm test\n```";
  const message = { id: "m", role: "assistant", content: text, createdAt: 1 } as unknown as Message;
  const old = vi.fn(), latest = vi.fn();
  const draw = (run: typeof old, more: Partial<Message> = {}) => act(async () => root.render(
    <MessageItem message={{ ...message, ...more }} character={undefined} workspace="D:/sample" onExecute={run} />));
  await draw(old);
  const line = box.querySelector(".md-body p")!;
  expect(line.textContent).toContain("memo.md");
  expect(parsed.size).toBe(1);
  const times = [...parsed.values()][0];
  await draw(latest);
  expect(box.querySelector(".md-body p")).toBe(line);
  expect([...parsed.values()]).toEqual([times]);
  await act(async () => { box.querySelector<HTMLButtonElement>(".md-body button.bg-emerald-500")!.click(); });
  expect(old).not.toHaveBeenCalled();
  expect(latest).toHaveBeenCalledWith("npm test", "bash");
  // 中身が変われば描く。空の返事は「…」、空の文の部分は何も出さない
  await draw(latest, { content: "直した文" });
  expect(box.querySelector(".md-body")!.textContent).toBe("直した文");
  await draw(latest, { content: "" });
  expect(box.querySelector(".md-body")!.textContent).toBe("…");
  await draw(latest, { content: "", blocks: [{ kind: "text", text: "" }] });
  expect(box.querySelector(".md-body")!.textContent).toBe("");
});
