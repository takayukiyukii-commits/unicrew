/**
 * RUNner（スマホのアプリ・ブラウザ）と、PC の UNICREW のあいだの約束（desk.v1）。確定版 2026-12-29
 *
 * 正本の置き場所: UNICREW の lib/remote/desk/contract.ts（設計のフォルダにあるのは、その写し）。
 * UNIHUB は src/lib/unicrew/desk-contract.ts に同じ物を置く（中身が同じかを試験で確かめる）。
 * 直すときは窓口（統括のスレッド）に言う。持ち場の中で勝手に変えない。
 *
 * ここにあるのは、暗号の内側を通る文と、部品どうしの約束だけ。中継と UNIHUB のサーバーは、暗号の中身を扱わない。
 *
 * 言葉
 * - 机（desk）   PC の UNICREW ひとつ分。会話が1つではなく、一覧・全部の会話・新しい会話まで入る。
 * - 端末         PC で［許可する］を押してもらったスマホかブラウザ。本人が PC でそう選んでいれば、同じアカウントの次の端末からは、
 *                パスキーの確認だけでつながる（PC は「つないだ」と知らせる）。
 * - 表           「一覧」「1つの会話」のような、見ているあいだ PC が変わった所だけを送り続ける物。
 * - 読む（read） 1回だけ聞いて1回だけ答える物。何も変えない。
 * - する（do）   何かを変える物。二重に実行しない番号（commandId）が付く。
 * - 印           PC が出す、意味を読まない文字列。対象が変わると印も変わる。端末は作らず、比べず、そのまま返す。
 *
 * 決まり（全部の持ち場で同じ）
 * 1. 暗号の線が1本＝人1人・PC 1台・端末1台。だから枠の中に、本人・組織・PC の番号を入れない。
 *    PC の会話は本人だけの物で、RUNner でどの組織を開いていても同じ物が見える（組織には何も保存しない）。
 * 2. 会話の中身・題・ファイル・道具の名前は、PC が「出してよい形」にしてから渡す（鍵・パスワードに見える文、
 *    手動の担当の文、非公開の印の付いた文は伏せる）。検索・抜粋・件数も、伏せた後の文だけを使う。
 * 3. 端末から来た番号・印・文字列を、PC はそのまま場所や命令として使わない。自分が出した印の一覧から引く。
 * 4. 「する」は、窓が会話へ入れる直前に、いまの状態と印をもう一度確かめる。違えば何もせず changed を返す。
 *    確かめてから入れるまでの間に await を挟まない。
 * 5. PC が reads・dos・can に載せていない物を、画面は出さない（まだ作っていない物・いまはできない物が、押せる形で出ない）。
 * 6. 資料は、頼む前に file.put で PC へ送っておき、頼むときは番号だけを渡す。PC の中だけに置き、中継と UNIHUB のサーバーには残さない。
 */

/** hello の caps に入れる能力の名前。これが無い PC には「PC の UNICREW を新しくすると使えます」を出す */
export const DESK_CAP = "desk.v1";

// ───────────── 上限 ─────────────

/** 1枠の上限（いまの約束と同じ） */
export const FRAME_BYTES = 16 * 1024;
/** 分けて運ぶときの、1片の中身（分ける前の UTF-8 のバイト数）。base64 と外側を足しても1枠に収まる */
export const PART_BYTES = 11_000;
/** PC → 端末の1件（分ける前の UTF-8 の JSON の長さ）。端末 → PC の1件は、いつも1枠に収める */
export const MAX_DOWN_BYTES = 4 * 1024 * 1024;
/** 資料を送るとき、端末が返事を待たずに出してよい片の数と、1秒に出してよい数。中継は、1本の線で1秒に50枠を超えると線を切る */
export const PUTS = 4;
export const PUTS_PER_SEC = 30;
/** 資料の名前の上限（字） */
export const FILE_NAME = 120;
/** 分けた物がそろうのを待つ時間。過ぎたら捨てる（線は切らない） */
export const PART_WAIT_MS = 60_000;
/** 分けて運ぶ物を、1本の線・片方の向きで同時に持てる数 */
export const MAX_PARTS = 4;
/** 1台の端末が同時に見る表の数 */
export const MAX_WATCH = 4;
/** 1台の端末が同時に待てる「読む」の数 */
export const MAX_READS = 8;
/** 一覧の最初の行数と、続きを出すときの増え方 */
export const LIST_STEP = 25;
/** 会話の最初の行数と、前を読むときの増え方 */
export const ROW_STEP = 40;
/** 表の中の1行の本文の上限（字）。長い返事は続きを chat.text で読む */
export const ROW_TEXT = 12_000;
/** 1回の指示の上限（字）。PC の入力欄と同じ（lib/office/prompt-link.ts の promptLimit）。
 *  貼り付けた文がこれより長いときは、PC と同じく文字のファイルとして付ける */
