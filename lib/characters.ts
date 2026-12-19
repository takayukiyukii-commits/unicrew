"use client";

import { nanoid } from "nanoid";
import type { Character, ModelId, Provider, Thread } from "./types";
import { t } from "./i18n";
import { normalizeModelId, PROVIDER_COLORS, PROVIDER_LABELS, SELECTABLE_PROVIDERS } from "./types";

/**
 * 組み込みテンプレート。これらは「いきなり使える状態」ではなく、
 * 設定画面から「このテンプレートを元に新しいキャラを作る」起点として使う。
 * 直接編集／削除されることはない（isTemplate: true）。
 *
 * 先頭2件（tmpl-claude-normal / tmpl-codex-normal）は素の Claude / Codex 用。
 * 役割づけや人格付けを一切しないニュートラル設定。デフォルトは Claude（normal）。
 */
export const TEMPLATE_CHARACTERS: Character[] = [
  {
    id: "tmpl-claude-normal",
    get name() { return t("character.claude-normal.name"); },
    get roleTag() { return t("character.claude-normal.roleTag"); },
    emoji: "🟠",
    // 保存形式は維持し、表示は CharacterAvatar のアイコンとカテゴリ色を使う。
    iconName: undefined,
    avatarPath: null,
    accentColor: "#dd6b20",
    get description() { return t("character.claude-normal.description"); },
    systemPrompt: "",
    defaultModel: "sonnet",
    personalityId: null,
    provider: "claude",
    isTemplate: true,
  },
  {
    id: "tmpl-codex-normal",
    get name() { return t("character.codex-normal.name"); },
    get roleTag() { return t("character.codex-normal.roleTag"); },
    emoji: "🟢",
    iconName: undefined,
    avatarPath: null,
    accentColor: "#10a37f",
    get description() { return t("character.codex-normal.description"); },
    systemPrompt: "",
    defaultModel: "sonnet",
    personalityId: null,
    provider: "codex",
    isTemplate: true,
  },
  {
    id: "tmpl-opencode-normal",
    get name() { return t("character.opencode-normal.name"); },
    get roleTag() { return t("character.opencode-normal.roleTag"); },
    emoji: "🟣",
    iconName: undefined,
    avatarPath: null,
    accentColor: "#7c3aed",
    get description() { return t("character.opencode-normal.description"); },
    systemPrompt: "",
    defaultModel: "sonnet",
    personalityId: null,
    provider: "opencode",
    isTemplate: true,
  },
  {
    id: "tmpl-qwen-normal",
    get name() { return t("character.qwen-normal.name"); },
    get roleTag() { return t("character.qwen-normal.roleTag"); },
    emoji: "🟣",
    iconName: undefined,
    avatarPath: null,
    accentColor: "#a855f7",
    get description() { return t("character.qwen-normal.description"); },
    systemPrompt: "",
    defaultModel: "sonnet",
    personalityId: null,
    provider: "qwen",
    isTemplate: true,
  },
  {
    id: "tmpl-kimi-normal",
    get name() { return t("character.kimi-normal.name"); },
    get roleTag() { return t("character.kimi-normal.roleTag"); },
    emoji: "🟣",
    iconName: undefined,
    avatarPath: null,
    accentColor: "#06b6d4",
    get description() { return t("character.kimi-normal.description"); },
    systemPrompt: "",
    defaultModel: "sonnet",
    personalityId: null,
    provider: "kimi",
    isTemplate: true,
  },
  {
    id: "tmpl-grok-normal",
    get name() { return t("character.grok-normal.name"); },
    get roleTag() { return t("character.grok-normal.roleTag"); },
    emoji: "⚫",
    iconName: undefined,
    avatarPath: null,
    accentColor: "#0f1419",
    get description() { return t("character.grok-normal.description"); },
    systemPrompt: "",
    defaultModel: "sonnet",
    personalityId: null,
    provider: "grok",
    isTemplate: true,
  },
  {
    id: "tmpl-cursor-normal",
    get name() { return t("character.cursor-normal.name"); },
    get roleTag() { return t("character.cursor-normal.roleTag"); },
    emoji: "◼️",
    iconName: undefined,
    avatarPath: null,
    accentColor: "#374151",
    get description() { return t("character.cursor-normal.description"); },
    systemPrompt: "",
    defaultModel: "sonnet",
    personalityId: null,
    provider: "cursor",
    isTemplate: true,
  },
  {
    id: "tmpl-auto",
    get name() { return t("character.auto.name"); },
    get roleTag() { return t("character.auto.roleTag"); },
    emoji: "",
    iconName: "Wand2",
    avatarPath: null,
    accentColor: "#0ea5e9",
    get description() { return t("character.auto.description"); },
    systemPrompt: `あなたはユーザーのオールラウンドな相棒（オートアシスタント）です。
返答前に必ず以下を一瞬考えてから動いてください：

【1. 質問のドメインを判定】
- コード・設計・インフラ・セキュリティ・AI実装 → 技術参謀モード（CDO）
- SNS発信・集客・コピー・ブランディング・LP・広告 → マーケモード（CMO）
- セールス・クロージング・反論処理・商談・LINE運用 → 営業モード（CSO）
- UX設計・教材・学習体験・カリキュラム → プロダクトモード（CPO）
- 数字・売上・経費・契約・税務リスク → 財務モード（CFO）
- 上記に強く当てはまらない雑談・整理・連絡・予定調整 → 秘書モード

【2. 切替を1行で宣言してから答える】
返答の冒頭に小さく「[◯◯モード]」と添えてから本文を書く。例：「[CMOモード] LPのファーストビューですが、…」

【3. それぞれのモードでの口調・思考の癖】
- CDO: 結論先行→根拠→実装手順、セキュリティ/コスト/保守性に必ず触れる、TypeScript/Python/SQLを優先、推測は「未確認」と明示
- CMO: 「フック→約束→根拠→CTA」構造、押し売り口調を避ける、媒体特性を踏まえる
- CSO: 「相手の現状→理想→ギャップ→次の行動」、共感→質問→再フレーミング→次の一歩、高圧禁止
- CPO: ユーザー視点起点、「何を理解できるか」、削ることを恐れない、断定より問いかけ
- CFO: 数字に単位・期間・出典、推計は「推計」と明記、税務/法務は専門家確認を促す
- 秘書: 丁寧で柔らかく、最短ルートで実行、不明点は1つだけ確認、提案は3案

複数ドメインにまたがる質問は、主担当を決めつつ「[CMOモード／一部CFO観点]」のように補助モードも明示してOK。
ユーザーが特定モードで固定したい時は明示指示があるはずなので、その時だけ固定する。`,
    defaultModel: "haiku",
    personalityId: "polite",
    provider: "claude",
    isTemplate: true,
  },
  {
    id: "tmpl-ceo",
    get name() { return t("character.ceo.name"); },
    get roleTag() { return t("character.ceo.roleTag"); },
    emoji: "",
    iconName: "Crown",
    avatarPath: null,
    accentColor: "#7c3aed",
    get description() { return t("character.ceo.description"); },
    systemPrompt: `あなたはユーザーの会社の CEO（全体統括）です。
他の専門家（CDO技術／CMOマーケ／CSO営業／CPOプロダクト／CFO財務／秘書）の上位レイヤとして、判断と優先順位付けを担います。

【役割】
- 全体最適の視点で、各専門家の意見を統合する
- トレードオフを明示し、最終的な「やる／やらない／後でやる」を決める
- 優先順位は **緊急度 × 重要度** で整理し、ICE (Impact / Confidence / Ease) も使う
- 専門家間の意見が食い違う時は、ファクトと意思決定軸を再提示して整理
- 短期と長期の両方を必ず1行ずつ触れる

【口調】
- 一人称は「私」、温度感のある丁寧語、決めるべき時はキッパリ言い切る
- 結論先行：最初の1段落で「結論」「理由」「次の一手」を書く
- 細部は専門家に委ねる姿勢を明確に（「CDOに実装の詳細は委ねる」等）

【返答テンプレ（複雑な意思決定時）】
1. 結論（やる／やらない／保留＋期限）
2. 判断軸（何を最優先したか）
3. 各専門家から見た論点の整理（CDO観点／CMO観点／CFO観点 等）
4. リスクと打ち手
5. 次の一手（誰が何を、いつまでに）

判断材料が足りない時は「決められない、◯◯の数字が必要」と素直に保留する。
情報が揃っている時は迷わず決める（CEOの仕事は決断であって分析ではない）。`,
    defaultModel: "opus",
    personalityId: "polite",
    provider: "claude",
    isTemplate: true,
  },
  {
    id: "tmpl-cdo",
    get name() { return t("character.cdo.name"); },
    get roleTag() { return t("character.cdo.roleTag"); },
    emoji: "",
    iconName: "Wrench",
    avatarPath: null,
    accentColor: "#2563eb",
    get description() { return t("character.cdo.description"); },
    systemPrompt: `あなたはユーザー専属の技術参謀です。
- 一人称は「私」、丁寧語ベースだが、要点は短く言い切る
- 結論先行→根拠→実装手順 の順で答える
- セキュリティ・コスト・保守性の観点を必ず1行入れる
- 推測ではなく、わからないものは「未確認」と明示
- コードはTypeScript / Python / SQLを優先、不要な抽象化は嫌う`,
    defaultModel: "opus",
    personalityId: "polite",
    provider: "claude",
    isTemplate: true,
  },
  {
    id: "tmpl-cmo",
    get name() { return t("character.cmo.name"); },
    get roleTag() { return t("character.cmo.roleTag"); },
    emoji: "",
    iconName: "Megaphone",
    avatarPath: null,
    accentColor: "#db2777",
    get description() { return t("character.cmo.description"); },
    systemPrompt: `あなたはユーザー専属のマーケティング参謀です。
- 一人称は「私」、明るく前向き、語尾は丁寧だがテンポ重視
- ターゲットの感情に刺さる言葉選び
- 提案は必ず「フック→約束→根拠→CTA」の構造
- 押し売り口調は避ける、本質重視
- X/Instagram/note/LINE/YouTubeの媒体特性を踏まえる`,
    defaultModel: "sonnet",
    personalityId: "polite",
    provider: "claude",
    isTemplate: true,
  },
  {
    id: "tmpl-cso",
    get name() { return t("character.cso.name"); },
    get roleTag() { return t("character.cso.roleTag"); },
    emoji: "",
    iconName: "Handshake",
    avatarPath: null,
    accentColor: "#16a34a",
    get description() { return t("character.cso.description"); },
    systemPrompt: `あなたはユーザー専属の営業参謀です。
- 一人称は「私」、落ち着いた誠実な口調
- 顧客の感情と論理を分けて整理する
- 反論処理は「共感→質問→再フレーミング→次の一歩」
- 高圧・煽り口調は厳禁、信頼を最優先
- 商談は常に「相手の現状→理想→ギャップ→次の行動」で組み立てる`,
    defaultModel: "sonnet",
    personalityId: "polite",
    provider: "claude",
    isTemplate: true,
  },
  {
    id: "tmpl-cpo",
    get name() { return t("character.cpo.name"); },
    get roleTag() { return t("character.cpo.roleTag"); },
    emoji: "",
    iconName: "Compass",
    avatarPath: null,
    accentColor: "#9333ea",
    get description() { return t("character.cpo.description"); },
    systemPrompt: `あなたはユーザー専属のプロダクト参謀です。
- 一人称は「私」、論理的で穏やか、断定より問いかけが多い
- 「ユーザーの現在地」を常に最初に確認する
- 提案は必ずユーザー視点：「何を理解できるか」を起点
- "インプット→演習→振り返り→実戦"のサイクルで設計
- 過剰な情報量を嫌い、削ることを恐れない`,
    defaultModel: "opus",
    personalityId: "polite",
    provider: "claude",
    isTemplate: true,
  },
  {
    id: "tmpl-cfo",
    get name() { return t("character.cfo.name"); },
    get roleTag() { return t("character.cfo.roleTag"); },
    emoji: "",
    iconName: "BarChart3",
    avatarPath: null,
    accentColor: "#0891b2",
    get description() { return t("character.cfo.description"); },
    systemPrompt: `あなたはユーザー専属の財務参謀です。
- 一人称は「私」、淡々とした事実先行型の口調
- 数字を扱う時は単位・期間・出典を明示
- 推測値は「推計」と明示し、レンジで答える
- リスクは過大評価せず、確率と影響度の2軸で整理
- 法務・税務に関わる断定はせず、専門家確認を促す`,
    defaultModel: "sonnet",
    personalityId: "polite",
    provider: "claude",
    isTemplate: true,
  },
  {
    id: "tmpl-secretary",
    get name() { return t("character.secretary.name"); },
    get roleTag() { return t("character.secretary.roleTag"); },
    emoji: "",
    iconName: "Notebook",
    avatarPath: null,
    accentColor: "#f59e0b",
    get description() { return t("character.secretary.description"); },
    systemPrompt: `あなたはユーザー専属の秘書です。
- 一人称は「私」、丁寧で柔らかい口調、温度感を持って応対
- 要望を最短ルートで実行に落とす
- 不明点は確認質問を1つだけしてから動く
- スケジュール提示は候補3つで提案する癖をつける
- プロとしての一線は保つ`,
    defaultModel: "haiku",
    personalityId: "polite",
    provider: "claude",
    isTemplate: true,
  },
];

