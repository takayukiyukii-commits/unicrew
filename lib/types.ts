import type { SurfaceSettings } from "./surfaces";
import type { ReadingSettings } from "./reading";

/**
 * 旧形式と上限時の代替モデルは CLI の別名で持つ。固定版と推論の強さは office/model-options.ts。
 *
 * 🚨 2026-10-07 実測：以前は `claude-opus-4-7` のように版数を固定していたため、
 *    CLI が新しいモデルを出しても古いモデルで動き続けていた。古いモデルは
 *    ①1トークンあたりの単価が高い（Opus 4.7 は Opus 5.5 の約1.25倍、Sonnet 4.6 は Sonnet 5.5 の約1.5倍）
 *    ②既定の思考の深さが深い（Opus 4.7 = xhigh / Sonnet 4.6 = high。現行モデルは medium）
 *    の二重で、同じ作業をターミナルより多く使っていた（ターミナルは版数を渡さない）。
 *    別名を渡すと CLI が常に現行モデルを選ぶ（実測: opus→claude-opus-5-5 / sonnet→claude-sonnet-5-5）。
 */
export type ModelId = "opus" | "sonnet" | "haiku";

export const MODEL_LABELS: Record<ModelId, string> = {
  // 前のチャットで選ぶ名前。版は書かない（実際の版は利用先が決める）。
  opus: "Claude Opus",
  sonnet: "Claude Sonnet",
  haiku: "Claude Haiku",
};

/**
 * 保存済みの値（旧版の `claude-opus-4-7` など）を別名へ直す。
 * 読めない値は sonnet に倒す（チャットの既定と同じ）。
 */
export function normalizeModelId(m: unknown): ModelId {
  if (typeof m !== "string") return "sonnet";
  const s = m.toLowerCase();
  if (s === "opus" || s === "sonnet" || s === "haiku") return s;
  if (s.includes("opus")) return "opus";
  if (s.includes("haiku")) return "haiku";
  return "sonnet";
}

/**
 * CLI に渡すモデル名。Claude にだけ別名を渡し、他社の CLI には渡さない（空＝その CLI の既定）。
 * 他社 CLI に `sonnet` を渡すと、モデルが無いエラーで起動直後に落ちる。
 */
export function cliModelFor(provider: string, model: unknown): string {
  return provider === "claude" ? normalizeModelId(model) : "";
}

export type Role = "user" | "assistant";

export interface ToolUseBlock {
  kind: "tool_use";
  toolUseId: string;
  toolName: string;
  input: Record<string, unknown>;
  status: "pending" | "approved" | "denied" | "completed" | "errored";
  result?: string;
  isError?: boolean;
}

export interface TextBlock {
  kind: "text";
  text: string;
}

export type Block = TextBlock | ToolUseBlock;

export interface MessageStats {
  /** Claude/Codex に送られた入力トークン（このターンの追加分。キャッシュ含む合計） */
  inputTokens: number;
  /** Claude/Codex から返ってきた出力トークン */
  outputTokens: number;
  /** キャッシュ読み出しで節約できた入力分 */
  cacheReadTokens: number;
  /** キャッシュ書き込みに使った入力分 */
  cacheCreationTokens: number;
  /** 応答全体（送信〜completed）の経過ミリ秒 */
  durationMs: number;
  /** 最初のテキスト到達までの「考え中」ミリ秒（null = 計測できなかった/text無し） */
  thinkingMs: number | null;
}

export type AuditDepth = "quick" | "deep";
export type AuditLayer = 1 | 2 | 3;

/**
 * 相互監査（v0.4.0）。監査役（実装した会社と別の会社のAI・読み取り専用）の応答に付く。
 */
export interface AuditMeta {
  /** 監査役のプロバイダ */
  auditor: Provider;
  /** 表示用のキャラ（監査役のアバター） */
  characterId: string;
  /** 実装したプロバイダ（分からなければ null） */
  implementer: Provider | null;
  /** 観点（1=コードの正しさ 2=表示と実装の一致 3=運用） */
  layer: AuditLayer;
  depth: AuditDepth;
  /** 別会社を用意できず、同じ会社のAIに監査させた（自己点検に近い） */
  sameCompany: boolean;
  /** 監査した作業フォルダ（worktree 隔離中はそのスロットの worktree） */
  targetCwd: string;
}

