import type {
  ParticipantSlot,
  Provider,
  Thread,
} from "./types";
import { getCharacter } from "./characters";
import { digest } from "./storage";

/**
 * Thread から「現在の参加者リスト」を返す統一関数。
 *
 * 優先順位:
 *   1. thread.participants が定義されていればそれを返す（N-way並列）
 *   2. thread.splitMode なら splitCharacterIds から claude/codex の2人ぶんを生成（旧2way後方互換）
 *   3. それ以外は characterId で1人ぶん（単独モード）
 *
 * 単独モードでも常に1要素配列で返るため、UI/送信ロジックの分岐が単純化される。
 */
export function effectiveParticipants(thread: Thread): ParticipantSlot[] {
  if (thread.participants && thread.participants.length > 0) {
    return thread.participants;
  }
  if (thread.splitMode) {
    const claudeId = thread.splitCharacterIds?.claude ?? thread.characterId;
    const codexId = thread.splitCharacterIds?.codex ?? thread.characterId;
    return [
      { id: "claude", provider: "claude", characterId: claudeId },
      { id: "codex", provider: "codex", characterId: codexId },
    ];
  }
  const c = getCharacter(thread.characterId);
  return [
    {
      id: "single",
      provider: c?.provider ?? "claude",
      characterId: thread.characterId,
    },
  ];
}

/** 席の番号。参加者を外す・その枠の AI を替えるたびに増える（会話と一緒に保存する）。 */
export function seatOf(thread: Pick<Thread, "seats">, slotId: string): number {
  return thread.seats?.[slotId] ?? 0;
}

/** 席の番号を1つ進める。外した枠・AI を替えた枠は、前と同じ枠の番号でも別の相手として扱う。 */
export function withSeatBumped<T extends Pick<Thread, "seats">>(thread: T, slotId: string): T {
  return { ...thread, seats: { ...thread.seats, [slotId]: seatOf(thread, slotId) + 1 } };
}

/**
 * 顔ぶれの1件ぶん＝その席の名前（枠・AI・役・席の番号と、キャラクター）。
 * キャラクターも入れる：席の番号を進めない版（0.10.0）で人を入れ替えても、別の相手だと分かる。同じ枠でキャラクターだけ替えた場合も、別の相手として扱う。
 */
export function entryOf(thread: Pick<Thread, "seats">, slot: ParticipantSlot): string {
  return `${slot.id}:${slot.provider}:${slot.role ?? ""}#${seatOf(thread, slot.id)}@${slot.characterId}`;
}

/**
 * 会話の顔ぶれ（席の名前を | でつないだ1つの文字）。依頼・順番待ち・控えた結論の宛先として持ち、
 * あとから入った相手がいないかを rosterGrew で比べる（AI・席・キャラクターのどれが替わっても、別の相手）。
 * 2人から1人に減って残った人は、AI とキャラクターが同じままなら、減る前の名前（soloAs）で出す（同じ相手に届くので、止めない）。
 */
export function lineupOf(thread: Thread): string {
  const slots = effectiveParticipants(thread);
  const solo = slots.length === 1 && slots[0].id === "single" ? thread.soloAs : undefined;
  // soloAs の形は entryOf と同じ（…:AI:…#席@キャラクター）。@ の無い古い控えは、どのキャラクターとも合わないので使わない
  if (solo && solo.split(":")[1] === slots[0].provider && solo.slice(solo.indexOf("@") + 1) === slots[0].characterId) return solo;
  return slots.map((slot) => entryOf(thread, slot)).join("|");
}

/**
 * いまの顔ぶれ（now）に、前の顔ぶれ（then）にいなかった相手がいるか。人が減っただけなら false。
 * 依頼や結論は、利用者がそれを送った・控えた時にいた相手にだけ自動で渡す。あとから入った相手（替えた AI・足した人）には、利用者が選び直すまで渡さない。
 */
export function rosterGrew(then: string, now: string): boolean {
  const before = new Set(then.split("|"));
  return now.split("|").some((entry) => !before.has(entry));
}

/** 依頼を受け取る参加者（審判を除く）のうち、この AI の席の数。 */
export function seatsOfProvider(thread: Thread, provider: Provider): number {
  return effectiveParticipants(thread).filter((slot) => slot.role !== "moderator" && slot.provider === provider).length;
}

/**
 * CLI の続きの番号（codexSessionId・claudeSessionId）は、AI ごとに会話に1つしか置けない。
 * 同じ AI が2席以上いると、どの席の続きか分からなくなる。そのときは番号を持たない（次の起動は新しく始め、直近のやり取りを引き継ぐ）。
 */
