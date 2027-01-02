/**
 * AIオフィス（v0.7.0）の型。
 *
 * 会社（Office）＝作業フォルダ1つ＋社員の名簿。社員（Staff）＝AI 1つ＋「仕事のやり方」の文章。
 * 取りまとめ役（lead）だけが社長（利用者）と話し、仕事を社員に振る。
 *
 * 🚨 社員は Claude Code のサブエージェント機能に頼らない。社員1人＝AI のセッション1本にして、
 *    仕事の受け渡しは UNICREW が運ぶ（lib/office/protocol.ts）。こうすると
 *    ①Codex など他社の AI も同じ席に座れる ②誰の作業かが混ざらない（セッションで分かれる）。
 */
import type { ModelId, Provider } from "../types";
import type { Artifact } from "../turn-artifacts";

export interface Department {
  id: string;
  name: string;
  /** 机の島の色（#rrggbb） */
  color: string;
}

export interface Staff {
  /** 本人がこの PC で選んだ設定の番号。場所・契約名・認証情報を会話に持たせない。 */
  cliProfile?: string;
  taskKind?: import("./agents").TaskKind;
  id: string;
  /** 番号は同じ AI が重なった場合だけ表示する。 */
  assignment?: { provider: string; number: number };
  deptId: string | null;
  /** true＝取りまとめ役。会社に1人だけ。社長と話すのはこの人だけ */
  lead: boolean;
  provider: Provider;
  model: ModelId;
  /** 固定版を明示した場合だけ保存する。旧版の別名の扱いは変えない。 */
  modelChoice?: import("./model-options").ModelChoice;
  /** 仕事のやり方（普通の日本語。AI への指示としてそのまま渡る） */
  manual: string;
}

export interface Office {
  /** 本人が一緒に頼んだ案の照合用。依頼や返事の写しは持たない。 */
  comparison?: import("./launch-compare").Comparison;
  importedKey?: string;
  agentNumbers?: Record<string, number>;
  /** 別の相談の開始元。元の会話本文や AI の接続番号は引き継がない。 */
  sideOrigin?: { id: string; createdAt: number; folderVisit?: string; fork?: true };
  /** 旧画面の名簿と会話は従来の保存先に読み取り専用で残す。 */
  legacy?: boolean;
  /** 作成直後の状態と、作成後の変更が取り込まれた状態を見分ける。 */
  worktreeStart?: { folderId?: string; start: string; sourceBranch: string | null; modules?: import("../worktree-modules").ModuleSetup };
  /** 分離した作業先でも元のプロジェクトの下に表示する。 */
  worktree?: { source: string; branch: string; root: string };
  /** 元の場所に会話を戻しても、別フォルダそのものは残す。 */
  parkedWorktree?: import("./handoff").WorktreePair;
  /** 通常のフォルダで最初に使っていたブランチと、最後に確認したブランチ。 */
  localBranch?: { original: string; current: string };
  /** フォルダの選び直しで、元の場所を指定した予定が別のブランチで動かないようにする。 */
  previousBranches?: { workspace: string; original: string; current: string; visit?: string }[];
  /** 未確認のフォルダを再選択したら、前回の予定を自動で有効にしない。 */
  folderVisit?: string;
  id: string;
  name: string;
  /** 本人が一覧から付けた題。AI の仕事の題より先に出し、AI は書き換えない（name にも同じ題を入れて前の版と互換にする） */
  userTitle?: string;
  /** 会社名の下に出す一言（例: SNS運用代行） */
  tagline: string;
  /** 作業フォルダ。社員はこの中で仕事をする。ターミナルの作業フォルダにもなる */
  workspace: string | null;
  /** 部屋の雰囲気（lib/office/themes.ts の id） */
  theme: string;
  /** 自動で進める度合い（無ければ、古い autoMode から読む。どちらも無ければ ask） */
  autoLevel?: AutoLevel;
  /** 古い保存の形（true＝完全自動）。新しく書くときは autoLevel と合わせて書く */
  autoMode?: boolean;
  departments: Department[];
  staff: Staff[];
  /** 担当を別の会話にコピーしても、以前の接続先での選択は引き継がない。 */
  previousModels?: Record<string, import("./model-options").ModelChoice>;
  createdAt: number;
  updatedAt: number;
}

/**
 * 自動で進める度合い。
 * ask＝毎回聞く／tools＝ほぼ全自動（社員が道具を使う許可だけ、聞かずに通す。できあがりの確認と質問は社長を待つ）／
 * full＝完全自動（成果物は OK、通常の質問はおすすめの案で進める。1つの仕事でそれぞれ8回まで。選択式の質問と本人の許可は返事を待つ）
 */
export type AutoLevel = "ask" | "tools" | "full";

export type StaffStatus = "idle" | "working" | "waiting" | "done";

