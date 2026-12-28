/**
 * 設定の台帳（2026-12-13 段1・設定の計画 順1）。
 *
 * 設定1つにつき1行。左の一覧の場所・名前・探す言葉・効く範囲・保存先・戻せるかを持つ。
 * 🚨 AppSettings に鍵を足したら、ここにも1行足す（足さないと型の検査と試験の両方で落ちる）。
 * 🚨 言語と匿名の起動情報は一括の「既定に戻す」に入れない（言語＝読めなくなる・起動情報＝戻しで送り始めない）。
 */
import editorCatalog from "./external-editors.json";
import type { AppSettings } from "./types";
import { PROVIDERS, type ProviderId } from "./provider-registry";
import type { ProviderCategory } from "./providerCategories";

const providerAliases: Partial<Record<ProviderId, string[]>> = {
  claude: ["クロード"],
  codex: ["ChatGPT", "OpenAI", "コーデックス"],
  gemini: ["Google", "ジェミニ"],
  antigravity: ["agy", "Google", "アンチグラビティ"],
  // 「Grok Build」は、呼ぶ人によって xAI の CLI と Cursor のどちらも指す。
  grok: ["Grok Build"],
  cursor: ["Grok Build"],
};

// 実際に導入欄がある場所。追加の AI と Ollama は「ローカル / OSS 系」に並ぶ。
export const PROVIDER_TARGETS: readonly { id: ProviderId | "ollama"; group: ProviderCategory; words: string[] }[] = [
  ...PROVIDERS.map(({ id, name, category, source }) => ({
    id, group: source === "acp" ? "open_local" as const : category,
    words: [id, name, ...(providerAliases[id] ?? [])],
  })),
  { id: "ollama", group: "open_local", words: ["Ollama"] },
];

/** 左の一覧の項目。番号は設定の計画 3.2 の20項目の番号をそのまま使う（中身のある項目だけ）。 */
export type SettingsSectionId = "general" | "appearance" | "chat" | "diffs" | "audio" | "shortcuts" | "capture" | "conversation" | "ai" | "permissions" | "usage" | "organization" | "project" | "changes" | "worktrees" | "routines" | "tools" | "preview" | "devices" | "privacy" | "system" | "experiments" | "about" | "archive";

/** 左の一覧のまとまり（T3 Code v0.1.16 の設定と同じ5つ）。最初と最後は見出しを読み上げだけにする */
export type SettingsGroupId = "preferences" | "agents" | "code" | "connections" | "more";
export const SETTINGS_GROUPS: readonly { id: SettingsGroupId; labelKey: string; hidden?: true }[] = [
  { id: "preferences", labelKey: "settingsNav.group.preferences", hidden: true },
  { id: "agents", labelKey: "settingsNav.group.agents" },
  { id: "code", labelKey: "settingsNav.group.code" },
  { id: "connections", labelKey: "settingsNav.group.connections" },
  { id: "more", labelKey: "settingsNav.group.more", hidden: true },
];

export type SettingTone = "amber" | "blue" | "cyan" | "green" | "indigo" | "lime" | "orange" | "pink" | "purple" | "red" | "slate" | "teal";
export type SettingIcon = keyof typeof import("./setting-icons").settingIcons;

export interface SettingsSection {
  icon: SettingIcon;
  tone: SettingTone;
  id: SettingsSectionId;
  /** 設定の計画 3.2 の番号（01〜20）。2026-12-23 に分けた節は元の番号に a を付ける */
  no: string;
  labelKey: string;
  group: SettingsGroupId;
}

// 並びは依頼の順（一般→見た目→チャット→差分→音声→キー操作→画面の取り込み→AI→…）。独自の節（任せる範囲・使用量・仕事の整理）は近い節の後ろに置く
export const SETTINGS_SECTIONS: readonly SettingsSection[] = [
  { id: "general", icon: "Settings2", tone: "blue", no: "01", labelKey: "settingsNav.general", group: "preferences" },
  { id: "appearance", icon: "Palette", tone: "pink", no: "02", labelKey: "settingsNav.appearance", group: "preferences" },
  { id: "chat", icon: "MessageSquare", tone: "green", no: "03a", labelKey: "settingsNav.chat", group: "preferences" },
  { id: "diffs", icon: "FileDiff", tone: "orange", no: "10a", labelKey: "settingsNav.diffs", group: "preferences" },
  { id: "audio", icon: "Mic", tone: "purple", no: "14", labelKey: "settingsNav.audio", group: "preferences" },
  { id: "shortcuts", icon: "Keyboard", tone: "cyan", no: "04", labelKey: "settingsNav.shortcuts", group: "preferences" },
  { id: "capture", icon: "Camera", tone: "teal", no: "14a", labelKey: "settingsNav.capture", group: "preferences" },
  { id: "ai", icon: "Bot", tone: "indigo", no: "05", labelKey: "settingsNav.ai", group: "agents" },
  { id: "permissions", icon: "ShieldCheck", tone: "green", no: "06", labelKey: "settingsNav.permissions", group: "agents" },
  { id: "usage", icon: "Gauge", tone: "amber", no: "07", labelKey: "settingsNav.usage", group: "agents" },
  { id: "tools", icon: "Wrench", tone: "cyan", no: "13", labelKey: "settingsNav.tools", group: "agents" },
  { id: "conversation", icon: "MessagesSquare", tone: "teal", no: "03", labelKey: "settingsNav.conversation", group: "agents" },
  { id: "organization", icon: "ListTree", tone: "blue", no: "08", labelKey: "settingsNav.organization", group: "agents" },
  { id: "preview", icon: "Eye", tone: "teal", no: "15", labelKey: "settingsNav.preview", group: "agents" },
  { id: "devices", icon: "MonitorSmartphone", tone: "red", no: "15a", labelKey: "settingsNav.devices", group: "agents" },
  { id: "routines", icon: "CalendarClock", tone: "orange", no: "12", labelKey: "settingsNav.routines", group: "agents" },
  { id: "project", icon: "Folder", tone: "amber", no: "09", labelKey: "settingsNav.project", group: "code" },
  { id: "changes", icon: "GitPullRequest", tone: "purple", no: "10", labelKey: "settingsNav.changes", group: "code" },
  { id: "worktrees", icon: "GitBranch", tone: "green", no: "11", labelKey: "settingsNav.worktrees", group: "code" },
  { id: "privacy", icon: "Lock", tone: "red", no: "17", labelKey: "settingsNav.privacy", group: "connections" },
  { id: "system", icon: "Cpu", tone: "slate", no: "18", labelKey: "settingsNav.system", group: "more" },
  { id: "experiments", icon: "FlaskConical", tone: "lime", no: "19", labelKey: "settingsNav.experiments", group: "more" },
  { id: "about", icon: "Info", tone: "blue", no: "20", labelKey: "settingsNav.about", group: "more" },
  { id: "archive", icon: "Archive", tone: "slate", no: "20a", labelKey: "settingsNav.archive", group: "more" },
];

export type SettingStore =
  /** unicrew.settings.v2 の中の1つの鍵 */
  | { kind: "app"; key: keyof AppSettings }
  /** 別の localStorage の鍵 */
  | { kind: "local"; key: string }
  /** 個々の会話の保存データ。端末共通のリセットには含めない */
  | { kind: "conversation" }
  | { kind: "project" }
  /** 保存しない（ボタン・案内だけ） */
  | { kind: "none" };

export interface SettingDef {
  icon: SettingIcon;
  tone: SettingTone;
  id: string;
  section: SettingsSectionId;
  labelKey: string;
  /** 探す言葉（日英の言い換え）。名前の訳は別に自動で探すので、ここには言い換えだけを書く */
  keywords: readonly string[];
  /** この端末だけに効くか、プロジェクトごとか */
  scope: "device" | "project" | "conversation";
  store: SettingStore;
  /** 既定に戻すとき入れる値（store が app のとき）。undefined は「鍵を消す」 */
  defaultValue?: unknown;
  /** 一括の「既定に戻す」に入れるか */
  bulkResettable: boolean;
  /** 片付け中（画面から外す予定の古い設定）。検索には出さない */
  retiring?: boolean;
  /** 設定の画面に操作が無い（台帳には残すが、検索には出さない）。押しても何もできない結果を出さないため */
  notInSettingsScreen?: boolean;
}

