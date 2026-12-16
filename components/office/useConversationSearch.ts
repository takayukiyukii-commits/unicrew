import { useEffect, useMemo, useRef, useState } from "react";
import { MIN_BODY_QUERY, searchBodies, type BodyCache, type BodyResult, type SearchTarget } from "@/lib/office/conversation-search";

const none: BodyResult = { hits: new Map(), unreadable: 0 };
const start = { ...none, query: "", done: true };
const WAIT_MS = 250;

/** ほかの会話の本文を、打つ手が止まってから探す。前の言葉の結果は、打ち直した時点で出さない。 */
export function useConversationSearch(targets: SearchTarget[], query: string) {
  const [found, setFound] = useState(start);
  const cache = useRef<BodyCache>(new Map());
  const enabled = query.length >= MIN_BODY_QUERY && targets.length > 0;
  // 返信中の描き直しでは、探し直さない。
  const key = JSON.stringify(targets.map(({ office, stamp }) => [office.id, stamp]));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const stable = useMemo(() => targets, [key]);
  useEffect(() => {
    if (!query) {
      cache.current.clear();
      setFound(start);
    }
    if (!enabled) return;
    const stop = new AbortController();
    const timer = setTimeout(() => {
      void searchBodies({ targets: stable, needle: query, cache: cache.current, signal: stop.signal,
        // 記録が変わって探し直すときは、終わるまで前の結果を残す。
        progress: (part) => setFound((prev) => prev.query === query && prev.done ? prev : { ...part, query, done: false }),
      }).then((all) => { if (all) setFound({ ...all, query, done: true }); });
    }, WAIT_MS);
    return () => { stop.abort(); clearTimeout(timer); };
  }, [stable, query, enabled]);
  const current = enabled && found.query === query;
  return { ...(current ? found : none), searching: enabled && !(current && found.done) };
}