export interface StaffRuntime {
  /** 接続中だけ。取り込んだ会話や再起動先に持ち出さない。 */
  providerTasks?: import("./provider-tasks").LiveProviderTask[];
  /** 公式CLIが受け付けた依頼番号。同じ依頼への追送時だけ使う。 */
  steerTurn?: string;
  /** 直近の入力の見積もり。仕事の累計とは分ける。 */
  latestInput?: number;
  latestCacheMinutes?: 5 | 60;
  context?: import("./context-sample").ContextSample;
  /** その接続の直近の会話量だけ。請求用の累計とは別。 */
  contextSize?: import("./provider-memory").ContextSize;
  placement?: import("./organize").Placement;
  status: StaffStatus;
  /** 頭の上に出す一言（いまやっていること）。無ければ null */
  bubble: string | null;
  /** いま持っている仕事の短い題（案件ボードの付箋に出す） */
  task: string | null;
  /** 取りまとめ役が付けた仕事名（例：コピーライティング）。画面に「〇〇担当」と出すだけ。宛先や照合には使わない */
  job?: string;
  /** このターンで書いている返事（終わったら報告として使う） */
  draft: string;
  /** このターンで道具より前に書かれた依頼の合図。返事の終わりで、最後の文の依頼と合わせて届ける。 */
  carried?: import("./protocol").Delegation[];
  /** この返事のうちに道具で実際に始めた依頼（宛先の番号と本文）。保存しない */
  begun?: string[];
  /** 手動の主会話で計画だけを依頼した一往復。次の依頼に引き継がない。 */
  planning?: true;
  /** 本人が会話を短くしている間。通常の回答や委任の合図は受け取らない。 */
  compaction?: { previous: "idle" | "done"; confirmed?: true };
  /** このターンで使っている道具（tool_use_id → 中身） */
  tools: Record<string, { name: string; input: Record<string, unknown>; done: boolean; error: boolean; result?: string; note?: string; diagnostic?: ReturnType<typeof import("./work-details").failureDetail> }>;
  /** このターンで許可を断られ、その後に返事の文がまだ来ていない */
  denied?: boolean;
  /** このターンの依頼を外へ送る前の確認（OpenCode の send-outside）で断られた：依頼は AI に届いていない */
  unsent?: true;
  /** この仕事で動いた回数 */
  turns: number;
  inputTokens: number;
  outputTokens: number;
  /** 入出力の内訳が届かなかったトークン数。 */
  unsplitTokens?: number;
  /** 同じ担当で別の AI に戻るための控え。発言や認証情報は含めない。 */
  memories?: import("./provider-memory").ProviderMemory[];
  /** CLI 側のセッション ID（続きから再開するため） */
  cliSessionId: string | null;
  /** 同じ会話を再開したとき、前回までの使用量を重ねずに数える。 */
  claudeBaseline?: import("./claude-counts").ClaudeBaseline;
  /** その番号が、この PC の中の AI で話した会話の物（取り込んだ会話では、その可能性がある物も）。外の AI に続きとして渡す前に確かめる。 */
  onThisPc?: boolean;
  /** AI を起動済みか（アプリを開き直すと false に戻る） */
  started: boolean;
  /** 最後の報告・返事の出だし（部屋の中の会話の吹き出しに出す）。古い保存には無い */
  said?: string | null;
  /** いまのセッションを起動したときの AI と作業フォルダ（変わったら、前の続きからは始めない） */
  sessionKey?: string;
  /** いまの会話の Codex を動かした WSL の名前。無ければこの PC（場所が違えば、前の続きからは始めない） */
  cliPlace?: string;
  /** 作業場所を変えて前の会話をやめた。次に始めるとき、前の話を知らないことを伝える。 */
  forgot?: boolean;
  /** 新しい会話で起動してから最初の返事が届くまで持つ、前の会話の控え。届かないまま元の AI に戻せば、こちらに戻す。key は新しい会話の印。 */
  before?: Pick<StaffRuntime, "cliSessionId" | "onThisPc" | "sessionKey" | "cliPlace" | "context" | "latestInput" | "contextSize"> & { key: string };
  /** この時刻に「出社」した（表示だけ。RUNner の仕事を受け取った社員が扉から入ってくる）。保存しない */
  arrive?: number;
  /** いまのターンで数え済みのトークン（実況の数字は同じターンの中で増えていくので差分だけ足す） */
  /** 返事の途中で設定が変わっても、送った時点の AI の使用量として記録する。 */
  turnSource?: Pick<Staff, "provider" | "model" | "modelChoice" | "cliProfile">;
  turnIn: number;
  turnOut: number;
  /** いまのターンで最初に返事か道具が来た時刻（「○秒作業しました」に使う）。ターンが終われば消す */
  turnAt?: number | null;
  /** 依頼、許可への回答、本文・道具の最終時刻。経過時間とは別に数える。 */
  activityAt?: number;
}

export type BossMessageKind = "boss" | "lead" | "question" | "system";