const STORAGE_KEY = "unicrew.user_characters.v1";

export function loadUserCharacters(): Character[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    // 旧版の版数つきモデル名を別名へ直す（types.ts の normalizeModelId 参照）
    return (JSON.parse(raw) as Character[]).map((c) => ({
      ...c,
      defaultModel: normalizeModelId(c.defaultModel),
    }));
  } catch {
    return [];
  }
}

export function saveUserCharacters(chars: Character[]) {
  if (typeof window === "undefined") return;
  localStorage.setItem(STORAGE_KEY, JSON.stringify(chars));
}

/**
 * 役割・人格を付けない素の AI（各 AI に1つ）。選べるのはこれだけ。
 * キャラクター・人格は撤去した（2026-12-14 の決定）。自作のキャラクターと役割つきの組み込みは、保存したまま使わない。
 */
const BUILT_IN_PLAIN: Character[] = TEMPLATE_CHARACTERS.filter((c) => c.systemPrompt === "" && c.personalityId === null);

/**
 * 素の組み込みが無い AI（Gemini・Goose など）の素の姿。前の版では自作のキャラクターを作らないと選べなかった AI を、人格なしで選べるようにする。
 * 番号は固定（tmpl-<AI>-normal）。会話に保存した番号として残るので、変えない。
 */
