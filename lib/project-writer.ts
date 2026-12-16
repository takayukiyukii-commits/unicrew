import type { Office } from "./office/types";
import type { AppSettings } from "./types";
import { isWritingStyle, type GitWriting } from "./git-writing";
import { instructions, isWriter, type ShortWriter, type WriterField } from "./short-text";
import { readProjectRaw, saveProjectSection, sectionPreferenceKey, type ProjectTarget } from "./project-preferences";

export const writerFields = ["shortWriter", "titleWriter", "changeWriter"] as const;
export type WriterChanges = GitWriting & Partial<Record<WriterField, ShortWriter | false>> & { threadTitleInstructions?: string };

export function writerKey(folder?: string | null) {
  return sectionPreferenceKey(folder, "writer");
}

export function parseWriterChanges(raw: string | null | undefined): WriterChanges | null {
  if (raw === null) return {};
  if (!raw) return null;
  try {
    const fields: unknown = JSON.parse(raw);
    if (!fields || typeof fields !== "object" || Array.isArray(fields)) return null;
    for (const [key, value] of Object.entries(fields)) {
      if (key === "gitWritingStyle") {
        if (!isWritingStyle(value)) return null;
      } else if (key === "threadTitleInstructions" || key === "gitWritingInstructions") {
        if (instructions(value) === null) return null;
      } else if (!writerFields.some((kind) => kind === key) || (value !== false && !isWriter(value))) return null;
    }
    return fields as WriterChanges;
  } catch { return null; }
}

// 共通側で用途を明示していればそれを引き継ぐ。読み取れない指定では端末内の候補だけにする。
export function writerPatch(local: WriterChanges | null): Partial<AppSettings> {
  if (!local) return { shortWriter: undefined, titleWriter: false, changeWriter: false, threadTitleInstructions: undefined };
  const { shortWriter, ...rest } = local;
  return shortWriter === undefined ? rest : { ...rest, shortWriter: shortWriter || undefined };
}

export function effectiveWriters(settings: AppSettings, folder?: string | null): AppSettings {
  return { ...settings, ...writerPatch(parseWriterChanges(readProjectRaw(writerKey(folder)))) };
}

export function saveWriterChanges(target: ProjectTarget, offices: Office[], previous: string | null | undefined,
                                  changes: WriterChanges, repair = false) {
  return saveProjectSection("writer", parseWriterChanges, target, offices, previous, changes, repair);
}