export interface BossMessage {
  /** 個別指示の引用を含む。元の発言は本人の画面に残し、担当変更後も共有には使わない。 */
  privateQuote?: true;
  publication?: import("./conversation-tools").Publication;
  agent?: import("./agents").AgentStamp;
  id: string;
  /** 本体に残る先頭の行だけ：別の保存へ移した、1つ前の行の鍵（older-rows.ts） */
  after?: string;
  /** 会話のいちばん前まで戻してやり直した印だけ：そこにあった行の時刻。これより前の行だけが、この印の前に続く（older-rows.ts） */
  since?: number;
  kind: BossMessageKind;
  /** 発言した社員（boss・system は null） */
  staffId: string | null;
  text: string;
  at: number;
  /** question だけ：答え済みか */
  answered?: boolean;
  /** lead だけ：この返事までにした作業（かかった時間と、使った道具。T3 の「○秒作業しました」） */
  work?: TurnWork;
  workOnly?: boolean;
  /** 書き終わる前に人が止めた返事。完成した返事として扱わない。古い保存には無い */
  stopped?: true;
  steering?: "sending" | "sent" | "unknown";
  steerTiming?: "now" | "next";
  /** 枝分かれ直後の案内から、引用した下書きを取り出す。自動では送らない。 */
  handoffDraft?: string;
  /** 受け取った返事の重複防止用。元の会話の接続や権限は保存しない。 */
  mergedReply?: { from: string; createdAt: number; message: string };
  /** 枝分かれ元の会話までの抜粋を下書きにできる。取り込みは除く。 */
  forkHistory?: true;
  /** 取りまとめ役へその場で入力した指示。承認の記録や、預かったままの文とは分ける。 */
  instruction?: boolean;
  /** 利用者が添付してその場で送った依頼。本文だけで再送しない。 */
  manualAttachment?: boolean;
  filePoint?: import("./rewind").FilePoint;
  rewindDraft?: string;
  /** system だけ：AI が止まった理由の種類。次の一手のボタンを選ぶのに使う */
  failure?: import("./agent-failure").FailureKind;
  /** 分類できない失敗もPCの外には詳細を出さず停止だけを知らせる。 */
  agentStopped?: true;
}

/** 1回の返事までにした作業 */
export interface TurnWork {
  details?: import("./work-details").WorkDetails;
  total?: number;
  failures?: number;
  /** 最初に返事か道具が来てから返事が終わるまで（ミリ秒） */
  ms: number;
  /** 使った道具（人の言葉にしたもの・失敗したか）。多すぎる分は切る */
  tools: { text: string; error: boolean }[];
}

export interface Approval {
  id: string;
  staffId: string;
  title: string;
  body: string;
  /** 見せるファイル（あれば「中身を見る」で開く） */
  file: string | null;
  at: number;
}

export interface PermissionAsk {
  /** 本人がその場で答える質問。操作の許可や通知の返事とは別。 */
  questions?: import("./provider-question").ProviderQuestion[];
  /** 依頼の中身がすべて表示できたときだけ別端末からも回答できる。 */
  complete?: true;
  /** 道具の引数に鍵らしい文字がある（自動で通した記録には本文を残さない）。保存はしない */
  private?: true;
  id: string;
  staffId: string;
  requestId: string;
  toolName: string;
  /** 利用者に見せる説明（何をしようとしているか） */
  text: string;
  at: number;
}

export interface Delivery {
  agent?: import("./agents").AgentStamp;
  id: string;
  staffId: string;
  artifact: Artifact;
  at: number;
  /** 作ったときの仕事（返事待ちの間に別の仕事を受ける会話だけ。完了時のプレビューを仕事ごとに分ける） */
  job?: string;
}

export interface Notice {
  id: string;
  /** 通知を作った時点のAIと、旧版の定型文にだけ必要な表示文。text は原文。 */
  agent?: import("./agents").AgentStamp;
  display?: string;
  staffId: string | null;
  text: string;
  at: number;
}

/** 外から届いた相談（お客さんの問い合わせなど）と、社員が書いた返事の下書き。 */
export interface Inquiry {
  id: string;
  text: string;
  at: number;
  /** 返事の下書き（まだなら null）。送るのは社長（UNICREW は送らない） */
  reply: string | null;
  replyAt: number | null;
}

export interface JobUsage {
  /** 会話内の目標として始めた仕事を、RUNner の完了記録に流さない。 */
  forGoal?: true;
  /** 仕事の開始時に固定。0 は制限なし。会話を開き直しても引き継ぐ。 */
  tokenBudget?: number;
  budgetStopped?: boolean;
  leadTurns: number;
  staffTurns: number;
  inputTokens: number;
  outputTokens: number;
  unsplitTokens?: number;
  startedAt: number | null;
  /** この仕事の題（最初の指示）。RUNner に「済んだ」と書くときの見出し */
  title?: string;
  /** 題を決めたときに、もとの指示（切る前の全体）を確かめた結果。true なら RUNner には題を出さない。
   *  無いのは 0.10.2 までの保存（確かめていない） */
  titlePrivate?: boolean;
  /** 題は利用者が担当に直接頼んだ文から付けた。AI に渡す候補・知らせでは題を出さない（画面と RUNner には出す） */
  titleDirect?: true;
  /** 動いていた時間の合計（ミリ秒）。動いている間は startedAt からの経過を足して出す */
  activeMs: number;
  activeSince: number | null;
}