export const SEND_TEXT = 4_000;
/** 線に何も流れないとき、PC が beat を送る間。端末は、その2.5倍のあいだ何も来なければつなぎ直す */
export const BEAT_MS = 10_000;
/** 預かりを持っておく時間 */
export const HOLD_MS = 24 * 60 * 60 * 1000;
/** 許可の札が有効な時間 */
export const ASK_MS = 120_000;

// ───────────── 枠（いまの protocol に足す物） ─────────────

export type Uuid = string;

/** 端末 → PC */
export type ToPc =
  /** いま見ている表の全部。前に言った物と丸ごと置き換える。
   *  sub は端末が付ける、この線の中で1回しか使わない短い印（英数字 1〜16 字）。
   *  前からある sub ＝ PC は何も送り直さず続ける／無くなった sub ＝ 止める／新しい sub ＝ 表の全体を1回送ってから続ける。
   *  取り直したいときは、新しい sub で言い直す。 */
  | { t: "watch"; on: (Watch & { sub: string })[] }
  | { [K in ReadOp]: { t: "read"; id: Uuid; op: K; args: Reads[K]["args"] } }[ReadOp]
  /** いまの command に種類 do を足す。job は付けない。conv は机の番号（relayDevice の scope）。
   *  番号の二重防止・取り消し・見るだけの断り・直前の確かめ（札）は、いまの仕組みをそのまま通る。 */
  | { t: "command"; commandId: Uuid; conv: Uuid; kind: "do"; payload: DoCall }
  /** 番号の結果を聞く（いまの物と同じ） */
  | { t: "query"; commandId: Uuid };

/** PC → 端末 */
export type ToDevice =
  /** 表の全体。手元の物を捨てて置き換える。n はここから数え直す */
  | { t: "push"; sub: string; n: number; state: AnyTable }
  /** 続き。n が手元＋1 のときだけ当てる。違えば、その表を新しい sub で言い直す */
  | { t: "push"; sub: string; n: number; patch: Patch }
  /** その表はもう出せない（会話が消えた など）。この sub への push は、もう来ない */
  | { t: "end"; sub: string; why: Why }
  | { t: "reply"; id: Uuid; ok: true; data: unknown }
  | { t: "reply"; id: Uuid; ok: false; why: Why }
  /** する の結果（いまの result に、小さな返事か理由を足す） */
  | { t: "result"; commandId: Uuid; state: CommandState; duplicate: boolean; result?: DoResult | { why: Why } }
  /** 何も送っていない間の合図（Rust が作る）。落ちた枠があれば、これを開けた時に暗号が合わず線が切れて気づける */
  | { t: "beat" }
  | Part;

/** done＝会話に入れて保存した（仕事が終わったという意味ではない）／rejected＝入れていない（result.why が理由。直して新しい番号で送れる）／
 *  unknown＝入ったか分からない（同じ番号で送り直しても実行しない）／none＝その番号は届いていない（同じ番号で送ってよい）／
 *  offline＝PC がいま遠隔の指示を受けられない／revoked＝許可が取り消された／failed＝番号の使い回し */
export type CommandState = "done" | "rejected" | "unknown" | "none" | "offline" | "revoked" | "failed";

/**
 * 1枠に入らない1件を分けて運ぶ（PC → 端末だけ）。
 * - 分ける前＝1件の JSON を UTF-8 にしたバイト列。前から PART_BYTES ずつ切り、base64（普通の表・改行なし）にして d に入れる
 * - i は 0 から順番どおり。of は全部で同じ。違う id の片は混ざってよい（ほかの枠が間に入ってもよい）
 * - 順番の飛び・重なり・of の食い違い・上限越え・分けた中にさらに part・知らない形＝受け取った側が線を切る（相手の作りの誤りか、書き換え）
 * - PART_WAIT_MS で全部そろわなければ捨てる。線が切れたら全部捨てる
 * - 全部そろってから、1枠で来た物と同じ検査に掛ける（大きさの上限だけが違う）
 */
export type Part = { t: "part"; id: string; i: number; of: number; d: string };

/** できなかった理由。画面の文は受け取った側が言葉にする */
export type Why =
  | "gone"        // その会話・担当・確認・ファイルは、もう無い
  | "changed"     // 答える前に、別の所で答えた・止めた・新しい物に変わった
  | "asking"      // 先に、出ている質問・確認に答える
  | "full"        // 同時に動かせる数（4つ）がいっぱい
  | "not_ready"   // その AI が、この PC でまだ使えない（ログインなど）
  | "pc_only"     // PC の前でだけできる（復旧の確かめ・別の窓で使っている など）
  | "view_only"   // 見るだけの許可
  | "secret"      // 鍵やパスワードに見える文が入っている
  | "too_big"
  | "files"       // 付けた資料が、PC に残っていない（送り直してから、もう一度頼む）
  | "bad"         // 形が違う
  | "old"         // この PC の UNICREW では、まだできない
  | "past"        // 前の版で作った会話。読むだけで、続きは頼めない
  | "failed";     // PC の中で失敗した（保存できなかった など）