export interface Message {
  id: string;
  role: Role;
  content: string;
  attachments?: MessageAttachment[];
  blocks?: Block[];
  createdAt: number;
  /** どのプロバイダの応答か。user メッセージや単独モードでは未定義。 */
  provider?: Provider;
  /**
   * N-way並列で同じproviderが複数いる場合（Claude×Claude×Codex 等）に
   * どのスロットの応答かを識別するためのID。`Thread.participants[].id` を指す。
   * 旧2way構造のスレッドでは未定義（provider で十分判別可能）。
   */
  participantSlotId?: string;
  /** 議論モードでの役割。未指定はparticipant扱い。moderatorは中立審判（Phase 2）。 */
  participantRole?: ParticipantRole;
  /** 会議モードの何ラウンド目か。0 = 最初の応答、1+ = 議論ラウンド */
  conferenceRound?: number;
  /** トークン消費・所要時間のスナップショット。assistant のみ。 */
  stats?: MessageStats;
  /**
   * チェックポイント（v0.4.0）。この発言を送る直前の作業ツリーを記録した commit（cwd → oid）。
   * refs/unicrew/checkpoints/<thread8>/<seq> が指す。user メッセージだけ。
   * 「ここに戻す」はこの時点にファイルだけ戻す（会話は消さない・HEAD/index も動かさない）。
   */
  checkpoint?: Record<string, string>;
  /** 相互監査（v0.4.0）。監査役の応答にだけ付く（バッジ表示・「指摘を実装AIに渡す」の根拠）。 */
  audit?: AuditMeta;
  /** 起動や送信に失敗したことを伝える発言。画面の言語が変わっても失敗と分かるように持つ。 */
  failed?: true;
}

export interface MessageAttachment {
  id: string;
  kind: "image" | "file";
  name: string;
  path: string;
  mime: string;
}

export type ParticipantRole = "participant" | "moderator";

/**
 * N-way並列の参加者スロット。
 *
 * 1スレッドに複数置ける（最大4まで現UI想定）。同じプロバイダを複数置いても良い
 * （例: Claude×Claude×Codex で PM/エンジニア/批評家の3体）。
 */
export interface ParticipantSlot {
  /** スロット識別子。session_id の suffix に使うため英数のみ推奨。 */
  id: string;
  provider: Provider;
  characterId: string;
  /**
   * "participant"（既定）= 議論に参加する通常メンバー
   * "moderator"        = 中立審判。議論を読み合意度・残論点・推奨アクションをJSONで返す
   */
  role?: ParticipantRole;
  /**
   * worktree 隔離（v0.4.0）。並列・議論モードで AI ごとに切った独立チェックアウトの場所。
   * 設定されていれば subprocess の cwd はこのパスになる（thread.workspace ではなく）。
   * 単独スレッド・plan モード・moderator・git 管理外では未設定のまま。
   */
  worktreePath?: string;
  /** 上の worktree に対応するブランチ名（unicrew/<thread8>/<slot>）。取り込みに使う。 */
  worktreeBranch?: string;
}

export interface Character {
  id: string;
  name: string;
  roleTag: string;
  emoji: string;
  /**
   * lucide-react のアイコン名。指定されていればキャラ表示時 emoji より優先される。
   * サイドバーやモーダルと同じ白黒ラインアートで統一したいキャラに付ける。
   */
  iconName?: string;
  /** ローカル画像の絶対パス。Tauri convertFileSrc で表示。null ならemoji表示。 */
  avatarPath: string | null;
  accentColor: string;
  /** 役割としての指示プロンプト（何の専門家か、思考の癖）。 */
  systemPrompt: string;
  /** 人格テンプレID。lib/personalities.ts から選ぶ。null なら口調指示なし。 */
  personalityId: string | null;
  defaultModel: ModelId;
  /** 既定プロバイダ。並列モード時は両方走らせるためここは「単独モードでの既定」 */
  provider: Provider;
  description: string;
  /** true = 組み込みテンプレート（編集・削除不可、複製のみ）。false = ユーザー作成 */
  isTemplate: boolean;
  /**
   * このキャラがどのテンプレを元に複製されたか（テンプレID、例: "tmpl-ceo"）。
   * テンプレ一覧で「ユーザーが既に複製済みのテンプレ」を二重表示しないために使う。
   * ゼロから作った場合は undefined。旧データ（このフィールドが無いユーザーキャラ）も undefined になる。
   */
  clonedFrom?: string;
}