/**
 * 社員（子の会話）の1行（2026-12-13 段3・束ね役のチャット）。
 * in＝取りまとめ役から渡された仕事／out＝社員の返事／tool＝使った道具の一覧／system＝止まった等の知らせ
 */
export interface ThreadLine {
  privateQuote?: true;
  /** 道具の行だけ。報告や回答の本文には使わない。 */
  details?: import("./work-details").WorkDetails;
  /** 依頼行に結び付ける。元の依頼文・個別の手順・返答を二重に保存しない。 */
  delegation?: import("./delegated-task").Delegation;
  publication?: import("./conversation-tools").Publication;
  agent?: import("./agents").AgentStamp;
  id: string;
  role: "in" | "direct" | "out" | "tool" | "system";
  sender?: import("./agents").AgentStamp;
  text: string;
  at: number;
  /** out だけ：書き終わる前に人が止めた返事。古い保存には無い */
  stopped?: true;
}

/** 会社1つの「いま」。保存して開き直しても続きが見える。 */
export interface OfficeRun {
  localGoal?: import("./local-goal").LocalGoal;
  /** 送付中または移動後の元の会話。認証情報・送った本文や差分はここに保存しない。 */
  deviceMove?: import("./device-move").DeviceMove;
  /** 再起動前に途中だった仕事の件数。主担当へ伝えたら外す。 */
  interruption?: import("./turn-context").InterruptedWork;
  /** 前回届いた手動の依頼だけが対象。新しい送信が始まる前に外す。 */
  continuation?: import("./continue-after-close").Continuation;
  importedChat?: import("./imported-chat").ImportedChat;
  reviewRoster?: string;
  rewind?: import("./rewind").RewindCopy;
  /** この会話で出した、道具の画面の番号。会話を消すときに保存も消す。 */
  screens?: { id: string }[];
  routineResults?: import("./routine-history").RoutineResult[];
  history?: import("./usage").UsageRow[];
  limits?: import("./usage").Limit[];
  limitWait?: import("./limit-wait").LimitWait;
  officeId: string;
  staff: Record<string, StaffRuntime>;
  log: BossMessage[];
  approval: Approval | null;
  permissions: PermissionAsk[];
  deliveries: Delivery[];
  notices: Notice[];
  /** 相談の受け箱（新しいものが先） */
  inbox: Inquiry[];
  /** 下書きを待っている相談と、それを扱った番（lib/office/inquiries.ts）。その場だけの記録で、保存しない */
  inquiries?: import("./inquiries").InquiryLink[];
  /** OK が出た時刻（社員が喜ぶ動きのきっかけ）。無ければ 0 */
  cheerAt: number;
  usage: JobUsage;
  /** 取りまとめ役が返事を待っている社員（報告がそろったらまとめて渡す） */
  awaiting: string[];
  /** 道具の前に書かれ、送っていない依頼の知らせ。次に取りまとめ役へ送る文の頭に付ける。 */
  unsentNote?: string;
  /** 利用者の次の発言まで、送っていない依頼を取りまとめ役に聞き直さない。 */
  unsentAsked?: true;
  /** そろうまで預かっている報告。job＝止めて置いた仕事の報告（いまの仕事の報告には付けない） */
  reports: OfficeReport[];
  /** 返事待ちの間に別の仕事を受けたとき、止めて置いた仕事（lib/office/jobs.ts）。無ければ仕事は1件 */
  jobs?: OfficeJob[];
  /** いまの取りまとめ役の番が受け持つ仕事の番号と受け付けた時刻（別の仕事を受けたときだけ付く） */
  jobId?: string;
  jobAt?: number;
  /** 別の仕事で手がふさがっていて渡さなかった依頼。次に取りまとめ役へ送る文の頭で1回だけ伝える */
  busyNote?: string;
  /** 利用者が「返事を待つ間も新しい仕事を受け付ける」を選んでいるか（最後に届いた指示の時点） */
  parallel?: true;
  /** いまの仕事の版。取り消し・対象の付け替えで進める。取りまとめ役の返事は、送ったときの版と同じときだけ実行する */
  jobRev?: number;
  /** 取りまとめ役が判断に使う事実（報告・仕事の一覧）の版。変わるたびに進める */
  ctx?: number;
  /** 取りまとめ役のいまの番が、どの仕事のどの版に向けたものか（lib/office/jobs.ts） */
  leadTurn?: LeadTurn;
  /** 次に取りまとめ役へ送る番の予定（送る直前に leadTurn へ移す。保存には残さない） */
  turnPlan?: TurnPlan;
  /** 停止を頼んで、まだ止まったと確かめられていない担当 */
  stopping?: string[];
  /** 返事待ちの間に預かった指示がある（渡すときに、どの仕事への指示かを取りまとめ役に判断してもらう） */
  pendingTriage?: true;
  /** 取りまとめ役の番が失敗した：報告を自動では渡し直さず、利用者が次に話しかけるまで預かる */
  holdDelivery?: true;
  /**
   * 取りまとめ役の番が途中で止まり、実行されたか分からないまま止めた依頼（担当と仕事）。
   * 同じ仕事の中では、その担当へ自動で頼み直さない。利用者がその依頼を再開するか、その担当に直接話しかけたら外す
   */
  heldDispatch?: { staff: string; job?: string; task?: string; at: number }[];
  /** 取り消した・止めた仕事を、次に取りまとめ役へ送る文の頭で1回だけ伝える */
  jobNote?: string;
  /**
   * 担当の報告を待つ間に取りまとめ役が書いた確認・質問（開かずに残す）。job＝その仕事（番号の無い会話では無し）、
   * staff＝待っていた担当。その仕事の報告を渡す番の頭で1回だけ伝え、仕事が消えたら捨てる（利用者には書いた時点で記録に見せてある）
   */
  deferredAsks?: DeferredAsk[];
  /** 取りまとめ役の確認・質問の正本（lib/office/asks.ts）。questionJob 以下の4つと deferredAsks は前の版の記録（読み込み時にここへ移す） */
  asks?: OfficeAsk[];
  /** 取り消しで提示中の確認・質問が外れた：次の確認・質問は、利用者の次の発言のあとで出す（打ちかけの答えを別の質問に入れない） */
  askPause?: true;
  /** 取りまとめ役が、仕事を決めたうえで利用者に質問した（その仕事の番号）。答えはその仕事の続きとして渡し、選び直させない */
  questionJob?: string;
  /** questionJob の質問への答えと一緒にだけ渡す知らせ（止めて置いた仕事へ付け替えたこと）。答える前に止めたら渡さない */
  questionNote?: string;
  /** questionJob を結び付けた質問（記録の番号）。ほかの経路の質問への答えに、この結び付きを使わない */
  questionId?: string;
  /** 完全自動で答えた質問（記録の番号）で、取りまとめ役がまだ受け取った様子が無いもの。送る前に取り消し・停止したら質問を開き直す */
  autoAnswering?: string;
  /** 仕事が進行中か（社長の番でない） */
  busy: boolean;
  /** 取りまとめ役の手が空くのを待っている指示（作業中・確認待ちの間に届いたもの） */
  pending?: string[];
  /** 渡さないまま列から取り消した指示の数。会話の記録には残るので、渡し終えた一通を数えるときに引く。UNICREW を開き直すと 0 から数える */
  withdrawn?: number;
  /** 停止・再起動で止めた本人の文。自動で送る列・添付・許可とは分ける。 */
  pausedRequests?: import("./paused-requests").PausedRequest[];
  /** 添付の実体はこの窓の送信担当だけが持つ。保存からは選び直しに限って戻す。 */
  waitingFiles?: import("./waiting-files").WaitingFiles;
  pendingTarget?: string;
  /** 取りまとめ役への初回の指示を送ったか（社員名簿の案内を1回だけ添える） */
  briefed: boolean;
  /** この仕事で、質問に「おすすめで進めて」と自動で返した回数（多すぎたら社長に聞く）。古い保存には無い */
  autoAnswers?: number;
  /** 宛先の確認をやり直している間だけ。別の相手への自動転送はしない。 */
  checkingRecipient?: true;
  /** この仕事で、確認を待たずに OK として進めた回数（多すぎたら社長に見てもらう）。古い保存には無い */
  autoApprovals?: number;
  /** 自動で通した道具の許可の記録（新しいものが先。あとで何を通したか確かめられるように、省略せずに残す）。古い保存には無い */
  autoLog?: AutoLogEntry[];
  /** 社員ごとの会話（子の会話）。取りまとめ役との会話は log。古い保存には無い */
  threads?: Record<string, ThreadLine[]>;
}

