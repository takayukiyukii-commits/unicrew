import { vi } from "vitest";
import { setLocale } from "../../i18n";
import { loadSettings } from "../../storage";
import type { Why } from "../../remote/desk/contract";
import type { Thread } from "../../types";
import type { DeskSource } from "./source";
import { emptyRun, leadOf } from "../engine";
import { __resetStoreForTest, PROJECT_RUN } from "../store";
import { buildOffice, OFFICE_TEMPLATES } from "../templates";
import type { Office, OfficeInput, OfficeRun } from "../types";
import { OfficeDesk } from "./office";
import { forgetClosed } from "./rows";

export const COMMAND = "51000000-0000-4000-8000-111111111111";

export const makeOffice = (id: string, patch: Partial<Office> = {}): Office =>
  ({ ...buildOffice({ template: OFFICE_TEMPLATES[0], name: "企画", workspace: "D:/sample", now: 1 }), id, autoLevel: "ask", ...patch });

/** 端末から見える会話の試験。open は PC の画面で開いている会話、それ以外は保存した記録から読む。 */
export function deskFixture(others: Office[] = []) {
  localStorage.clear();
  setLocale("ja");
  __resetStoreForTest();
  forgetClosed();
  const office = makeOffice("open"), run = emptyRun(office), offices = [office, ...others];
  const live = new Map<string, OfficeRun>([[office.id, run]]);
  const start = vi.fn<DeskSource["start"]>(() => undefined);
  const resume = vi.fn<DeskSource["resume"]>(() => undefined);
  const assign = vi.fn<DeskSource["assign"]>(() => undefined);
  const dispatch = vi.fn<(input: OfficeInput) => boolean>(() => true);
  const answer = vi.fn<(text: string, askId: string) => boolean>(() => true);
  const past: Thread[] = [], state = { ready: true, settled: true, control: true, askOnly: false, blocked: undefined as Why | undefined };
  const source: DeskSource = {
    list: () => offices, past: () => past, open: () => office, settings: loadSettings, running: () => 0, settled: () => state.settled,
    chat: (item) => {
      const current = live.get(item.id);
      return current ? { office: item, run: current, ready: () => state.ready, dispatch, answer } : undefined;
    },
    blocked: () => state.blocked, start, resume, assign,
  };
  const desk = new OfficeDesk(() => source, () => state.control, () => state.askOnly);
  const lead = leadOf(office)!, member = office.staff.find((staff) => !staff.lead)!;
  const save = (item: Office, next: OfficeRun) => localStorage.setItem(PROJECT_RUN + item.id, JSON.stringify(next));
  return { office, run, offices, past, live, start, resume, assign, dispatch, answer, state, source, desk, lead, member, save };
}
