import { sameScope } from "./boundary";
import type { Failure, InspectionRecord, Observation } from "./types";

export type Language = "ja" | "en";
export type Severity = "error" | "warning" | "note";
type Text = readonly [string, string];

const diagnostics: Record<Failure, Text> = {
  auth: ["ログイン画面または保護された入力欄です。一般公開ページを選んでください。", "Sign-in or a protected field was detected. Choose a public page."],
  blocked: ["取得が許可されていません。ブラウザの許可とページの状態を確認してください。", "Reading is blocked. Check browser permission and the page."],
  scope: ["仕事、区画、または移動先が変わりました。末尾の / も含め、表示後の公開URLで選び直してください。", "The job, profile or destination changed. Use the final URL, including any trailing slash."],
  expired: ["点検の許可期限が切れました。対象を選び直してください。", "Permission expired. Review the target again."],
  unsupported: ["この環境では取得できません。対応するブラウザ環境を確認してください。", "This environment cannot read the page. Check browser support."],
  timeout: ["時間内に応答がありませんでした。ページの表示を確認してください。", "The page timed out. Check whether it has loaded."],
  offline: ["接続できません。通信状態を確認してください。", "Cannot connect. Check the network."],
  cancelled: ["点検を停止しました。残りのページは未確認です。", "Stopped. Remaining pages were not checked."],
  unavailable: ["読み取れませんでした。公開URLとページの表示を確認してください。", "Could not read the page. Check the public URL and page."],
};

export function diagnose(failure: Failure, language: Language): string {
  return diagnostics[failure][language === "ja" ? 0 : 1];
}

// 表示上の手掛かりだけで、計測の成功、規約への適合や成果は判定しない。
const rules = {
  httpError: ["error", "ページがエラーを返しました", "The page returned an error", "公開先と応答コードを確認します。", "Check the published URL and response code."],
  network: ["error", "読み込めない通信があります", "Some requests failed", "通信の失敗と4xx・5xxの件数を分けて確認します。", "Separate connection failures from 4xx and 5xx responses."],
  script: ["warning", "コンソールにエラーがあります", "Console errors occurred", "画面で操作が止まるか確認します。", "Check for interrupted interactions."],
  brokenImage: ["warning", "表示できない画像があります", "Some images did not load", "画像の配置と参照先を確認します。", "Check image locations and references."],
  mixed: ["warning", "HTTPの素材を参照しています", "Assets reference HTTP", "素材の参照先をHTTPSにそろえます。", "Use HTTPS for page assets."],
  link: ["warning", "仮リンクかページ内の参照切れがあります", "A link may be empty or broken", "ボタンや目次の移動先を確認します。", "Review button links and section anchors."],
  local: ["error", "開発環境向けのリンクがあります", "Links point to a development host", "一般公開先に差し替えます。", "Replace development links with public destinations."],
  layout: ["warning", "表示幅を超える要素があります", "Content overflows the viewport", "画像や表の幅を画面に合わせます。", "Fit images and tables to the viewport."],
  mobile: ["warning", "スマホ用の表示設定が見つかりません", "No viewport setting was found", "端末幅に合わせる設定を確認します。", "Check the device-width setting."],
  heading: ["warning", "大見出しが1件ではありません", "The page does not have one main heading", "誰が何をできるか大見出しで伝えます。", "Use a main heading to describe who benefits and how."],
  title: ["warning", "タイトルが空です", "The title is empty", "用途と商品名が分かるタイトルを付けます。", "Name the product and its purpose in the title."],
  longTitle: ["note", "タイトルが長めです", "The title is long", "前半に重要な言葉を置きます。", "Put the key message first."],
  description: ["note", "ページ説明が見つかりません", "No page description was found", "対象と利点を短くまとめます。", "Summarize the audience and benefit."],
  share: ["note", "共有用の説明や画像が未設定です", "Social preview metadata is incomplete", "共有タイトル、説明、画像をそろえます。", "Check the share title, description and image."],
  canonical: ["note", "正規URLの指定が見つかりません", "No canonical URL was found", "代表ページのURLを確認します。", "Check which URL should represent this page."],
  noIndex: ["warning", "検索への掲載を止める指定があります", "Search indexing is disabled", "意図した公開範囲か確認します。", "Check whether the indexing restriction is intentional."],
  alt: ["note", "代替テキストの指定がない画像があります", "Images lack an alt attribute", "意味を伝える画像には内容を、装飾には空のaltを指定します。", "Describe meaningful images and use empty alt text for decoration."],
  measurement: ["note", "主な計測タグを検出できませんでした", "No common measurement tag was detected", "同意設定と実際の集計を別途確認します。", "Verify consent settings and actual reporting separately."],
  action: ["warning", "次の行動を促す案内が見つかりません", "No call to action was detected", "主な利点の近くに、次にできることを具体的に書きます。", "Place a specific next step beside the main benefit."],
  belowFold: ["note", "最初の画面に行動の案内が収まりません", "No call to action fits the initial view", "画面上部で主な案内を読める配置を試します。", "Try showing the main action near the top."],
  contact: ["note", "問い合わせ先が見つかりません", "No contact option was detected", "質問できる窓口へのリンクを確認します。", "Review the link to customer support."],
  information: ["note", "利用条件や個人情報の案内を要確認", "Review policy links", "該当する案内へのリンクを人が確認します。", "Have a person check the applicable policy links."],
  placeholder: ["warning", "仮の文章らしき表示があります", "Possible placeholder copy was found", "公開用の文章に置き換わっているか確認します。", "Check that the final copy is in place."],
  short: ["note", "本文をほとんど取得できませんでした", "Very little text was available", "画面の読み込みと本文の表示を確認します。", "Check that the page and its content loaded."],
} as const satisfies Record<string, readonly [Severity, ...Text, ...Text]>;