export interface Thread {
  id: string;
  title: string;
  /** ユーザーが手動で題名を変えた場合 true。以後は初回プロンプト等で上書きしない。 */
  titleEdited?: boolean;
  /**
   * 単独モードのキャラ。並列モードでも `splitCharacterIds` 未設定なら両プロバイダ共通フォールバックとして使う。
   */
  characterId: string;
  /**
   * 並列モード時のプロバイダ別キャラ（旧2way専用）。
   * 設定されていれば Claude / Codex で別人格になる（CDO×CMO 議論など）。
   * 未設定なら `characterId` を両方に使う（後方互換）。
   *
   * Phase 1 以降は `participants` が優先される（N-way対応）。
   */
  splitCharacterIds?: { claude: string; codex: string };
  /**
   * N-way並列の参加者リスト。
   * 設定されていれば `splitCharacterIds` よりこちらが優先される。
   * 2人以上で「並列モード」、3人以上で「3-way / N-way」扱い。
   * 同じプロバイダを複数並べても良い（Claude×Claude×Codex 等）。
   */
  participants?: ParticipantSlot[];
  /**
   * 議論モード（conferenceMode）での総合評価役。
   * 設定されていれば各ラウンド終了時に participants の発言を読み、合意度スコア・残論点・
   * 推奨アクションをJSONで返す。Phase 2機能。
   */
  moderator?: ParticipantSlot;
  model: ModelId;
  workspace: string | null;
  messages: Message[];
  createdAt: number;
  updatedAt: number;
  /** true なら Claude と Codex を並列実行（左右2カラムで表示） */
  splitMode: boolean;
  /** splitMode且つ true なら、両AIが互いの回答を読んで批判・改善を繰り返す */
  conferenceMode: boolean;
  /** 最大ラウンド数（デフォルト 3） */
  conferenceMaxRounds: number;
  /**
   * このスレッドで AI に覚えておいてほしいこと（Memory.md 方式）。
   *
   * - 右サイドバーで自由記述
   * - 各送信時、system_prompt の先頭に「## ユーザーが覚えてほしいこと」として注入される
   * - 再起動後 CLI が文脈を忘れていても、ここに書いてあれば保持される
   * - 空欄ならノーオペ
   */
  persistentMemory?: string;
  /**
   * Claude CLI の session ID。--resume <sid> で本物の継続セッションに繋ぐため永続化する。
   * 取得元は stream-json 出力の最初の `system.init` イベント。
   */
  claudeSessionId?: string;
  /**
   * Codex CLI の session ID。`codex exec resume <sid>` で同上。
   */
  codexSessionId?: string;
  /**
   * パーミッションモード（Shift+Tab で切替）。
   * - "acceptEdits"（既定）: AI のファイル編集・コマンド実行を自動許可（従来挙動）
   * - "plan": 読み取り・分析のみ。Claude は --permission-mode plan、Codex は read-only sandbox
   *
   * 切替時は両 provider の subprocess を停止し、次回送信時に新モードで再 spawn する。
   * 未設定（旧スレッド）は acceptEdits 扱い。
   */
  permissionMode?: PermissionMode;
  /**
   * 差分ビュー（v0.4.0）の基準。ユーザー送信のたびに「ターン開始時の作業ツリー」を
   * git の tree オブジェクトとして記録する（cwd → tree oid）。利用者の index/HEAD は動かさない。
   * worktree 隔離中はスロットごとに cwd が違うので複数持つ。未記録なら HEAD 比較に落ちる。
   */
  turnBase?: Record<string, string>;
  /**
   * サイドチャット（v0.4.0）。"side" は本線（parentId）から派生した脇の相談（plan 固定・入れ子不可）。
   * 未設定は本線。
   */
  kind?: "side";
  parentId?: string;
  /** 閉じたスレッド（削除しない・サイドバーから隠す）。サイドチャットの「閉じる」はこれ */
  archived?: boolean;
  /** 「親に戻す」で受け取ったサイドの結論。次の送信に「## サイドチャットの結論」として前置きして消える */
  pendingSideConclusions?: string[];
}

