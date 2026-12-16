import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { AppSettings } from "@/lib/types";
import { AssignmentsPanel } from "@/components/office/AssignmentsPanel";
import { ConversationPair } from "@/components/office/ConversationPair";
import { buildOffice, OFFICE_TEMPLATES } from "@/lib/office/templates";
import { useDeskEdits } from "@/components/office/OfficePanels";
import type { Approval } from "@/lib/office/types";
import { emptyRun } from "@/lib/office/engine";
import { sideConversation } from "@/lib/office/conversation-fork";

function setup() {
  const office = buildOffice({ template: OFFICE_TEMPLATES.find((t) => t.id === "site")!, name: "試験", workspace: "D:/work", now: 1 });
  const run = emptyRun(office);
  const container = document.createElement("div");
  document.body.appendChild(container);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(container);
  return { office, run, container, root, async dispose() {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  } };
}

it.each([false, true])("担当を選ぶ操作と Ctrl または ⌘ を併用する操作の行き先が入れ替わる（中央 %s）", async (center) => {
  const { office, run, container, root, dispose } = setup();
  const member = office.staff.find((s) => !s.lead)!;
  run.threads = { [member.id]: [
    { id: "1", role: "in", text: "確認の依頼", at: 1 },
    { id: "2", role: "out", text: "確認の結果", at: 2 },
  ] };
  const onOpen = vi.fn();
  try {
    await act(async () => root.render(<AssignmentsPanel settings={{} as AppSettings} office={office} run={run} center={center} onOpen={onOpen} />));
    const card = container.querySelector("button")!;
    const click = (keys: MouseEventInit) => act(async () => {
      card.dispatchEvent(new MouseEvent("click", { bubbles: true, ...keys }));
    });
    await click({});
    expect(onOpen).toHaveBeenCalledTimes(center ? 1 : 0);
    expect(container.textContent!.includes("確認の結果")).toBe(!center);
    await click({ ctrlKey: true });
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledWith(member.id);
    expect(container.textContent).toContain("確認の結果");
    await click({ metaKey: true });
    expect(onOpen).toHaveBeenCalledTimes(center ? 1 : 2);
    expect(container.textContent!.includes("確認の結果")).toBe(!center);
    if (center) {
      await act(async () => container.querySelector<HTMLButtonElement>("button[aria-expanded]")!.click());
      expect(container.textContent).toContain("確認の結果");
      expect(onOpen).toHaveBeenCalledTimes(1);
    }
  } finally {
    await dispose();
  }
});

it("横の相談の初期表示を変えても、今開いている会話と下書きは維持する", async () => {
  const { office, run, container, root, dispose } = setup();
  const side = sideConversation(office, run, "", "aside", 2, "ja", [office])!.office;
  const render = (initial?: string) => act(async () => root.render(
    <ConversationPair office={side} list={[office, side]} initial={initial} onQuote={() => false}>
      <textarea defaultValue="元の下書き" />
    </ConversationPair>,
  ));
  try {
    await render("");
    const field = container.querySelector("textarea")!;
    field.value = "書きかけ";
    await render();
    expect(container.querySelector(".unicrew-companion")).toBeNull();
    await act(async () => container.querySelector("button")!.click());
    expect(container.querySelector(".unicrew-companion")).not.toBeNull();
    await render("");
    expect(container.querySelector(".unicrew-companion")).not.toBeNull();
    expect(container.querySelector("textarea")).toBe(field);
    expect(field.value).toBe("書きかけ");
  } finally {
    await dispose();
  }
});

it("確認番号のない記録も入力でき、理由は同じ確認にだけ残る。別の会話には送信待ちの編集も渡さない", async () => {
  const { office, root, dispose } = setup();
  const legacy = { staffId: "a", at: 1, title: "一件目", file: null, body: "" } as Approval;
  let edits: ReturnType<typeof useDeskEdits>;
  function Probe({ id, approval }: { id: string; approval: Approval }) {
    edits = useDeskEdits(id, approval);
    return null;
  }
  const render = (approval: Approval, id = office.id) => act(async () => root.render(<Probe id={id} approval={approval} />));
  try {
    await render(legacy);
    await act(async () => {
      edits.setEditing({ queue: ["最初の文"], index: 0, value: "編集した文" });
      edits.setRejectText("最初の確認への理由");
    });
    await render(legacy);
    expect(edits!.rejecting).toBe(true);
    expect(edits!.rejectText).toBe("最初の確認への理由");
    await render({ ...legacy });
    expect(edits!.rejectText).toBe("");
    expect(edits!.editing?.value).toBe("編集した文");
    await render({ ...legacy, id: "2" });
    await act(async () => edits.setRejectText("二件目の理由"));
    await render({ ...legacy, id: "2" });
    expect(edits!.rejectText).toBe("二件目の理由");
    await render({ ...legacy, id: "3" });
    expect(edits!.rejectText).toBe("");
    await act(async () => edits.setRejectText("三件目の理由"));
    await render({ ...legacy, id: "3" }, "other");
    expect(edits!.rejectText).toBe("");
    expect(edits!.editing).toBeNull();
    // 同じ確認に戻れば、書きかけの理由が出る。確認が替わったら出さない
    await render({ ...legacy, id: "3" });
    expect(edits!.rejectText).toBe("三件目の理由");
    await render({ ...legacy, id: "4" });
    expect(edits!.rejectText).toBe("");
    await render({ ...legacy, id: "3" });
    expect(edits!.rejectText).toBe("");
  } finally {
    await dispose();
  }
});

it("依頼の進捗を段落だけで見せ、完了後にまとめる設定では直ちに隠す", async () => {
  const { office, run, container, root, dispose } = setup();
  const member = office.staff.find((s) => !s.lead)!;
  run.staff[member.id] = { ...run.staff[member.id], status: "working", draft: "最初の段落\n\n[[確認:次]]仮の内容" };
  const draw = (responseStreamingMode: "turn" | "paragraph") => act(async () =>
    root.render(<AssignmentsPanel settings={{ responseStreamingMode } as AppSettings} office={office} run={run}
      center={false} onOpen={vi.fn()} />));
  try {
    await draw("paragraph");
    await act(async () => container.querySelector("button")!.click());
    expect(container.querySelector("[data-live-answer]")?.textContent).toBe("最初の段落");
    expect(container.textContent).not.toContain("仮の内容");
    await draw("turn");
    expect(container.querySelector("[data-live-answer]")).toBeNull();
    expect(run.staff[member.id]!.draft).toBe("最初の段落\n\n[[確認:次]]仮の内容");
  } finally { await dispose(); }
});