// ───────────── 表 ─────────────

export type Watch =
  | { ch: "desk" }
  /** sections を省くと、waiting・working・pinned・active・later・archived。stored（一覧から外した）は言ったときだけ。
   *  past（前の版で作った会話）は、それだけを言ったときに出す。無い版の PC は、空の一覧を返す */
  | { ch: "list"; limit: number; project?: string; sections?: Section[] }
  | { ch: "chat"; id: string; limit: number };

/** 3つの表は同じ形。差分の作り方・当て方を1つで済ませる */
export type Table<H, R> = { head: H; order: string[]; rows: Record<string, R> };
export type Tables = {
  desk: Table<DeskHead, never>;
  list: Table<ListHead, ListRow>;
  chat: Table<ChatHead, ChatRow>;
};
export type AnyTable = Tables[keyof Tables];

/**
 * 差分。写しに head → drop → set → grow → order の順に当て、下の全部を満たしたときだけ画面に出す。
 * 満たさなければ捨てて、新しい sub で取り直す。
 * - order に同じ番号が2つ無い・order と rows の番号がちょうど一致する
 * - grow は、その行の text の長さ（JS の length）が at と同じときだけ
 */
export type Patch<H = unknown, R = unknown> = {
  /** 変わったら丸ごと置き換える */
  head?: H;
  drop?: string[];
  set?: Record<string, R>;
  /** 書いている途中の文の続き。その行の text の後ろに more を足す（ほかの項目は変わっていない） */
  grow?: Record<string, { at: number; more: string }>;
  /** 並びが変わった・行が増えた・減ったときは、必ず全体を入れる */
  order?: string[];
};

// 表 desk ─ PC と UNICREW そのもの

export type DeskHead = {
  /** PC の名前（本人が付けた物。無ければ「Windows の PC」） */
  name: string;
  /** UNICREW の版 */
  app: string;
  lang: "ja" | "en";
  /** この PC ができる物の一覧 */
  reads: ReadOp[];
  dos: DoOp[];
  /** false＝見るだけ（会社の決まり・この端末の許可の範囲） */
  control: boolean;
  /** folder は場所の末尾2つまで（Windows のユーザー名を出さない）。id は印 */
  projects: { id: string; name: string; folder?: string; branch?: string; last?: number;
    /** ここで始める会話の度合い（本人が PC の「新しい会話の自動化」で決めた物）。この項目を送らない版は、いつも ask */ level?: Level }[];
  agents: AgentOffer[];
  /** 新しい会話の初めの値 */
  start: { project: string | null; agent: Agent; level: Level; team: Team };
  /** projects の level のうち、いちばん上。会話ごとの上限は、その場所の level */
  most: Level;
  /** 組織の決まりで、端末から始める会話はいつも ask（PC の設定を変えても変わらない） */
  askOnly?: true;
  /** その度合いで何が起きるか（PC と同じ文） */
  sure: Partial<Record<Level, string>>;
  /** 同時に動いている会話の数 */
  running: { now: number; max: number };
};

export type Agent = { provider: string; model?: string; effort?: string; /** 契約の印。1つしか無ければ省く */ account?: string };
export type AgentOffer = {
  provider: string;
  name: string;
  /** この PC でログイン済みと確かめた物が true。まだ確かめていなければ null */
  ready: boolean | null;
  models: { id: string; name: string; efforts?: string[] }[];
  accounts?: { id: string; name: string }[];
  /** 付けられる資料。null＝付けられない */
  files: FileRule | null;
};
/** count＝1回に付けられる数、bytes＝1つの大きさ。種類は問わない */
export type FileRule = { count: number; bytes: number };
/** ask＝毎回聞く／tools＝ほぼ全自動／full＝完全自動 */
export type Level = "ask" | "tools" | "full";
/** auto＝取りまとめ役と担当2人（使えるほかの AI から先に。足りない分は取りまとめ役と同じ AI）／one＝1人だけ */
export type Team = "auto" | "one";

// 表 list ─ 会話の一覧。行の順番は PC の一覧と同じ（lib/office/conversation-list.ts の orderChats）