/** 担当の報告（取りまとめ役へまとめて渡すまで預かる）。job＝止めて置いた仕事の報告 */
export interface OfficeReport {
  staffId: string; text: string; files: string[]; failed: boolean; questionTo?: string; directAttachment?: boolean; job?: string;
  /** 直接の依頼の控え（NOTE）の宛先の担当。担当が受け取る前に止まったら、この担当の控えだけを外す */
  directTo?: string;
  /** 途中で止まった報告のうち、担当が依頼を受け取っていた（返事の文・道具・出力があった）もの */
  received?: true;
  /** 報告の番号（取りまとめ役のどの番に渡したかを照合する） */
  id?: string;
  /** 一度渡したが、その番が途中で止まり、取りまとめ役が受け取ったかを確かめられなかった（渡し直すときに断りを付ける） */
  uncertain?: true;
}

/** 止めて置いた仕事（返事待ちの間に別の仕事を受けたとき）。本文は持たず、担当の番号と題だけ。 */
export interface OfficeJob {
  id: string;
  /** この仕事で報告を待っている担当 */
  staff: string[];
  /** 受け付けた時刻 */
  at: number;
  title?: string;
  titlePrivate?: boolean;
  /** 版（取り消し・付け替えで進む） */
  rev?: number;
  /** stopped＝止めた（受け取った報告は残す・続きを頼める）／cancelled＝取り消した（担当が止まったと確かめたら消す） */
  state?: "stopped" | "cancelled";
  /** 止めるときに作業中だった担当（run.stopping に残っている間は「停止を確認中」） */
  halted?: string[];
  /** 開き直しなどで、担当が止まったかを確かめられなかった */
  uncertain?: true;
  /** 取りまとめ役の番の失敗で預かった報告の仕事（定期実行で止めて置いた）。利用者が話しかけるまで渡さない */
  held?: true;
  /** 題は利用者が担当に直接頼んだ文から付けた（OfficeUsage.titleDirect と同じ） */
  titleDirect?: true;
}