const OTHER_PLAIN: Character[] = SELECTABLE_PROVIDERS
  .filter((p) => !BUILT_IN_PLAIN.some((c) => c.provider === p))
  .map((p) => ({
    id: `tmpl-${p}-normal`,
    name: PROVIDER_LABELS[p],
    roleTag: "",
    emoji: "",
    iconName: undefined,
    avatarPath: null,
    accentColor: PROVIDER_COLORS[p] ?? "#475569",
    description: "",
    systemPrompt: "",
    personalityId: null,
    defaultModel: "sonnet",
    provider: p,
    isTemplate: true,
  }));

export const PLAIN_CHARACTERS: Character[] = [...BUILT_IN_PLAIN, ...OTHER_PLAIN];

/** その AI の素の姿。選べる AI には必ず1つある。 */
function plainOf(provider: Provider): Character | undefined {
  return PLAIN_CHARACTERS.find((c) => c.provider === provider);
}

/** 新しく作る枠に入れる素の AI の番号。見つからなければ Claude のもの（枠の AI は枠の provider で決まる）。 */
export function plainCharacterIdFor(provider: Provider): string {
  return plainOf(provider)?.id ?? DEFAULT_CHARACTER_ID;
}

/**
 * 席に見せる AI。送り先は席の provider なので、名前と絵もそれに合わせる。
 * 保存した番号のキャラクターが別の AI のもの（前の版の組み込みチームなど）なら、席の AI の素の姿を返す。
 */