export const SETTINGS: readonly SettingDef[] = [
  // 01 一般
  { id: "language", section: "general", labelKey: "settingsItem.language", icon: "Languages", tone: "blue", keywords: ["language", "言語", "日本語", "japanese", "english", "英語", "ことば"], scope: "device", store: { kind: "local", key: "unicrew.locale" }, bulkResettable: false },
  { id: "timeFormat", section: "general", labelKey: "settingsItem.timeFormat", icon: "Clock", tone: "cyan", keywords: ["時刻の表示", "Time format", "12時間", "24時間", "端末", "午前", "午後", "12-hour", "24-hour", "AM", "PM", "clock", "timestamps"], scope: "device", store: { kind: "app", key: "timeFormat" }, bulkResettable: true },
  { id: "displayNames", section: "general", labelKey: "settingsItem.displayNames", icon: "Type", tone: "purple", keywords: ["名称変更", "用語", "名前を変える", "表示名", "呼び方", "rename", "labels", "terms", "terminology"], scope: "device", store: { kind: "local", key: "unicrew.displayNames.v1" }, bulkResettable: false },
  { id: "userName", section: "general", labelKey: "settingsItem.userName", icon: "UserRound", tone: "blue", keywords: ["名前", "name", "表示名", "プロフィール", "profile"], scope: "device", store: { kind: "app", key: "userDisplayName" }, defaultValue: undefined, bulkResettable: true },
  { id: "userAvatar", section: "general", labelKey: "settingsItem.userAvatar", icon: "Image", tone: "pink", keywords: ["画像", "アイコン", "avatar", "写真", "絵文字", "emoji"], scope: "device", store: { kind: "app", key: "userAvatarPath" }, defaultValue: undefined, bulkResettable: true },
  { id: "userEmoji", section: "general", labelKey: "settingsItem.userEmoji", icon: "Smile", tone: "amber", keywords: ["絵文字", "emoji"], scope: "device", store: { kind: "app", key: "userEmoji" }, defaultValue: undefined, bulkResettable: true },
  { id: "userAccent", section: "general", labelKey: "settingsItem.userAccent", icon: "Palette", tone: "pink", keywords: ["自分の色", "color", "色"], scope: "device", store: { kind: "app", key: "userAccentColor" }, defaultValue: undefined, bulkResettable: true },
  { id: "notifyOnDone", section: "general", labelKey: "settingsItem.notifyOnDone", icon: "Bell", tone: "amber", keywords: ["通知", "notification", "終わったら", "知らせ", "done"], scope: "device", store: { kind: "app", key: "notifyOnDone" }, defaultValue: undefined, bulkResettable: true },
  { id: "confirmThreadArchive", section: "general", labelKey: "settingsItem.confirmThreadArchive", icon: "Archive", tone: "slate", keywords: ["確認","confirm","完了","保管","決定前","archive","store"], scope: "device", store: { kind: "app", key: "confirmThreadArchive" }, bulkResettable: true },
  { id: "confirmThreadUnpin", section: "general", labelKey: "settingsItem.confirmThreadUnpin", icon: "PinOff", tone: "slate", keywords: ["確認","confirm","固定","解除","unpin"], scope: "device", store: { kind: "app", key: "confirmThreadUnpin" }, bulkResettable: true },
  { id: "confirmThreadDelete", section: "general", labelKey: "settingsItem.confirmThreadDelete", icon: "Trash2", tone: "red", keywords: ["確認","confirm","削除","削除前","delete","remove"], scope: "device", store: { kind: "app", key: "confirmThreadDelete" }, bulkResettable: true },
  { id: "confirmTerminalClose", section: "general", labelKey: "settingsItem.confirmTerminalClose", icon: "SquareTerminal", tone: "slate", keywords: ["確認","confirm","ターミナル","端末","閉じる","terminal","close","tab","pane"], scope: "device", store: { kind: "app", key: "confirmTerminalClose" }, bulkResettable: true },
  { id: "confirmQuit", section: "general", labelKey: "settingsItem.confirmQuit", icon: "Power", tone: "red", keywords: ["終了キーの操作", "Quit shortcut", "終了", "長押し", "2回押し", "1回押し", "Ctrl+Q", "Cmd+Q", "quit", "hold", "double-click", "exit"], scope: "device", store: { kind: "app", key: "confirmQuit" }, bulkResettable: true },
  { id: "trayResident", section: "general", labelKey: "settingsItem.trayResident", icon: "AppWindow", tone: "blue", keywords: ["閉じる", "トレイ", "tray", "通知領域", "常駐", "close"], scope: "device", store: { kind: "app", key: "trayResident" }, defaultValue: undefined, bulkResettable: true },
  { id: "shortcuts", section: "shortcuts", labelKey: "settingsNav.shortcuts", icon: "Keyboard", tone: "blue", keywords: ["ショートカット", "キーボード", "割り当て", "キーの変更", "Ctrl", "Cmd", "F6", "JSON", "shortcut", "keybindings", "hotkey", "会話の参照", "conversation reference", "前の会話", "直前の別フォルダ", "次のAI", "AIの切り替え", "previous AI", "next AI", "Ctrl+Shift+C", "Ctrl+Shift+M", "Ctrl+Shift+L", "Ctrl+Shift+G", "ブランチ", "branch", "プレビューのキー", "preview keys", "ページ内検索", "find on page", "拡大", "zoom", "Ctrl+F"], scope: "project", store: { kind: "local", key: "unicrew.shortcuts.v1" }, bulkResettable: false },
  { id: "jobTokenBudget", section: "usage", labelKey: "settingsItem.jobTokenBudget", icon: "Gauge", tone: "amber", keywords: ["上限", "自動停止", "使用量", "入力", "出力", "budget", "tokens", "stop"], scope: "device", store: { kind: "app", key: "jobTokenBudget" }, bulkResettable: true },
  { id: "usageSpent", section: "usage", labelKey: "settingsItem.usageSpent", icon: "ChartNoAxesColumnIncreasing", tone: "amber", keywords: ["割合", "利用枠", "残り", "消費", "棒", "used", "remaining", "limits", "bar"], scope: "device", store: { kind: "app", key: "usageSpent" }, bulkResettable: true },
  { id: "limitFallbackModel", section: "usage", labelKey: "settingsItem.limitFallbackModel", icon: "Shuffle", tone: "indigo", keywords: ["代替", "別のモデル", "切り替え", "待機", "再開", "利用枠", "Claude", "fallback", "switch", "resume", "wait"], scope: "device", store: { kind: "app", key: "limitFallbackModel" }, bulkResettable: true },
  { id: "deviceUsage", section: "usage", labelKey: "settingsItem.deviceUsage", icon: "ChartColumn", tone: "amber", keywords: ["端末の集計", "使用量", "合計", "期間", "費用の集計", "全会話", "利用枠", "契約", "残量", "上限", "usage", "totals", "device usage", "cost summary", "quota", "plan limits", "保管日数", "モデルの別名", "集計の絞り込み", "retention", "model aliases", "usage filter"], scope: "device", store: { kind: "local", key: "unicrew.usage-options.v1" }, bulkResettable: false },
  { id: "prices", section: "usage", labelKey: "settingsNav.usage", icon: "ReceiptText", tone: "amber", keywords: ["お金", "money", "費用", "使用量", "単価", "金額", "価格", "キャッシュ", "料金", "cost", "tokens", "pricing", "usage", "cache", "Cursor", "カーソル", "Qwen", "Gemini"], scope: "device", store: { kind: "local", key: "unicrew.prices.v1" }, bulkResettable: false },
  { id: "shortWriter", section: "ai", labelKey: "settingsItem.shortWriter", icon: "TextCursorInput", tone: "teal", keywords: ["短い文を作るAI", "AI for short text", "短文", "軽量", "会話の題", "コミット", "ブランチ", "モデル", "model", "writer", "short", "light", "title", "git", "branch", "commit"], scope: "device", store: { kind: "app", key: "shortWriter" }, bulkResettable: true },
  { id: "titleWriter", section: "conversation", labelKey: "settingsItem.titleWriter", icon: "Heading", tone: "teal", keywords: ["題を考えるAI", "AI for titles", "会話", "題", "タイトル", "短文", "短い文", "名前", "つけ直す", "作り直す", "推論", "エフォート", "regenerate", "title", "effort", "model", "conversation", "writer"], scope: "device", store: { kind: "app", key: "titleWriter" }, bulkResettable: true },
  { id: "threadTitleInstructions", section: "conversation", labelKey: "settingsItem.threadTitleInstructions", icon: "PencilLine", tone: "teal", keywords: ["題の付け方", "Title instructions", "名前", "会話名", "文体", "返事", "会話の題", "タイトル", "再生成", "ルール", "指示", "thread", "title", "style", "name", "regeneration", "instructions"], scope: "device", store: { kind: "app", key: "threadTitleInstructions" }, bulkResettable: true },
  { id: "changeWriter", section: "changes", labelKey: "settingsItem.changeWriter", icon: "GitCommitHorizontal", tone: "purple", keywords: ["Gitの短文を作るAI", "AI for Git text", "ブランチ名", "コミット", "短い文", "モデル", "推論", "git", "branch", "name", "commit", "message", "model", "effort"], scope: "device", store: { kind: "app", key: "changeWriter" }, bulkResettable: true },
  { id: "branchNamingMode", section: "worktrees", labelKey: "settingsItem.branchNamingMode", icon: "GitBranch", tone: "lime", keywords: ["ブランチ名の決め方", "Branch naming", "Git", "自動命名", "AI", "別フォルダ", "3通り", "作業場所", "命名", "先頭", "固定", "内容", "指示", "worktree", "branch", "name", "semantic", "static", "custom"], scope: "device", store: { kind: "app", key: "branchNamingMode" }, bulkResettable: true },
  { id: "branchNameInstructions", section: "worktrees", labelKey: "settingsItem.branchNameInstructions", icon: "PencilLine", tone: "lime", keywords: ["ブランチ名の指示", "Branch name instructions", "Git", "ブランチ", "末尾", "決め方", "命名", "規則", "別フォルダ", "worktree", "instructions", "branch", "naming", "rules"], scope: "device", store: { kind: "app", key: "branchNameInstructions" }, bulkResettable: true },
  { id: "gitWritingStyle", section: "changes", labelKey: "settingsItem.gitWritingStyle", icon: "PenLine", tone: "purple", keywords: ["コミットとPRの書き方", "Commit and PR style", "変更", "リポジトリ", "慣例", "形式", "書式", "件名", "AI", "Git", "GitHub", "Conventional", "Commits", "style", "message", "draft", "writing", "changes"], scope: "device", store: { kind: "app", key: "gitWritingStyle" }, bulkResettable: true },
  { id: "gitWritingInstructions", section: "changes", labelKey: "settingsItem.gitWritingInstructions", icon: "NotebookPen", tone: "purple", keywords: ["Gitの文案への指示", "Git writing instructions", "件名", "コミット", "PR", "書き方", "独自", "Git", "リポジトリ", "GitHub", "指示", "文案", "subject", "message", "prompt", "commit", "draft", "style"], scope: "device", store: { kind: "app", key: "gitWritingInstructions" }, bulkResettable: true },
  { id: "backgroundActivity", section: "system", labelKey: "settingsItem.backgroundActivity", icon: "Activity", tone: "blue", keywords: ["バックグラウンドの確認", "Background activity", "バランス", "省電力", "性能", "裏", "リポジトリ", "ロック", "バッテリー", "Git", "取得", "間隔", "電池", "battery", "fetch", "power", "profile", "refresh", "performance", "automatic", "interval"], scope: "device", store: { kind: "app", key: "backgroundActivity" }, bulkResettable: true },
  { id: "backgroundGit", section: "system", labelKey: "settingsItem.backgroundGit", icon: "CloudDownload", tone: "lime", keywords: ["Git の自動取得先", "Automatic Git fetch targets", "リモート", "接続先", "ブランチ", "取得", "間隔", "許可", "branch", "background", "remote", "git", "fetch", "target", "permission"], scope: "device", store: { kind: "app", key: "backgroundGit" }, bulkResettable: true },
  { id: "ghqCloneLayout", section: "project", labelKey: "settingsItem.ghqCloneLayout", icon: "FolderTree", tone: "amber", keywords: ["取得元ごとにフォルダを分ける", "Group folders by Git source", "ghq", "git", "clone", "HTTPS", "GitHub", "リポジトリ", "複製", "保存先", "取り込み", "init", "directory", "layout", "repository", "download"], scope: "device", store: { kind: "app", key: "ghqCloneLayout" }, bulkResettable: true },
  { id: "fastWorktreeCheckout", section: "worktrees", labelKey: "settingsItem.fastWorktreeCheckout", icon: "Zap", tone: "amber", keywords: ["別フォルダの作成を速くする", "Create worktrees faster", "作業場所", "高速", "並列", "速く", "試験中", "Git", "SSD", "checkout", "workers", "parallel", "faster", "experimental"], scope: "device", store: { kind: "app", key: "fastWorktreeCheckout" }, bulkResettable: true },
  { id: "showSkillsInSlashMenu", section: "chat", labelKey: "settingsItem.showSkillsInSlashMenu", icon: "SquareSlash", tone: "orange", keywords: ["/ にスキルを表示", "Show skills in the / menu", "スラッシュ", "スキル", "入力", "候補", "Slash", "menu", "skills", "suggestions"], scope: "device", store: { kind: "app", key: "showSkillsInSlashMenu" }, bulkResettable: true },
  { id: "conversationTools", section: "tools", labelKey: "settingsItem.conversationTools", icon: "Wrench", tone: "orange", keywords: ["会話に途中経過や結果を表示", "Show progress and results in chat", "途中", "報告", "道具", "MCP", "Markdown", "HTML", "図", "send_to_user", "tool_search", "tool_call", "html_render", "result", "Claude", "Code", "Codex"], scope: "device", store: { kind: "app", key: "conversationTools" }, bulkResettable: true },
  { id: "conversationJson", section: "tools", labelKey: "settingsItem.conversationJson", icon: "Braces", tone: "slate", keywords: ["JSON の返却形式", "JSON result format", "JSON", "形式", "結果", "出力", "スキーマ", "schema", "submit_output", "result", "format"], scope: "device", store: { kind: "app", key: "conversationJson" }, bulkResettable: true },
  { id: "keepWorkspaceVisible", section: "conversation", labelKey: "settingsItem.keepWorkspaceVisible", icon: "FolderOpen", tone: "amber", keywords: ["ブランチ", "作業場所", "フォルダ", "入力欄", "Git", "branch", "worktree", "workspace", "folder", "composer context"], scope: "device", store: { kind: "app", key: "keepWorkspaceVisible" }, bulkResettable: true },
  { id: "privateTools", section: "permissions", labelKey: "settingsItem.privateTools", icon: "LockKeyhole", tone: "red", keywords:["request_secret","秘密","パスワード","専用欄","API key","PDF"], scope:"device", store:{kind:"app",key:"privateTools"}, bulkResettable:true },
  { id: "linkTools", section: "permissions", labelKey: "settingsItem.linkTools", icon: "Link", tone: "blue", keywords:["handoff","environment","device","別のPC","端末","移動"], scope:"device", store:{kind:"app",key:"linkTools"}, bulkResettable:true },
  { id: "feedbackTools", section: "permissions", labelKey: "settingsItem.feedbackTools", icon: "Bug", tone: "red", keywords:["feedback","不具合","報告","開発元","report"], scope:"device", store:{kind:"app",key:"feedbackTools"}, bulkResettable:true },
  { id: "githubTools", section: "permissions", labelKey: "settingsItem.githubTools", icon: "GitPullRequest", tone: "purple", keywords:["GitHub","Issue","PR","pull_request","レビュー","マージ","検査","CI"], scope:"device", store:{kind:"app",key:"githubTools"}, bulkResettable:true },
  { id: "browserTools", section: "permissions", labelKey: "settingsItem.browserTools", icon: "Globe", tone: "cyan", keywords:["ブラウザー","プレビュー","サイトの操作","preview_open","browser","page control"], scope:"device", store:{kind:"app",key:"browserTools"}, bulkResettable:true },
  { id: "workspaceTools", section: "permissions", labelKey: "settingsItem.workspaceTools", icon: "ClipboardCheck", tone: "green", keywords: ["thread_read", "thread_search", "queue", "worktree", "会話の検索", "抜粋", "整理", "送信待ち", "conversation tools", "history", "workspace"], scope: "device", store: { kind: "app", key: "workspaceTools" }, bulkResettable: true },
  { id: "projectTools", section: "permissions", labelKey: "settingsItem.projectTools", icon: "FolderPen", tone: "amber", keywords: ["project_read", "project_propose", "登録解除", "登録を外す", "一覧から外す", "unregister", "remove from list", "会話の取り込み", "import history", "プロジェクト", "会話名", "話題", "改名", "作成", "project", "conversation titles", "rename", "create"], scope: "device", store: { kind: "app", key: "projectTools" }, bulkResettable: true },
  { id: "mcpTools", section: "permissions", labelKey: "settingsItem.mcpTools", icon: "ServerCog", tone: "indigo", keywords: ["mcp_read", "mcp_propose", "MCP", "サーバー", "接続先", "MCP をオフ", "接続先をオフ", "オフ", "server", "turn off", "turn on", "disable", "enable"], scope: "device", store: { kind: "app", key: "mcpTools" }, bulkResettable: true },
  { id: "questionTools", section: "permissions", labelKey: "settingsItem.questionTools", icon: "MessageCircleQuestion", tone: "teal", keywords: ["question_read", "question_answer", "別の会話", "回答案", "draft answer", "shared question"], scope: "device", store: { kind: "app", key: "questionTools" }, bulkResettable: true },
  { id: "settingsTools", section: "permissions", labelKey: "settingsItem.settingsTools", icon: "Settings2", tone: "blue", keywords: ["settings_read", "settings_change", "AI に設定を変えさせる", "Let AI change settings", "外観", "明暗", "暗い", "テーマ", "設定", "道具", "appearance", "theme", "dark", "light", "settings", "tool"], scope: "device", store: { kind: "app", key: "settingsTools" }, bulkResettable: true },
  { id: "androidProposals", section: "permissions", labelKey: "settingsItem.androidProposals", icon: "Smartphone", tone: "green", keywords: ["Android", "スマホ", "端末の見本", "操作案", "提案", "AI", "仮想端末", "emulator", "suggestion", "device", "phone"], scope: "device", store: { kind: "app", key: "androidProposals" }, bulkResettable: true },
  { id: "modelList", section: "ai", labelKey: "settingsItem.modelList", icon: "ListOrdered", tone: "indigo", keywords: ["モデルの表示と順番", "お気に入り", "独自モデル", "追加モデル", "モデルID", "custom model", "model ID", "ANTHROPIC_CUSTOM_MODEL_OPTION", "星", "並べ替え", "非表示", "オンオフ", "Claude Code", "Codex", "model visibility and order", "favorites", "reorder", "hide", "hidden", "show"], scope: "device", store: { kind: "local", key: "unicrew.model-list.v1." }, bulkResettable: false },
  { id: "startAgent", section: "ai", labelKey: "settingsItem.startAgent", icon: "Bot", tone: "indigo", keywords: ["プロジェクト", "新しい会話", "既定モデル", "AI", "推論", "エフォート", "強さ", "default", "new chat", "model", "reasoning", "effort", "project"], scope: "project", store: { kind: "local", key: "unicrew.project.preferences.v1.newChat" }, bulkResettable: false },
  { id: "automation", section: "permissions", labelKey: "settingsItem.automation", icon: "Bot", tone: "indigo", keywords: ["毎回聞く", "毎回開く", "ほぼ全自動", "全自動", "完全自動", "自動で進める度合い", "権限", "許可", "確認", "How much runs automatically", "Ask every time", "Almost automatic", "Fully automatic", "automation", "permission", "approvals"], scope: "conversation", store: { kind: "conversation" }, bulkResettable: false },
  { id: "responseStreamingMode", section: "conversation", labelKey: "settingsItem.responseStreamingMode", icon: "MessageSquareText", tone: "cyan", keywords: ["返信", "返事", "返事の流し方", "流し方", "応答", "段落ごと", "まとめて", "一括", "途中", "streaming", "reply", "paragraph", "response", "full", "turn"], scope: "device", store: { kind: "app", key: "responseStreamingMode" }, bulkResettable: true },
  { id: "assignmentView", section: "chat", labelKey: "settingsItem.assignmentView", icon: "ListChecks", tone: "teal", keywords: ["担当", "依頼", "子の仕事", "右欄", "右パネル", "中央", "team", "assignment", "center", "panel"], scope: "device", store: { kind: "app", key: "assignmentView" }, bulkResettable: true },
  { id: "sideView", section: "chat", labelKey: "settingsItem.sideView", icon: "PanelRight", tone: "cyan", keywords: ["別の相談", "親の会話", "サイドチャット", "並べる", "単独", "side", "conversation", "original", "alone", "pair"], scope: "device", store: { kind: "app", key: "sideView" }, bulkResettable: true },
  { id: "promptSuggestions", section: "conversation", labelKey: "settingsItem.promptSuggestions", icon: "Lightbulb", tone: "amber", keywords: ["次の一言", "入力", "提案", "候補", "predict", "prompt", "suggestions"], scope: "device", store: { kind: "app", key: "promptSuggestions" }, bulkResettable: true },
  { id: "parallelJobs", section: "conversation", labelKey: "settingsItem.parallelJobs", icon: "Layers", tone: "indigo", keywords: ["並行", "同時", "待つ間", "別の仕事", "振り分け", "報告待ち", "預かり", "parallel", "concurrent", "while waiting", "jobs"], scope: "device", store: { kind: "app", key: "parallelJobs" }, bulkResettable: true },
  { id: "followUpBehavior", section: "chat", labelKey: "settingsItem.followUpBehavior", icon: "MessageSquarePlus", tone: "teal", keywords: ["送信", "実行中", "返信後", "順番", "割り込み", "追加", "キュー", "send", "follow-up", "queue", "steer"], scope: "device", store: { kind: "app", key: "followUpBehavior" }, bulkResettable: true },
  { id: "sendKey", section: "chat", labelKey: "settingsItem.sendKey", icon: "CornerDownLeft", tone: "blue", keywords: ["送信", "改行", "Enter", "Ctrl", "Cmd", "複数行", "1行", "multiline", "multiple lines", "shortcut", "send"], scope: "device", store: { kind: "app", key: "ctrlEnterToSend" }, bulkResettable: true },
  { id: "resourceWarnings", section: "system", labelKey: "settingsItem.resourceWarnings", icon: "TriangleAlert", tone: "amber", keywords: ["空き容量","メモリ","不足","保存先","disk","memory","space","pressure"], scope: "device", store: { kind: "app", key: "resourceWarnings" }, bulkResettable: true },
  { id: "cliUpdateNotices", section: "ai", labelKey: "settingsItem.cliUpdateNotices", icon: "Download", tone: "cyan", keywords: ["版","更新","通知","最新版","Claude","Codex","CLI","npm","version","update"], scope: "device", store: { kind: "app", key: "cliUpdateNotices" }, bulkResettable: true },
  { id: "diagnostics", section: "system", labelKey: "settingsItem.diagnostics", icon: "Stethoscope", tone: "green", keywords: ["診断", "メモリ", "空き容量", "重い", "CPU", "memory", "disk", "diagnostics"], scope: "device", store: { kind: "none" }, bulkResettable: false },
  { id: "restoreDefaults", section: "system", labelKey: "settingsItem.restoreDefaults", icon: "RotateCcw", tone: "red", keywords: ["初期化", "戻す", "reset", "restore"], scope: "device", store: { kind: "none" }, bulkResettable: false },
  { id: "voiceServices", section: "audio", labelKey: "settingsItem.voiceServices", icon: "AudioLines", tone: "purple", keywords: ["クラウド", "音声", "文字起こし", "読み上げ", "転送", "dictation", "speech", "OpenRouter", "ElevenLabs", "Grok", "xAI", "OpenAI", "1Password"], scope: "device", store: {kind:"app",key:"voiceServices"}, bulkResettable: true },
  { id: "voiceInput", section: "audio", labelKey: "settingsItem.voiceInput", icon: "Mic", tone: "purple", keywords: ["音声入力", "Windows", "Win+H", "オフライン", "端末内", "マイク", "voice typing", "voice input", "offline", "local speech", "microphone"], scope: "device", store: { kind: "app", key: "voiceInput" }, bulkResettable: true },
  { id: "pttTap", section: "audio", labelKey: "settingsItem.pttTap", icon: "Keyboard", tone: "blue", keywords: ["右Alt", "短く押す", "話しながら", "音声入力", "Win+H", "Windows", "right Alt", "tap", "dictation", "voice typing"], scope: "device", store: { kind: "app", key: "pttTap" }, bulkResettable: true },
  { id: "voiceShortcutMode", section: "audio", labelKey: "settingsItem.voiceShortcutMode", icon: "CircleDot", tone: "red", keywords: ["音声", "長押し", "押し方", "ショートカット", "dictation", "voice", "hold", "toggle", "Ctrl+Shift+D", "Cmd+Shift+D"], scope: "device", store: { kind: "app", key: "voiceShortcutMode" }, bulkResettable: true },
  { id: "voiceMicrophones", section: "audio", labelKey: "settingsItem.voiceMicrophones", icon: "MicVocal", tone: "purple", keywords: ["マイク", "優先", "機器", "録音", "mic", "audio input", "priority", "device", "microphone order"], scope: "device", store: { kind: "app", key: "voiceMicrophones" }, bulkResettable: true },
  { id: "voiceModel", section: "audio", labelKey: "settingsItem.voiceModel", icon: "Cpu", tone: "slate", keywords: ["Whisper", "変換", "速さ", "容量", "モデル", "文字起こし", "ダウンロード", "transcription", "model", "download", "accuracy", "ffmpeg"], scope: "device", store: { kind: "app", key: "voiceModel" }, bulkResettable: true },
  { id: "voiceLanguage", section: "audio", labelKey: "settingsItem.voiceLanguage", icon: "Languages", tone: "blue", keywords: ["音声", "発話", "英語", "日本語", "翻訳", "英訳", "speech", "voice language", "translate", "English", "Japanese"], scope: "device", store: { kind: "app", key: "voiceLanguage" }, bulkResettable: true },
  { id: "voiceDictionary", section: "audio", labelKey: "settingsItem.voiceDictionary", icon: "BookA", tone: "teal", keywords: ["音声", "単語", "辞書", "固有名詞", "読み方", "綴り", "voice", "dictation", "vocabulary", "spelling", "custom words", "dictionary"], scope: "device", store: { kind: "app", key: "voiceDictionary" }, bulkResettable: false },
  { id: "voiceLive", section: "audio", labelKey: "settingsItem.voiceLive", icon: "Captions", tone: "cyan", keywords: ["音声", "途中", "話しながら", "live", "speech", "preview"], scope: "device", store: { kind: "app", key: "voiceLive" }, bulkResettable: true },
  { id: "voiceSilence", section: "audio", labelKey: "settingsItem.voiceSilence", icon: "VolumeX", tone: "slate", keywords: ["音声", "無音", "静かな部分", "silence", "speech", "trim"], scope: "device", store: { kind: "app", key: "voiceSilence" }, bulkResettable: true },
  { id: "voiceFillers", section: "audio", labelKey: "settingsItem.voiceFillers", icon: "Eraser", tone: "orange", keywords: ["音声", "言いよどみ", "えーと", "um", "filler words", "speech"], scope: "device", store: { kind: "app", key: "voiceFillers" }, bulkResettable: true },
  { id: "voiceCue", section: "audio", labelKey: "settingsItem.voiceCue", icon: "Undo2", tone: "amber", keywords: ["音声", "訂正", "言い直し", "合言葉", "correction cue", "speech"], scope: "device", store: { kind: "app", key: "voiceCue" }, bulkResettable: true },
  { id: "voicePolish", section: "audio", labelKey: "settingsItem.voicePolish", icon: "WandSparkles", tone: "pink", keywords: ["音声", "文章", "文字起こし", "整える", "依頼", "AI", "speech", "cleanup", "post processing", "transcript"], scope: "device", store: { kind: "app", key: "voicePolish" }, bulkResettable: true },
  { id: "readAloud", section: "audio", labelKey: "settingsItem.readAloud", icon: "Volume2", tone: "green", keywords: ["読み上げ", "返信", "声", "音声", "再生", "speech", "read aloud", "playback", "tts"], scope: "device", store: { kind: "app", key: "readAloud" }, bulkResettable: true },
  { id: "windowCapture", section: "capture", labelKey: "settingsItem.windowCapture", icon: "Crop", tone: "cyan", keywords: ["窓", "画面", "切り取り", "取り込み", "撮影", "スクショ", "スクリーンショット", "添付", "capture", "window", "screenshot", "snapshot", "screen shot", "crop", "Ctrl+Shift+E", "Cmd+Shift+E"], scope: "device", store: { kind: "app", key: "windowCapture" }, bulkResettable: true },
  { id: "windowCaptureTone", section: "capture", labelKey: "settingsItem.windowCaptureTone", icon: "Music2", tone: "purple", keywords: ["撮影音","シャッター","camera","shutter","capture sound"], scope: "device", store: { kind: "app", key: "windowCaptureTone" }, bulkResettable: true },
  { id: "windowCaptureFlash", section: "capture", labelKey: "settingsItem.windowCaptureFlash", icon: "Sun", tone: "amber", keywords: ["枠","撮影","flash","border","capture feedback"], scope: "device", store: { kind: "app", key: "windowCaptureFlash" }, bulkResettable: true },
  { id: "windowCaptureMotion", section: "capture", labelKey: "settingsItem.windowCaptureMotion", icon: "Move", tone: "teal", keywords: ["切り取り","撮影","animations","snapshot motion"], scope: "device", store: { kind: "app", key: "windowCaptureMotion" }, bulkResettable: true },
  { id: "windowCaptureSound", section: "capture", labelKey: "settingsItem.windowCaptureSound", icon: "Volume2", tone: "green", keywords: ["画面", "撮影", "切り取り", "効果音", "capture", "sound", "screenshot"], scope: "device", store: { kind: "app", key: "windowCaptureSound" }, bulkResettable: true },
  { id: "microphone", section: "audio", labelKey: "settingsItem.microphone", icon: "AudioWaveform", tone: "red", keywords: ["マイク", "音声入力", "音量", "声", "mic", "volume", "voice input", "audio"], scope: "device", store: { kind: "none" }, bulkResettable: false },
  { id: "fileLimits", section: "preview", labelKey: "settingsItem.fileLimits", icon: "FolderLock", tone: "amber", keywords: ["資料", "上限", "EPUB", "電子書籍", "本", "ebook", "book", "Office", "Word", "Excel", "PowerPoint", "DOCX", "XLSX", "PPTX", "ワード", "エクセル", "シート", "スライド", "sheet", "slides", "SQLite", "SQLite3", "DB", "データベース", "database", "ZIP", "圧縮率", "圧縮ファイル", "展開", "archive", "compression", "フォントファイル", "書体見本", "TTF", "OTF", "WOFF", "WOFF2", "font file", "Jupyter", "IPYNB", "ノートブック", "Markdown", "HTML", "1行", "文字数", "line", "text", "notebook", "PDF", "ページ", "検索", "page", "find", "画像", "書き込み", "矢印", "ファイル", "PNG", "SVG", "図", "表", "CSV", "TSV", "file", "document", "image", "draw", "annotation", "size", "limit", "preview", "table"], scope: "device", store: { kind: "none" }, bulkResettable: false },
  { id: "preferredEditor", section: "preview", labelKey: "settingsItem.preferredEditor", icon: "SquarePen", tone: "blue", keywords: ["外のエディタ", "いつもの", "外部", "メモ帳", "open in", "preferred editor", "external editor", "JetBrains", "code", "Ctrl+Shift+O", "Cmd+Shift+O", ...Object.keys(editorCatalog), ...Object.values(editorCatalog).map((app) => app.label)], scope: "device", store: { kind: "app", key: "preferredEditor" }, bulkResettable: true },
  { id: "fileOpenMode", section: "preview", labelKey: "settingsItem.fileOpenMode", icon: "FileOutput", tone: "teal", keywords: ["開く道具", "資料", "ファイル", "既定のアプリ", "エディタ", "プレビュー", "file", "open with", "default app", "editor", "preview", "terminal"], scope: "device", store: { kind: "app", key: "fileOpenMode" }, bulkResettable: true },
  { id: "browserLinkTarget", section: "preview", labelKey: "settingsItem.browserLinkTarget", icon: "ExternalLink", tone: "cyan", keywords: ["リンク", "ブラウザ", "既定のアプリ", "ウェブ", "ブラウザー", "外部", "会話", "web", "chat", "external", "browser", "links"], scope: "device", store: { kind: "app", key: "browserLinkTarget" }, bulkResettable: true },
  { id: "browserPulls", section: "preview", labelKey: "settingsItem.browserPulls", icon: "GitPullRequest", tone: "purple", keywords: ["プルリクエスト", "リンク先", "ブラウザー", "GitHub", "PR", "提案", "開く", "browser", "pull request", "link"], scope: "device", store: { kind: "app", key: "browserPulls" }, bulkResettable: true },
  { id: "browserFloating", section: "preview", labelKey: "settingsItem.browserFloating", icon: "PictureInPicture2", tone: "indigo", keywords: ["ブラウザー", "別窓", "浮かぶ", "右欄", "右パネル", "floating", "window", "side panel", "browser"], scope: "device", store: { kind: "app", key: "browserFloating" }, bulkResettable: true },
  { id: "browserProfile", section: "preview", labelKey: "settingsItem.browserProfile", icon: "UserCog", tone: "slate", keywords: ["プロファイル", "プロフィール", "アカウント", "ブラウザー", "仕事", "一時", "履歴", "profile", "work", "temporary", "browser", "private"], scope: "device", store: { kind: "app", key: "browserProfile" }, bulkResettable: true },
  { id: "browserSearchEngine", section: "preview", labelKey: "settingsItem.browserSearchEngine", icon: "Search", tone: "blue", keywords: ["ブラウザー", "検索先", "アドレス", "DuckDuckGo", "Google", "Bing", "Brave", "Kagi", "Ecosia", "custom", "browser", "search"], scope: "device", store: { kind: "app", key: "browserSearchEngine" }, bulkResettable: true },
  { id: "browserCustomSearchUrl", section: "preview", labelKey: "settingsItem.browserCustomSearchUrl", icon: "Link2", tone: "blue", keywords: ["ブラウザー", "検索エンジン", "検索先", "URL", "%s", "browser", "search", "custom", "template"], scope: "device", store: { kind: "app", key: "browserCustomSearchUrl" }, bulkResettable: true },
  { id: "androidPreview", section: "preview", labelKey: "settingsItem.androidPreview", icon: "Smartphone", tone: "green", keywords: ["Android", "アンドロイド", "見本", "仮想端末", "端末の見本", "スマホ", "エミュレーター", "試験中", "テスト", "virtual", "device", "emulator", "AVD", "phone", "preview", "experimental"], scope: "device", store: { kind: "app", key: "androidPreview" }, bulkResettable: true },
  { id: "pageRecording", section: "preview", labelKey: "web.record", icon: "Video", tone: "red", keywords: ["ブラウザー", "ページ", "動画", "録画", "browser", "web", "video", "record", "MP4", "WebM"], scope: "device", store: { kind: "none" }, bulkResettable: false },
  { id: "browserShowClicks", section: "preview", labelKey: "settingsItem.browserShowClicks", icon: "MousePointerClick", tone: "orange", keywords: ["ページの録画", "ブラウザー", "動画", "録画", "クリック", "マウス", "browser", "page recording", "video", "clicks", "pointer"], scope: "device", store: { kind: "app", key: "browserShowClicks" }, bulkResettable: true },
  { id: "browserShowKeys", section: "preview", labelKey: "settingsItem.browserShowKeys", icon: "Keyboard", tone: "blue", keywords: ["ページの録画", "ブラウザー", "動画", "録画", "操作キー", "キーボード", "入力", "browser", "page recording", "video", "keyboard", "keys"], scope: "device", store: { kind: "app", key: "browserShowKeys" }, bulkResettable: true },
  { id: "previewZoom", section: "preview", labelKey: "settingsItem.previewZoom", icon: "ZoomIn", tone: "cyan", keywords: ["ブラウザー", "HTML", "ウェブ", "ページ", "拡大", "縮小", "倍率", "ズーム", "100%", "browser", "web page", "scale", "preview", "zoom"], scope: "device", store: { kind: "app", key: "previewZoom" }, bulkResettable: true },
  { id: "previewTheme", section: "preview", labelKey: "settingsItem.previewTheme", icon: "SunMoon", tone: "amber", keywords: ["ブラウザー", "HTML", "ウェブ", "ページ", "ライト", "ダーク", "表示色", "テーマ", "明暗", "明るさ", "browser", "web page", "light", "dark", "preview", "appearance", "theme"], scope: "device", store: { kind: "app", key: "previewTheme" }, bulkResettable: true },
  { id: "inspectionHistory", section: "preview", labelKey: "settingsItem.inspectionHistory", icon: "ClipboardList", tone: "lime", keywords: ["点検履歴", "削除", "再起動", "過去の仕事", "inspection history", "delete checks"], scope: "device", store: { kind: "none" }, bulkResettable: false },
  { id: "previewWidth", section: "preview", labelKey: "settingsItem.previewWidth", icon: "MoveHorizontal", tone: "cyan", keywords: ["スマートフォン", "スマホ", "タブレット", "パソコン", "画面幅", "HTML", "390", "768", "1280", "phone", "tablet", "desktop", "browser", "width"], scope: "device", store: { kind: "app", key: "previewWidth" }, bulkResettable: true },
  { id: "autoPreview", section: "general", labelKey: "settingsItem.autoPreview", icon: "Eye", tone: "cyan", keywords: ["プレビュー", "preview", "自動で開く"], scope: "device", store: { kind: "app", key: "autoPreview" }, defaultValue: undefined, bulkResettable: true },
  // 02 見た目と読みやすさ
  { id: "chatWidth", section: "appearance", labelKey: "settingsItem.chatWidth", icon: "MoveHorizontal", tone: "cyan", keywords: ["会話の幅", "Chat width", "会話", "幅", "入力欄", "標準", "広め", "全幅", "広げる", "column", "composer", "comfortable", "wide", "full", "message"], scope: "device", store: { kind: "app", key: "chatWidth" }, bulkResettable: true },
  { id: "colorThemes", section: "appearance", labelKey: "settingsItem.colorThemes", icon: "SwatchBook", tone: "pink", keywords: ["配色", "テーマ", "明暗", "背景", "色", "複製", "作る", "書き出す", "読み込む", "読み込み", "書き出し", "import", "export", "theme", "colors", "custom", "copy", "duplicate", "JSON", "create", "edit"], scope: "device", store: { kind: "app", key: "colorThemes" }, bulkResettable: false },
  { id: "appearanceContrast", section: "appearance", labelKey: "settingsItem.appearanceContrast", icon: "Contrast", tone: "slate", keywords: ["画面の濃さ", "Interface contrast", "配色", "色", "くっきり", "濃さ", "線", "色の濃さ", "contrast", "intensity", "colors", "borders"], scope: "device", store: { kind: "app", key: "appearanceContrast" }, bulkResettable: true },
  { id: "glassOpacity", section: "appearance", labelKey: "settingsItem.glassOpacity", icon: "Blend", tone: "blue", keywords: ["パネルの不透明度", "Panel opacity", "透け具合", "透ける", "ガラス", "透明", "不透明", "パネル", "メニュー", "glass", "opacity", "menu", "transparency", "panel"], scope: "device", store: { kind: "app", key: "glassOpacity" }, bulkResettable: true },
  { id: "panelAnimationDurationMs", section: "appearance", labelKey: "settingsItem.panelAnimationDurationMs", icon: "Timer", tone: "orange", keywords: ["パネルを開く時間", "Panel opening time", "移動", "動き", "速さ", "アニメーション", "表示速度", "左右", "motion", "speed", "animation", "duration", "panel"], scope: "device", store: { kind: "app", key: "panelAnimationDurationMs" }, bulkResettable: true },
  { id: "effortDisplay", section: "appearance", labelKey: "settingsItem.effortDisplay", icon: "Brain", tone: "indigo", keywords: ["推論の強さの表示", "Effort display", "effort", "推論", "エフォート", "深さ", "思考", "棒", "文字", "bar", "bars", "reasoning", "levels", "indicators", "label", "icons", "strength", "composer", "モデル", "入力欄"], scope: "device", store: { kind: "app", key: "effortDisplay" }, bulkResettable: true },
  { id: "interfaceFont", section: "appearance", labelKey: "settingsItem.interfaceFont", icon: "Type", tone: "blue", keywords: ["画面の書体", "Interface font", "画面", "文字", "書体", "フォント", "sans", "font", "family", "interface", "UI"], scope: "device", store: { kind: "app", key: "interfaceFont" }, bulkResettable: true },
  { id: "interfaceSize", section: "appearance", labelKey: "settingsItem.interfaceSize", icon: "ALargeSmall", tone: "blue", keywords: ["文字の大きさ", "画面の文字サイズ", "Interface text size", "文字", "大きさ", "拡大", "画面", "フォント", "size", "interface", "font"], scope: "device", store: { kind: "app", key: "interfaceSize" }, bulkResettable: true },
  { id: "chatFont", section: "appearance", labelKey: "settingsItem.chatFont", icon: "Type", tone: "teal", keywords: ["会話の書体", "Chat font", "会話", "入力", "文字", "書体", "フォント", "chat", "composer", "prompt", "message", "font", "family"], scope: "device", store: { kind: "app", key: "chatFont" }, bulkResettable: true },
  { id: "chatSize", section: "appearance", labelKey: "settingsItem.chatSize", icon: "ALargeSmall", tone: "teal", keywords: ["文字の大きさ", "会話の文字サイズ", "Chat text size", "会話", "入力", "大きさ", "文字", "フォント", "chat", "composer", "prompt", "message", "font", "size"], scope: "device", store: { kind: "app", key: "chatSize" }, bulkResettable: true },
  { id: "codeFont", section: "appearance", labelKey: "settingsItem.codeFont", icon: "CodeXml", tone: "orange", keywords: ["コードの書体", "Code font", "コード", "差分", "変更", "ファイル", "書体", "フォント", "等幅", "code", "preview", "diff", "font", "family", "mono"], scope: "device", store: { kind: "app", key: "codeFont" }, bulkResettable: true },
  { id: "codeSize", section: "appearance", labelKey: "settingsItem.codeSize", icon: "ALargeSmall", tone: "orange", keywords: ["文字の大きさ", "コードの文字サイズ", "Code text size", "コード", "差分", "変更", "ファイル", "大きさ", "フォント", "等幅", "code", "preview", "diff", "font", "size"], scope: "device", store: { kind: "app", key: "codeSize" }, bulkResettable: true },
  { id: "terminalFont", section: "appearance", labelKey: "settingsItem.terminalFont", icon: "SquareTerminal", tone: "slate", keywords: ["ターミナルの書体", "Terminal font", "ターミナル", "端末", "書体", "フォント", "等幅", "terminal", "font", "family", "monospace"], scope: "device", store: { kind: "app", key: "terminalFont" }, bulkResettable: true },
  { id: "terminalSize", section: "appearance", labelKey: "settingsItem.terminalSize", icon: "ALargeSmall", tone: "slate", keywords: ["文字の大きさ", "ターミナルの文字サイズ", "Terminal text size", "ターミナル", "端末", "大きさ", "フォント", "等幅", "terminal", "font", "size", "wheel"], scope: "device", store: { kind: "app", key: "terminalSize" }, defaultValue: 13, bulkResettable: true },
  { id: "wordWrap", section: "appearance", labelKey: "settingsItem.wordWrap", icon: "WrapText", tone: "orange", keywords: ["コードの長い行を折り返す", "Wrap long lines of code", "折り返し", "コード", "差分", "変更", "ファイル", "横", "scroll", "word", "wrap", "file", "diff", "preview"], scope: "device", store: { kind: "app", key: "wordWrap" }, bulkResettable: true },
  { id: "fontSmoothing", section: "appearance", labelKey: "settingsItem.fontSmoothing", icon: "Baseline", tone: "cyan", keywords: ["文字をなめらかにする", "Smooth text", "文字", "なめらか", "滑らか", "書体", "フォント", "font", "smoothing", "antialias"], scope: "device", store: { kind: "app", key: "fontSmoothing" }, bulkResettable: true },
  { id: "mathRendering", section: "appearance", labelKey: "settingsItem.mathRendering", icon: "SquareFunction", tone: "purple", keywords: ["数式", "計算", "会話", "資料", "TeX", "LaTeX", "math", "equation", "formulas", "Markdown"], scope: "device", store: { kind: "app", key: "mathRendering" }, bulkResettable: true },
  { id: "renderDiagrams", section: "appearance", labelKey: "settingsItem.renderDiagrams", icon: "Network", tone: "green", keywords: ["図", "会話", "資料", "フローチャート", "原文", "Mermaid", "diagram", "source", "flowchart", "Markdown"], scope: "device", store: { kind: "app", key: "renderDiagrams" }, bulkResettable: true },
  { id: "readerLevel", section: "appearance", labelKey: "settingsItem.readerLevel", icon: "Ear", tone: "blue", keywords: ["読み上げ", "スクリーンリーダー", "アクセシビリティ", "状態", "通知", "メッセージ", "ナレーター", "status", "screen reader", "announcements", "NVDA", "Narrator", "VoiceOver", "messages", "accessibility", "activity"], scope: "device", store: { kind: "app", key: "readerLevel" }, bulkResettable: true },
  { id: "readerTitle", section: "appearance", labelKey: "settingsItem.readerTitle", icon: "AppWindow", tone: "blue", keywords: ["窓", "題名", "タイトル", "ウィンドウ", "状態", "読み上げ", "承認待ち", "許可待ち", "window title", "screen reader", "status", "approval", "needs permission", "accessibility"], scope: "device", store: { kind: "app", key: "readerTitle" }, bulkResettable: true },
  { id: "appearance", section: "appearance", labelKey: "settingsItem.appearance", icon: "Palette", tone: "pink", keywords: ["テーマ", "theme", "色", "color", "ダーク", "dark", "明るさ", "見た目", "コントラスト", "contrast", "くっきり", "動き", "motion", "グレースケール", "白黒", "モノクロ", "grayscale", "greyscale"], scope: "device", store: { kind: "app", key: "appearance" }, defaultValue: undefined, bulkResettable: true },
  // 05 AIの接続とモデル
  {
    id: "providers", section: "ai", labelKey: "settingsItem.providers", icon: "Plug", tone: "green",
    keywords: ["ai", ...PROVIDER_TARGETS.flatMap(({ words }) => words),
      "導入", "install", "版", "version", "更新", "update", "使えるai", "残っている会話", "取り込む", "import"],
    scope: "device", store: { kind: "none" }, bulkResettable: false,
  },
  { id: "handoffHint", section: "ai", labelKey: "settingsItem.handoffHint", icon: "NotebookPen", tone: "teal", keywords: ["Claude", "引継ぎ", "引き継ぐ", "長い会話", "抜粋", "短く", "要約", "コンテキスト", "handoff", "long chat", "context", "summary", "compact", "再利用", "期限", "キャッシュ", "使用量", "cache", "expiry", "usage"], scope: "device", store: { kind: "app", key: "handoffHint" }, bulkResettable: true },
  { id: "claudeConnection", section: "ai", labelKey: "settingsItem.claudeConnection", icon: "Cable", tone: "indigo", keywords: ["Claude のつなぎ方", "How Claude connects", "SDK", "CLI", "Agent SDK", "ターミナル", "切り替え", "Node", "connection", "terminal"], scope: "device", store: { kind: "app", key: "claudeConnection" }, bulkResettable: true },
  { id: "mcpApps", section: "ai", labelKey: "settingsItem.mcpApps", icon: "AppWindow", tone: "orange", keywords: ["ツールの画面を会話の中に出す", "Show tool screens in chat", "MCP", "MCP Apps", "画面", "アプリ", "道具", "Claude", "SDK", "screen", "app", "tool", "interactive"], scope: "device", store: { kind: "app", key: "mcpApps" }, bulkResettable: true },
  { id: "codexSpeed", section: "ai", labelKey: "settingsItem.codexSpeed", icon: "Zap", tone: "amber", keywords: ["Codex の速さ", "Codex speed", "速い", "高速", "標準", "利用枠", "Fast", "priority", "service tier", "speed", "usage"], scope: "device", store: { kind: "app", key: "codexSpeed" }, bulkResettable: true },
  { id: "cliProfiles", section: "ai", labelKey: "settingsItem.cliProfiles", icon: "UsersRound", tone: "blue", keywords: ["契約", "接続先", "設定フォルダ", "アカウント", "ログイン", "Claude", "Codex", "Antigravity", "Gemini API", "GCP", "Google Cloud", "CLI", "account", "profiles", "subscription", "sign in"], scope: "device", store: { kind: "none" }, bulkResettable: false },
  { id: "codexWsl", section: "ai", labelKey: "settingsItem.codexWsl", icon: "Terminal", tone: "slate", keywords: ["Codex を動かす場所", "Where Codex runs", "WSL", "Ubuntu", "Linux", "この PC", "This PC", "ディストリビューション", "distribution"], scope: "device", store: { kind: "app", key: "codexWsl" }, bulkResettable: true },
  { id: "idleCompaction", section: "ai", labelKey: "settingsItem.idleCompaction", icon: "FoldVertical", tone: "teal", keywords: ["Claude", "待機中", "自動短縮", "長い会話", "圧縮", "再利用期限", "キャッシュ", "idle", "compact", "cache", "expiry"], scope: "device", store: { kind: "app", key: "idleCompaction" }, bulkResettable: true },
  { id: "autoCompactWindow", section: "ai", labelKey: "settingsItem.autoCompactWindow", icon: "Shrink", tone: "teal", keywords: ["Claude Code", "自動短縮", "会話を縮める", "長い会話", "トークン", "コンテキスト", "自動圧縮", "auto-compact", "autocompact", "context window", "tokens"], scope: "device", store: { kind: "app", key: "autoCompactWindow" }, bulkResettable: true },
  { id: "authMode", section: "ai", labelKey: "settingsItem.authMode", icon: "KeyRound", tone: "amber", keywords: ["ログイン", "login", "サブスク", "subscription", "apiキー", "api key", "契約", "claude"], scope: "device", store: { kind: "app", key: "authMode" }, defaultValue: "subscription", bulkResettable: true },
  { id: "providerCheckMinutes", section: "ai", labelKey: "settingsItem.providerCheckMinutes", icon: "Timer", tone: "orange", keywords: ["状態確認", "確認間隔", "自動確認", "再確認", "接続状況", "provider", "refresh", "interval", "health"], scope: "device", store: { kind: "app", key: "providerCheckMinutes" }, bulkResettable: true },
  { id: "advancedMode", section: "general", labelKey: "settingsItem.advancedMode", icon: "SlidersHorizontal", tone: "slate", keywords: ["詳しい", "advanced", "上級", "開発者"], scope: "device", store: { kind: "app", key: "advancedMode" }, defaultValue: false, bulkResettable: true, notInSettingsScreen: true },
  { id: "addonAutoCheck", section: "general", labelKey: "settingsItem.addonAutoCheck", icon: "Puzzle", tone: "orange", keywords: ["アドオン", "追加の道具", "addon", "plugin", "更新を確かめる", "追加の道具の更新を確かめる", "Check for add-on updates", "毎日", "自動確認"], scope: "device", store: { kind: "app", key: "autoCheckAddonUpdates" }, defaultValue: undefined, bulkResettable: true },
  { id: "addonAutoApply", section: "general", labelKey: "settingsItem.addonAutoApply", icon: "PackageCheck", tone: "green", keywords: ["アドオン", "追加の道具", "addon", "plugin", "自動で入れる", "追加の道具の更新を自動で入れる", "Install add-on updates automatically", "自動適用"], scope: "device", store: { kind: "app", key: "autoApplyAddonUpdates" }, defaultValue: undefined, bulkResettable: true },
  // 10 Git と GitHub
  { id: "reviewLayout", section: "diffs", labelKey: "settingsItem.reviewLayout", icon: "Columns2", tone: "blue", keywords: ["差分", "diff", "縦横", "左右", "上下", "split", "stacked", "unified"], scope: "device", store: { kind: "app", key: "reviewLayout" }, bulkResettable: true },
  { id: "reviewIgnore", section: "diffs", labelKey: "settingsItem.reviewIgnore", icon: "Pilcrow", tone: "slate", keywords: ["差分", "diff", "空白", "タブ", "whitespace", "ignore spaces"], scope: "device", store: { kind: "app", key: "reviewIgnore" }, bulkResettable: true },
  { id: "reviewFold", section: "diffs", labelKey: "settingsItem.reviewFold", icon: "FoldVertical", tone: "teal", keywords: ["差分", "diff", "折りたたみ", "同じ行", "展開", "fold", "collapse"], scope: "device", store: { kind: "app", key: "reviewExpand" }, bulkResettable: true },
  { id: "reviewColors", section: "diffs", labelKey: "settingsItem.reviewColors", icon: "Palette", tone: "pink", keywords: ["差分", "diff", "比較の色", "色覚", "カラー", "白黒", "colors", "contrast", "color blind"], scope: "device", store: { kind: "app", key: "reviewColors" }, bulkResettable: true },
  { id: "reviewAuto", section: "diffs", labelKey: "settingsItem.reviewAuto", icon: "PanelRightOpen", tone: "cyan", keywords: ["差分", "diff", "自動表示", "3ファイル", "50行", "自動で開く", "auto open", "large changes"], scope: "device", store: { kind: "app", key: "reviewAuto" }, bulkResettable: true },
  { id: "chatGrouping", section: "organization", labelKey: "settingsItem.chatGrouping", icon: "Folders", tone: "blue", keywords: ["会話のまとめ方", "Group conversations", "話題", "グループ", "プロジェクト", "フォルダ", "topic", "folder", "project", "groups"], scope: "device", store: { kind: "app", key: "chatGrouping" }, bulkResettable: true },
  { id: "chatSort", section: "organization", labelKey: "settingsItem.chatSort", icon: "ArrowUpDown", tone: "blue", keywords: ["会話の並び順", "Sort conversations", "最新", "題", "作成", "名前", "recent", "title", "date", "order"], scope: "device", store: { kind: "app", key: "chatSort" }, bulkResettable: true },
  { id: "chatIdleDays", section: "organization", labelKey: "settingsItem.chatIdleDays", icon: "CalendarCheck", tone: "green", keywords: ["対応済みにするまで", "Move to Handled after", "7日", "自動整理", "日数", "対応済み", "自動保管", "idle", "inactive", "days", "automatically", "settle"], scope: "device", store: { kind: "app", key: "chatIdleDays" }, bulkResettable: true },
  { id: "chatSettleMerged", section: "organization", labelKey: "settingsItem.chatSettleMerged", icon: "GitMerge", tone: "purple", keywords: ["PR の取り込み後に対応済みにする", "Move to Handled when a PR merges", "マージ", "取り込み", "自動", "対応済み", "GitHub", "merged", "settle", "pull", "request"], scope: "device", store: { kind: "app", key: "chatSettleMerged" }, bulkResettable: true },
  { id: "chatKeepPulls", section: "organization", labelKey: "settingsItem.chatKeepPulls", icon: "GitPullRequest", tone: "purple", keywords: ["確認中の PR がある会話を残す", "Keep conversations with open PRs", "整理", "例外", "除外", "未取り込み", "GitHub", "open", "pull", "requests"], scope: "device", store: { kind: "app", key: "chatKeepPulls" }, bulkResettable: true },
  { id: "chatReminders", section: "organization", labelKey: "settingsItem.chatReminders", icon: "AlarmClock", tone: "amber", keywords: ["あとで表示する時刻", "Show again at", "寝かせる", "今晩", "明日", "朝", "月曜", "snooze", "later", "time", "wake"], scope: "device", store: { kind: "app", key: "chatReminders" }, bulkResettable: true },
  { id: "chatHiddenTags", section: "organization", labelKey: "settingsItem.chatHiddenTags", icon: "Tags", tone: "lime", keywords: ["一覧で隠すタグ", "Tags to hide", "タグ", "非表示", "仕事の整理", "tag", "hidden", "filter"], scope: "device", store: { kind: "app", key: "chatHiddenTags" }, bulkResettable: true },
  { id: "chatRowDetails", section: "organization", labelKey: "settingsItem.chatRowDetails", icon: "LayoutList", tone: "teal", keywords: ["一覧に表示する情報", "Details in the list", "日にち", "作業場所", "ブランチ", "タグ", "日付", "folder", "date", "branch", "details", "visibility"], scope: "device", store: { kind: "app", key: "chatRowDetails" }, bulkResettable: true },
  { id: "sideTabs", section: "organization", labelKey: "settingsItem.sideTabs", icon: "PanelRight", tone: "cyan", keywords: ["右欄に出す項目と順番", "Side panel tabs and order", "右欄", "右パネル", "仕事の詳細", "納品", "変更", "知らせ", "質問", "担当", "並べ替え", "隠す", "side panel", "details", "tabs", "order", "hide", "deliveries", "changes"], scope: "device", store: { kind: "app", key: "sideTabs" }, bulkResettable: true },
  { id: "chatHidePulls", section: "organization", labelKey: "settingsItem.chatHidePulls", icon: "EyeOff", tone: "slate", keywords: ["左の一覧で PR を隠す", "Hide pull requests in the sidebar", "左欄", "サイドバー", "入口", "非表示", "GitHub", "sidebar", "hide", "PR", "プルリクエスト", "pull requests"], scope: "device", store: { kind: "app", key: "chatHidePulls" }, bulkResettable: true },
  { id: "chatHideIssues", section: "organization", labelKey: "settingsItem.chatHideIssues", icon: "EyeOff", tone: "slate", keywords: ["左の一覧で Issue を隠す", "Hide issues in the sidebar", "左欄", "サイドバー", "入口", "非表示", "GitHub", "sidebar", "hide", "Issue", "課題", "issues"], scope: "device", store: { kind: "app", key: "chatHideIssues" }, bulkResettable: true },
  { id: "chatHideUsage", section: "organization", labelKey: "settingsItem.chatHideUsage", icon: "EyeOff", tone: "slate", keywords: ["左の一覧で使用量を隠す", "Hide usage in the sidebar", "使用量を非表示", "残り", "枠", "usage", "tokens", "sidebar"], scope: "device", store: { kind: "app", key: "chatHideUsage" }, bulkResettable: true },
  { id: "startPermission", section: "permissions", labelKey: "settingsItem.startPermission", icon: "Shield", tone: "green", keywords: ["プロジェクト", "新しい会話", "既定", "ほぼ全自動", "毎回聞く", "完全自動", "権限", "許可", "default", "new chat", "automation", "permission", "ask every time", "almost automatic", "fully automatic", "project"], scope: "project", store: { kind: "local", key: "unicrew.project.preferences.v1.newChat" }, bulkResettable: false },
  { id: "recentWorkspaces", section: "project", labelKey: "settingsItem.recentWorkspaces", icon: "History", tone: "cyan", keywords: ["前に作業したフォルダ", "プロジェクト", "作業場所", "過去", "取り込み", "履歴", "候補", "Claude Code", "Codex", "previous work folders", "recent", "import", "project", "history", "workspaces", "saved"], scope: "device", store: { kind: "local", key: "unicrew.recent-workspaces.v1" }, bulkResettable: false },
  { id: "projectOptions", section: "project", labelKey: "settingsItem.projectOptions", icon: "FolderCog", tone: "amber", keywords: ["プロジェクトの表示名", "フォルダ名に戻す", "project display name", "use folder name", "プロジェクト", "フォルダ", "共通", "上書き", "変更分", "既定", "project", "overrides", "folder", "defaults", "inherit"], scope: "project", store: { kind: "project" }, bulkResettable: false },
  { id: "projectOrganize", section: "project", labelKey: "settingsItem.projectOrganize", icon: "MessagesSquare", tone: "teal", keywords: ["プロジェクト", "会話", "対応済み", "日数", "PR", "作業場所", "取り込み", "project", "conversation", "settle", "idle days", "handled", "merged", "workspace", "返事", "返信", "流し方", "段落", "段落ごと", "まとめて", "reply", "response", "streaming", "paragraph"], scope: "project", store: { kind: "project" }, bulkResettable: false },
  { id: "projectWriters", section: "project", labelKey: "settingsItem.projectWriters", icon: "TextCursorInput", tone: "teal", keywords: ["プロジェクト", "短文", "Git", "文章", "書き方", "文案", "PR", "style", "writing", "会話の題", "タイトル", "名前", "指示", "推論", "モデル", "ブランチ", "コミット", "個別", "project", "title", "instructions", "model", "effort", "short", "Git", "commit", "branch"], scope: "project", store: { kind: "project" }, bulkResettable: false },
  { id: "projectRepositories", section: "project", labelKey: "settingsItem.projectRepositories", icon: "FolderGit2", tone: "lime", keywords: ["関連リポジトリ", "複数", "プロジェクト", "まとめる", "関連付け", "Git", "登録", "フォルダ", "repositories", "repository", "multirepo", "folders", "linked", "project"], scope: "project", store: { kind: "project" }, bulkResettable: false },
  { id: "projectWorktrees", section: "project", labelKey: "settingsItem.projectWorktrees", icon: "GitBranch", tone: "lime", keywords: ["プロジェクト", "別フォルダ", "ブランチ名の決め方", "自動命名", "命名", "指示", "名前", "naming", "name", "instructions", "作業場所", "保存先", "片付け", "ブランチ", "接頭辞", "早送り", "自動更新", "取得", "project", "worktree", "Git", "branch", "prefix", "cleanup", "fast-forward", "default branch", "fetch", "parent folder", "origin", "remote", "latest", "最新", "追跡先", "リモート", "サブモジュール", "submodules", "recursive", "並列", "速く", "高速", "SSD", "checkout", "parallel", "faster"], scope: "project", store: { kind: "project" }, bulkResettable: false },
  { id: "projectReview", section: "project", labelKey: "settingsItem.projectReview", icon: "FileDiff", tone: "red", keywords: ["プロジェクト", "差分", "空白", "色", "並べ方", "レビュー", "案内", "PR", "変更", "project", "diff", "colors", "spaces", "layout", "review", "changes"], scope: "project", store: { kind: "project" }, bulkResettable: false },
  { id: "autoUpdateDefault", section: "changes", labelKey: "settingsItem.autoUpdateDefault", icon: "RefreshCw", tone: "lime", keywords: ["Git", "既定ブランチ", "早送り", "自動更新", "default branch", "fast-forward", "fetch"], scope: "device", store: { kind: "app", key: "autoUpdateDefault" }, bulkResettable: true },
  { id: "prWriting", section: "changes", labelKey: "settingsItem.prWriting", icon: "GitPullRequest", tone: "purple", keywords: ["GitHub", "PR", "説明文", "レビュー", "下書き", "description", "draft", "review", "pull request"], scope: "device", store: { kind: "app", key: "prWriting" }, bulkResettable: true },
  // 11 作業用の別フォルダ
  { id: "worktreeParent", section: "worktrees", labelKey: "settingsItem.worktreeParent", icon: "FolderTree", tone: "amber", keywords: ["worktree", "git", "作業場所", "別フォルダ", "保存先", "folder"], scope: "device", store: { kind: "app", key: "worktreeParent" }, bulkResettable: true },
  { id: "worktreeCleanup", section: "worktrees", labelKey: "settingsItem.worktreeCleanup", icon: "Trash2", tone: "red", keywords: ["worktree", "git", "片付け", "別フォルダ", "削除", "取り込み", "cleanup", "merged", "idle"], scope: "device", store: { kind: "app", key: "worktreeCleanup" }, bulkResettable: true },
  { id: "worktreeSubmodules", section: "worktrees", labelKey: "settingsItem.worktreeSubmodules", icon: "Boxes", tone: "orange", keywords: ["worktree", "git", "submodules", ".gitmodules", "top-level", "nested", "recursive", "別フォルダ", "サブモジュール", "再帰", "取得", "入れ子", "直下"], scope: "device", store: { kind: "app", key: "worktreeSubmodules" }, bulkResettable: true },
  { id: "worktreeOrigin", section: "worktrees", labelKey: "settingsItem.worktreeOrigin", icon: "CloudDownload", tone: "cyan", keywords: ["worktree", "git", "origin", "fetch", "remote", "upstream", "latest", "start", "別フォルダ", "最新", "開始", "追跡先", "リモート", "取得"], scope: "device", store: { kind: "app", key: "worktreeOrigin" }, bulkResettable: true },
  { id: "worktreePrefix", section: "worktrees", labelKey: "settingsItem.worktreePrefix", icon: "Tag", tone: "lime", keywords: ["worktree", "git", "ブランチ", "接頭辞", "branch", "prefix"], scope: "device", store: { kind: "app", key: "worktreePrefix" }, bulkResettable: true },
  // 12 定期の仕事
  { id: "workflows", section: "routines", labelKey: "settingsItem.workflows", icon: "Workflow", tone: "indigo", keywords: ["手順", "ワークフロー", "試験", "workflow", "steps", "JSON"], scope: "device", store: { kind: "app", key: "workflows" }, bulkResettable: true },
  { id: "emptyWorkflowLimit", section: "routines", labelKey: "settingsItem.emptyWorkflowLimit", icon: "History", tone: "slate", keywords: ["履歴", "未着手", "workflow", "history"], scope: "device", store: { kind: "app", key: "emptyWorkflowLimit" }, bulkResettable: true },
  { id: "mcpServers", section: "tools", labelKey: "settingsItem.mcpServers", icon: "Server", tone: "indigo", keywords: ["MCP", "サーバー", "接続先", "追加の道具", "接続先を追加", "サーバーを追加", "HTTP", "stdio", "無効", "オン", "オフ", "Claude Code", "Codex", "add", "server", "tool", "disable", "project", "Model Context Protocol"], scope: "project", store: { kind: "local", key: "unicrew.project.preferences.v1.mcp-" }, bulkResettable: false },
  { id: "agentSkills", section: "tools", labelKey: "settingsItem.agentSkills", icon: "Sparkles", tone: "purple", keywords: ["スキル", "追加の道具", "有効", "無効", "Claude Code", "Codex", "Skills", "disable", "project skills", "SKILL.md"], scope: "project", store: { kind: "local", key: "unicrew.project.preferences.v1.skills.all" }, bulkResettable: false },
  { id: "routines", section: "routines", labelKey: "settingsItem.routines", icon: "CalendarClock", tone: "red", keywords: ["定期", "routine", "毎日", "毎朝", "曜日", "schedule", "予定", "cron"], scope: "device", store: { kind: "local", key: "unicrew.routines.v2" }, bulkResettable: false },
  // 17 プライバシーと合言葉
  { id: "measurements", section: "privacy", labelKey: "settingsItem.measurements", icon: "ChartColumn", tone: "blue", keywords: ["集計", "利用時間", "起動", "計測", "OpenTelemetry", "OTLP", "metrics", "session time"], scope: "device", store: { kind: "none" }, bulkResettable: false },
  { id: "telemetry", section: "privacy", labelKey: "settingsItem.telemetry", icon: "RadioTower", tone: "cyan", keywords: ["匿名", "anonymous", "起動情報", "usage", "送信", "telemetry", "プライバシー", "privacy"], scope: "device", store: { kind: "local", key: "unicrew.sendAnonymousUsage" }, bulkResettable: false },
  { id: "rememberDrafts", section: "privacy", labelKey: "settingsItem.rememberDrafts", icon: "FilePenLine", tone: "teal", keywords: ["下書き", "書きかけ", "再起動", "draft", "remember"], scope: "device", store: { kind: "app", key: "rememberDrafts" }, defaultValue: undefined, bulkResettable: true },
  { id: "recordDoneWork", section: "privacy", labelKey: "settingsItem.recordDoneWork", icon: "ClipboardCheck", tone: "green", keywords: ["RUNner", "ランナー", "UNIHUB", "済んだ仕事", "終えた仕事", "finished", "done", "送信", "プライバシー", "privacy"], scope: "device", store: { kind: "app", key: "recordDoneWork" }, defaultValue: undefined, bulkResettable: true },
  { id: "apiKey", section: "privacy", labelKey: "settingsItem.apiKey", icon: "KeyRound", tone: "amber", keywords: ["合言葉", "api key", "apiキー", "鍵", "key", "パスワード", "音声", "voice", "Anthropic"], scope: "device", store: { kind: "none" }, bulkResettable: false },
  // 18 動作と保存
  { id: "keepAwake", section: "system", labelKey: "settingsItem.keepAwake", icon: "Coffee", tone: "orange", keywords: ["眠る", "スリープ", "sleep", "止まる", "aiが止まる", "省電力", "awake", "電源"], scope: "device", store: { kind: "local", key: "unicrew.keepAwake" }, bulkResettable: true },
  { id: "crashResume", section: "system", labelKey: "settingsItem.crashResume", icon: "History", tone: "cyan", keywords: ["再開", "落ちた", "クラッシュ", "crash", "resume", "復元", "restore"], scope: "device", store: { kind: "local", key: "unicrew.crashResume" }, bulkResettable: true },
  // 19 試験中の機能
  { id: "reviewGuide", section: "experiments", labelKey: "settingsItem.reviewGuide", icon: "Route", tone: "purple", keywords: ["試験中", "見る順", "案内", "順番", "GitHub", "PR", "レビュー", "review", "guide", "experimental", "pull request"], scope: "device", store: { kind: "app", key: "reviewGuide" }, bulkResettable: true },
  // 20 更新とアプリ情報
  { id: "selfUpdate", section: "about", labelKey: "settingsItem.selfUpdate", icon: "Download", tone: "cyan", keywords: ["アップデートを確認", "Check for updates", "最新版を確認", "Check for latest", "UNICREW 本体のアップデート", "Update UNICREW itself", "更新", "update", "版", "version", "バージョン", "ベータ", "beta", "アプリ情報", "about"], scope: "device", store: { kind: "none" }, bulkResettable: false },
  { id: "cliCommand", section: "about", labelKey: "settingsItem.cliCommand", icon: "Terminal", tone: "slate", keywords: ["端末", "ターミナル", "コマンド", "unicrew コマンド", "PATH", "PowerShell", "コマンドプロンプト", "terminal", "command line", "shell", "cli"], scope: "device", store: { kind: "none" }, bulkResettable: false },
  { id: "customScreen", section: "about", labelKey: "settingsItem.customScreen", icon: "LayoutDashboard", tone: "indigo", keywords: ["画面を作り変える", "画面の差し替え", "自作の画面", "元の画面", "組み立て", "custom screen", "custom frontend", "normal screen", "build"], scope: "device", store: { kind: "none" }, bulkResettable: false },
  { id: "walkthrough", section: "about", labelKey: "settingsItem.walkthrough", icon: "Footprints", tone: "green", keywords: ["はじめの準備", "初回", "案内", "setup", "welcome", "使い方"], scope: "device", store: { kind: "local", key: "unicrew.walkthroughDone" }, bulkResettable: false, notInSettingsScreen: true },
  // 15a 自分の端末（T3 の Devices。つなぐ画面そのものは端末の画面に任せる）
  { id: "devicesOpen", section: "devices", labelKey: "settingsItem.devicesOpen", icon: "MonitorSmartphone", tone: "indigo", keywords: ["端末", "自分の端末", "スマホ", "別のPC", "つなぐ", "遠隔", "リモート", "devices", "device", "phone", "remote", "pair", "connect"], scope: "device", store: { kind: "none" }, bulkResettable: false },
  // 20a 対応済みの会話（T3 の Archive。戻す・開くは会話の一覧で行う）
  { id: "archiveOpen", section: "archive", labelKey: "settingsItem.archiveOpen", icon: "Archive", tone: "amber", keywords: ["対応済み", "完了", "アーカイブ", "しまった会話", "戻す", "archive", "archived", "handled", "restore"], scope: "device", store: { kind: "none" }, bulkResettable: false },
  // 片付け中（画面から外す予定。台帳には残す）
  { id: "showActivity", section: "general", labelKey: "settingsItem.showActivity", icon: "Activity", tone: "slate", keywords: [], scope: "device", store: { kind: "app", key: "showActivity" }, defaultValue: false, bulkResettable: false, retiring: true },
  // 前のチャットだけに効いた設定。画面は撤去したが、本人が保存した値は消さない
  { id: "beginnerMode", section: "conversation", labelKey: "settingsItem.beginnerMode", icon: "GraduationCap", tone: "green", keywords: [], scope: "device", store: { kind: "app", key: "beginnerMode" }, defaultValue: true, bulkResettable: false, retiring: true },
  // 境界の操作で保存・初期化する。設定画面には同じ操作を増やさない。
  { id: "rightPaneWidths", section: "appearance", labelKey: "settingsItem.rightPaneWidths", icon: "PanelRight", tone: "cyan", keywords: [], scope: "device", store: { kind: "app", key: "rightPaneWidths" }, bulkResettable: false, notInSettingsScreen: true },
  // キャラクター・人格は撤去した（設定画面には出さない）。自作のキャラクターの保存は消さずに残す
  { id: "characters", section: "conversation", labelKey: "settingsItem.characters", icon: "SmilePlus", tone: "pink", keywords: [], scope: "device", store: { kind: "local", key: "unicrew.user_characters.v1" }, bulkResettable: false, notInSettingsScreen: true },
  { id: "defaultCharacterId", section: "conversation", labelKey: "settingsItem.defaultCharacterId", icon: "UserRoundCheck", tone: "pink", keywords: [], scope: "device", store: { kind: "app", key: "defaultCharacterId" }, bulkResettable: false, notInSettingsScreen: true },
  { id: "homeView", section: "general", labelKey: "settingsItem.homeView", icon: "House", tone: "slate", keywords: [], scope: "device", store: { kind: "app", key: "homeView" }, bulkResettable: false, notInSettingsScreen: true },
  { id: "pushToTalk", section: "audio", labelKey: "settingsItem.pushToTalk", icon: "Radio", tone: "purple", keywords: ["右Alt", "押して話す", "話して送る", "音声入力", "文字起こし", "push to talk", "right Alt", "dictation", "transcribe"], scope: "device", store: { kind: "none" }, bulkResettable: false },
  { id: "voiceKey", section: "audio", labelKey: "settingsItem.voiceKey", icon: "KeyRound", tone: "amber", keywords: ["OpenAI の鍵", "APIキー", "右Alt", "文字起こし", "API key", "voice key", "transcribe"], scope: "device", store: { kind: "none" }, bulkResettable: false },
  { id: "aiGuard", section: "permissions", labelKey: "settingsItem.aiGuard", icon: "ShieldCheck", tone: "green", keywords: ["AIの守り", "部屋", "通信の行き先", "見張り", "通す", "止める", "AI safety", "room", "egress", "network", "sandbox"], scope: "device", store: { kind: "none" }, bulkResettable: false },
];