export type Finding = keyof typeof rules;
export function findingText(code: Finding, language: Language) {
  const [severity, ja, en, fixJa, fixEn] = rules[code];
  return { severity, title: language === "ja" ? ja : en, suggestion: language === "ja" ? fixJa : fixEn };
}

export function hasPage(record: InspectionRecord): record is Observation {
  return record.ok && (record.status === undefined || record.status < 400);
}

export function findings(record: InspectionRecord): Finding[] {
  if (!record.ok) return [];
  if (!hasPage(record)) return ["httpError"];
  const { facts: f, network, console } = record;
  const found: Finding[] = [];
  const check = (code: Finding, condition: unknown) => { if (condition) found.push(code); };
  check("network", network && network.failed + network.clientErrors + network.serverErrors > 0);
  check("script", console?.errors);
  check("brokenImage", f.brokenImages);
  check("mixed", f.mixedContent);
  check("link", f.brokenLinks);
  check("local", f.localLinks);
  check("layout", f.overflow);
  check("mobile", !f.viewport);
  check("heading", f.headings !== 1);
  check("title", !f.titleLength);
  check("longTitle", f.titleLength > 70);
  check("description", !f.description);
  check("share", !f.ogTitle || !f.ogDescription || !f.ogImage);
  check("canonical", !f.canonical);
  check("noIndex", f.noIndex);
  check("alt", f.missingAlt);
  check("measurement", !f.measurement);
  check("action", !f.callsToAction && !f.truncated);
  check("belowFold", f.callsToAction > 0 && !f.ctaAboveFold && !f.truncated);
  check("contact", !f.contact && !f.form && !f.truncated);
  check("information", !f.truncated && ((f.form && !f.privacy) || (f.price && (!f.terms || !f.commerce))));
  check("placeholder", f.placeholder);
  check("short", f.bodyLength < 40 && !f.truncated);
  const weight = { error: 0, warning: 1, note: 2 };
  return found.sort((a, b) => weight[rules[a][0]] - weight[rules[b][0]]);
}

function comparable(code: Finding, before: Observation, after: Observation) {
  if (code === "network") return !!before.network && !!after.network;
  if (code === "script") return !!before.console && !!after.console;
  if (before.facts.width !== after.facts.width && !["mixed", "mobile", "title", "longTitle",
    "description", "share", "canonical", "noIndex", "measurement"].includes(code)) return false;
  return !before.facts.truncated && !after.facts.truncated;
}

const indicators = {
  brokenImages: ["表示できない画像", "Images that did not load"],
  brokenLinks: ["仮リンク・参照切れ", "Possible broken links"],
  callsToAction: ["行動案内", "Calls to action"],
  headings: ["大見出し", "Main headings"],
  errors: ["コンソールのエラー", "Console errors"],
  warnings: ["コンソールの警告", "Console warnings"],
  failed: ["通信の応答なし", "No response"],
  clientErrors: ["HTTP 4xx", "HTTP 4xx"],
  serverErrors: ["HTTP 5xx", "HTTP 5xx"],
} as const;

export function indicatorName(key: keyof typeof indicators, language: Language) {
  return indicators[key][language === "ja" ? 0 : 1];
}

function counters(page: Observation) {
  const { brokenImages, brokenLinks, callsToAction, headings, truncated } = page.facts;
  return {
    ...(truncated ? {} : { brokenImages, brokenLinks, callsToAction, headings }),
    ...page.console, ...page.network,
  };
}

export function inspectionDiff(before: InspectionRecord | undefined, after: InspectionRecord) {
  if (!before || !hasPage(before) || !hasPage(after) || !sameScope(before, after) ||
      before.url !== after.url || before.observedAt >= after.observedAt) return;
  const old = findings(before);
  const current = findings(after);
  const unknown = [...new Set([...old, ...current])].filter(k => !comparable(k, before, after));
  const previous = counters(before);
  const latest = counters(after);
  const changes = (Object.keys(indicators) as (keyof typeof indicators)[]).flatMap(key => {
    if (before.facts.width !== after.facts.width && key in before.facts) return [];
    const from = previous[key], to = latest[key];
    return from === undefined || to === undefined || from === to ? [] : [{ key, from, to }];
  });
  return {
    previousAt: before.observedAt,
    added: current.filter(k => !old.includes(k) && !unknown.includes(k)),
    cleared: old.filter(k => !current.includes(k) && !unknown.includes(k)),
    ongoing: current.filter(k => old.includes(k) && !unknown.includes(k)), unknown, changes,
  };
}