export type ListHead = {
  /** 本人の返事を待っている問いの数（会話の数ではない） */
  waiting: number;
  /** まだ出していない行も含めた、区分ごとの数。past が無い・0 なら、過去の会話の入口は出さない */
  counts: Partial<Record<Section, number>>;
  /** まだ出していない行がある */
  more: boolean;
};
/** PC の一覧と同じ区分・同じ順番（conversation-list.ts の sections）。画面の「対応済み」は later と archived。past は PC の「過去の会話」 */
export type Section = "waiting" | "working" | "pinned" | "active" | "later" | "archived" | "stored" | "hidden" | "past";
export type ListRow = {
  title: string;
  /** desk の projects の印 */
  project: string;
  section: Section;
  state: "waiting" | "working" | "idle" | "problem" | "stopped";
  /** 最後に動いた時刻（ミリ秒） */
  at: number;
  /** 作業中なら、始まった時刻（経過の秒は画面が数える） */
  since?: number;
  unread?: true;
  /** 固定してある（作業中などで pinned 以外の区分にいる間も） */
  pin?: true;
  /** あとで表示する時刻 */
  until?: number;
  /** 本人が付けた話題 */
  topic?: string;
  /** 待っている問いの数 */
  asks?: number;
  /** 入っている AI（provider）。先頭が取りまとめ役 */
  agents: string[];
  /** 担当の数（報告済み・全部） */
  team?: { done: number; all: number };
  /** 変更の行数 */
  change?: { plus: number; minus: number };
};

// 表 chat ─ 1つの会話

export type ChatHead = {
  title: string;
  project: string;
  branch?: string;
  agent: Agent & { name: string };
  level: Level;
  /**
   * 入力欄の文を送ったらどうなるか。
   * now＝すぐ始まる／queue＝いまの仕事の後で渡す／answer＝asks の先頭の質問への答えになる（chat.answer で送る）／no＝送れない（hold が理由）
   */
  send: "now" | "queue" | "answer" | "no";
  hold?: Why;
  busy: boolean;
  since?: number;
  /** いま動いている仕事の印。止めるときに返す */
  turn?: string;
  /** いまこの会話でできる物。ここに無いボタンは出さない */
  can: DoOp[];
  /** 付けられる資料（いまの AI で） */
  files: FileRule | null;
  /** 預かっている指示（まだ取りまとめ役に渡していない）。id は印 */
  queue?: { id: string; text: string }[];
  /** 取りまとめ役のほかの担当 */
  team: Member[];
  /** 返事を待っている問い。先頭から順に答える */
  asks: Ask[];
  /** ふだんの文で答える質問（AI が会話の中で聞いた物）の印。null＝出ていない。省かれていれば、まだ付けない版の PC */
  asked?: string | null;
  /** できた物（新しい順） */
  made?: FileRef[];
  goal?: { text: string; state: string };
  used?: { input: number; output: number; ms: number };
  /** 会話の長さ（0〜1）。出せる AI だけ */
  room?: number;
  /** これより前の行がある */
  older: boolean;
};

export type FileRef = { /** 印 */ id: string; name: string; type: string; at?: number };

export type Member = {
  id: string;
  /** 例: Codex 1 */
  name: string;
  agent: Agent;
  /** 取りまとめ役が付けた仕事の名前。画面には「〇〇の担当」と出す */
  job?: string;
  state: "idle" | "working" | "waiting" | "reported" | "failed" | "stopped";
  since?: number;
  /** いまの（最後の）依頼の印。止める・再開するときに返す */
  task?: string;
  /** 最後の報告の初めの所（200字まで） */
  said?: string;
  /** 子の担当（担当の AI が自分で分けた仕事）。担当の人数には足さない */
  kids?: { id: string; name: string; state: "working" | "done" | "failed" | "stopped" }[];
  can: ("member.tell" | "member.stop" | "member.resume")[];
};

/** id は印。文・対象・質問の版が変わると変わる。can が false のときは「PC で確かめてください」を出す（全部を見せずに答えさせない） */
export type Ask = { id: string; by: string; at: number; can: boolean } & (
  /** AI が道具を使う許可。端末から選べるのは「1回だけ許可する」と「断る」だけ */
  | { type: "permission"; tool: string; text: string; /** 断るときに、別の指示を添えられる */ note: boolean }
  /** できた物の確認 */
  | { type: "approval"; title: string; body: string; file?: FileRef }
  /** 質問（取りまとめ役の番号つきの案も、AI が出した選択式も、同じ形） */
  | { type: "question"; questions: Question[] }
);
export type Question = {
  key: string;
  text: string;
  many: boolean;
  /** 自由な文で答えられる */
  free: boolean;
  options: { key: string; label: string; note?: string }[];
};
export type Answer =
  /** permission＝1回だけ許可する／approval＝OK */
  | { kind: "allow" }
  /** permission＝断る（note＝代わりの指示）／approval＝直してもらう（note が必ず要る） */
  | { kind: "deny"; note?: string }
  | { kind: "pick"; picks: { key: string; options: string[]; text?: string }[] };

/**
 * 会話の行。番号は PC の記録の番号。端末から送った文の行は、その命令の番号（commandId）と同じになる。
 * 書いている途中の行の番号は "open:" で始まる。書き終わると、同じ差分の中で、確定した行に置き換わる。
 */