/** 取りまとめ役の1回の番。返事の合図は、この仕事・この版にだけ効く。 */
export interface DeferredAsk { job?: string; staff: string[]; kind: "question" | "approval"; text: string; at: number }

/**
 * 取りまとめ役の確認・質問の正本（lib/office/asks.ts）。作った時点の宛先（仕事・版・番）を固定し、答えはこの番号で渡す。
 * held＝未提示／shown＝提示中（写し：run.approval・質問の行）／answered＝回答済み・まだ渡していない／sending＝渡した番が進行中／
 * unknown＝渡した番が返事を終えずに閉じ、届いたか分からない（自動では送り直さない）／unassigned＝宛先が決まらない（答えを受け付けない）／
 * closed＝宛先の仕事が止まった・取り消されたまま、利用者が答えずに次の指示を話したので閉じた（宛先は残す。あとの答えは元の仕事の番号つきで止めた指示へ）
 */
export interface OfficeAsk {
  id: string;
  /** job＝仕事への確認・質問／triage＝アプリの「どの仕事か」の質問（答えは振り分けの番へ） */
  route: "job" | "triage";
  /** 作った時点の仕事の番号（番号の無い会話は undefined＝その会話の唯一の仕事） */
  job?: string;
  /** 作った時点のその仕事の版（止めた・取り消した・閉じたで進む。違えば宛先は無くなった） */
  rev: number;
  /** 書かれた番（LeadTurn.id） */
  turn?: string;
  kind: "question" | "approval";
  staffId: string;
  agent?: import("./agents").AgentStamp;
  /** 質問の全文（確認は題） */
  text: string;
  body?: string;
  file?: string | null;
  /** 答えと一緒にだけ渡す知らせ（止めて置いた仕事へ付け替えたこと） */
  note?: string;
  /** triage：出したときの候補（並びのまま）と、元の利用者の発言の記録の番号 */
  choices?: { job: string; rev: number }[];
  request?: string;
  /** triage：元の発言から付けた題（新しい仕事を選んだときの題） */
  title?: string;
  titlePrivate?: boolean;
  state: "held" | "shown" | "answered" | "sending" | "unknown" | "unassigned" | "closed";
  /** 取りまとめ役へ渡す文（利用者の答え・OK／差し戻し・自動の答え） */
  answer?: string;
  auto?: true;
  /** 番号の無い仕事（返事待ちの受け付けを使っていない会話）が完了・停止で閉じた（その仕事への「届いたか分からない」答えは、もう宛先が無い）。 */
  ended?: true;
  /** 出している間に、本人がこの仕事を止めた・取り消した回数（質問だけ）。札は残るが、最後に止める前に書いた答えでは仕事を再開しない（owner-ready.ts の askedMark） */
  stopped?: number;
  at: number;
}

export interface LeadTurn {
  id: string;
  /** 対象の仕事（番号の無い従来の仕事は undefined） */
  job?: string;
  rev: number;
  ctx: number;
  /** この番で渡した報告の番号と中身（番が失敗したら、止めた仕事として残す） */
  results: string[];
  delivered?: OfficeReport[];
  /** 前の版の記録（読み込み時に run.asks の unknown へ移す） */
  asks?: DeferredAsk[];
  /** この番で渡した答え（ask の番号）。番が返事を終えて閉じたら渡し終え、そうでなければ unknown */
  answers?: string[];
  /** 番を送ったときに、いまの仕事で報告を待っていた担当（この番のうちに新しく頼んだ担当と分けるため） */
  staff?: string[];
  /** 利用者の発言（Request）の記録の番号 */
  request?: string;
  /** どの仕事への指示かを選んでもらう候補（番号は 1 から） */
  choices?: string[];
  /** 新しい仕事になったときの題 */
  title?: string;
  titlePrivate?: boolean;
  /** この番に添えた仕事の知らせ（jobNote）。番が送れなかった・途中で止まったら戻す（書き直さないでの知らせを失わない） */
  jobNote?: string;
  at: number;
}

