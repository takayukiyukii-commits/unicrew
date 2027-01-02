/**
 * 端末の「いま見えている画面」を、ペインの外から読む口（2027-01-02）。
 *
 * 一斉送信・モデルの一括切替・押して話す・前の会話の選び直しは、送る直前にこれで画面を見て、
 * 答えを待っている確認が出ている端末へは送らない（見分けは lib/terminal-model.ts の awaitsAnswer）。
 * 出力の末尾の記録では足りない。点滅などの出力が続くと、画面に出たままの確認が記録から押し出される。
 */

type Screen = {
  /** いまの画面の行 */
  read: () => string;
  /** 同じ画面を、打っている行まで */
  typed: () => string;
  /** 受け取り済みの出力を描き終えたら解決する */
  drawn: () => Promise<void>;
};

/** 描き終わりを待つ上限。描けない事情があっても、送る操作を止めたままにしない */
const DRAW_WAIT_MS = 3_000;

const screens = new Map<string, Screen>();

/** ペインの画面を登録する。戻り値で外す（同じペインが開き直されていたら、新しいほうは外さない） */
export function registerScreen(paneKey: string, screen: Screen): () => void {
  screens.set(paneKey, screen);
  return () => {
    if (screens.get(paneKey) === screen) screens.delete(paneKey);
  };
}

/** いまの画面。まだ開いていないペインは null */
export function screenNow(paneKey: string): string | null {
  return screens.get(paneKey)?.read() ?? null;
}

/** 画面の文を、折り返し・字下げ・枠の線を除いて比べる */
const squeeze = (text: string) => text.replace(/[\s\u2500-\u257f]+/g, "");
/** part が出てくる数。重なりも数える（同じ字の並びで終わる文を、途中まで描いた所で「出切った」と数えない） */
const times = (text: string, part: string) => {
  let n = 0;
  for (let i = part ? text.indexOf(part) : -1; i >= 0; i = text.indexOf(part, i + 1)) n++;
  return n;
};
/** 空いた行と、枠だけの行。入力欄の上の返事や下の案内（「100% …」）を、打っている文の続き（「1. …」）と読まないための区切り */
const GAP = /\n[\s\u2500-\u257f]*(?=\n)/;
/** 画面の文を、区切りを残して詰める */
const flatten = (screen: string) => squeeze(screen.split(GAP).join("\0"));
/** 文の頭から続けて出ている字数。画面の中の、文の1文字目がある所ごとに数えて、長い順に並べる */
const heads = (screen: string, text: string) => {
  const flat = flatten(screen);
  const found: number[] = [];
  for (let i = text ? flat.indexOf(text[0]) : -1; i >= 0; i = flat.indexOf(text[0], i + 1)) {
    let n = 1;
    while (n < text.length && flat[i + n] === text[n]) n++;
    found.push(n);
  }
  return found.sort((a, b) => b - a);
};

/**
 * 入れた文が、相手の入力欄に出切るまで待つ。書く前に呼び、書いたあとに戻り値を呼んで待つ。
 * Codex は届いた文を1文字ずつ描くので、長い文では数秒かかり、その途中の Enter は改行になって始まらない
 * （2027-01-02 実測：206文字で1.7秒、1,767文字で9.2秒）。
 * 出切った印は、文の終わり（長い文を縮めて出す AI では「[Pasted …]」）が、文の中にある数だけ画面に増えたこと。
 * 数がそろわない相手（伏せた欄・一部しか見えない小さい欄）では、画面が動かないまま時間がたったら待つのをやめる。
 * その時間は、打っている行が文の終わりで終わっていれば1秒、まだなら長い文ほど長く、途中だと分かっていれば5秒より長くする
 * （Codex は英数字の長い文を受け取り終わるまで描かない。実測：635文字で1.5秒。混んだ PC では、描いている途中でも1秒ほど止まる）。
 * 少しずつ出てきている間は、上限を延ばす（PC が混んでいると、Codex は1文字に0.1〜0.9秒かかる）。
 * 何文字目まで出たかは、文の頭から続けて見えている長さ（前から画面にある同じ文は数えない）と、
 * 打っている行の終わりの字（欄が小さくて、頭が上へ流れた後）で数える。
 */
export function watchTyping(paneKey: string, text: string): () => Promise<void> {
  const all = squeeze(text);
  const end = all.slice(-20);
  const need = times(all, end);
  const count = (screen: string) => times(flatten(screen), end) + times(screen, "[Pasted") * need;
  /** いまの画面。打っている行の下にも区切りを入れる（すぐ下の行に出ている案内も、打っている文の続きと読まない） */
  const look = () => {
    const whole = screenNow(paneKey), upTo = screens.get(paneKey)?.typed() ?? "";
    return whole?.startsWith(upTo) ? `${upTo}\n\n${whole.slice(upTo.length)}` : whole;
  };
  const first = look() ?? "";
  let old = heads(first, all);
  let before = count(first);
  return async () => {
    const longest = Date.now() + 60_000;
    let limit = Math.min(Date.now() + 2_000 + text.length * 30, longest);
    let shown = 0; // 文の何文字目まで、画面に出たか
    let tip = ""; // 打っている行の終わりの字
    let last: string | null = null;
    let movedAt = Date.now();
    while (Date.now() < limit) {
      await new Promise((done) => setTimeout(done, 50));
      await waitUntilDrawn(paneKey);
      const screen = look();
      if (screen === null) return;
      const now = count(screen);
      if (now >= before + need) return;
      before = Math.min(before, now); // 前に送った同じ文が上へ流れて消えたら、そこから数える
      // 長い順に前と比べて、前より長い物が、いま描いている文
      const from = shown, seen = heads(screen, all);
      shown = Math.max(shown, seen.find((n, i) => n > (old[i] ?? 0)) ?? 0);
      old = old.map((n, i) => Math.min(n, seen[i] ?? 0));
      // 欄が小さくて頭が上へ流れた後は、打っている行の終わりの字で探す
      const at = squeeze((screens.get(paneKey)?.typed() ?? "").split(GAP).at(-1)!).replace(/^[›❯>]/, "").slice(-20);
      const place = at ? all.indexOf(at, Math.max(0, shown - at.length)) : -1;
      if (place >= 0) shown = Math.max(shown, place + at.length);
      if (shown > from || (at !== tip && all.includes(at))) limit = Math.max(limit, Math.min(Date.now() + 5_000, longest));
      tip = at;
      if (screen !== last) {
        last = screen;
        movedAt = Date.now();
        continue;
      }
      // 打っている行が文の終わりの字で終わっていても、同じ終わりの文が2つある依頼の、1つめかもしれない。何文字目かを先に見る
      const halfway = shown > 0 && shown < all.length;
      const still = 1_000 + Math.min(text.length * 10, now > before ? 5_000 : 60_000);
      if (Date.now() - movedAt >= (halfway ? Math.max(5_000, still) : at.endsWith(end) ? 1_000 : still)) return;
    }
  };
}

/** 受け取り済みの出力を描き終わるまで待つ（直前に届いた確認を見落とさないため）。時間のうちに描き終わらなければ false */
export async function waitUntilDrawn(paneKey: string): Promise<boolean> {
  const screen = screens.get(paneKey);
  if (!screen) return true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const drawn = await Promise.race([
    screen.drawn().then(() => true),
    new Promise<boolean>((done) => { timer = setTimeout(() => done(false), DRAW_WAIT_MS); }),
  ]);
  clearTimeout(timer);
  return drawn;
}
