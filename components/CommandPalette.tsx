"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChevronRight, Search } from "lucide-react";
import clsx from "clsx";
import { fuzzyFilter, type FuzzyMatch } from "@/lib/fuzzy";
import { commandSearchText, type Command } from "@/lib/commands";
import { useTranslation } from "@/lib/i18n";

interface Props {
  open: boolean;
  onClose: () => void;
  /** 表示時点で評価される（毎回 fresh） */
  commands: Command[];
}

function HighlightedLabel({
  text,
  positions,
  offset = 0,
}: {
  text: string;
  positions: number[];
  offset?: number;
}) {
  if (!positions.length) return <>{text}</>;
  const set = new Set(positions.map((p) => p - offset));
  return (
    <>
      {Array.from(text).map((ch, i) => (
        <span
          key={i}
          className={clsx(
            set.has(i) && "text-[var(--color-panel-accent)] font-semibold",
          )}
        >
          {ch}
        </span>
      ))}
    </>
  );
}

export function CommandPalette({ open, onClose, commands }: Props) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  // 開いた直後の入力や Esc も、背後の画面に渡さない。
  useLayoutEffect(() => {
    if (open) {
      setQuery("");
      setActive(0);
      inputRef.current?.focus({ preventScroll: true });
    }
  }, [open]);

  const filtered = useMemo(() => {
    const enabled = commands.filter((c) => c.enabled !== false);
    if (!query.trim()) {
      return enabled.filter((cmd) => !cmd.searchOnly).map((cmd) => ({
        item: cmd,
        match: { score: 0, positions: [] } as FuzzyMatch,
      }));
    }
    return fuzzyFilter(enabled, query, commandSearchText);
  }, [commands, query]);

  // active を範囲内に
  useEffect(() => {
    if (active >= filtered.length) setActive(Math.max(0, filtered.length - 1));
  }, [filtered.length, active]);

  // active 行を可視範囲にスクロール
  useEffect(() => {
    if (!open || !listRef.current) return;
    const el = listRef.current.querySelector<HTMLElement>(
      `[data-cmd-index="${active}"]`,
    );
    if (el) {
      el.scrollIntoView({ block: "nearest" });
    }
  }, [active, open]);

  if (!open) return null;

  const runAt = (index: number) => {
    const target = filtered[index];
    if (!target) return;
    onClose();
    // Promise を捨てる（エラーは各 run 側で処理する想定）
    Promise.resolve(target.item.run()).catch((e) => {
      console.error("[command]", target.item.id, e);
    });
  };

  return (
    <div
      className="fixed inset-0 z-[60] flex items-start justify-center bg-black/40 p-4 pt-[15vh]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      role="dialog"
      aria-modal="true"
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          onClose();
        } else if (e.key === "Tab") {
          const first = inputRef.current;
          const last = listRef.current?.lastElementChild;
          if (!filtered.length || !(last instanceof HTMLButtonElement)) {
            e.preventDefault();
            first?.focus();
          } else if (e.shiftKey && e.target === first) {
            e.preventDefault();
            last.focus();
          } else if (!e.shiftKey && e.target === last) {
            e.preventDefault();
            first?.focus();
          }
        }
      }}
      data-command-palette
      aria-label={t("palette.dialogLabel")}
    >
      <div className="w-full max-w-xl bg-[var(--color-panel,var(--color-bg))] text-[var(--color-text)] rounded-xl shadow-2xl border border-[var(--color-border)] overflow-hidden flex flex-col">
        <div className="flex items-center gap-2 px-3 py-2.5 border-b border-[var(--color-border)]">
          <Search size={15} className="text-[var(--color-secondary-text)] shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setActive((i) => Math.min(filtered.length - 1, i + 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setActive((i) => Math.max(0, i - 1));
              } else if (e.key === "Enter") {
                e.preventDefault();
                runAt(active);
              }
            }}
            placeholder={t("palette.placeholder")}
            className="flex-1 bg-transparent text-[14px] outline-none placeholder:text-[var(--color-secondary-text)]"
          />
          <kbd className="hidden md:inline-block text-[10px] px-1.5 py-0.5 rounded bg-[var(--color-surface)] border border-[var(--color-border)] text-[var(--color-secondary-text)]">
            Esc
          </kbd>
        </div>

        <div
          ref={listRef}
          className="max-h-[55vh] overflow-y-auto unicrew-scroll py-1"
        >
          {filtered.length === 0 && (
            <div className="px-4 py-8 text-center text-[12px] text-[var(--color-secondary-text)]">
              {t("palette.empty")}
            </div>
          )}
          {filtered.map(({ item, match }, idx) => {
            const Icon = item.icon;
            const isActive = idx === active;
            return (
              <button
                key={item.id}
                data-cmd-index={idx}
                onMouseEnter={() => setActive(idx)}
                onFocus={() => setActive(idx)}
                onClick={() => runAt(idx)}
                className={clsx(
                  "w-full text-left px-3 py-2 flex items-center gap-2.5",
                  isActive ? "bg-[var(--color-picked)] shadow-[inset_3px_0_var(--color-panel-accent)]" : "hover:bg-[var(--color-surface)]",
                )}
              >
                {Icon ? (
                  <Icon
                    size={15}
                    className={clsx(
                      "shrink-0",
                      isActive
                        ? "text-[var(--color-panel-accent)]"
                        : "text-[var(--color-secondary-text)]",
                    )}
                  />
                ) : (
                  <ChevronRight size={15} className="shrink-0 text-[var(--color-secondary-text)]" />
                )}
                <div className="min-w-0 flex-1">
                  <div className="text-[13px] text-[var(--color-text)] truncate">
                    <HighlightedLabel
                      text={item.label}
                      positions={match.positions}
                    />
                  </div>
                  {item.description && (
                    <div className="text-[11px] text-[var(--color-secondary-text)] truncate">
                      {item.description}
                    </div>
                  )}
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-[var(--color-surface)] text-[var(--color-secondary-text)]">
                    {item.category}
                  </span>
                  {item.shortcut && (
                    <kbd className="hidden md:inline-block text-[10px] px-1.5 py-0.5 rounded bg-[var(--color-surface)] border border-[var(--color-border)] text-[var(--color-secondary-text)]">
                      {item.shortcut}
                    </kbd>
                  )}
                </div>
              </button>
            );
          })}
        </div>

        <div className="flex items-center justify-between px-3 py-1.5 border-t border-[var(--color-border)] bg-[var(--color-surface)] text-[10.5px] text-[var(--color-secondary-text)]">
          <div className="flex items-center gap-2">
            <span>{t("palette.hint.select")}</span>
            <span>{t("palette.hint.enter")}</span>
          </div>
          <div>{t("palette.hint.count", { count: filtered.length })}</div>
        </div>
      </div>
    </div>
  );
}