/**
 * AppSettings の鍵の一覧。🚨 鍵を足したのにここへ足さないと、下の型の検査で落ちる。
 */
export const APP_SETTINGS_KEYS = [
  "voiceInput", "voiceServices", "pttTap", "voiceShortcutMode", "voiceMicrophones", "voiceModel", "voiceLanguage", "voiceDictionary", "voiceLive", "voiceSilence", "voiceFillers", "voiceCue", "voicePolish", "readAloud", "windowCapture", "windowCaptureSound", "windowCaptureTone", "windowCaptureFlash", "windowCaptureMotion",
  "assignmentView", "sideView", "keepWorkspaceVisible", "responseStreamingMode", "previewWidth", "previewZoom", "previewTheme", "fileOpenMode", "preferredEditor",
  "browserLinkTarget", "browserPulls", "browserFloating", "browserProfile", "browserSearchEngine", "browserCustomSearchUrl",
  "browserShowClicks", "browserShowKeys", "androidPreview", "androidProposals",
  "confirmQuit", "confirmThreadArchive", "confirmThreadUnpin", "confirmThreadDelete", "confirmTerminalClose",
  "timeFormat",
  "chatGrouping", "chatSort", "chatIdleDays", "chatReminders", "chatHiddenTags", "chatRowDetails", "chatHideUsage", "chatHidePulls", "chatHideIssues",
  "chatSettleMerged", "chatKeepPulls", "sideTabs", "settingsTools", "questionTools", "projectTools", "workspaceTools", "browserTools", "githubTools", "privateTools", "linkTools", "feedbackTools", "mcpTools",
  "reviewLayout", "reviewIgnore", "reviewExpand", "reviewColors", "reviewAuto",
  "workflows", "emptyWorkflowLimit", "autoUpdateDefault", "prWriting", "reviewGuide", "worktreeParent", "worktreePrefix", "worktreeCleanup", "worktreeOrigin", "worktreeSubmodules",
  "authMode", "cliUpdateNotices", "resourceWarnings", "providerCheckMinutes", "showActivity", "advancedMode", "beginnerMode", "homeView", "defaultCharacterId",
  "userDisplayName", "userAvatarPath", "userEmoji", "userAccentColor",
  "autoCheckAddonUpdates", "autoApplyAddonUpdates", "appearance", "chatWidth", "rightPaneWidths",
  "shortWriter", "titleWriter", "threadTitleInstructions", "changeWriter",
  "branchNamingMode", "branchNameInstructions",
  "gitWritingStyle", "gitWritingInstructions",
  "backgroundActivity", "backgroundGit",
  "ghqCloneLayout",
  "fastWorktreeCheckout",
  "showSkillsInSlashMenu", "followUpBehavior", "parallelJobs", "promptSuggestions",
  "conversationTools", "conversationJson",
  "colorThemes", "appearanceContrast", "glassOpacity", "panelAnimationDurationMs",
  "effortDisplay",
  "interfaceFont", "interfaceSize", "chatFont", "chatSize", "codeFont", "codeSize", "terminalFont", "terminalSize", "wordWrap", "fontSmoothing",
  "mathRendering", "renderDiagrams", "readerLevel", "readerTitle", "ctrlEnterToSend", "usageSpent", "limitFallbackModel", "jobTokenBudget", "handoffHint", "idleCompaction", "autoCompactWindow", "codexSpeed", "codexWsl", "claudeConnection", "mcpApps", "autoPreview", "notifyOnDone", "recordDoneWork", "rememberDrafts", "trayResident",
] as const satisfies readonly (keyof AppSettings)[];