export type ChatRow =
  /** 本人の文。hidden＝PC でだけ見られる文（text は、その知らせに置き換えてある） */
  | { kind: "me"; text: string; at: number; files?: number; cut?: true; hidden?: true }
  /** 取りまとめ役の返事（Markdown）。open＝書いている途中、stopped＝人が止めた、cut＝長いので続きがある */
  | { kind: "say"; by: string; text: string; at: number; open?: true; stopped?: true; cut?: true; hidden?: true; work?: Work; files?: FileRef[] }
  /** 担当へ渡した・報告が戻った（青い帯） */
  | { kind: "job"; staff: string; name: string; title: string; phase: "given" | "reported" | "failed" | "stopped"; at: number }
  /** 答え済みの質問・許可・確認（あとから読めるように残す） */
  | { kind: "asked"; text: string; answer?: string; at: number }
  /** できた物 */
  | { kind: "made"; file: FileRef; at: number }
  /** アプリの知らせ。next＝次の一手 */
  | { kind: "note"; text: string; at: number; problem?: true; next?: "retry" | "resume" | "pc" };

/** 返事までにした作業。中身の行は chat.work で読む */
export type Work = { ms: number; tools: number; failed: number };

// ───────────── 読む ─────────────

/** 段A＝最初に通す物。段B＝そのあと同じ版で足す物。PC が reads に載せた物だけを画面に出す */
export type Reads = {
  // 段A
  /** 会話の題・本文・前の題を探す */
  "list.find": { args: { q: string; project?: string; limit: number; cursor?: string }; data: { rows: { id: string; row?: string; title: string; text: string; at: number }[]; cursor?: string } };
  /** 前の行 */
  "chat.older": { args: { id: string; before: string; limit: number }; data: { order: string[]; rows: Record<string, ChatRow>; older: boolean } };
  /** 長い行の全文 */
  "chat.text": { args: { id: string; row: string }; data: { text: string } };
  /** 作業の中身（使った道具の行） */
  "chat.work": { args: { id: string; row: string }; data: { lines: { text: string; error?: true }[] } };
  /** 担当1人とのやり取り */
  "chat.member": { args: { id: string; staff: string; before?: string; limit: number }; data: { rows: { id: string; from: "lead" | "me" | "member" | "tool" | "note"; text: string; at: number }[]; older: boolean } };
  // 段B
  /** できた物・変更したファイル・会話に名前の出たファイル（印は PC が出した物だけ） */
  "file.read": { args: { id: string; file: string }; data: { name: string; type: string; text?: string; /** 画像・PDF（base64） */ bytes?: string; cut?: true } };
  "work.changes": { args: { id: string }; data: { branch?: string; files: (FileRef & { plus: number; minus: number; state: "added" | "changed" | "deleted" | "moved" })[]; needs?: Needs } };
  "work.diff": { args: { id: string; file: string }; data: { lines: DiffLine[]; cut?: true } };
  "work.branches": { args: { project: string }; data: { now?: string; names: string[] } };
  /** 会話のターミナルの、いま画面に出ている文 */
  "work.terminal": { args: { id: string }; data: { text: string; busy: boolean } };
  "repo.list": { args: { kind: "pr" | "issue"; project?: string; state: "open" | "closed" | "all"; q?: string; cursor?: string }; data: { rows: RepoRow[]; cursor?: string; needs?: Needs } };
  "repo.read": { args: { item: string }; data: { row: RepoRow; body: string; files: (FileRef & { plus: number; minus: number })[] } };
  "repo.diff": { args: { item: string; file: string }; data: { lines: DiffLine[]; cut?: true } };
  /**
   * 資料を頭から順に、1片（PART_BYTES まで。d は base64）ずつ PC へ送る。会話には何も足さない。まだ頼んでいない資料の置き場に入るだけ。
   * id は端末が資料ごとに作る番号。got＝PC が頭から続けて受け取った長さ。size と同じになったら送り終わり。
   * 同じ片を2回送ってもよい。got が手元より短ければ、そこから送り直す（PC を開き直したあとは 0）
   */
  "file.put": { args: { id: Uuid; name: string; size: number; at: number; d: string }; data: { got: number } };
  "usage.read": { args: Record<string, never>; data: { limits: { provider: string; name: string; /** 残り（0〜1） */ left: number; resets?: number; period: string }[]; /** 残りを出せない接続と、その理由 */ notes?: { provider: string; name: string; text: string }[]; /** まだ答えを待っている接続がある。少し後に読み直すと届く */ more?: true; /** 直近7日間 */ tokens: { provider: string; model?: string; input: number; output: number; /** 入力と出力に分けられない分 */ unsplit?: number; /** 費用の全体に占める割合（0〜1）。金額は送らない */ share?: number }[]; /** 出している残りのうち、いちばん古い物を確かめた時刻 */ at: number } };
  "prefs.read": { args: Record<string, never>; data: { items: { id: string; group: string; label: string; value: string | boolean | number | null }[] } };
  "routine.list": { args: { id?: string }; data: { rows: { id: string; chat: string; title: string; next?: number; last?: { at: number; ok: boolean }; on: boolean }[] } };
};
export type ReadOp = keyof Reads;