function resumeIdsFor(next: ParticipantSlot[]): Pick<Thread, "codexSessionId" | "claudeSessionId"> {
  const many = (provider: Provider) => next.filter((slot) => slot.role !== "moderator" && slot.provider === provider).length >= 2;
  return { ...(many("codex") ? { codexSessionId: undefined } : {}), ...(many("claude") ? { claudeSessionId: undefined } : {}) };
}

/**
 * この席が続きから始められる CLI の会話の番号。無ければ null（新しく始めて、直近のやり取りを引き継ぐ）。
 * 続きから始めるのは、(1) 審判でない (2) この AI の席が1つだけ (3) 番号の持ち主の控え（Thread.resumeFor）が、いまの番号・いまの席の名前・この会話・
 * いまの個別の指示（manual＝この席のキャラクターに利用者が書いた指示。無ければ空）と同じ、の全部がそろう時だけ。
 * CLI の会話は、始めた時に渡した指示を持ち続ける。指示を書き換えたあとに続きから始めると、前の指示が返事に出ても、画面の側はもう前の文を知らないので見分けられない。
 * 控えの無い番号（0.10.0 が保存したもの）は、どの席の・どの指示で始めた会話かを確かめられないので使わない（更新後の最初の1回は新しく始まる）。
 */
export function resumeIdOf(thread: Thread, slot: ParticipantSlot, manual: string): string | null {
  if (slot.role === "moderator" || (slot.provider !== "codex" && slot.provider !== "claude")) return null;
  const id = slot.provider === "codex" ? thread.codexSessionId : thread.claudeSessionId;
  if (!id || seatsOfProvider(thread, slot.provider) !== 1) return null;
  const mark = thread.resumeFor?.[slot.provider];
  return mark && mark.id === id && mark.as === entryOf(thread, slot) && mark.in === thread.id && mark.manual === manualMark(manual) ? id : null;
}

/**
 * 個別の指示の印（SHA-256。先頭は印の作り方の版）。指示の文そのものは保存しない。
 * 短い印（32ビット）は、違う指示に同じ印が付くことがある（第18回監査）。作り方の違う印（前の組み立てのもの）は、どの指示とも合わない。
 */
export function manualMark(manual: string): string {
  return `s2.${digest(manual)}`;
}

/** CLI から届いた会話の番号を、この席のものとして保存する（番号と、持ち主の控えを一緒に）。id が無ければ両方消す。manual は、その CLI の会話を始めた時に渡した個別の指示。 */
export function withResumeId<T extends Thread>(thread: T, slot: ParticipantSlot, id: string | undefined, manual: string): T {
  if (slot.provider !== "codex" && slot.provider !== "claude") return thread;
  const key = slot.provider === "codex" ? "codexSessionId" : "claudeSessionId";
  return { ...thread, [key]: id, resumeFor: { ...thread.resumeFor, [slot.provider]: id ? { id, as: entryOf(thread, slot), in: thread.id, manual: manualMark(manual) } : undefined } };
}

/** 参加者数。1なら単独モード、2以上なら並列。 */
export function participantCount(thread: Thread): number {
  return effectiveParticipants(thread).length;
}

/** 並列モード（参加者2人以上）か。 */
export function isParallel(thread: Thread): boolean {
  return participantCount(thread) >= 2;
}

/**
 * session_id 文字列を生成する。
 *
 * 並列時は `${threadId}::${slotId}` 形式。
 * 単独時はthreadIdそのまま。
 *
 * 旧2way構造の slotId は "claude"/"codex" でこれは Provider と一致するので、
 * 既存の parseSid 互換コードでもそのまま動く。
 */
export function makeSlotSid(
  threadId: string,
  slotId: string,
  parallel: boolean,
): string {
  return parallel ? `${threadId}::${slotId}` : threadId;
}

/**
 * session_id 文字列を分解。
 *
 * 戻り値の slotId が null の場合は単独モード扱い。
 */
export function parseSlotSid(sid: string): {
  threadId: string;
  slotId: string | null;
} {
  const idx = sid.lastIndexOf("::");
  if (idx === -1) {
    return { threadId: sid, slotId: null };
  }
  return {
    threadId: sid.slice(0, idx),
    slotId: sid.slice(idx + 2),
  };
}