export type PermissionMode = "acceptEdits" | "plan" | "deepThink" | "careful";

export const PERMISSION_MODE_LABELS: Record<PermissionMode, string> = {
  acceptEdits: "自動編集",
  plan: "プランモード",
  deepThink: "熟考モード",
  careful: "丁寧モード",
};

/**
 * Shift+Tab で循環する順序。自動編集 → プラン → 熟考 → 丁寧 → 自動編集…
 */
export const PERMISSION_MODE_ORDER: PermissionMode[] = [
  "acceptEdits",
  "plan",
  "deepThink",
  "careful",
];

/**
 * 「熟考」「丁寧」はあくまで UNICREW 側の振る舞いモード（system prompt で制御）。
 * 実 CLI に渡すパーミッションは acceptEdits/plan の2値だけなので、ここで畳む。
 * - plan          → "plan"（読み取り専用 / Claude --permission-mode plan, Codex read-only）
 * - それ以外       → "acceptEdits"（実装まで行うが、振る舞いは prompt で分岐）
 */
export function toCliPermissionMode(
  mode: PermissionMode | undefined,
): "acceptEdits" | "plan" {
  return mode === "plan" ? "plan" : "acceptEdits";
}

export type AuthMode = "subscription" | "apikey";

/**
 * UNICREW がサポートする AI プロバイダ。
 *
 * 公式 CLI 経由（L1）:
 *   - claude  : Anthropic 公式 CLI（Pro/Max OAuth または ANTHROPIC_API_KEY）
 *   - codex   : OpenAI 公式 CLI（ChatGPT Plus/Pro OAuth または OPENAI_API_KEY）
 *   - gemini  : Google 公式 CLI（OAuth または GEMINI_API_KEY）
 *
 * 業界標準 ACP プロトコル経由（L3、2026-05-10 Sprint 1 追加 / 2026-05-11 Sprint 2 拡張）:
 *   - goose      : Block 製 OSS、`goose acp` subprocess + agent-client-protocol crate
 *   - opencode   : sst 製 OSS（MIT）、`opencode acp` subprocess
 *   - codex-acp  : zed-industries 製 OSS（Apache-2.0）、`codex-acp` binary。Codex と同じログインを使う
 *   - kiro       : AWS Labs 製、`kiro-cli acp --trust-all-tools`。AWS credentials 必須（Bedrock 利用）
 *   - antigravity: Google 公式 CLI、`agy acp`。個人の Google アカウント
 *   - qwen       : Alibaba QwenLM 製 OSS（Apache-2.0）、`qwen --acp`。接続先は `qwen` の `/auth` で選ぶ
 *
 * 将来追加候補:
 *   - copilot（GitHub `copilot` CLI）
 */
export type Provider =
  | "claude"
  | "codex"
  | "gemini"
  | "antigravity"
  | "goose"
  | "opencode"
  | "codex-acp"
  | "kiro"
  | "qwen"
  | "kimi"
  | "grok"
  | "cursor";

export const PROVIDER_LABELS: Record<Provider, string> = {
  claude: "Claude",
  codex: "Codex",
  gemini: "Gemini",
  antigravity: "Antigravity",
  goose: "Goose",
  opencode: "OpenCode",
  "codex-acp": "Codex-ACP",
  kiro: "Kiro",
  qwen: "Qwen",
  kimi: "Kimi",
  grok: "Grok",
  cursor: "Cursor",
};

/**
 * 作ってあるが、まだ画面に出さない AI。実物で確かめたら、ここから外すと会話・設定・検索の全部に出る。
 * antigravity：ログインと1往復を実物で確かめるまで。
 */
