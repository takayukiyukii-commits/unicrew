import { agentName } from "./office/agents";
import { sameTarget, targetOf, type RoutineTarget } from "./routine-target";
import type { Office, Staff } from "./office/types";

export type StaffTerminal = {
  main?: true;
  target: RoutineTarget;
  createdAt: number;
  staffId: string;
  staffName: string;
};

export type SelectTerminal = (owner: StaffTerminal | null) => boolean;
export type QuoteTerminal = (owner: StaffTerminal, text: string) => boolean;

// 担当の改名で端末を作り直さない。別の会話、フォルダの往復、ブランチの変更では分ける。
export function sameStaffTerminal(a: StaffTerminal, b: StaffTerminal) {
  return a.main === b.main && a.createdAt === b.createdAt && a.staffId === b.staffId && sameTarget(a.target, b.target);
}

export function staffTerminal(office: Office, staff: Staff): StaffTerminal | null {
  return staff.lead ? null : conversationTerminal(office, staff);
}

export function conversationTerminal(office: Office, staff: Staff): StaffTerminal | null {
  const target = targetOf(office);
  if (!target) return null;
  return { ...(staff.lead ? { main: true as const } : {}), target, createdAt: office.createdAt, staffId: staff.id, staffName: agentName(office, staff) };
}

export function resolveStaffTerminal(expected: StaffTerminal, offices: Office[]) {
  const matching = offices.filter((o) => o.id === expected.target.id);
  if (matching.length !== 1) return null;
  const people = matching[0].staff.filter((s) => s.id === expected.staffId);
  if (people.length !== 1) return null;
  const actual = conversationTerminal(matching[0], people[0]);
  return actual && sameStaffTerminal(expected, actual) ? actual : null;
}

export function currentStaffTerminal(expected: StaffTerminal, offices: Office[]) {
  return !!resolveStaffTerminal(expected, offices);
}