/** 次の番の予定。choices があれば、取りまとめ役に対象の仕事を選んでもらう。 */
export interface TurnPlan {
  /** 前の番の続きとして、アプリが送る知らせの番（宛先の聞き直し・仕事の付け替えなど） */
  follows?: true;
  choices?: string[];
  title?: string;
  titlePrivate?: boolean;
  delivered?: OfficeReport[];
  answers?: string[];
}

/** 画面や AI から届く出来事。engine.step に渡す。 */
export type OfficeInput =
  | { t: "goal"; change: import("./local-goal").GoalAction; at: number }
  | { t: "compact"; at: number; idleUntil?: number }
  | { t: "delegate"; address: string; text: string; at: number; limits?: import("./delegated-task").TaskLimits; job?: string }
  | { t: "task_stop" | "task_resume"; taskId: string; by: "user" | "lead"; at: number }
  | { t: "organize"; staffId: string; choice: import("./organize").Choice; reminders?: import("./organize").Reminders; at: number }
  | { t: "idle_stopped"; staffId: string }
  /** 停止を頼んだ担当が止まったと確かめられた */
  | { t: "stop_confirmed"; staffId: string; at: number }
  /** 停止を頼んだが、止まったと確かめられなかった（「止まったか分からない」として残す） */
  | { t: "stop_failed"; staffId: string; at: number }
  /** 利用者が仕事一覧から、その仕事だけを取り消す */
  | { t: "job_cancel"; job: string; at: number }
  /**
   * 利用者が「届いたか分からない」答えを、内容を確かめて送り直すと選んだ（画面のボタンからだけ。自動では出さない）。
   * 宛先の仕事が続いていれば次の番で渡す。止まっていれば、質問への答えは止めた指示に残し、確認は取り下げる
   */
  | { t: "ask_resend"; askId: string; at: number }
  /** 利用者が、渡さなかった確認・質問の記録（届いたか分からない・宛先が決まらない・閉じた）を一覧から消した */
  | { t: "ask_dismiss"; askId: string; at: number }
  | { t: "remember_send"; staffId: string; value: import("./continue-after-close").Continuation }
  | { t: "interruption_sent"; value: import("./turn-context").InterruptedWork }
  /** 完全自動の答えを、その質問の取りまとめ役へ実際に書き込み終えた（送った本人だけが出す。届いた出来事からは推し量らない） */
  /** 答えを渡す送信を取り下げた（auto＝送る前に完全自動が切られた／unsaved＝送る前の保存ができなかった） */
  | { t: "send_withdrawn"; staffId: string; asks: string[]; reason: "auto" | "unsaved"; at: number }
  | { t: "direct"; staffId: string; text: string; at: number; attached?: boolean }
  | { t: "boss"; text: string; at: number; continueWork?: import("./continue-after-close").Continuation; planning?: true; attached?: boolean; filePoint?: import("./rewind").FilePoint; routine?: import("./routine-history").RoutineStart; resume?: import("./paused-requests").PausedRequest;
      /** 返事待ちの間も新しい仕事として受け付ける（設定） */ parallel?: boolean;
      /** 画面が表示していた質問（ask の番号）への答え。番号の無い発言は、前の版の会話を除き、質問の答えにしない */ askId?: string;
      /** 文の中に引いた、仕事が止まった質問の番号。答えはこの文で渡るので、渡さないという知らせを出さずに閉じる */ quoted?: string }
  | { t: "discard_request"; item: import("./paused-requests").PausedRequest; at: number }
  | { t: "steer"; text: string; at: number }
  | { t: "steer_result"; id: string; sent: boolean; timing?: "now" | "next" }
  | { t: "revise_queue"; queue: string[]; index: number; change: "up" | "down" | "remove" | "edit"; text?: string; at: number }
  | { t: "inquiry"; text: string; at: number }
  | { t: "approve"; ok: boolean; comment: string; at: number; /** 通知のボタンから届いたとき：どの確認への答えか（いまの確認と違えば何もしない） */ approvalId?: string }
  | { t: "permission"; askId: string; allow: boolean; note?: string; at: number }
  | { t: "provider_answer"; askId: string; picks: import("./provider-question").ProviderPick[] | null; at: number }
  | { t: "stop"; at: number; budget?: boolean }
  /** 「最後まで自動で進める」に切り替えた：いま待っている許可・確認・質問を自動で進める */
  | { t: "auto"; at: number }
  | { t: "agent"; staffId: string; ev: OfficeAgentEvent; at: number }
  | { t: "starting_fresh"; staffId: string; sessionKey: string; place?: string; at: number }
  /** 新しい会話で一度も返事をもらえていないので、前の会話に戻す */
  | { t: "fresh_undo"; staffId: string }
  | { t: "started"; staffId: string; sessionKey?: string; place?: string; /** 前の会話の続きではない（前の会話の番号は捨てる） */ fresh?: boolean }
  /** 社員を消した・設定を変えたあとに、待ち合わせをそろえ直す */
  | { t: "sync"; at: number }
  /** 会社を切り替える・消すとき：動いている AI を全部止める（確認待ちの札は残す） */
  | { t: "suspend"; at: number; /** 利用者が別の会話へ移ったため。止めた仕事があれば、会話にそう残す（場所の引っ越しやブランチの切り替えでは付けない） */ moved?: boolean }
  | { t: "start_failed"; staffId: string; message: string; at: number; attached?: boolean; /** この起動で新しい会話を始めた */ fresh?: boolean; toolSettingsBlocked?: boolean; /** message を言葉に直した後でも分かるように、元の失敗の種類を渡す */ failure?: import("./agent-failure").FailureKind };