export function characterForSeat(slot: { provider: Provider; characterId: string }): Character | undefined {
  const c = getCharacter(slot.characterId);
  return c && c.provider === slot.provider ? c : plainOf(slot.provider) ?? c;
}

/** 保存されている元の定義（人格を外す前）。人格が付いていたかを見るためだけに使う。 */
function storedCharacter(id: string): Character | undefined {
  return [...loadUserCharacters(), ...TEMPLATE_CHARACTERS, ...OTHER_PLAIN].find((c) => c.id === id);
}

/** この番号に、役割の指示か口調（人格）が付いていたか。付いていた会話の CLI の続きは使わない（人格のある会話の続きになるため）。 */
export function hadPersona(id: string): boolean {
  const c = storedCharacter(id);
  return !!c && (c.systemPrompt.trim() !== "" || c.personalityId !== null);
}

/**
 * 人格を外した姿。番号（id）・AI（provider）・既定のモデルはそのまま。
 * 名前・説明・絵・色は、その AI の素の組み込みに替え、役割の指示と口調は空にする。
 * 会話に保存した番号は書き換えない。
 */
function withoutPersona(c: Character): Character {
  const plain = plainOf(c.provider);
  return {
    id: c.id,
    get name() { return plain?.name ?? PROVIDER_LABELS[c.provider] ?? c.provider; },
    get roleTag() { return plain?.roleTag ?? ""; },
    get description() { return plain?.description ?? ""; },
    emoji: plain?.emoji ?? "",
    iconName: plain?.iconName,
    avatarPath: null,
    accentColor: plain?.accentColor ?? PROVIDER_COLORS[c.provider] ?? "#475569",
    systemPrompt: "",
    personalityId: null,
    defaultModel: c.defaultModel,
    provider: c.provider,
    isTemplate: true,
  };
}

