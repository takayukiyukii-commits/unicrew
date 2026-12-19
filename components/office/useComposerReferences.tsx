"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { FileText, Folder, BookOpen } from "lucide-react";
import { insertReference, referenceAt, referenceChoices, type ReferenceEntry, type ReferenceList } from "@/lib/office/composer-reference";
import { useOfficeT } from "@/lib/office/i18n";
import { isTauri, referenceNames } from "@/lib/tauri";
import { useProjectNames } from "../useProjectNames";
import { skillsForMenu } from "@/lib/office/skill-menu";
import { projectRoot } from "@/lib/project-preferences";
import { useSkillRules } from "@/lib/use-skill-rules";
import { showToast } from "@/lib/toast";
import { cutDraft, draftLimit } from "@/lib/office/prompt-link";
import type { Office, Staff } from "@/lib/office/types";
import { useCodexPlace } from "./useModelCatalog";

interface Input {
  box: RefObject<HTMLTextAreaElement | null>;
  office: Office;
  staff?: Staff;
  value: string;
  setValue: (value: string) => void;
}

export function useComposerReferences({ box, office, staff, value, setValue }: Input) {
  const { t } = useOfficeT();
  const uid = useId();
  const workspace = office.workspace;
  const provider = staff?.provider ?? "";
  const { disabled } = useSkillRules(projectRoot(office),office);
  const inWsl = useCodexPlace(provider === "codex") !== undefined;
  const scope = JSON.stringify([office.id, workspace, office.folderVisit, staff?.id, provider]);
  const [cursor, setCursor] = useState<{ scope: string; text: string; caret: number }>();
  const [result, setResult] = useState<{ key: string; list?: ReferenceList }>();
  const [index, setIndex] = useState(0);
  const pending = useRef<{ scope: string; text: string; caret: number } | null>(null);
  const composing = useRef(false);
  const cut = useRef(false);
  const active = cursor?.scope === scope && cursor.text === value && workspace && isTauri()
    ? referenceAt(value, cursor.caret, provider) : undefined;
  const directory = active?.directory;
  const kind = active?.kind;
  const key = active ? JSON.stringify([scope, kind, directory]) : undefined;
  const loaded = result?.key === key ? result : undefined;
  // このパソコンのスキルは Windows 側のフォルダにあり、WSL の Codex からは見えない
  const list = loaded?.list && inWsl && kind !== "file"
    ? { ...loaded.list, entries: loaded.list.entries.filter((item) => item.kind !== "user") } : loaded?.list;
  const deep = kind === "file" && !directory && active?.query && active.query.length <= 256 ? active.query : undefined;
  const more = useProjectNames("reference", workspace, deep, scope);
  const rows = active?.kind === "file"
    ? referenceChoices(list ?? {entries:[],truncated:false}, active, more.data?.paths)
    : active && list ? referenceChoices(skillsForMenu(list, disabled), active) : [];
  const selected = Math.min(index, Math.max(0, rows.length - 1));

  useEffect(() => {
    if (!workspace || !kind || directory === undefined || !key) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void referenceNames(workspace, directory, kind).then((list) => {
        if (!cancelled) setResult({ key, list: Array.isArray(list?.entries) ? list : undefined });
      }, () => {
        if (!cancelled) setResult({ key });
      });
    }, 120);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [workspace, directory, kind, key]);

  useLayoutEffect(() => {
    const move = pending.current;
    if (!move) return;
    pending.current = null;
    if (move.scope === scope && move.text === value && box.current?.ownerDocument.activeElement === box.current) {
      box.current?.setSelectionRange(move.caret, move.caret);
    }
  }, [box, value, scope, cursor]);
  useEffect(() => {
    if (rows.length) box.current?.ownerDocument.getElementById(uid + "-" + selected)?.scrollIntoView?.({ block: "nearest" });
  }, [box, uid, selected, rows.length]);

  const close = () => {
    setCursor(undefined);
    setResult(undefined);
    setIndex(0);
  };
  const sync = (el: HTMLTextAreaElement) => {
    const { value: text, selectionStart: caret } = el;
    if (composing.current || caret !== el.selectionEnd || !referenceAt(text, caret, provider)) return close();
    if (cursor?.text === text && cursor.scope === scope && cursor.caret === caret) return;
    setCursor({ scope, text, caret });
    setIndex(0);
  };
  const pick = (item: ReferenceEntry) => {
    const el = box.current;
    if (!el || !active || el.value !== value || el.selectionStart !== active.end ||
        el.selectionEnd !== active.end || el.disabled || composing.current) return close();
    const changed = insertReference(value, active, item);
    if (!changed) return showToast(t("reference.long"), "error");
    const next = { text: changed.value, caret: changed.caret, scope };
    pending.current = next;
    setValue(next.text);
    close();
    if (changed.folder) setCursor(next);
  };
  const keyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (composing.current || event.nativeEvent.isComposing || event.keyCode === 229) return true;
    // 候補を決めた Enter の押しっぱなしで、次の繰り返しが送信にならないようにする。
    if (event.key === "Enter" && event.repeat && !event.shiftKey) { event.preventDefault(); return true; }
    if (!active || event.shiftKey) return false;
    if (event.altKey) {
      if (event.key !== "Enter") return false;
      event.preventDefault();
      event.stopPropagation();
      return true;
    }
    if (!["Enter", "Tab", "ArrowDown", "ArrowUp", "Escape"].includes(event.key)) return false;
    // 読み込み中の Tab で送信ボタンへ移さない。空の一覧は閉じ、次の Tab から通常の移動に戻す。
    if (event.key === "Tab" && !rows.length && loaded && !more.pending) close();
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "Escape") close();
    else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (rows.length) setIndex((selected + (event.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length);
    } else if (rows[selected] && !event.repeat) pick(rows[selected]);
    return true;
  };
  const props = {
    "aria-autocomplete": "list" as const,
    "aria-controls": active ? uid : undefined,
    "aria-activedescendant": rows.length ? uid + "-" + selected : undefined,
    onBlur: () => { composing.current = false; close(); },
    onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) => {
      const el = event.currentTarget;
      const limit = draftLimit(value.length);
      const over = el.value.length > limit;
      // 打つたびに知らせない。減らしたら、次に切るときにまた知らせる。
      if (over && !cut.current) showToast(t("attach.limit", { n: limit.toLocaleString() }), "error");
      if (over || el.value.length < limit) cut.current = over;
      setValue(cutDraft(el.value, limit));
      sync(el);
    },
    onSelect: (event: React.SyntheticEvent<HTMLTextAreaElement>) => {
      if (active) sync(event.currentTarget);
    },
    onCompositionStart: () => { composing.current = true; close(); },
    onCompositionEnd: (event: React.CompositionEvent<HTMLTextAreaElement>) => {
      composing.current = false;
      sync(event.currentTarget);
    },
  };
  const hint = workspace && isTauri() && staff &&
    <span className="text-[11px]">{t(provider === "claude" || provider === "codex" ? "reference.hint" : "reference.files")}</span>;
  const menu = active && <div className="absolute inset-x-1 bottom-full z-30 mb-1 rounded-xl border border-slate-300 bg-white p-2 text-xs text-slate-800 shadow-lg">
    <div className="flex flex-wrap justify-between gap-1 px-2 pb-1">
      <strong className="break-all">{deep ? t("reference.named") : active.kind === "file" ? t("reference.folder", { name: active.directory || t("reference.root") })
        : t("reference.skills", { name: active.kind === "claude" ? "Claude" : "Codex" })}</strong>
      <span>{t("reference.keys")}</span>
    </div>
    <div role="listbox" id={uid} aria-label={t("reference.choices")} className="max-h-[min(26vh,13rem)] overflow-y-auto">
      {rows.map((item, n) => {
        const Icon = item.kind === "directory" ? Folder : item.kind === "file" ? FileText : BookOpen;
        return <button type="button" key={item.name} id={uid + "-" + n} role="option" aria-selected={n === selected}
          tabIndex={-1} onMouseDown={(event) => event.preventDefault()} onClick={() => pick(item)}
          className={"flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left " +
            (n === selected ? "bg-indigo-100 font-medium text-indigo-900" : "hover:bg-slate-100")}>
          <Icon aria-hidden size={14} className="shrink-0" />
          <bdi className="flex-1 break-all">{item.name}{item.kind === "directory" ? "/" : ""}</bdi>
          {(item.kind === "project" || item.kind === "user") && <span>{t(item.kind === "project" ? "reference.project" : "reference.user")}</span>}
        </button>;
      })}
    </div>
    {!rows.length && <p role="status" className="px-2 py-1">{t(!loaded || more.pending ? "reference.loading"
      : (!loaded.list && !more.data) || more.failed ? "reference.failed" : "reference.empty")}</p>}
    {rows.length > 0 && more.failed && <p className="px-2">{t("reference.partial")}</p>}
    {(loaded?.list?.truncated || more.data?.truncated || !!more.data?.skipped || (more.data?.paths.length ?? 0) > 12) && <p className="px-2">{t(deep ? "reference.nameLimit" : "reference.truncated")}</p>}
  </div>;
  return { props, keyDown, hint, menu, disabled };
}
