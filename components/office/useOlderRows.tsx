"use client";

import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState, type RefObject } from "react";
import { allOlder, movedCount, OLDER_MOVED, olderRows } from "@/lib/office/older-rows";
import { FIND_MOVE, FIND_OPEN } from "@/lib/office/thread-find";
import { useOfficeT } from "@/lib/office/i18n";
import { showToast } from "@/lib/toast";
import type { BossMessage } from "@/lib/office/types";

const PAGE = 100;
const none: BossMessage[] = [];
interface State { office: string; rows: BossMessage[]; more: boolean; loading: boolean; kept: boolean; /** 読めなかった。本人が押すまで、自分では読み直さない */ failed: boolean }
/** 先頭の行に前の行の鍵があれば、読む前から「前がある」。読めなければ、押したときに知らせる。 */
const start = (office: string, first?: BossMessage): State => ({ office, rows: none, more: !!first?.after, loading: false, kept: false, failed: false });
/** 最新への追従を止めて、いまの位置を覚える。 */
function holdPlace(view: RefObject<HTMLDivElement | null>) {
  const node = view.current;
  node?.dispatchEvent(new Event(FIND_MOVE));
  return node && { height: node.scrollHeight, top: node.scrollTop };
}
/** 移せなかった知らせは、会話ごとに1回だけ出す。 */
const told = new Set<string>();

/**
 * 長い会話の古い行を、さかのぼったときだけ読む。最初に描くのは本体の行だけなので、開く速さは会話の長さで変わらない。
 * 読んだ後は、本体から移った行もここで受けて、読んでいる途中で消えないようにする。
 */
export function useOlderRows(officeId: string, log: BossMessage[], view: RefObject<HTMLDivElement | null>) {
  const { t } = useOfficeT();
  const [held, setState] = useState<State>(() => start(officeId, log[0]));
  // 移した行の数は、描くたびに数え直す（movedCount）。これは、移し終えたときに描き直すだけの物
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const top = log[0], first = top?.id;
  const state = held.office === officeId ? held : start(officeId, top);
  const before = useRef({ officeId, log });
  const place = useRef<{ height: number; top: number } | null>(null);
  const live = useRef({ officeId, top, state, log });
  useLayoutEffect(() => { live.current = { officeId, top, state, log }; });

  const peek = useCallback((office: string, row: BossMessage | undefined) => {
    if (row?.after) return;
    void olderRows(office, row, 0).then(({ more }) => {
      if (live.current.officeId === office) setState((cur) => cur.office === office && cur.rows.length ? cur : { ...start(office), more });
    }, () => { /* つながりの無い会話は、移した行も無い */ });
  }, []);

  useLayoutEffect(() => {
    const old = before.current;
    before.current = { officeId, log };
    if (old.officeId !== officeId || old.log[0]?.id === first) return;
    const at = old.log.findIndex((row) => row.id === first);
    if (at > 0) {
      const gone = old.log.slice(0, at);
      setState((cur) => {
        const base = cur.office === officeId ? cur : start(officeId, log[0]);
        return base.rows.length ? { ...base, rows: [...base.rows, ...gone] } : { ...base, more: true };
      });
    } else {
      // 巻き戻し・取り消し・読み直しでは、つながりを作り直す。
      setState(start(officeId, log[0]));
      peek(officeId, log[0]);
    }
  }, [officeId, log, first, peek]);
  useEffect(() => { peek(officeId, live.current.top); }, [officeId, peek]);

  const load = useCallback(async (every = false) => {
    const { officeId: office, top: head, state: cur } = live.current;
    if (!cur.more || cur.loading) return;
    setState((s) => s.office === office ? { ...s, loading: true, failed: false } : s);
    try {
      const row = cur.rows[0] ?? head;
      const page = every ? { rows: await allOlder(office, row), more: false } : await olderRows(office, row, PAGE);
      const now = live.current;
      if (now.officeId !== office || (now.state.rows[0] ?? now.top)?.id !== row?.id) {
        return setState((s) => s.office === office ? { ...s, loading: false } : s);
      }
      place.current = holdPlace(view);
      setState((s) => s.office === office ? { ...s, rows: [...page.rows, ...s.rows], more: page.more, loading: false } : s);
    } catch {
      setState((s) => s.office === office ? { ...s, loading: false, failed: true } : s);
      showToast(t("older.readFailed"), "error");
    }
  }, [t, view]);
  // 上に行が増えても、読んでいる所を動かさない。
  useLayoutEffect(() => {
    const node = view.current, at = place.current;
    place.current = null;
    if (node && at) node.scrollTop = at.top + node.scrollHeight - at.height;
  }, [state.rows, view]);

  useEffect(() => {
    const owner = view.current?.ownerDocument.defaultView ?? window;
    const find = (event: Event) => { if ((event as CustomEvent).detail?.log === view.current) void load(true); };
    const result = (event: Event) => {
      const { officeId: office, ok } = (event as CustomEvent<{ officeId: string; ok: boolean }>).detail;
      if (office !== officeId) return;
      redraw();
      setState((s) => s.office === office && s.kept === !ok ? s : { ...(s.office === office ? s : start(office, live.current.top)), kept: !ok });
      if (ok || told.has(office)) return;
      told.add(office);
      showToast(t("older.kept"), "error");
    };
    owner.addEventListener(FIND_OPEN, find);
    window.addEventListener(OLDER_MOVED, result);
    return () => { owner.removeEventListener(FIND_OPEN, find); window.removeEventListener(OLDER_MOVED, result); };
  }, [officeId, load, t, view]);

  return { rows: state.rows, more: state.more, loading: state.loading, kept: state.kept, failed: state.failed, load,
    /** 本体に残っているが、移し終えた行の数。ここまでの行からは、やり直せない */ moved: movedCount(officeId, log) };
}

/** 会話のいちばん上に置く。上まで読み進めると自分で続きを読み、ボタンでも読める。 */
export function OlderRowsButton({ older, view }: { older: ReturnType<typeof useOlderRows>; view: RefObject<HTMLDivElement | null> }) {
  const { t } = useOfficeT();
  const mark = useRef<HTMLDivElement>(null);
  const { more, loading, kept, failed, load, rows } = older;
  useEffect(() => {
    const node = mark.current, root = view.current;
    if (!more || loading || failed || !node || !root || typeof IntersectionObserver !== "function") return;
    const watch = new IntersectionObserver((seen) => { if (seen.some((entry) => entry.isIntersecting)) void load(); }, { root, rootMargin: "300px 0px 0px" });
    watch.observe(node);
    return () => watch.disconnect();
  }, [more, loading, failed, load, view, rows]);
  if (!more && !kept) return null;
  return <div ref={mark} data-older-rows="" className="flex flex-col items-center gap-1 py-2 text-xs">
    {kept && <p role="status">{t("older.kept")}</p>}
    {more && <button type="button" className="underline disabled:opacity-60" disabled={loading} aria-busy={loading}
      onClick={() => void load()}>{t(loading ? "older.loading" : "older.open")}</button>}
  </div>;
}
