import { saveRoutines, type Routine } from "./routines";

const OPEN = "unicrew.open-conversation.";
export type RoutineGate = ((id: string) => "ready" | "severalWindows" | "recordFailed") & {
  background?: (id: string, prepare: () => boolean) => "ready" | "severalWindows" | "recordFailed";
  routine?: import("./office/routine-history").RoutineStart;
  /** 手順の予約を受けた時点の担当と許可範囲。 */
  approvedTeam?: string;
  reviewedTeam?: string;
};

/** 窓を閉じた場合もブラウザーが解放する。共有ロックは通常の会話操作を止めない。 */
export function trackConversation(id: string | null) {
  if (!id || !navigator.locks) return;
  let release!: () => void;
  const lifetime = new Promise<void>((resolve) => { release = resolve; });
  void navigator.locks.request(OPEN + id, { mode: "shared" }, () => lifetime)
    .catch((error) => console.warn("会話を開いている窓を登録できませんでした", error));
  return release;
}

/** 別窓や裏の仕事が開いている会話は、終了を待ってから書き換えることもしない。 */
export async function ifConversationClosed(id: string, restore: () => void) {
  if (!navigator.locks) return;
  await navigator.locks.request(OPEN + id, { mode: "exclusive", ifAvailable: true }, (lock) => {
    if (lock) restore();
  });
}

export function deliveryGate(marked: Routine[], opened?: readonly string[], item?: Routine, manual = false): RoutineGate {
  const gate: RoutineGate = (id) => {
    if (opened && opened.filter((current) => current === id).length !== 1) return "severalWindows";
    // 送信記録を別窓からも読める状態にしてから渡す。失敗した予定を実行済みとして記憶しない。
    return saveRoutines(marked, false) ? "ready" : "recordFailed";
  };
  if (item) gate.routine = { id: item.id, label: typeof item.label === "string" ? item.label : "", manual };
  if (item?.reviewedTeam !== undefined) gate.reviewedTeam = item.reviewedTeam;
  // 画面で選択中の送り先は通常の受け渡しに任せる。窓の数を調べられないときは裏で動かさない。
  if (!manual && item?.background === true && item.target?.root && opened) {
    gate.background = (id, prepare) => {
      if (id !== item.target?.id || opened.includes(id)) return "severalWindows";
      if (!prepare()) return "recordFailed";
      return saveRoutines(marked, false) ? "ready" : "recordFailed";
    };
  }
  return gate;
}

export async function openConversationIds() {
  const state = await navigator.locks.query();
  return (state.held ?? []).flatMap(({ name }) => name?.startsWith(OPEN) ? [name.slice(OPEN.length)] : []);
}

/** 一覧の読み直しから記録・受け渡しまで、ほかの窓の定期実行と重ねない。 */
export async function withRoutineTurn<T>(run: (opened?: readonly string[]) => T | Promise<T>): Promise<T> {
  if (!navigator.locks) return run();
  return navigator.locks.request("unicrew.routines", async () => run(await openConversationIds()));
}