/** Thread + sid から参加者スロットを引く。 */
export function findSlot(
  thread: Thread,
  slotId: string | null,
): ParticipantSlot | null {
  const list = effectiveParticipants(thread);
  if (slotId === null) return list[0] ?? null;
  return list.find((p) => p.id === slotId) ?? null;
}

/**
 * 旧API互換：provider 指定で参加者を1つ返す。
 * 同じproviderが複数あった場合は先頭を返す。
 */
export function findSlotByProvider(
  thread: Thread,
  provider: Provider,
): ParticipantSlot | null {
  const list = effectiveParticipants(thread);
  return list.find((p) => p.provider === provider) ?? null;
}

/**
 * Thread を更新するヘルパー。participants を直接編集して
 * splitMode/splitCharacterIds との整合性を取る。
 */
export function withParticipants(
  thread: Thread,
  next: ParticipantSlot[],
): Thread {
  return {
    ...thread,
    participants: next,
    splitMode: next.length >= 2,
    // splitCharacterIds は旧UI互換のため、最初に見つかった claude / codex を反映
    splitCharacterIds: deriveSplitCharacterIds(next),
    // 2人以上の会話では、1人に減った時の控えは使わない
    soloAs: undefined,
    ...resumeIdsFor(next),
    updatedAt: Date.now(),
  };
}

function deriveSplitCharacterIds(
  participants: ParticipantSlot[],
): { claude: string; codex: string } | undefined {
  const claude = participants.find((p) => p.provider === "claude");
  const codex = participants.find((p) => p.provider === "codex");
  if (!claude && !codex) return undefined;
  return {
    claude: claude?.characterId ?? participants[0]?.characterId ?? "",
    codex: codex?.characterId ?? participants[0]?.characterId ?? "",
  };
}

/**
 * 新規参加者を加える。slot id は重複しないように自動採番。
 */
export function addParticipant(
  thread: Thread,
  slot: Omit<ParticipantSlot, "id"> & { id?: string },
): Thread {
  const current = effectiveParticipants(thread);
  const id = slot.id ?? nextSlotId(current);
  const next: ParticipantSlot[] = [...current, { ...slot, id }];
  return withParticipants(thread, next);
}

/**
 * 指定 slot を取り除く。残り1人になったら splitMode を OFF にして単独に戻す。
 */
export function removeParticipant(thread: Thread, slotId: string): Thread {
  const current = effectiveParticipants(thread);
  const next = current.filter((p) => p.id !== slotId);
  // 外した枠の番号は、次に足す人が使う。前の人に宛てた依頼や結論が、その人に渡らないようにする。
  // 外した人の AI の「CLI の続きの番号」も消す（残った人・あとから入る人が、外した人の CLI の会話の続きから始まらないようにする）
  const gone = current.find((p) => p.id === slotId);
  const key = gone?.role === "moderator" ? null : gone?.provider === "codex" ? "codexSessionId" : gone?.provider === "claude" ? "claudeSessionId" : null;
  const left = withSeatBumped(key ? { ...thread, [key]: undefined } : thread, slotId);
  if (next.length <= 1) {
    const rest = next[0];
    // 残った人は、枠の番号だけが single に変わる。同じ相手と分かるように、減る前の名前を控える。
    // 審判として残った人は、依頼の受け取り方が変わるので控えない（新しい相手として扱う）。
    const soloAs = rest && rest.id !== "single" && rest.role !== "moderator" ? entryOf(left, rest) : undefined;
    return {
      ...left,
      participants: undefined,
      splitMode: false,
      splitCharacterIds: undefined,
      characterId: rest?.characterId ?? thread.characterId,
      // 残った人の枠の番号も、次に足す人が使う
      seats: soloAs && rest ? withSeatBumped(left, rest.id).seats : left.seats,
      soloAs,
      updatedAt: Date.now(),
    };
  }
  return withParticipants(left, next);
}

/**
 * slot の characterId / provider を変更する。
 */
export function updateParticipant(
  thread: Thread,
  slotId: string,
  patch: Partial<Omit<ParticipantSlot, "id">>,
): Thread {
  const current = effectiveParticipants(thread);
  const next = current.map((p) =>
    p.id === slotId ? { ...p, ...patch } : p,
  );
  return withParticipants(thread, next);
}

function nextSlotId(existing: ParticipantSlot[]): string {
  const used = new Set(existing.map((p) => p.id));
  for (let i = 1; i <= 99; i++) {
    const id = `p${i}`;
    if (!used.has(id)) return id;
  }
  return `p${Date.now().toString(36)}`;
}