/** 読めない理由のうち、本人が PC で直せる物 */
export type Needs = "sign_in" | "no_repo" | "no_access";
export type DiffLine = { k: "+" | "-" | " " | "@"; text: string };
/** item は印 */
export type RepoRow = { item: string; kind: "pr" | "issue"; repo: string; number: number; title: string; author: string; state: "open" | "draft" | "merged" | "closed"; labels: { name: string; tone?: string }[]; checks?: "ok" | "running" | "failed"; plus?: number; minus?: number; at: number };

// ───────────── する ─────────────

export type StartArgs = {
  /** null＝PC が決めた初めの場所 */
  project: string | null;
  text: string;
  /** file.put で送り終えた資料の番号 */
  files?: Uuid[];
  agent?: Agent;
  /** 端末に出していた度合い。PC は、これと、その場所の設定のうち、よく聞くほうで始める（端末から PC の設定より強くはならない） */
  level?: Level;
  /** いまの PC は見ない。前の端末が付けてくる */
  sure?: true;
  team?: Team;
  /** 計画だけを先に頼む */
  plan?: true;
};
export type Dos = {
  // 段A
  /** 新しい会話を作って頼む。会話の番号は chatIdOf(commandId)（端末でも同じ番号を先に作れる） */
  "chat.start": { args: StartArgs; result: { id: string } };
  /** 続きを頼む。質問が出ているときは受けない（asking）。how＝実際にどう入ったか（sorting＝どの仕事への指示かを取りまとめ役が見分けている） */
  "chat.send": { args: { id: string; text: string;
    /** 本人が押した時に出ていた質問の印（ChatHead.asked のまま）。いまと違えば入れない＝前に書いた文を、あとから出た質問への答えにしない */ asked?: string | null;
    /** file.put で送り終えた資料の番号 */ files?: Uuid[]; plan?: true }; result: { how: "started" | "queued" | "sorting" } };
  "chat.answer": { args: { id: string; ask: string; answer: Answer }; result: Record<string, never> };
  /** 会話の仕事を止める（担当も止まる）。turn が違えば changed */
  "chat.stop": { args: { id: string; turn: string }; result: Record<string, never> };
  "queue.drop": { args: { id: string; item: string }; result: Record<string, never> };
  "member.tell": { args: { id: string; staff: string; text: string }; result: Record<string, never> };
  "member.stop": { args: { id: string; staff: string; task: string }; result: Record<string, never> };
  "chat.name": { args: { id: string; title: string }; result: Record<string, never> };
  /** pin＝固定／open＝いつもの一覧へ／done＝対応済み／later＝あとで表示（until）／hide＝一覧から外す。中身は消さない */
  "chat.place": { args: { ids: string[]; to: "pin" | "open" | "done" | "later" | "hide" | "read" | "unread"; until?: number }; result: Record<string, never> };
  /** 取りまとめ役の AI・モデル・強さ・契約を変える。動いている間は受けない（changed） */
  "chat.agent": { args: { id: string; agent: Agent }; result: Record<string, never> };
  /** 度合いを変える。from は端末に出ていた値（違えば changed）。待っている問いがある間は上げられない（asking）。ask 以外へは sure: true */
  "chat.level": { args: { id: string; from: Level; to: Level; sure?: true }; result: Record<string, never> };
  // 段B
  /** いま動いている仕事に、その場で足す。できる AI のときだけ can に載る */
  "chat.steer": { args: { id: string; turn: string; text: string }; result: Record<string, never> };
  /** その行までの会話を写して、別の会話にする */
  "chat.fork": { args: { id: string; row: string }; result: { id: string } };
  "member.resume": { args: { id: string; staff: string; task: string }; result: Record<string, never> };
  "member.add": { args: { id: string; agent: Agent }; result: { staff: string } };
  /** 名前だけで新しいプロジェクトを作る（場所は PC の決まった親フォルダの下） */
  "project.new": { args: { name: string }; result: { project: string } };
  "routine.stop": { args: { routine: string }; result: Record<string, never> };
};
export type DoOp = keyof Dos;
export type DoResult = Dos[DoOp]["result"];
export type DoCall = { [K in DoOp]: { op: K; args: Dos[K]["args"] } }[DoOp];

/** 新しい会話の番号（命令の番号のハイフンを除いた先頭24字。PC が今まで作ってきた番号と同じ形） */
export const chatIdOf = (commandId: Uuid) => commandId.replaceAll("-", "").slice(0, 24);

// ───────────── PC の中：窓（JS）と Rust ─────────────
// 段取り: 窓が机を開く → 端末がつながり watch が来る → 窓が表を送る。Rust は中身を読まず、大きさ・分割・順番・許可・番号だけを見る。