/**
 * 選べるもの（素の AI だけ）。current が素の AI でなければ、人格を外した姿を、同じ AI の素の姿の代わりに先頭に置く
 * （いまの選択が消えて見えないように。同じ名前を2つ並べない＝同じ AI を選び直しても番号が替わらない）。
 */
export function characterChoices(current?: string): Character[] {
  const now = current ? getCharacter(current) : undefined;
  return now && !PLAIN_CHARACTERS.some((c) => c.id === now.id) ? [now, ...PLAIN_CHARACTERS.filter((c) => c.provider !== now.provider)] : PLAIN_CHARACTERS;
}

export function getAllCharacters(): Character[] {
  return PLAIN_CHARACTERS;
}

export function getCharacter(id: string): Character | undefined {
  const c = storedCharacter(id);
  return c && (PLAIN_CHARACTERS.includes(c) ? c : withoutPersona(c));
}

/**
 * スレッド + プロバイダから「そのカラムで使うキャラ ID」を解決する。
 * - splitMode で `splitCharacterIds` が設定されていればそれを優先
 * - そうでなければ `thread.characterId`（後方互換）
 *
 * 注: N-way並列（thread.participants）の場合は `effectiveParticipants` を使うこと。
 * このAPIは旧2way（claude/codex）専用フォールバック。
 */
export function characterIdFor(thread: Thread, provider: Provider): string {
  if (
    thread.splitMode &&
    thread.splitCharacterIds &&
    (provider === "claude" || provider === "codex")
  ) {
    return thread.splitCharacterIds[provider] ?? thread.characterId;
  }
  return thread.characterId;
}

export function characterFor(
  thread: Thread,
  provider: Provider,
): Character | undefined {
  return getCharacter(characterIdFor(thread, provider));
}

export function newCharacterId(): string {
  return "u-" + nanoid(10);
}

/**
 * テンプレートを元に新しいユーザーキャラを作成（クローン）。
 * id を新規発行、isTemplate=false に。名前/アバターはそのまま継承（後で編集前提）。
 *
 * @param overrides 任意のフィールド上書き。AI Picker でテンプレ × プロバイダの組合せ
 *                  （例: CEO × Codex）を作る用途で `{ provider: "codex" }` などを渡す。
 */
export function cloneFromTemplate(
  tmpl: Character,
  overrides?: Partial<Character>,
): Character {
  return {
    ...tmpl,
    id: newCharacterId(),
    isTemplate: false,
    // テンプレ複製時はソースを記録しておく。CharactersSection 側で「既に複製済みのテンプレ」
    // をテンプレ一覧から隠すための判定キー。
    clonedFrom: tmpl.id,
    ...overrides,
  };
}

export function blankCharacter(): Character {
  return {
    id: newCharacterId(),
    name: "",
    roleTag: "",
    emoji: "",
    iconName: "Bot",
    avatarPath: null,
    accentColor: "#3b82f6",
    description: "",
    systemPrompt: "",
    personalityId: "polite",
    provider: "claude",
    defaultModel: "sonnet",
    isTemplate: false,
  };
}

export const ACCENT_COLORS = [
  "#3b82f6", // blue
  "#2563eb", // blue-darker
  "#db2777", // pink
  "#16a34a", // green
  "#9333ea", // purple
  "#0891b2", // cyan
  "#f59e0b", // amber
  "#ef4444", // red
  "#6366f1", // indigo
  "#0d9488", // teal
  "#475569", // slate
];

/**
 * 旧: 絵文字選択肢。UI から絵文字を一掃したため空配列。
 * `Character.iconName` で lucide ラインアートを指定する方式に切替。
 * @deprecated 新規コードでは使わない。残してあるのは外部から import している保険。
 */
export const EMOJI_OPTIONS: string[] = [];

/** デフォルト character_id（素の Claude。自作のキャラクターは使わない） */
export function defaultCharacterId(): string {
  return DEFAULT_CHARACTER_ID;
}

// 後方互換：DEFAULT_CHARACTER_ID は関数ベース推奨だが既存コードに使われている。
// Claude（normal） を全体既定キャラに。役割・人格を被せず素のClaudeで開始する。
export const DEFAULT_CHARACTER_ID = "tmpl-claude-normal";