type MissingKeys = Exclude<keyof AppSettings, (typeof APP_SETTINGS_KEYS)[number]>;
// 鍵が一覧から漏れていると、ここが型の誤りになる
const _allKeysListed: [MissingKeys] extends [never] ? true : MissingKeys = true;
void _allKeysListed;

/** 台帳に行が無い AppSettings の鍵を返す（試験と毒味で使う）。 */
export function findUnregisteredKeys(keys: readonly string[], settings: readonly SettingDef[] = SETTINGS): string[] {
  const registered = new Set(settings.flatMap((s) => (s.store.kind === "app" ? [s.store.key as string] : [])));
  return keys.filter((k) => !registered.has(k));
}

export function settingsInSection(section: SettingsSectionId): SettingDef[] {
  return SETTINGS.filter((s) => s.section === section && !s.retiring);
}

/**
 * 「この項目を既定に戻す」で変わるものを並べる（確かめる画面に出す）。
 * 今の値と既定が同じ行は出さない。
 */
export function plannedResets(current: AppSettings, section?: SettingsSectionId, readLocal?: (key: string) => boolean): SettingDef[] {
  return SETTINGS.filter((s) => {
    if (!s.bulkResettable || s.retiring) return false;
    if (section && s.section !== section) return false;
    if (s.store.kind === "local") return readLocal?.(s.store.key) === false;
    if (s.store.kind !== "app") return false;
    if (s.store.key === "terminalSize" && current.terminalSize === undefined) return false;
    return !sameValue(current[s.store.key], s.defaultValue);
  });
}

/** 既定に戻した AppSettings を作る（保存は呼ぶ側）。 */
export function applyResets(current: AppSettings, defs: readonly SettingDef[]): AppSettings {
  const next: Record<string, unknown> = { ...current };
  for (const d of defs) {
    if (d.store.kind !== "app" || !d.bulkResettable) continue;
    if (d.defaultValue === undefined) delete next[d.store.key];
    else next[d.store.key] = d.defaultValue;
  }
  return next as unknown as AppSettings;
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}