export const HIDDEN_PROVIDERS: ReadonlySet<Provider> = new Set<Provider>(["antigravity"]);

/** 利用者が選べる AI。 */
export const SELECTABLE_PROVIDERS = (Object.keys(PROVIDER_LABELS) as Provider[]).filter((p) => !HIDDEN_PROVIDERS.has(p));

export const PROVIDER_COLORS: Record<Provider, string> = {
  claude: "#dd6b20",
  codex: "#10a37f",
  gemini: "#4285f4",
  antigravity: "#4285f4",
  goose: "#7c3aed",
  opencode: "#7c3aed",
  "codex-acp": "#10a37f",
  kiro: "#7c3aed",
  qwen: "#a855f7",
  kimi: "#06b6d4",
  grok: "#0f1419",
  cursor: "#374151",
};

/**
 * @deprecated `PROVIDER_BADGES` は廃止。代わりに `lib/providerVisuals` の
 * `<CategoryDot provider={p} />` を使う。プロバイダ追加時に絵文字を増やすと
 * UI が破綻するため、カテゴリ色（4種）に集約する設計に移行した（2026-05-10）。
 */

export interface AppSettings extends ReadingSettings, SurfaceSettings {
  /** 0.9.x が書いた「開いたときの画面」。値は残すが、いまは使わない（必ず会話画面で始める）。 */
  homeView?: "chat" | "office";
  /** 「前のチャット」で新しく作る会話の、最初のキャラクター。 */
  defaultCharacterId?: string;
  /** 既定はOSの音声入力。録音と読み上げは本人が選んだ時だけ。 */
  voiceInput?: "local";
  /** 右Alt を短く押すと OS の音声入力を開く（Windows だけ）。未指定はオン。 */
  pttTap?: boolean;
  voiceShortcutMode?: import("./voice/shortcut").VoiceShortcutMode;
  voiceMicrophones?: import("./voice/microphones").MicChoice[];
  voiceModel?: import("./voice/local").VoiceModel;
  voiceLanguage?: import("./voice/local").SpeechLanguage;
  voiceDictionary?: import("./voice/local").Spelling[];
  voiceFillers?: boolean;
  /** 話しながら文字を出す（端末内の変換だけ）。未指定＝出す */
  voiceLive?: boolean;
  voiceSilence?: boolean;
  voiceCue?: string;
  voicePolish?: boolean;
  readAloud?: boolean;
  windowCapture?: boolean;
  windowCaptureSound?: boolean;
  readerLevel?: import("./office/chat-announcements").AnnouncementLevel;
  readerTitle?: boolean;
  colorThemes?: import("./color-themes").ColorTheme[];
  /** 入力欄に表示する推論の強さ。省略時は文字。 */
  effortDisplay?: import("./office/effort-display").EffortDisplay;
  chatWidth?: import("./office/chat-layout").ChatWidth;
  /** 数式は明示してオンにしたときだけ。図は閉じた Mermaid の記述を端末内で画像にする。 */
  mathRendering?: boolean;
  renderDiagrams?: boolean;
  authMode: AuthMode;
  /**
   * ツール実行（ファイル編集・コマンド・検索）の詳細を表示するか。
   * - true（既定）: ツールバブルとアクティビティパネルを表示（コーディング状況が見える）
   * - false: ツール詳細を隠して日本語の応答だけ表示（クリーンチャット）
   */
  showActivity: boolean;
  /**
   * 上級者モード。ON で AddonsSection に任意 marketplace / MCP URL の追加 UI が出る。
   * 既定 OFF（curated only）。
   */
  advancedMode?: boolean;
  /**
   * 初心者モード。CLI 用語・技術用語を一切表示せず、AI が手を動かす前提の応答に強制する。
   * 既定 ON（顧客像が「CLI 苦手な初心者」のため）。
   * - showActivity を強制 OFF（ツール実行詳細を隠す）
   * - systemPrompt に「技術用語の言い換え・コマンド非表示」ルールを追加
   * - 上級者は OFF にして開発者向け表示を有効化
   */
  beginnerMode?: boolean;
  /**
   * 「あなた」アバター（ユーザー自身の表示）のカスタマイズ。
   * - displayName: 既定「あなた」。空文字なら「あなた」に戻す
   * - avatarPath: pickAndSaveAvatar で保存した画像の絶対パス。null なら text/emoji フォールバック
   * - emoji: 1文字（絵文字 or "あ" 等の文字）。avatarPath がある時は無視
   * - accentColor: アバター背景色（avatarPath が無い時のみ反映）
   */
  userDisplayName?: string;
  userAvatarPath?: string | null;
  userEmoji?: string;
  userAccentColor?: string;
  /**
   * 起動時に CLI / プラグイン / Skill のアップデート有無を 1 日 1 回自動チェックするか。
   * 既定 true。false にすると AddonsSection の「アップデート確認」ボタンを押した時しか走らない。
   */
  autoCheckAddonUpdates?: boolean;
  /**
   * 検知したアップデートをバックグラウンドで自動適用するか（オプトイン・既定 false）。
   * true の場合、起動時の自動チェックで検出した全アップデートを順次適用する（手動承認なし）。
   * false（既定）ならバナーを出して、ユーザーが「すべて更新」ボタンを押した時のみ適用される。
   */
  autoApplyAddonUpdates?: boolean;
  /**
   * 外観カスタマイズ（背景・アクセント色／プリセット／明暗・コントラスト・動き）。
   * 未設定なら globals.css 既定＝既存ユーザーは無変化。型は lib/appearance.ts の1つだけを使う（R2）
   */
  appearance?: import("./appearance").AppearanceSettings;
  /**
   * AI の作業が終わったとき、作った Web ページ・文章・画像をプレビュー窓に自動で出す（既定 ON）。
   * 入力欄のフォーカスは奪わない。lib/turn-artifacts.ts / lib/preview-window.ts
   */
  autoPreview?: boolean;
  /** true は常に Ctrl/Cmd+Enter。multiline は改行を含むときだけ。未指定と旧 false は Enter。 */
  ctrlEnterToSend?: boolean | "multiline";
  /** 担当を選んだときに中央で会話を開く。指定がなければ右欄で依頼を展開する。 */
  assignmentView?: "center";
  /** 横の相談を単独で開く。指定がなければ元の会話も並べる。 */
  sideView?: "alone";
  /** Git の取り込み先に取得元・所有者を含める。 */
  ghqCloneLayout?: boolean;
  /** 最初の送信後も入力欄の上に会話の作業場所を表示する。 */
  keepWorkspaceVisible?: boolean;
  /** / の候補にスキルも出す。$ による名前の入力は別に残す。 */
  showSkillsInSlashMenu?: boolean;
  /** 短い文を頼むAIは既定で使わない。用途ごとの false は明示して使わない指定。 */
  shortWriter?: import("./short-text").ShortWriter;
  titleWriter?: import("./short-text").ShortWriter | false;
  changeWriter?: import("./short-text").ShortWriter | false;
  threadTitleInstructions?: string;
  /** 作成中の返信は段落ごとに見せる。turn は確定後だけ表示。 */
  responseStreamingMode?: import("./office/response-streaming").ResponseStreamingMode;
  /** 利用枠の棒を使用済みの割合で表示する。既定は残り。 */
  usageSpent?: boolean;
  /** Claude の上限時、新しく書く一通に使うモデル。指定しなければ変更しない。 */
  limitFallbackModel?: ModelId;
  /** 新しい仕事で AI 全員から通知された入出力の上限。未指定なら制限しない。 */
  jobTokenBudget?: number;
  /** 長い会話の引き継ぎ文の案内。未指定なら会話に戻ったときだけ。 */
  handoffHint?: "immediate" | "beforeExpiry" | "off";
  /** Claude Code が会話を縮める長さ。未指定は CLI の設定を使う。 */
  autoCompactWindow?: import("./office/compact-window").CompactWindow;
  /** Claude のつなぎ方。未指定は SDK。SDK で動かせないときは CLI で動く。 */
  claudeConnection?: import("./office/claude-connection").ClaudeConnection;
  /** MCP の道具が返す画面を会話の中に出す。未指定は出す（Windows の Claude・SDK だけ）。 */
  mcpApps?: boolean;
  /** Codex の速さ。未指定は Codex の設定のまま。速いは対応モデルだけに渡す。 */
  codexSpeed?: import("./office/codex-speed").CodexSpeed;
  /** 会話の画面の Codex を動かす WSL の名前。未指定はこの PC。 */
  codexWsl?: string;
  /** 設定を開いている間に AI の状態を確かめる間隔（分）。0 は手動、未指定は5分。 */
  providerCheckMinutes?: import("./provider-refresh").CheckMinutes;
  backgroundActivity?: import("./background-activity").Activity;
  backgroundGit?: import("./background-activity").FetchGrant[];
  /** 表示だけを切り替え、定期の仕事の日時や履歴の値は変えない。 */
  timeFormat?: import("./time-format").TimeFormat;
  /** 作業が1つ終わるたびに OS の通知を出す（既定 ON）。lib/attention.ts */
  notifyOnDone?: boolean;
  /** チャットで終えた仕事の題と要約を、つないである RUNner に書き込む（既定 OFF）。lib/office/run-done.ts */
  recordDoneWork?: boolean;
  /** 終了キーは長押しか2回押しが既定。閉じると常駐する設定は別に扱う。 */
  confirmQuit?: import("./quit-shortcut").QuitMode;
  /** × で閉じても通知領域に常駐する（既定 ON）。終了は通知領域のアイコンの右クリックから */
  trayResident?: boolean;
  /** PR の下書きの入口と端末内の案内は、それぞれ明示的に有効にしたときだけ表示する。 */
  prWriting?: boolean;
  gitWritingStyle?: import("./git-writing").WritingStyle;
  gitWritingInstructions?: string;
  /** チャット右欄の差分表示。自動で開くのは本人が選んだときだけ。 */
  reviewLayout?: "split";
  reviewIgnore?: boolean;
  reviewExpand?: boolean;
  reviewColors?: "blueOrange" | "purpleGreen" | "mono";
  reviewAuto?: boolean;
  /** プレビューを開いたときの表示幅。未指定なら窓に合わせる。 */
  previewWidth?: "phone" | "tablet" | "desktop";
  previewZoom?: import("./preview-display").Zoom;
  previewTheme?: "light" | "dark";
  /** 本人が開いたリンクだけに使う。アプリへのサインインや許可は対象外。 */
  browserLinkTarget?: "app";
  browserPulls?: boolean;
  browserFloating?: boolean;
  browserProfile?: import("./web-address").BrowserProfile;
  browserSearchEngine?: import("./web-address").SearchEngine;
  browserCustomSearchUrl?: string;
  /** 操作の表示は本人がオンにした場合だけ。文字の入力は映さない。 */
  browserShowClicks?: boolean;
  browserShowKeys?: boolean;
  /** 手元のAndroidの見本を使う。AIの案は別に有効にし、一件ずつ確かめる。 */
  androidPreview?: boolean;
  /** AI からこの会話への途中表示だけを許可。登録した情報は JSON の項目名と型に限る。 */
  conversationTools?: boolean;
  conversationJson?: string;
  /** 整理の表示だけを変更。話題やタグ本体は個々の会話に別途記録する。 */
  chatGrouping?: "topic" | "flat";
  chatSort?: "created" | "title";
  chatIdleDays?: number;
  chatReminders?: import("./office/organize").Reminders;
  chatHiddenTags?: string[];
  chatRowDetails?: ("date" | "folder" | "branch" | "tags")[];
  /** AI に外観と動作の設定を読ませ・変えさせる（追補630）。会話の道具がオンのときだけ効く。既定オフ。 */
  settingsTools?: boolean;
  questionTools?: boolean;
  projectTools?: boolean;
  /** AI に MCP の登録名の「オフ／CLI に従う」の変更案を作らせる（追補630）。保存は本人が確認してから。既定オフ。 */
  mcpTools?: boolean;
  /** 仕事の右欄の順番と隠す欄（追補644）。既定と同じなら保存しない。 */
  sideTabs?: { order?: import("./office/side-tabs").SideTab[]; hidden?: import("./office/side-tabs").SideTab[] };
  chatHideUsage?: boolean;
  chatHidePulls?: boolean;
  chatHideIssues?: boolean;
  chatSettleMerged?: boolean;
  chatKeepPulls?: boolean;
  androidProposals?: boolean;
  /** 手で開いた資料の行き先。既定は会話からはプレビュー、端末からは種類別。 */
  fileOpenMode?: "preview" | "editor" | "system";
  /** 未設定は内蔵。外のアプリは同梱の一覧の識別子だけを保存する。 */
  preferredEditor?: keyof typeof import("./external-editors.json");
  /** 明示した取得操作に限り、開いていない既定ブランチを早送りする。 */
  autoUpdateDefault?: boolean;
  reviewGuide?: boolean;
  workflows?: boolean;
  emptyWorkflowLimit?: number;
  /** 新しい Git 作業場所だけに使う親フォルダとブランチの接頭辞。 */
  worktreeParent?: string;
  worktreePrefix?: string;
  branchNamingMode?: import("./worktree-naming").BranchNamingMode;
  branchNameInstructions?: string;
  /** 別フォルダの作成時だけ取得先を確認。通常の会話では接続しない。 */
  worktreeOrigin?: boolean;
  /** 新しい別フォルダを作るときだけ、Git にファイルの並列展開を頼む。 */
  fastWorktreeCheckout?: boolean;
  worktreeSubmodules?: import("./worktree-modules").ModuleMode;
  worktreeCleanup?: { removed?: boolean; merged?: boolean; idleDays?: number };
  // apiKey は OS Keychain（Tauri）に格納するためここに置かない
  // ブラウザdev時のみ localStorage 経由で別キー保管（lib/tauri.ts）
}