/** 窓 → Rust（invoke の名前と引数） */
export interface DeskNative {
  /** 机を開く。サインイン済み・切り替えが入・会社の決まりが許すときに窓が呼ぶ。scope は起動ごとに新しい UUID。control＝操作も受ける */
  remote_relay_desk_open(args: { scope: Uuid; control: boolean }): Promise<void>;
  /** 閉じる。つながっている端末の線を切り、渡し終えていない命令を断る */
  remote_relay_desk_close(args: { scope: Uuid }): Promise<void>;
  /** 1件を1台へ送る。text＝push・end・reply の JSON（MAX_DOWN_BYTES まで）。false＝その線はもう無い */
  remote_relay_desk_send(args: { conn: string; opened: number; text: string }): Promise<boolean>;
  /** 見ている端末がある間だけ pulse を出す */
  remote_relay_desk_pace(args: { on: boolean }): Promise<void>;
  /** 会話へ入れる直前に1回だけ聞く（いまの物） */
  remote_relay_check(args: { ticket: string }): Promise<boolean>;
  /** 命令の返事。いまの { ok } に、返事（4KB まで）か理由を足す */
  remote_relay_reply(args: { ticket: string; reply: { ok: true; result: DoResult } | { ok: false; why: Why } }): Promise<void>;
  /** いま有効な許可の札（窓を読み込み直したとき用。0件か1件） */
  remote_relay_desk_asks(): Promise<PcAsk[]>;
  /** 許可の札を押した。返り値＝そのとおりになったか、ならなかった理由 */
  remote_relay_desk_answer(args: { ask: string; allow: boolean }): Promise<"done" | "expired" | "cancelled" | "offline">;
  /** 許可した端末の一覧と、外す（いまの物） */
  remote_relay_owner_view(): Promise<unknown>;
  remote_relay_revoke(args: { device: string }): Promise<void>;
}
/** Rust → 窓（event の名前と中身） */
export interface DeskEvents {
  /** する。ticket は返事に使う札 */
  "remote-relay://request": { ticket: string; scope: Uuid; request: { action: "do"; id: Uuid } & DoCall };
  /** 端末の線。msg＝watch か read。gone＝その線は終わった（opened が同じ物だけを片付ける） */
  "remote-relay://desk": { conn: string; opened: number } & (
    | { device: string; control: boolean; msg: Extract<ToPc, { t: "watch" | "read" }> }
    | { gone: true }
  );
  /** 250ms ごとの合図（窓が隠れていても動く） */
  "remote-relay://pulse": null;
  /** 許可の札を出す・片付ける */
  "remote-relay://ask": PcAsk | { id: string; over: "expired" | "cancelled" | "answered" };
}
/** PC の許可の札。name は端末の名前（例: iPhone）、code は端末にも出ている2桁 */
export type PcAsk = { id: string; name: string; code: string; until: number; access: "view" | "control"; account: string };

// ───────────── UNIHUB の API ─────────────
// 端末は本人のログイン（いまの /api/unicrew/device）、PC はサインインの証明（いまの /api/unicrew/account）で呼ぶ。

export type DeviceApi = {
  /** 本人の PC の一覧（いまの物に desk と app を足す） */
  relayList: { args: Record<string, never>; data: { list: { pc: string; label: string | null; desk: boolean; app?: string; sharing: boolean; online: boolean; usable: boolean; seen: string | null; devices: { id: string; access: "view" | "control" }[] }[] } };
  /** 許可を頼む。publicKey＝端末の鍵。name は「iPhone」「Android」「ブラウザ」など（サーバーが決まった言葉に直す） */
  deskAsk: { args: { pc: string; publicKey: string; name: string }; data: { id: string; code: string; until: number; access: "view" | "control" } | { why: "wait"; until: number } };
  deskAskState: { args: { id: string }; data: { state: "waiting" | "allowed" | "refused" | "expired" | "cancelled" } };
  deskAskCancel: { args: { id: string }; data: Record<string, never> };
  /** 線の札（いまの物） */
  relayDevice: { args: { pc: string; publicKey: string }; data: { relay: string; ticket: string; pcPublic: string; scope: Uuid } };
  /** この端末の許可を外す（いまの物） */
  relayRevoke: { args: { pc: string; device: string }; data: Record<string, never> };
};
export type PcApi = {
  /** 中継から「登録」の合図が来たときに、いま有効な札を取りに来る（0件か1件） */
  deskAsks: { args: Record<string, never>; data: { asks: (PcAsk & { publicKey: string })[] } };
  /** 押した結果を先に UNIHUB で確定する。ok のときだけ PC に登録する */
  deskAnswer: { args: { id: string; allow: boolean }; data: { ok: true } | { ok: false; why: "expired" | "cancelled" | "answered" } };
  /** 知らせ。題・本文は入れない。chat は会話の番号 */
  alert: { args: { id: Uuid; kind: "waiting" | "done"; chat: string }; data: Record<string, never> };
};

