/**
 * 「前のチャット」で、OpenCode が「外へ送ってよいか」を聞いた依頼を覚える。
 * 聞かれた依頼には、呼び出し側がその場で印を付ける（ほかの AI への引き継ぎ・参照に入れない）。印は会話と一緒に保存されるので、
 * 答えないままアプリを終了しても残る。印を外すのは、利用者が許したときだけ。
 * 依頼は発言の番号で数え、確認ごとに、聞いた時点の番号を覚える（同じ AI が次の依頼を受け取っても取り違えない）。
 */
export function createLeaveAsks() {
  /** 接続の番号 → いま渡している依頼（利用者の発言）の番号。対応する発言が無い依頼は null。 */
  const requests = new Map<string, string | null>();
  /** 接続の番号 → 答えを待っている確認の番号 → 聞いた時点の依頼。 */
  const asked = new Map<string, Map<string, string | null>>();
  /** 答えを AI に届けている途中の確認。届け終わるまでに同じ確認がもう一度届いても、聞き直しとは数えない。 */
  const settling = new Set<string>();
  /** 断った依頼と、答えないまま AI を止めた依頼。あとで別の確認を許しても、印は外さない。 */
  const refused = new Set<string>();
  const key = (sid: string, id: string) => `${sid}\n${id}`;
  const waitingFor = (request: string) => [...asked.values()].some((waiting) => [...waiting.values()].includes(request));
  return {
    /** この接続にいま渡している依頼。会議の続きや審判への依頼のように、対応する利用者の発言が無いときは null。 */
    assign(sid: string, request: string | null) { requests.set(sid, request); },
    /**
     * 聞いた。印を付ける依頼を返す（対応する発言が無い・同じ確認がもう一度届いただけなら null）。
     * marked は、その依頼にもう印が付いているか。前から付いている印（前に断った・前回は答えないまま終わった）は、あとで許しても外さない。
     */
    ask(sid: string, id: string, marked: (request: string) => boolean): string | null {
      const waiting = asked.get(sid) ?? new Map<string, string | null>();
      asked.set(sid, waiting);
      if (waiting.has(id) || settling.has(key(sid, id))) return null;
      const request = requests.get(sid) ?? null;
      if (request && !waitingFor(request) && marked(request)) refused.add(request);
      waiting.set(id, request);
      return request;
    },
    /**
     * 利用者の答えを AI に渡し終えた。許した答えが届いたときだけ、印を外してよい依頼を返す。
     * denied は、断った・答えが AI に届かなかった。
     * 断ったとき、届かなかったとき、同じ依頼の別の確認がまだ答えを待っているとき、前に断った依頼のときは null（印を残す）。
     */
    answer(sid: string, id: string, denied: boolean): string | null {
      const waiting = asked.get(sid);
      const request = waiting?.get(id) ?? null;
      if (waiting?.delete(id)) settling.add(key(sid, id));
      if (!request) return null;
      if (denied) refused.add(request);
      return refused.has(request) || waitingFor(request) ? null : request;
    },
    /** この接続に、まだ答えていない確認があるか。 */
    waiting(sid: string) { return (asked.get(sid)?.size ?? 0) > 0; },
    /** 答えを AI に届け終えた（届かなかったときも呼ぶ）。 */
    settled(sid: string, id: string) { settling.delete(key(sid, id)); },
    /** AI を止めた。答えていない確認の依頼は、断ったものとして扱う（印を残す）。 */
    close(sid: string) {
      for (const request of asked.get(sid)?.values() ?? []) if (request) refused.add(request);
      asked.delete(sid);
      for (const item of settling) if (item.startsWith(`${sid}\n`)) settling.delete(item);
    },
  };
}
