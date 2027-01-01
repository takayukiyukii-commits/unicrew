// 長い会話の［ここからやり直す］は、押せばやり直せる行にだけ出す。古い行は、本体に残っていても、もう外れることが決まっている。
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { BossDesk, useDeskEdits } from "@/components/office/OfficePanels";
import { emptyRun } from "@/lib/office/engine";
import { MAX_LOG, moveOlder, trimMoved } from "@/lib/office/older-rows";
import { rewindRun } from "@/lib/office/rewind";
import { buildOffice, OFFICE_TEMPLATES } from "@/lib/office/templates";
import { officeTheme } from "@/lib/office/themes";
import { setLocale } from "@/lib/i18n";
import { loadSettings } from "@/lib/storage";
import type { OfficeRun } from "@/lib/office/types";
import { installMemoryIdb } from "./memory-idb";

vi.mock("@/lib/tauri", () => ({ isTauri: () => true, referenceNames: async () => ({ entries: [], truncated: false }) }));
vi.mock("@/components/VoiceInputButton", () => ({ VoiceInputButton: () => null }));

const noop = () => {};

it("長い会話でも、［ここからやり直す］を押せる行は、どれもやり直せる", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setLocale("ja");
  installMemoryIdb();
  const office = buildOffice({ template: OFFICE_TEMPLATES[0], name: "長い会話", workspace: "D:/sample", now: 1 });
  const rows = (from: number, count: number) => Array.from({ length: count }, (_, i) => ({ id: "m" + (from + i), kind: "boss" as const, staffId: null, text: "依頼" + (from + i), at: 10 + from + i, instruction: true }));
  let run: OfficeRun = { ...emptyRun(office), log: rows(0, MAX_LOG + 3) };
  const host = document.body.appendChild(document.createElement("div")), root = createRoot(host);
  function Desk() {
    const [text, setText] = useState(""), edits = useDeskEdits(office.id, run.approval);
    return <BossDesk edits={edits} office={office} run={run} theme={officeTheme(office.theme)} text={text} setText={setText}
      settings={loadSettings()} picked={null} setPicked={noop} onSend={() => true} canSteer={false} onSteer={() => true} onRevise={noop} onApprove={noop}
      onPermission={noop} onStop={noop} onOpenFile={noop} onPickWorkspace={noop} onSide={noop} rewind={{ ready: true } as never} />;
  }
  const shown = () => [...host.querySelectorAll<HTMLElement>("[data-timeline-row]")]
    .filter((row) => [...row.querySelectorAll("button")].some((button) => button.textContent === "ここからやり直す")).map((row) => row.dataset.timelineRow);
  const works = () => run.log.filter((row) => { try { return !!rewindRun(office, run, row.id, 5000, "ja"); } catch { return false; } }).map((row) => row.id);
  try {
    await act(async () => root.render(<Desk />));
    expect(shown()).toEqual(run.log.map((row) => row.id));
    expect(shown()).toEqual(works());
    // 移し終えると、上限を超えた3行は、次の発言で本体を離れる
    // 同じ数ずつ増える会話でも、移し終えるたびに外す
    for (const next of [MAX_LOG + 3, MAX_LOG + 6]) {
      await act(async () => { await moveOlder(office.id, run.log); });
      expect(works()).toHaveLength(MAX_LOG);
      expect(shown()).toEqual(works());
      run = { ...run, log: trimMoved(office.id, [...run.log, ...rows(next, 3)]) };
      expect(run.log).toHaveLength(MAX_LOG + 3);
      await act(async () => root.render(<Desk />));
    }
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