// ───────────── 端末の部品（UNIHUB の public/unicrew-relay/v2/relay.mjs が渡す物） ─────────────

/** 線の様子。画面の文は受け取った側が言葉にする */
export type LineState =
  | "opening"    // つないでいる
  | "live"
  | "again"      // 切れたので、つなぎ直している
  | "asleep"     // PC の UNICREW が閉じている・眠っている
  | "off"        // PC で「RUNner でも同じ会話を使う」が切ってある
  | "single"     // PC は、1つの会話だけをスマホで使っている。PC で選び直すと、全部の会話が出る
  | "ask"        // まだ許可されていない（request() を呼ぶ）
  | "waiting"    // PC の［許可する］を待っている
  | "refused"    // PC で断られた・時間切れ
  | "revoked"    // 許可を取り消された
  | "old"        // PC の UNICREW が古い
  | "paused"     // 受付を止めている
  | "account";   // UNIHUB のログインを確かめ直す

export type Pc = { pc: string; name: string; app?: string; online: boolean; allowed: boolean; state: "ok" | "asleep" | "off" | "old" | "limit"; seen?: number;
  /** この端末のほかに、もうつないである端末がある */ others?: boolean };

/** 送る前に預かっている指示（文だけ）。つながったら、同じ番号で1回だけ送る */
export type Held = { id: Uuid; at: number; issue?: Why | "unknown" | "expired" } & ({ op: "chat.start"; args: Omit<StartArgs, "files" | "sure"> } | { op: "chat.send"; args: { id: string; text: string; asked?: string | null } });

export type DoAnswer<K extends DoOp> =
  | { state: "done"; result: Dos[K]["result"] }
  /** 入っていない。why を言葉にして、文は入力欄に残す */
  | { state: "rejected"; why: Why }
  /** 入ったか分からない。画面は「届いたか確かめています」を出し、check() の結果か、表に同じ番号の行が出るのを待つ */
  | { state: "unknown" }
  /** 1枠も出していない（つながっていない） */
  | { state: "not_sent" };

export interface DeskLink {
  /** 本人の PC。変わるたびに呼ぶ。null＝まだ分からない。
   *  why＝一覧を出せない理由（login＝UNIHUB のログインが切れた／failed＝読めなかった。自分で読み直す）。本当に0台のときは付かない */
  pcs(on: (list: Pc[] | null, why?: "login" | "failed") => void): () => void;
  open(pc: string): Desk;
  /** この端末の許可を自分から外す */
  leave(pc: string): Promise<void>;
  /** サインアウト・退会・別の人に替わったとき。この端末に残した鍵と預かりを全部消す */
  wipe(): Promise<void>;
}
export interface Desk {
  readonly pc: string;
  onState(on: (state: LineState) => void): () => void;
  /** 許可を頼む。待っているあいだに出す2桁（PC の札にも同じ数字が出る）。続けて頼みすぎたときは wait（いつまで待つか） */
  request(): Promise<{ code: string; until: number } | { wait: number }>;
  cancel(): Promise<void>;
  /** すぐ1回呼ぶ（まだ何も無ければ null）。線が切れている間は、最後の物を fresh: false で出す。会話が消えたら why が付く */
  watch<W extends Watch>(what: W, on: (table: Tables[W["ch"]] | null, fresh: boolean, why?: Why) => void): () => void;
  /** 失敗は DeskError（why つき）で投げる */
  read<K extends ReadOp>(op: K, args: Reads[K]["args"], signal?: AbortSignal): Promise<Reads[K]["data"]>;
  /** id は先に作って渡す（行の番号・会話の番号になる）。同じ id で2回呼んでも、実行は1回 */
  do<K extends DoOp>(op: K, args: Dos[K]["args"], id: Uuid): Promise<DoAnswer<K>>;
  check(id: Uuid): Promise<CommandState>;
  hold(item: Omit<Held, "at">): Promise<void>;
  held(on: (list: Held[]) => void): () => void;
  /** 預かりを取り消す。もう送り始めていたら false */
  drop(id: Uuid): Promise<boolean>;
  /** 画面が表に戻った・電波が戻った */
  wake(): void;
  close(): void;
}
export type CreateDeskLink = (options: {
  lang: "ja" | "en";
  /** UNIHUB の API を呼ぶ（ログインの Cookie は呼ぶ側が付ける）。失敗は { failed } で返す */
  api: <K extends keyof DeviceApi>(action: K, fields: DeviceApi[K]["args"]) => Promise<DeviceApi[K]["data"] | { failed: "account" | "paused" | "offline" | "pending" | "revoked" | "refused" }>;
  /** 本人を分ける印（端末に残す物を、人ごとに分ける） */
  owner: string;
}) => DeskLink;
