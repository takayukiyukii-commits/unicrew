// 2台目からの自分の端末を、PC で聞かずに RUNner へつなぐ設定。
//
// - 本人が PC の前で端末を許可するときに選ぶ。選ばなければ、これまでどおり毎回 PC で確かめる
// - 本人が切ったら、次の許可の画面にも切ったまま出す。入れ直すまで、毎回 PC で確かめる
// - 端末が1台でも外れたら（PC・RUNner・知らせのメールのどこから外しても）、自分でオフに戻る。
//   知らない端末を外した直後に、同じ手口でもう一度つながれないようにするため。
//   見分けるのは、本体が数えている「外した回数」。PC を閉じている間に外した物も、つなぐ前に外した物も数に入る
// - PC の登録番号と一緒に覚える。サインインし直して番号が変わったら、選び直すまで聞く

const KEY = "unicrew.desk.auto.v1";
/** 覚えておく端末の数。本体（pc.rs の MAX_SAVED_DEVICES）と同じ。 */
const MAX = 64;
const deviceId = (value: unknown): value is string => typeof value === "string" && /^[\w-]{43}$/.test(value);

/** off＝本人が切った（端末が外れて戻ったのとは分ける）。gen＝オンにしたときの、外した回数。joined＝聞かずにつないだ端末と、その時刻。 */
interface Auto { host: string; on: boolean; off: boolean; gen?: number; joined: Record<string, number> }

function load(host: string | undefined): Auto | undefined {
  try {
    const data = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<Auto> | null;
    if (!host || !data || data.host !== host || typeof data.on !== "boolean" || data.gen !== undefined && !Number.isSafeInteger(data.gen)) return;
    return { host, on: data.on, off: data.off === true, gen: data.gen,
      joined: Object.fromEntries(Object.entries(data.joined ?? {}).filter(([id, at]) => deviceId(id) && Number.isFinite(at)).slice(-MAX)) };
  } catch { return }
}
/** 返り値＝書けたか。 */
function save(value?: Auto) {
  try {
    if (value) localStorage.setItem(KEY, JSON.stringify(value));
    else localStorage.removeItem(KEY);
    return true;
  } catch {
    // 前の「オン」を残さない。書けないときは、毎回 PC で聞く側に倒す
    try { localStorage.removeItem(KEY) } catch { /* 読むこともできないので、聞く */ }
    console.warn("RUNner の端末を聞かずにつなぐ設定を保存できませんでした");
    return false;
  }
}

/** 聞かずにつないでよいか。読めない・保存できないときは、聞く側に倒れる。 */
export const autoJoins = (host: string | undefined) => load(host)?.on === true;
/** 許可の画面に、はじめに出す印。本人が前に切っていれば、切ったまま。 */
export const offersAutoJoin = (host: string | undefined) => !load(host)?.off;
/** 聞かずにつないだ端末と、その時刻。オフに戻したあとも、一覧で見分けられるように残す。 */
export const joinedDevices = (host: string | undefined) => load(host)?.joined ?? {};

/** 本人が選んだ。gen＝いまの、端末を外した回数。 */
export function setAutoJoin(host: string, on: boolean, gen?: number) {
  save({ host, on, off: !on, gen: on ? gen : undefined, joined: load(host)?.joined ?? {} });
}
/** 端末が外れたので、聞く側に戻す。本人が切ったことにはしない。 */
export function resetAutoJoin(host: string) {
  const value = load(host);
  if (value?.on) save({ ...value, on: false, gen: undefined });
}
/** サインアウト・全部の端末を外した。前の選択も、つないだ時刻も残さない。 */
export const forgetAutoJoin = () => save();

/** オンにしてから端末が1台でも外されていたら、オフに戻す。返り値＝聞かずにつないでよいか。 */
export function checkAutoJoin(host: string, gen: number | undefined) {
  const value = load(host);
  if (!value?.on) return false;
  // オンにしたとき、まだ回数を読めていなかった
  if (value.gen === undefined && gen !== undefined) return save({ ...value, gen });
  if (value.gen === gen) return true;
  resetAutoJoin(host);
  return false;
}
export function noteJoined(host: string, device: string, at = Date.now()) {
  const value = load(host);
  if (value) save({ ...value, joined: { ...value.joined, [device]: at } });
}
/** PC の前で許可した端末。前に聞かずにつないだときの時刻が残っていると、今回も聞かなかったように見えるので消す。 */
export function noteAllowed(host: string, device: string) {
  const value = load(host);
  if (value?.joined[device]) save({ ...value, joined: Object.fromEntries(Object.entries(value.joined).filter(([id]) => id !== device)) });
}
