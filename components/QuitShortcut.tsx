"use client";

import { SettingRow } from "@/components/SettingsLayout";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "@/lib/i18n";
import { showToast } from "@/lib/toast";
import { answerTrayQuit, isTauri, listenTrayQuit } from "@/lib/tauri";
import { quitFromShortcut } from "@/lib/attention";
import { askUser } from "@/lib/ask-user";
import { recording } from "@/lib/page-recording";
import { localReview, reviewWork, riskLines } from "@/lib/quit-review";
import { makeQuitShortcutHandler, quitMode, type QuitHint, type QuitMode, type QuitRisk } from "@/lib/quit-shortcut";
import { shortcutSystem, type ShortcutSystem } from "@/lib/shortcuts";

const shortcut = (system: ShortcutSystem) => system === "mac" ? "⌘Q" : "Ctrl+Q";

export function QuitSetting({ value, change }: { value?: QuitMode; change: (value?: QuitMode) => void }) {
  const { t } = useTranslation();
  const key = useMemo(() => shortcut(shortcutSystem()), []);
  return <SettingRow item="confirmQuit">
    <span className="font-medium">{t("settingsItem.confirmQuit")} · <kbd>{key}</kbd></span>
    <select data-testid="setting-confirmQuit" value={quitMode(value)} className="max-w-full rounded-lg bg-[var(--color-bg)] px-2 py-2"
      onChange={(e) => {
        const mode = quitMode(e.target.value);
        change(mode === "hold" ? undefined : mode);
      }}>
      {(["hold", "double-click", "direct"] as const).map((id) => <option key={id} value={id}>{t("quit." + id)}</option>)}
    </select>
  </SettingRow>;
}

function unavailable() {
  return document.visibilityState !== "visible" || !document.hasFocus() ||
    document.activeElement?.closest('[data-key-region="terminal"],.xterm,[data-record-shortcut]') ||
    Array.from(document.querySelectorAll('dialog[open],[role="dialog"],[role="alertdialog"],[role="menu"],[data-decision="permission"],[data-decision="approval"]'))
      .some((el) => el.getClientRects().length > 0);
}

// 確認の窓を閉じた直後は、まだこの窓に戻りきっていないことがある。
async function focusBack() {
  for (let n = 0; n < 30 && !document.hasFocus(); n++) await new Promise((done) => setTimeout(done, 50));
}

