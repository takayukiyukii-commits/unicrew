# 解析と広告の読み取り

Windows の「ログイン・点検」で公開ページを点検し、「改善案と下書き」から「本人の解析・広告の集計」を開きます。各社の画面で確認した合計を手入力できます。数値の取得は任意です。点検だけなら Google アカウントも外部ツールも不要です。

## Google の公式ツールから1回読む（試用）

### Windows での準備

PowerShell で使う方だけを [pipx](https://pipx.pypa.io/stable/how-to/install-pipx.html) でインストールします。一時実行の `pipx run` だけではこの画面で検出できません。

```powershell
pipx install analytics-mcp
pipx install google-ads-mcp
```

Google 側の事前設定は各サービスの公式手順に従います。利用する API を有効にしたプロジェクト、本人の利用権限、必要な同意とデスクトップ用の OAuth クライアントが必要です。この機能は、本人の PC のアプリケーションのデフォルト認証情報（ADC）を公式ツールが使う方式に対応します。

**[ADC に再度ログイン](https://docs.cloud.google.com/sdk/gcloud/reference/auth/application-default/login)すると、それまでの ADC は上書きされます。** ほかのアプリで利用中なら変更の影響を確認してください。両方を使う場合は、それぞれを別々に認証すると片方の権限がなくなる場合があります。[GA4](https://developers.google.com/analytics/devguides/MCP) と [Google 広告](https://developers.google.com/google-ads/api/docs/developer-toolkit/mcp-server) に必要な範囲をまとめて **1回** で指定します。片方だけの場合は使わないサービスの範囲を省きます。Google 広告の `adwords` は読み取り専用の権限ではありません。閲覧だけが許可された広告アカウントで使ってください。

以下は両方を使う場合の例です。本人が各サービスの利用条件を確認し、公式 CLI で設定します。例のファイル名は、本人が管理するデスクトップ用設定ファイルの場所に置き換えます。設定ファイルや認証値は、チャットや UNICREW の画面に貼り付けないでください。

```powershell
gcloud auth application-default login --client-id-file="CLIENT_JSON_FILE" --scopes="https://www.googleapis.com/auth/analytics.readonly,https://www.googleapis.com/auth/adwords,https://www.googleapis.com/auth/cloud-platform"
```

`--client-id-file` を使った場合は、利用枠を計上するプロジェクトが ADC に自動で書き込まれません。必要な場合は、料金と利用枠、許可を確認したプロジェクトの ID を `PROJECT_ID` に入れて [利用枠の対象を指定](https://docs.cloud.google.com/sdk/gcloud/reference/auth/application-default/set-quota-project)します。

```powershell
gcloud auth application-default set-quota-project PROJECT_ID
```

### PC の画面で取得する手順

1. [GA4 の公式手順](https://developers.google.com/analytics/devguides/MCP)または [Google 広告の公式手順](https://developers.google.com/google-ads/api/docs/developer-toolkit/mcp-server)に従って、本人が使う PC に対応ツールを別途導入し、Google 側で利用権限と費用を確認します。対象は Windows の [pipx 標準の保存場所](https://pipx.pypa.io/stable/how-to/configure-paths.html) にある `analytics-mcp` または `google-ads-mcp` です。同名の標準配置が複数見つかる場合や任意の配置には対応していません。UNICREW はツールを同梱せず、自動で入れたり更新したりしません。
2. 認証は公式ツールが解決する PC の既定の Google 認証を使います。権限は読み取り用途に絞り、Google 広告は対象アカウントに直接アクセスできる閲覧者を使ってください。管理者経由の指定、追加の環境変数や鍵を要する旧版は非対応です。[Google 広告の本番アクセス](https://developers.google.com/google-ads/api/docs/api-policy/access-levels) は別途必要です。ツールが起動しても本人の認証や対象の権限がなければ集計できません。
3. GA4 のプロパティ ID または Google 広告の顧客 ID と、対象の時間帯（例　Asia/Tokyo）を入力します。点検先と対象の対応、閲覧許可、追加料金が発生しないことを本人が確認してください。対象の現地日付で昨日までの7日間か28日間の合計を表示します。対象が合っていることを機械的に保証する機能はありません。
4. 読み取りを選んだ後、確認画面の実行ファイル、対象、期間を確認し、信頼できる場合だけ許可します。ツールの発行元は自動検証しません。確認画面は90秒以内に操作してください。集計の実行はその後30秒までです。仕事の期限が先に来たらその時点で終了します。別のタブに移った場合やページを開き直したときも結果は使いません。実行を止めても、それまでに送った集計依頼は取り消せないことがあります。
5. Meta 広告は手入力のみです。[公式の広告 MCP](https://www.facebook.com/business/tools/ads-mcp-server) は外部の接続先です。UNICREW が認証情報を受け取らず、指定した読み取りだけを実行できる既存経路は今回確認できませんでした。広告配信や書き込みは行いません。

## 実装と検査範囲

- 画面は `lib/browser-workspace/google-totals.ts` で点検中のタブ・仕事・区画・公開サイトと許可期限を確認する。Windows 側の `src-tauri/src/browser_metrics/` では対象、暦日、期間、実行ファイルを再確認する。通常のブラウザーのログインや UNIHUB の組織の接続権は使わない。
- [GA4 の run_report](https://github.com/googleanalytics/google-analytics-mcp/blob/main/analytics_mcp/tools/reporting/core.py) と [Google 広告の search_search](https://github.com/googleads/google-ads-mcp/blob/main/ads_mcp/tools/search.py) を標準入出力で呼ぶ。広告は固定の項目と条件を渡し、公式ツールで SearchStream に変換する。手元のプロセスでツールを1回呼び、追加ページ取得・書き込み・自動再試行はしない。公式ツール側の内部通信回数は保証しない。実際に使う API の版は導入済みのツールが決める。
- 入出力、エラー、停止時の検査には合成データを使った。実際のアカウント、外部ツールの認証・版ごとの応答、契約や提供元の審査は未確認。結果を検証できない場合に仮の値は表示しない。

## 接続を追加する場合の条件

1. 本人が選択済みの接続だけを `ResolveMetricsGrant` で同期または非同期で解決する。仕事・サイト・区画・提供元・内部の接続 ID・対象 ID・読み取り許可・期限・集計タイムゾーン・追加料金なしの確認を照合する。期限切れ、解除済み、別の対象への変更は直ちに反映する。再接続は新しい内部 ID を使う。
2. `MetricsTransport` の3つの固定操作を専用の接続処理に結び、`createMetricsReader(resolve, transport)` の返り値を `SiteInspectionPanel` の `readMetrics` に渡す。利用者が集計を読む操作をした時だけ1回呼ぶ。巡回、下書き、画面表示では呼び出さない。
3. 接続側は既存の本人認証済みの仕組みだけを使う。認証情報を UNICREW の一般画面、履歴、AI、ログへ送らない。接続側で許可・期限・対象・範囲を要求の前後に再照合する。UI が渡した ID は権限を与えない。送信先・操作とパラメータを下表から作り直し、任意の URL、ヘッダー、クエリ、リダイレクト、更新操作を受け付けない。
4. 応答は下記の集計欄と検証用メタデータだけに絞る。通信本文、認証値、エラー本文、アカウント名、ページ送り URL を戻さない。通信の失敗、許可喪失、制限超過は `TransportFailure`（`ok` は false、`reason` は `permission`・`expired`・`quota`・`cost` などの固定値）で返す。接続解除や中止は通信側にも伝え、履歴や定期処理に読み取り権を残さない。

## 集計の参照仕様（API 直結時の対応表）

|提供元と選択する対象|接続側の操作・権限|結果の範囲|
|---|---|---|
|GA4 プロパティの数字 ID|[Data API v1beta の runReport](https://developers.google.com/analytics/devguides/reporting/data/v1/rest/v1beta/properties/runReport) を `analyticsdata.googleapis.com` の `POST /v1beta/properties/{id}:runReport` で1回。閲覧権と `analytics.readonly` を使う。|次元なしで [sessions と keyEvents](https://developers.google.com/analytics/devguides/reporting/data/v1/api-schema) を1行。ヘッダー名・件数・[時間帯と欠落情報](https://developers.google.com/analytics/devguides/reporting/data/v1/rest/v1beta/ResponseMetaData) を照合し、標本化・しきい値の適用・集約損失の表示があれば使わない。|
|Google 広告の10桁の顧客 ID|[Search](https://developers.google.com/google-ads/api/rest/common/search) を `googleads.googleapis.com` の `POST /v26/customers/{id}/googleAds:search` で1回。[adwords スコープ](https://developers.google.com/google-ads/api/docs/oauth/internals) は閲覧専用に限定されない。アカウントの閲覧権限と専用処理の両方で読み取りだけに絞る。|[customer](https://developers.google.com/google-ads/api/fields/v26/customer) から時間帯と表示・クリック・コンバージョンのみ。固定の期間条件と LIMIT 1 を接続側でも再構築する。管理アカウントを経由する場合は接続設定に承認済みの管理元が必要。|
|Meta 広告アカウントの数字 ID|[Ads Insights](https://developers.facebook.com/docs/marketing-api/insights/) の `ads_read` を使い、`graph.facebook.com` の `GET /v27.0/act_{id}/insights` を1回。対象アカウントの閲覧権と必要な審査を確かめる。|[期間全体・アカウント単位](https://developers.facebook.com/docs/graph-api/reference/adaccount/insights/) で表示、クリック、期間を照合し、購入は [omni_purchase](https://developers.facebook.com/docs/marketing-api/reference/ads-action-stats/) の1項目だけを採用する。複数の購入種別は重ねて足さない。接続側で対象の時間帯を照合し、続きがある場合は hasMore を返す。|

## 上限と解釈

- プロパティまたは広告アカウントの現地日付で当日を除く直近7日または28日の全期間を1行で読む。1回の要求につき1社・1対象、同じ仕事・区画・サイト・提供元の同時実行は1件、実行30秒で停止を要求。Windows の公式ツールだけは、開始前の本人確認に別途最大90秒を設ける。接続側は AbortSignal を受けて通信も止める。停止に応じない間は同じ対象への重複要求を受け付けない。自動再試行・次ページの追跡はしない。接続側も同じ上限と各社の現在の利用枠を適用する。
- [GA4 の日付](https://developers.google.com/analytics/devguides/reporting/data/v1/rest/v1beta/DateRange) と [Meta の集計日](https://developers.facebook.com/docs/marketing-api/insights/best-practices/) は対象の時間帯に依存する。接続の許可と集計の前後で対象の時間帯を照合する。夏時間のある地域でも現地の暦日で計算する。手入力は期間と集計元の時間帯を利用者が指定し、未申告の値をUTCとして扱わない。日付が完了していても遅延反映や後の修正があり得る。
- 欠測を0に補わない。キーイベント・広告のコンバージョン・購入は定義が異なる。広告費、費用対効果、競合の実績は未取得。クリック率は表示回数が0件・不明・クリック数より少ないときは計算しない。
- [GA4 の標準版と360の割当](https://developers.google.com/analytics/devguides/reporting/data/v1/quotas) と [Meta の利用制限](https://developers.facebook.com/docs/graph-api/overview/rate-limiting/) は契約や利用状況ごとに確認する。追加費用の有無を確認できない場合は取得しない。[Google 広告 API の利用料と審査条件](https://developers.google.com/google-ads/api/docs/productionize/access-levels) には API の利用無料と要件違反時の費用の可能性が記載されている。[本番アクセスの権限](https://developers.google.com/google-ads/api/docs/api-policy/access-levels) も別途必要。実際の広告費、外部接続サービス、追加契約は承認範囲に含めない。
- 直接 API を呼ぶ汎用機能や Meta の通信は配布機能に含まれない。各社の審査や本人のログインの実施、対象別の実測とは区別する。
