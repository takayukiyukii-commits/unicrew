"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { draftLimit } from "@/lib/office/prompt-link";
import { commandInput, type ComposerCommand } from "@/lib/office/composer-command";
import { skillQuery, slashSkills } from "@/lib/office/skill-menu";
import { useOfficeT } from "@/lib/office/i18n";
import type { ReferenceEntry, ReferenceList } from "@/lib/office/composer-reference";
import { showToast } from "@/lib/toast";
import { isTauri, referenceNames } from "@/lib/tauri";

interface Options {
  text: string;
  box: RefObject<HTMLTextAreaElement | null>;
  model?: (body: string) => void;
  side?: (body: string) => void;
  clear?: (body: string) => void;
  compact?: (body: string) => void;
  goal?: (body: string) => void;
  skills?: {
    workspace?: string | null; provider?: string; enabled: boolean; disabled: string[] | null;
    key: string; select: (value: string) => void;
  };
  onlySkills?: boolean;
}

export function useComposerCommands({ text, box, model, side, clear, compact, goal, skills, onlySkills }: Options) {
  const { t } = useOfficeT();
  const id = useId();
  const current = onlySkills ? undefined : commandInput(text);
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(0);
  const composing = useRef(false);
  const blurred = useRef<string | null>(null);
  const [loaded, setLoaded] = useState<{ key: string; list?: ReferenceList }>();
  const workspace = skills?.workspace;
  const provider = skills?.provider;
  const query = skillQuery(text, !!skills?.enabled && !!skills.disabled && !!workspace && isTauri(), provider);
  const key = open && query !== undefined ? JSON.stringify([skills?.key, workspace, provider]) : undefined;
  useEffect(() => {
    if (!key || !workspace || (provider !== "claude" && provider !== "codex")) return;
    let canceled = false;
    const timer = setTimeout(() => {
      void referenceNames(workspace, "", provider).then((list) => {
        if (!canceled) setLoaded({ key, list: Array.isArray(list?.entries) ? list : undefined });
      }, () => { if (!canceled) setLoaded({ key }); });
    }, 120);
    return () => { canceled = true; clearTimeout(timer); };
  }, [workspace, provider, key]);
  const result = key && loaded?.key === key ? loaded : null;
  const pending = !!key && !result;
  const suggestions = result?.list && skills ? slashSkills(result.list, skills.disabled, query) : [];
  const rows: (ComposerCommand | ReferenceEntry)[] = [
    ...(current?.selecting && open ? current.choices : []),
    ...suggestions,
  ];
  const selected = Math.min(index, Math.max(0, rows.length - 1));
  const handlers = { model, clear, compact, goal, side, btw: side };
  const label = { model: "command.model", clear: "command.clear", compact:"command.compact", goal:"command.goal", side: "command.side", btw: "command.side" } as const;
  const blocked = (command: ComposerCommand) => t(command === "model" ? "command.noModel"
    : command === "goal" ? "goal.notReady" : command === "compact" ? "compact.notReady" : command === "clear" ? "command.noClear" : "command.noSide");
  const pick = (command: ComposerCommand | ReferenceEntry) => {
    const el = box.current;
    if (composing.current || !el || el.value !== text || el.disabled) return;
    if (typeof command !== "string") {
      if (!skills || !suggestions.includes(command) || query === undefined) return;
      const next = text.slice(0, text.length - query.length - 1) + "$" + command.name + " ";
      if (next.length > draftLimit(text.length)) return showToast(t("reference.long"), "error");
      setOpen(false);
      setLoaded(undefined);
      skills.select(next);
      el.focus();
      return;
    }
    if (!current) return;
    const handle = handlers[command];
    if (!handle) return showToast(blocked(command), "error");
    setOpen(false);
    handle(current.body);
  };
  // クリック、修正、記録して送る経路でも操作名を AI への依頼にしない。
  const intercept = () => {
    if (!current) {
      // 送信ボタンに移った直前の候補を、確定した本文と間違えない。
      if (!open && query !== undefined && blurred.current === text) {
        blurred.current = null;
        box.current?.focus();
        setOpen(true);
        return true;
      }
      if (suggestions.length === 1) pick(suggestions[0]);
      return pending || suggestions.length > 0;
    }
    if (current.choices.length === 1) pick(current.choices[0]);
    else {
      box.current?.focus();
      setOpen(true);
    }
    return true;
  };
  const sync = (el: HTMLTextAreaElement) => {
    blurred.current = null;
    setIndex(0);
    setOpen(!composing.current && el.selectionStart === el.value.length);
  };
  const keyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.shiftKey || composing.current || event.nativeEvent.isComposing || event.keyCode === 229) return false;
    if (!rows.length && !(pending && ["Tab", "Enter", "Escape"].includes(event.key))) return false;
    if (!["Enter", "Tab", "ArrowDown", "ArrowUp", "Escape"].includes(event.key)) return false;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "Escape") { blurred.current = null; setOpen(false); }
    else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const next = (selected + (event.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length;
      setIndex(next);
      box.current?.ownerDocument.getElementById(id + "-" + next)?.scrollIntoView?.({ block: "nearest" });
    } else if (rows.length && !event.repeat && !event.altKey) pick(rows[selected]);
    return true;
  };
  const menu = (rows.length > 0 || pending) && (
    <div className="absolute inset-x-1 bottom-full z-30 mb-1 rounded-xl border border-slate-300 bg-white p-2 text-xs text-slate-800 shadow-lg">
      <div className="flex flex-wrap justify-between gap-1 px-2 pb-1">
        <strong>{t("command.title")}</strong>
        <span>{t("command.keys")}</span>
      </div>
      <div id={id} role="listbox" aria-label={t("command.title")} className="max-h-[min(28vh,15rem)] overflow-y-auto">
        {rows.map((command, n) => (
          <button type="button" role="option" key={typeof command === "string" ? command : "$" + command.name} id={id + "-" + n}
            tabIndex={-1} aria-selected={selected === n} aria-disabled={typeof command === "string" && !handlers[command]}
            onMouseDown={(event) => event.preventDefault()} onClick={() => pick(command)}
            className={"flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left " +
              (n === selected ? "bg-indigo-100 text-indigo-900" : "hover:bg-slate-100")}>
            {typeof command === "string" ? <>
              <code className="w-16 shrink-0 font-bold">/{command}</code>
              <span>{handlers[command] ? t(label[command]) : blocked(command)}</span>
            </> : <>
              <code className="min-w-0 flex-1 break-all font-bold">/{command.name}</code>
              <span className="max-w-[50%] [overflow-wrap:anywhere]">{t("skills.suggest")}</span>
            </>}
          </button>
        ))}
      </div>
      {pending && <p role="status" className="px-2">{t("reference.loading")}</p>}
      {result && !result.list && <p role="status" className="px-2">{t("reference.failed")}</p>}
    </div>
  );
  const aria = rows.length ? { "aria-controls": id, "aria-activedescendant": id + "-" + selected } : {};
  return { menu, aria, keyDown, sync, intercept, active: !!current || suggestions.length > 0 || pending,
    blur: () => { blurred.current = pending || suggestions.length ? text : null; composing.current = false; setOpen(false); setLoaded(undefined); },
    start: () => { composing.current = true; setOpen(false); },
    end: (el: HTMLTextAreaElement) => { composing.current = false; sync(el); } };
}