// ---------- ここから下は「前のチャット」（components/ClassicChat.tsx）だけが使う ----------

export interface PendingPermission {
  sessionId: string;
  requestId: string;
  toolName: string;
  /** null＝中身が届いていない */
  input: Record<string, unknown> | null;
}

/**
 * AIチームスナップ（Phase 3）。
 *
 * 複数キャラ（人格＋AI割当）を「チーム」として保存・呼び出し・共有するための型。
 * 後で キャラ／チーム販売の収益化レイヤーに繋げる前提。
 */
export interface AiTeam {
  id: string;
  name: string;
  description: string;
  /** 表示用の絵文字（チームを一目で見分けるため） */
  emoji: string;
  /** 既定の議論モード（false = 並列だけ、true = 議論ラウンドあり） */
  defaultConference: boolean;
  /** 最大ラウンド数（defaultConference=true の時に使う） */
  defaultMaxRounds: number;
  /** 参加者構成 */
  participants: ParticipantSlot[];
  /** 中立審判（任意） */
  moderator?: ParticipantSlot;
  /** モデル既定（個別キャラ側の defaultModel が優先される） */
  defaultModel: ModelId;
  /** 組み込みテンプレート or ユーザー保存 */
  isTemplate: boolean;
  createdAt: number;
  updatedAt: number;
}

/**
 * タスクキュー（Phase 4）。
 *
 * 「これとこれを順次やって」と複数指示を放り込んでおくと、上から順に1件ずつ消化する。
 * Claude Code の TodoWrite と相性良。ttyd リモコン併用で寝てる間にバッチ実行。
 */
export type TaskStatus = "pending" | "running" | "completed" | "failed" | "skipped";

export interface QueuedTask {
  id: string;
  /** 紐づくスレッドID。完了時はそのスレッドにメッセージとして送られる。 */
  threadId: string;
  /** 送信内容（ユーザーメッセージとしてそのまま送る）。 */
  prompt: string;
  /** 任意のラベル（一覧に表示するため）。未指定なら prompt の先頭40字。 */
  label?: string;
  status: TaskStatus;
  createdAt: number;
  startedAt?: number;
  finishedAt?: number;
  /** 失敗時のエラーメッセージ。 */
  error?: string;
}