/** lib/tauri.ts の AgentEvent から session_id を外したもの（誰のものかは staffId で渡す）。 */
export type OfficeAgentEvent =
  | { kind: "ready" }
  | { kind: "context_compacted" }
  | { kind: "steer_ready"; turn: string }
  | { kind: "provider_tasks"; tasks: import("./provider-tasks").ProviderTask[] }
  | { kind: "cli_session_id"; cli_session_id: string; on_this_pc?: boolean }
  | { kind: "resume_lost" }
  | { kind: "assistant_text"; text: string }
  | { kind: "tool_use"; tool_use_id: string; tool_name: string; tool_input: Record<string, unknown> }
  | { kind: "tool_result"; tool_use_id: string; is_error: boolean; content: unknown }
  | { kind: "permission_request"; request_id: string; tool_name: string; input: Record<string, unknown> | null } // null＝何をするのかの中身が届いていない
  | { kind: "usage_delta"; input_tokens?: number; output_tokens?: number; cache_read_tokens?: number; cache_creation_tokens?: number; cache_ttl_minutes?: number; iteration_input_tokens?: number }
  | { kind: "rate_limit"; source?: "codex"; observed_at?: number; window: import("./usage").LimitWindow; utilization: number; resets_at: number }
  | { kind: "result"; subtype: string; cost_usd?: number | null; usage?: unknown }
  | { kind: "notice"; code: string }
  | { kind: "error"; message: string };

/** 自動で通した道具の許可1件。 */
export interface AutoLogEntry {
  agent?: import("./agents").AgentStamp;
  id: string;
  staffId: string;
  /** 何をしようとしていたか（コマンドは省略しない） */
  text: string;
  at: number;
}

/** 通知に付けるボタン。tag＝何への答えか（`perm:<許可の id>`／`approval:<確認の id>`）。 */
export interface AttentionAsk {
  tag: string;
  actions: { id: string; label: string }[];
}

/** engine.step が「外でやってほしいこと」として返すもの。 */
/**
 * 「完全自動」の設定で、利用者の代わりに送る返事（確認の OK・質問へのおすすめ）。
 * 送る直前にまだ完全自動かを確かめ、切られていたら送らずに利用者の判断待ちへ戻すために、元の確認・質問を持たせる。
 */
export type AutoReply = { kind: "asks"; ids: string[] };

export type OfficeEffect =
  | { t: "compact"; staffId: string; expected: string; idleUntil?: number }
  | { t: "send"; staffId: string; text: string; /** 完全自動の設定で利用者の代わりに送る返事 */ auto?: AutoReply;
      /** 取りまとめ役へ送るときだけアプリが前後に添える事実（送る直前に本文とつなぐ。本文の照合には使わない） */
      before?: string; after?: string;
      /** この送信で渡す答え（ask の番号）。送る前に保存し、保存できなければ送らない */
      answers?: string[] }
  | { t: "stop"; staffId: string }
  | { t: "permission"; staffId: string; requestId: string; allow: boolean; picks?: import("./provider-question").ProviderPick[];
      redirect?: { id: string; text: string; turn?: string } }
  | { t: "attention"; staffId: string; title: string; body: string; /** 通知に付けるボタン（押されたら tag と id が戻ってくる）。無ければ知らせるだけ */ ask?: AttentionAsk }
  | { t: "preview"; artifacts: Artifact[] }
  /** 依頼を受ける AI が仕事を完了にした：ランナー経由で RUNner に「済んだタスク」として書き込む（run-done）。jobKey＝この仕事の始まりの時刻（同じ仕事で2回書かない） */
  | { t: "runner_done"; title: string; summary: string; jobKey: number };