export function QuitShortcut({ enabled, mode, system }: { enabled: boolean; mode?: QuitMode; system: ShortcutSystem }) {
  const { t } = useTranslation();
  const [hint, setHint] = useState<QuitHint | null>(null);
  const waiting = useRef(false);
  const message = useRef<HTMLDivElement>(null);
  const text = useRef(t);
  text.current = t;
  // 通知領域の「終了」と、常駐を切った人の×。どの画面でも、窓が隠れていても答える（確認の窓は PC 側が出す）。
  useEffect(() => {
    if (!isTauri()) return;
    let gone = false;
    let off: (() => void) | undefined;
    const answer = async (id: number, closing: boolean) => {
      try {
        // 録画中の×は録画の側が止めて知らせる。ここでも聞くと、確認が二重になる。
        if (closing && recording.holdsClose()) return await answerTrayQuit(id, null, true);
        const { risks, saving } = await reviewWork();
        if (gone) return;
        const t = text.current;
        // 途切れるものが無い×は、資料の別窓を残してこの窓だけを閉じる。聞いたときは全部終えるので、別窓も伝える。
        const alone = closing && !saving && risks.every((risk) => risk === "preview");
        const lines = alone ? "" : [saving && t("quit.savingRisk"), riskLines(risks, t)].filter(Boolean).join("\n");
        await answerTrayQuit(id, lines ? { body: lines + "\n\n" + t("quit.confirm"), ok: t("quit.go"), cancel: t("quit.stay") } : null);
      } catch (error) {
        // 返事ができなくても、PC 側が少し待ってから自分で確認を出す。
        console.warn("終了の確認に答えられませんでした", error);
      }
    };
    void listenTrayQuit((id, closing) => void answer(id, closing)).then((stop) => { if (gone) stop(); else off = stop; })
      .catch((error) => console.warn("通知領域の終了を受け取れません", error));
    return () => { gone = true; off?.(); };
  }, []);
  useLayoutEffect(() => {
    const el = message.current;
    if (!hint || !el) return;
    // 通知は画面の幅によって上端、下端、作業欄の中のいずれにも出る。
    // その時点の通知と入力欄の間に、キーの案内が入る場所を選ぶ。
    function place() {
      if (!el) return;
      const box = el.getBoundingClientRect();
      const areas = Array.from(document.querySelectorAll("[data-notice-host],[data-chat-composer]"))
        .map((area) => area.getBoundingClientRect())
        .filter((r) => r.height && r.width && r.left < box.right && r.right > box.left)
        .sort((a, b) => a.top - b.top);
      let start = 8;
      let space = 0;
      let top = 8;
      for (const area of [...areas, { top: window.innerHeight, bottom: window.innerHeight }]) {
        const end = Math.min(window.innerHeight, area.top) - 8;
        if (end - start > space) {
          space = end - start;
          top = start + Math.max(0, (space - box.height) / 2);
        }
        start = Math.max(start, area.bottom + 8);
      }
      el.style.top = Math.round(top) + "px";
    }
    const observer = new ResizeObserver(place);
    const watch = () => {
      observer.disconnect();
      observer.observe(el);
      document.querySelectorAll("[data-notice-host],[data-chat-composer]").forEach((item) => observer.observe(item));
      place();
    };
    watch();
    const changes = new MutationObserver(watch);
    changes.observe(document.body, { childList: true, subtree: true });
    window.addEventListener("resize", place);
    return () => {
      observer.disconnect();
      changes.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [hint]);

  useLayoutEffect(() => {
    if (!enabled || !isTauri()) return;
    let alive = true;
    let generation = 0;
    async function request() {
      if (waiting.current || !alive || unavailable()) return;
      if (localReview().saving) return showToast(t("quit.saving"));
      waiting.current = true;
      const latest = ++generation;
      try {
        const review = await quitFromShortcut();
        if (!alive || generation !== latest || unavailable()) return;
        if (!review) throw Error("QUIT_REVIEW");
        const local = localReview();
        if (local.saving) return showToast(t("quit.saving"));
        const risks = new Set<QuitRisk>([...local.risks, ...review]);
        if (risks.size) {
          const sure = await askUser(riskLines([...risks], t) + "\n\n" + t("quit.confirm"), { ok: t("quit.go"), cancel: t("quit.stay") });
          if (!sure) return;
          await focusBack();
        }
        if (!alive || unavailable()) return;
        const current = localReview();
        if (current.saving || current.risks.some((v) => !risks.has(v))) return showToast(t("quit.changed"));
        if (await quitFromShortcut(review)) showToast(t("quit.changed"));
      } catch (error) {
        console.warn("終了キーの確認を完了できませんでした", error);
        if (alive) showToast(t(String(error).includes("QUIT_WRITING") ? "quit.saving" : "quit.failed"), "error");
      } finally { waiting.current = false; }
    }
    const handler = makeQuitShortcutHandler({ system, mode: quitMode(mode), notify: setHint, quit: () => void request() });
    const reset = () => { generation++; handler.reset(); };
    const onKey = (event: KeyboardEvent) => {
      if (!event.isTrusted || (event.target instanceof Element && event.target.closest('[data-key-region="terminal"],.xterm')) ||
          (event.key.toLowerCase() === "q" && unavailable())) return reset();
      if (waiting.current && event.type === "keydown" && !event.repeat) return reset();
      handler.handle(event);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("keyup", onKey);
    document.addEventListener("pointerdown", reset, true);
    document.addEventListener("compositionstart", reset);
    document.addEventListener("visibilitychange", reset);
    window.addEventListener("blur", reset);
    return () => {
      alive = false;
      reset();
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("keyup", onKey);
      document.removeEventListener("pointerdown", reset, true);
      document.removeEventListener("compositionstart", reset);
      document.removeEventListener("visibilitychange", reset);
      window.removeEventListener("blur", reset);
    };
  }, [enabled, mode, system, t]);

  if (!enabled || !hint) return null;
  return <div ref={message} role="status" data-quit-hint={hint}
    className="pointer-events-none fixed left-1/2 top-14 z-[100] w-max max-w-[calc(100vw-24px)] -translate-x-1/2 rounded-xl bg-[var(--color-text)] px-4 py-2 text-center text-sm text-[var(--color-surface)] shadow-md [overflow-wrap:anywhere]">
    {t("quit." + hint + "Hint", { key: shortcut(system) })}
  </div>;
}
