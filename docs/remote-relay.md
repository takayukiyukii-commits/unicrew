# 端末接続の PC 側

## スマホと会話を共有する（2026-12-28、公開前）

サインインと共有は別の操作。会話の見出しのスマホの印か、メニューの［自分の端末をつなぐ］でいまの会話を確認し、［この会話をスマホで使う］で見せる内容を確定する。PC が中継へ接続するのはこの共有中だけ。再起動時は同じ OS ユーザーのサインインだけを復元し、共有を再開しない。保管庫を使えない場合は最長12時間の登録。サインアウト時は通信の完了を待たずに離脱の印を保存し、届かなかった解除を次の起動時に再試行する。

- 既定の `Operation::Share` は接続用プログラムの確認、取得、起動と、UNIHUB の `prepare`・`online` を行わない。旧版の中継設定は読まない。起動後またはアカウント変更後の最初の共有で `relayProfile` を取得する。`relayPc` に PC の登録番号・公開鍵・共有の一時番号 `scope` を渡し、15秒以内に応答、署名、時刻、接続先を確認する。接続先は `wss://relay.zuboland.jp/pc` だけ。
- QR とコピー先は `https://hub.uni-core.jp/connect/unicrew?pc=<host>`。`host` は UNIHUB の PC の登録番号。共有の番号、会話名、札、鍵は入れない。申請はカードの先頭に並ぶ。スマホと PC の6桁が同じで範囲が正しければ、［許可］を1回押す。表示は端末の識別子の先頭4バイトを符号なしのビッグエンディアンで読み、100万で割った余りをゼロ埋めして3桁ずつ区切る。許可処理には元の申し込みを使う。
- 申請中か許可済みのスマホがあれば QR と住所を畳み、［別のスマホを追加］で開く。受付停止中はどちらも表示しない。許可済みのスマホは番号ごとに接続状態と範囲を表示する。中継に接続中なら1台ずつ許可を取り消せる。
- Rust の1秒ごとの合図で窓が差分を送り、合図が2秒途絶えると予備の時計が働く。継続して窓から応答がなければ共有を終了する。最小化と通知領域への格納では共有を止めない。対応する PC でのスリープ防止は初めはオン。作業中の設定とは個別に切り替えられる。
- Rust は同じ周期で `poll` と `relayPc` を進める。成功後90〜150秒、失敗後60秒が目安。札の寿命は300秒。通信断でも共有を維持し、再接続時は期限の切れた札を更新する。スマホは `offline` なら再試行し、`not_sharing` なら共有の終わり（`share_changed`）、`disabled` なら受付停止（`paused`）として理由を分けて終わる。受付停止では PC の共有は続いている。組織の制限が「見るだけ」になれば操作を止める。遠隔オフや権限の不一致では共有を終える。確認待ちはオンにした場合だけ `alert` を送信する。
- 停止、会話・担当・権限の変更、サインアウト、終了で手元の線を切り、`relayPc` に `scope: null` を一度渡す。通信断で届かない場合は管理側の共有表示が最長6分残り得る。単なる停止や一時登録の期限切れでは端末の許可を残す。明示のサインアウトと取り消しでは許可を失効させる。サインアウトと PC を外す操作では中継の登録も消し、無料の台数の枠を空ける。「すべての端末を切断」は登録を残す。
- ［詳しい設定］の直接接続は独立した経路。組織が許す場合の Tailscale と、`poll.direct === true` でだけ提供する接続用プログラムを使う経路がある。直接接続の30分の期限や無通信の判定は中継には適用しない。PC 同士の引き継ぎやゲスト招待はスマホ用の中継に含まれない。
- 本文は端末間で暗号化する。中継と接続管理では端末の識別子、公開鍵、許可や取り消し、共有状態、時刻、通信量などを扱う。会話の本文を接続管理の台帳に保存しない。UNIHUB が配るスマホ画面のプログラムは本文を復号して操作を送れるため、信頼する前提。詳しくは [プライバシーの説明](../PRIVACY.md) を参照。

通信の見本は `src-tauri/src/owned_link/relay.fixture.json`。照合は `pc_contract_bytes_and_requests`、手元の workerd の通しは `relay_only_pc_to_local_workerd`、配布用画面の照合は `scripts/verify_phone_share.py` で行う。

## RUNner で同じ会話を使う（2027-01-01、先行利用）

［自分の端末をつなぐ］の［RUNnerでも同じ会話を使う］で始める共有。上の「この会話をスマホで使う」とは別で、同時にはどちらか1つだけ。1つの会話だけを共有しているときに RUNner がつながると、PC は `access` の `single` を返し、RUNner は切り替え方を案内する

- **渡す物**　一覧と、会話に出ている発言・知らせ・担当の行。本体の200行より前の行（`lib/office/older-rows.ts`）、取り込んだ履歴、以前の版の会話（読むだけ）も、頼まれた分だけ読んで渡す。作業だけの行と空の行は渡さない（以前の版の会話の、文の無い発言は「（文はありません）」として出す）。担当の会話は新しい100行まで。本文は中継にも UNIHUB にも残さない
- **続き方**　共有は、UNICREW を開き直したとき・通信が戻ったときに自分で再開する（`unicrew.desk.keep.v1`）。本人が止める・サインアウトするまで続く。同じブラウザのタブは、端末が同じでも別の線として扱う
- **1台目の端末**　PC の前の本人が、番号を見比べて許可する
- **2台目からの端末**　許可の画面の［自分のほかの端末は、次から聞かずにつなぐ］がオンなら、PC で聞かずにつなぐ（`lib/office/desk-auto.ts`）。対象は UNIHUB の同じアカウントでログインし、パスキーで本人と確かめた端末だけ。渡す範囲は、PC の前で許可した端末と組織の制限の、狭い方まで（見るだけの端末しか許可していなければ、操作もする端末は PC で聞く）。はじめてつないだら、アプリの知らせと、窓を見ていなければ OS の通知で知らせ、一覧に日時を残す。UNIHUB からのメールは、端末を新しく登録した時点で送る（つながった後に届くことがある。前に登録した端末が、ここで初めて入るときは送らない）。本体が数えている「外した回数」（`gen`）が、オンにしたときと違えばオフに戻し、次は PC で聞く。PC を閉じている間に外した端末も、許可する前に外した・取りやめた申し込みも数に入る（PC の前で断っただけなら入らない）。オフに戻った後の許可の画面の印は、オンから始まる。ただし、本人が切ったときは覚えておき、入れ直すまで、どちらの許可の画面（新しく登録する端末・前に登録した端末）も切ったまま出す。画面で選んだ印は、いま出ている申し込みだけの物で、その申し込みが画面から消えれば忘れる。サインアウトと、全部の端末を外したときは、前の選択も忘れる。UNIHUB のログインを他人に使われた場合の守りは、知らせ・取り消し・オフにする設定の3つ
- **端末から始める会話の度合い**　PC の［新しい会話の自動化］（プロジェクトの設定 → 共通の設定）と組織の制限が上限（`startLevel`）。端末から届いた値は、弱めるときだけ使う。始まっている会話の度合いは、端末からは変えられない
- **組織の制限**　共有中は、上の周期（成功後90〜150秒）で読み直した物が次の操作から効く

## 端末の鍵と開発記録の読み方

12 月 28 日の接続ページでは、本人の端末一覧を確認した後に、同じサインインの端末の鍵を復元します。UNIHUB の IndexedDB に Web Crypto で暗号化した鍵と復元用の非抽出鍵を1組だけ置きます。サインアウト、別アカウントへの変更、「この端末を忘れる」で消します。PC の許可・取り消しは毎回別に確認します。保存できない場合は再発行を繰り返さず、画面に案内を出します。同じサイトのプログラムからの利用を防ぐ仕組みではありません。後の章にある開発用ページは別の実装です。
以降は各段階の実装・試験を残した記録です。旧設定の入り切り、開発用の接続先、受付条件や直接接続を前提にした手順は、当時のものです。現在の PC 側の手順は冒頭の章を参照してください。

参照した試作：別の枝のコミット `6c2f0e4c` の `prototypes/remote-noise/`（読んで移植しただけで、この枝には取り込んでいない）。

## 置き場所

| 場所 | 中身 |
|---|---|
| `src-tauri/src/remote_relay.rs` | モジュールの入口。模擬と、段2でまだ使っていない道具があるので `dead_code` を許している |
| `src-tauri/src/remote_relay/protocol.rs` | 通信の約束事（`lib/remote/protocol.ts` と同じ） |
| `src-tauri/src/remote_relay/noise.rs` | 端末との暗号の線（snow の公開 API だけを使う） |
| `src-tauri/src/remote_relay/pc.rs` | PC 役（下のすべてをまとめる。中継との線は持たない） |
| `src-tauri/src/remote_relay/commands.rs` | 命令の受け口（trait）と、命令の番号の台帳 |
| `src-tauri/src/remote_relay/history.rs` | 会話ごとの直近の出来事と、差分の復元 |
| `src-tauri/src/remote_relay/record.rs` | 記録（許可した項目だけ） |
| `src-tauri/src/remote_relay/entitlement.rs` | RUNner の判定の受け口と台数 |
| `src-tauri/src/remote_relay/clock.rs` | 時計（試験では手で進める） |
| `src-tauri/src/remote_relay/mock.rs` | 模擬の会話・模擬の判定先（この段ではこれだけを使う） |
| `src-tauri/src/remote_relay/tests.rs` | Rust の試験（端末役は snow の initiator） |
| `lib/remote/protocol.ts`・`protocol.test.ts` | 通信の約束事（純粋関数）と vitest |
| `lib/remote/protocol-vectors.json` | Rust と TS の両方の試験が読む同じ例 |
| `scripts/remote-relay/` | 試験用の手元の中継（`relay.mjs`・`relay-server.mjs`）、中継の決まりの本体（`room-core.mjs`）、本人の部屋の台帳の決まり（`ledger.mjs`）、札（`ticket.mjs`）、記録（`log.mjs`）、node:test。`workers/` は同じ決まりを Workers＋Durable Objects の形で動かすもの（2026-12-24・手元だけ。下の「管理と中継を Workers＋Durable Objects の形で書く」） |

依存は `snow =0.10.3` を1つ足しただけです。機能は `std`・`use-chacha20poly1305`・`use-blake2`・`use-curve25519`・`use-getrandom` に絞っています（試作と同じ）。Cargo.lock は新しい部品が増えただけで、既存の部品の版は動いていません。

## 通信の約束事（平文。暗号の内側）

- 1枠は1つの JSON です。種類は `t` で表します。
- 大きさの上限は 16KB（UTF-8 のバイト数）です。`encode_frame`／`encodeFrame` が、暗号化する前に断ります。読む側も、16KB を超えたものは中身を見ずに断ります。
- 版と能力：`hello` で `v`（いまの版）・`min`（これより古い相手とは話さない）・`caps` を交換します。`negotiate` は両方の側で同じ答えを返します（引数の順を入れ替えても同じ）。
  - 版が合わない、または見るのに要る能力（`events.v1`・`resume.v2`・`snapshot.v1`）が無い → `none`（話せない）
  - `resume.v2` は、まとめをまとめを作った時点の番号で送り、そのあとの続きを足すこと、戻れないときは `history_lost` を返すことを表します。これを読めない前の端末（`resume.v1` だけ）とは、同じ版 1 でも取り決めが成り立ちません（`none`）。
  - 見るのに要る能力はあるが、命令（`command.v1`）か照会（`query.v1`）が無い → `view`（見るだけ。命令は `read_only` で断る）
  - 全部ある → `control`
- 番号は種類ごとに別の型です（Rust は newtype、TS は brand）。
- Rust（serde_json）と TS（JSON.parse）で同じ答えになるように、次をそろえています（例は `protocol-vectors.json` にあり、両方の試験が読みます）。
  - 整数の項目（`v`・`min`・`seq`・`lastSeq`）は、`1.0`・`1e0`・`-0` も整数として読みます（JSON.parse では `1`・`0` と区別できないため）。小数（`1.5`）・負の数は断ります。
  - 対になっていないサロゲート（`\uD800` など）を含む文字列・項目名は `bad_frame` です。serde_json が読めないため、TS でも読まず、書きもしません（`encodeFrame` も断ります）。
  - 入れ子は外側の枠を 1 段と数えて 127 段までです（serde_json が 128 段目で断るため）。TS は `MAX_DEPTH`、Rust は `MAX_DEPTH`（書く側の確かめ）です。
  - TS は、この2つを読む前の文字列で確かめます。JSON.parse は同じ項目名が2つあると前の値を捨てるので、読んだあとの値だけを見ると、前の値の `\uD800` や 128 段をすり抜けます（serde_json は前の値も読むので断ります）。どちらも読める値で同じ項目名が2つあるときは、両方とも後の値です。
  - `history_lost` のエラーは `conv` が必須です（無ければ `bad_frame`。書く側も断ります）。

| 番号 | 形 |
|---|---|
| 命令 `commandId` | UUID（端末が付ける。大文字は小文字にそろえる） |
| 端末 `device` | 端末の Noise 静的公開鍵（32バイト）の SHA-256 を base64url（パディングなし・43文字。使われないビットが 0 でないものは断る） |
| PC・会話 `conv`・仕事 `job`・接続 | `[A-Za-z0-9_-]{1,64}` |

| `t` | 向き | 項目 |
|---|---|---|
| `hello` | 両向き | `v`・`min`・`caps` |
| `event` | PC→端末 | `conv`・`seq`（会話ごとの連番）・`data` |
| `resume` | 端末→PC | `conv`・`lastSeq`（最後に受けた番号。null＝まだ何も受けていない） |
| `snapshot` | PC→端末 | `conv`・`seq`・`snapshot` |
| `command` | 端末→PC | `commandId`・`conv`・`job`（停止・承認・却下では必須）・`kind`（`send`・`stop`・`approve`・`deny`）・`payload`（`send` は `text` が必須） |
| `result` | PC→端末 | `commandId`・`state`（`done`・`failed`・`unknown`・`offline`・`revoked`・`rejected`・`none`）・`duplicate`・`result` |
| `query` | 端末→PC | `commandId`（照会。実行はしない） |
| `error` | 両向き | `code`（`bad_frame`・`unsupported`・`too_big`・`hello_required`・`read_only`・`not_bound`・`choose_devices`・`history_lost`）・`commandId`・`conv`（会話についてのエラーのとき） |

知らない `t` は `unsupported` です（相手のほうが新しい形）。命令は、会話（と仕事）の紐付けが受け口（`CommandSink::is_bound`）で確かめられたときだけ実行します。番号だけでは実行しません。

## PC 役の決まり

- 暗号：`Noise_IK_25519_ChaChaPoly_BLAKE2s`。端末が initiator、PC は responder です。方式は自分で作らず、snow の公開 API をそのまま使っています。
  - 握手で受けた端末の静的鍵が、その番号で登録した鍵と同じで、かつ番号がその鍵の SHA-256 と一致すること。違えば閉じます。
  - prologue は試作と同じ形です：`uc-remote-noise-v1` 0 接続番号 0 端末の番号 0 PC の番号。
  - 最初の暗号文を受けるまでは「つながった」に数えません（IK の1通目は流し直せるため）。
  - 復号に失敗したら、その接続を閉じます。中身は使いません。端末はつなぎ直し、差分で戻ります。
  - 16KB を超える平文は暗号化しません。16KB＋印を超える暗号文は開かずに閉じます。
- 命令の重複
  - 同じ番号は実行せず、前の結果を返します（`duplicate: true`）。番号は 24 時間覚えます（時計は差し替えられます）。
  - 実行の前に「受け付けた」として残します。受け付けたあとに失敗したものは、再送されても実行しません。照会には `unknown`（分からない）を返します。
  - 受け付ける前に断られたもの・待機の線が切れていて断ったものは覚えません（あとで同じ番号で送り直せます）。
  - 別の端末が同じ番号を使ったときは、前の結果を見せず、実行もしません。
  - 期限（24 時間）を過ぎた番号は、照会（`query`）でも `none`（知らない）を返し、同じ番号の命令は新しい命令として扱います。
  - 停止は、同じ仕事に何度届いても（番号が違っても）同じ結果を返し、2回目からは実行しません。停止の結果は番号の期限では捨てず、その仕事の紐付けが残っている間は持ちます。紐付けには世代（`CommandSink::binding_gen`）があり、外して付け直した仕事は別の仕事として扱います（間に命令も照会も来なくても、前の停止の結果を返しません）。
- 待機の線：本人の部屋との線（`owner_beat`）が 20 秒以上切れたら、遠隔の命令を `offline` で断ります。一度も線が来ていない間も断ります。値は `RelayConfig::owner_line_timeout_ms` で変えられます。PC の前での操作（`local_command`）は止めません。
  - PC の前での操作も、紐付けは遠隔と同じに確かめます（紐付けの無い会話・仕事、仕事の番号が要る種類で番号が無いものは実行しません）。受け口へ渡す `AcceptedCommand` は PC 役（`remote_relay` の中）でしか作れず、項目は外から書けません（読むだけ）。
  - 停止も遠隔の命令として断っています。遠隔の停止だけは線が切れていても通すかどうかは、まだ決めていません。
- 取り消し：失効の世代が上がったら、その端末（または全部）の鍵を捨て、その接続を閉じます。いまの世代以下の取り消しは無視します。
- 差分の復元：会話ごとに直近の出来事（既定 200 件）を持ち、続きだけを送ります。
  - 続きを持っていないとき・続きがまとめより大きいとき（続きが 4KB 以下なら替えません）は、まとめ（`snapshot`）と、そのあとの続きを送ります。まとめの `seq` は、まとめを作った時点の番号です（いちばん新しい番号ではありません）。端末はまとめで置き換えてから続きを足します。
  - まとめのあとの出来事ももう持っていないときは、`error`（`history_lost`・`conv`）を返します。黙って新しい番号から流しません（端末は欠けがあると知り、読み直します）。線は切らず、その会話の新しい出来事は届きます。新しいまとめが来れば、そこから戻れます。
  - 端末のほうが先の番号を持っている（PC が作り直した等）ときは、まとめから（まとめが無く最初から全部持っていれば、`seq: 0`・`snapshot: null`＝空の状態から）送ります。
  - まとめは `emit` の呼び出し側が渡します。どのくらいの間隔でまとめを渡すか（直近の件数を超える前に渡す）は、本体の会話につなぐ段で決めます。
- 送り出しの速さ：PC は1本の接続へ、直近 1 秒（どこから数えても）に 40 枠までしか中継へ渡しません（`RelayConfig::send_per_sec`。中継の毎秒 50 通より少なくして、途中の揺れの分を残しています）。そのうえで、1 枠ごとに 26ms 空けて渡します（`RelayConfig::send_gap_ms`。まとめて渡すと、途中の揺れで中継の1秒に詰まり、捨てられるため）。時計はミリ秒の切り捨てなので、読んだ間が 26ms でも本当の間は 25ms より長くなります（25ms にすると、本当の間が 24.1ms になることがあります）。26ms 空けると 1 秒に 39 枠ほどなので、40 枠の上限は、間隔を外したときのための別の守りとして残しています。超えた分・間の空かない分は接続ごとの待ち行列に入れ、送る順を変えずに `flush` で渡します。中継との線を持つ側は `next_flush_in_ms` のとおりに `flush` を呼びます（下の「次の段への注意」）。差分の復元で 52 枠を返すときは、約 1.4 秒かけて渡します。
  - 取り消し・復号の失敗・登録の無い端末で閉じるときは、待たせていた枠を捨ててすぐ閉じます。使う台を選ぶ（`choose_devices`）で閉じるときは、その返事を送ってから閉じます。その返事を待たせているあいだに端末を取り消したときは、その場で閉じ（`revoked`）、待たせていた返事は送りません。
  - 中継の側で閉じたとき、同じ接続番号で開き直したときも、待たせていた枠は捨てます（前の線の鍵で暗号化した枠を、新しい線へ渡しません）。
  - 途中の網の揺れで、PC が分けて渡した枠が中継にまとめて届くこともあります。1 枠ごとに 26ms 空けているので、前の枠だけが遅れて続けて届いても、遅れの差（まとまりの遅れと 1 枠ごとの揺れを合わせたもの）が 250ms までなら、中継の1秒に 50 通を超えません（模擬で確かめた。実網では確かめていない）。
- 時計：2 種類を持ちます。戻らない時計（`now_ms`・起点は任意）は、命令の番号の期限と待機の線に使います。壁時計（`unix_ms`・UNIX 時刻のミリ秒）は、外から来る時刻（契約の期限 `ends_at_ms`）と比べるときだけに使います。起点の違う2つを混ぜて比べません。試験の時計は、わざと違う起点（1,000,000 と 1,790,000,000,000）を持たせています。
- 記録：項目は `at`・`kind`・`id`・`size`・`count`・`result` だけです。`id` は、番号の UTF-8 の前に `uc-remote-log` と 0 のバイトを付けて SHA-256 を取り、頭 6 バイトを16進（12文字）にしたものです（`record.rs` の `IdHash::of`）。種類と結果は列挙で、文字列を受け取る項目を作っていません。そのため、本文・札・鍵の生の値を記録に入れる道が型の上にありません。
- 命令を会話へ渡す所は `CommandSink`（trait）です。この段では `MockSink` だけを作り、既存の会話の処理にはつないでいません。

## RUNner の判定と台数

- `RunnerJudge`（trait）が判定の結果を返します。本番の判定先にはつながず、`MockJudge` だけを作っています。
- 区分（`classify`）
  - 契約中・支払いの再試行中 → 利用中
  - trial・comp → 未決。自動で利用中にはしません。扱いは `PlanPolicy` で差し替えられます。
  - 期限切れ・期限を過ぎた契約・判定先の故障 → 無料の扱い（期限 `ends_at_ms` は UNIX 時刻のミリ秒で、PC の壁時計と比べます。壁時計が 1970 年より前のときは、期限を過ぎた側に倒します）
- 台数は `SeatPolicy`（無料と未決は 3 台、利用中は上限なし。どちらも設定値）です。
- 契約が切れたとき
  - いまの接続は切りません。
  - 新しい接続は、選んだ台（選んでいなければ登録の順で最初の 3 台）に入っていなければ、`choose_devices`（使う台を選ぶ）を返して閉じます。
  - 登録は消しません。
- 判定を受けるまでは、無料の扱いで始めます。
- 判定の期限は区分と一緒に持ちます。判定を読み直す前に期限を過ぎても、新しい接続・新しい登録は、そのときの壁時計で無料の扱いにします（いまの接続と登録はそのまま。4 台目の新しい接続は `choose_devices`）。
- 決めていないこと：数える「台」を、この段では PC 役に登録した端末にしています。試作では本人の部屋に登録した PC を数えていました。どちらを数えるかは決まっていないため、`SeatBook` は番号の種類に依らない形にしてあります。

## 試験用の手元の中継（`scripts/remote-relay/`）

- 待つのは 127.0.0.1 だけです。札の鍵は起動のたびに作る合成の値で、外へはつながりません。
- 道の名前は、PC の口が `/pc/<PC の番号>`、端末の口が `/ws/<PC の番号>` です（2026-12-24 から。前の `/pc`・`/ws` は受けません）。道の名前の PC と札の PC が違う線は断ります（`bad_ticket`）。理由は下の「管理と中継を Workers＋Durable Objects の形で書く」。
- 中継がすることは、札の確かめ、1台（PC）8本、16KB、毎秒 50 通、取り消しだけです。中身（`d`）は読まずに運びます。
- 16KB は、暗号文（`d` を base64url から戻したもの）で 16KB＋印 16 バイトまでとしています（平文の上限と同じ値）。枠そのもの（JSON の文字列）は 32KB までです。どちらも両向き（端末→PC・PC→端末）に掛けます。
- 毎秒 50 通は、1本ごとに、端末→PC と PC→端末を別々に数えます（片方の向きの通数で、もう片方を断りません）。超えた分は運ばず、3 秒続けて超えたらその1本を切ります（`too_fast`）。端末からの分を断ったときは端末に、PC からの分を断ったときは PC に `refused` を返します。切るとき（`too_fast`）も、送り元に `refused` を返してから切ります。
- 枠そのものの 32KB は、PC からのどの種類（名乗りの `register`・端末の一覧の `devices`・中身の `data`）にも掛けます。名乗りが大きすぎるときはつながず、端末の一覧が大きすぎるときは当てはめずに PC へ `refused`（`too_big`）を返します（黙って捨てると、PC は取り消したつもりになるため）。
- 中身（`data`）は、両向きとも同じ順に見ます：速さ（毎秒 50 通）→ 枠そのものの 32KB → 暗号文の 16KB。大きすぎて断った中身も、通数に数えます。
- WebSocket のライブラリにも受信の上限（PC の線 1MB・端末の線 64KB）があり、32KB の判定より上に置いています。この上限を超えた枠は、ライブラリが 1009 で閉じ始めてから知らせてくるので、`refused` は返せません（閉じかけの線には送れません）。中継は記録（`too_big`）だけ残し、止まりません。PC の線が閉じると、その PC の端末の線も全部閉じるので、一覧を当てはめたつもりの線は残りません。
- 取り消し：PC が世代を上げると、捨てた端末の接続を `revoked`（端末はそこで終わる）、残した端末の古い世代の札の接続を `old_gen`（端末は新しい世代の札でつなぎ直す）で閉じます。世代を上げずに許す端末だけを変えたときは、外した端末の接続だけを閉じます。
- 記録：`id` は、番号を文字列にした前に `uc-relay-log` と 0 のバイトを付けて SHA-256 を取り、16進の頭 12 文字（6 バイト）にしたものです（`log.mjs` の `hashId`）。PC 役の記録（`uc-remote-log`）とは前に付ける値が違うので、同じ番号でも記録どうしの `id` は一致しません。
- 使い方：`node scripts/remote-relay/relay-server.mjs`（標準入力の1行1件の JSON で操作します）。`UC_RELAY_BACKEND=workers` を付けると、同じ操作のまま、相手が Workers の形（手元の `wrangler dev`）になります。

## 試験の動かし方

```sh
cargo test --manifest-path src-tauri/Cargo.toml --lib remote_relay
npx vitest run lib/remote/
node --test --test-timeout=30000 scripts/remote-relay/relay.test.mjs
```

CI（check.yml）で走るのは、Rust（`cargo test --locked --lib`）と vitest です。中継の node:test は CI にはまだ入れていません（`package.json` を触らない範囲のため）。同じ試験を Workers の形に掛ける命令は、下の「管理と中継を Workers＋Durable Objects の形で書く」の「動かし方」にあります。

## 確かめたこと（2026-12-23・手元の Windows 1台）

結果は3値で書きます（合格・不合格・判定不能）。判定不能は合格に数えません。

### 試験（重い処理は memjob を通した。名前は memjob の状態ファイルの名前）

| 試験 | 件数 | 結果 | memjob |
|---|---|---|---|
| `cargo test --lib remote_relay` | 40 | 合格 40／不合格 0 | rr-r4-after-cargo |
| `vitest run lib/remote/` | 95 | 合格 95／不合格 0 | rr-r4-after-vitest |
| `node --test scripts/remote-relay/relay.test.mjs` | 14 | 合格 14／不合格 0 | rr-r4-after-relay |
| `tsc --noEmit -p tsconfig.json` | ― | 合格 | rr-r4-after-tsc |
| `eslint .` | ― | 合格 | rr-r4-after-lint |

（7175ac28 の時点では 20・72・8 件で rr-cargo-3・rr-vitest-3・rr-relay-3・rr-tsc-2・rr-lint-1、5677958b の時点では 27・87・10 件で rr-fix-after-*、525fcc58 の時点では 33・93・12 件で rr-fix2-after-*、abcfccc3 の時点では 37・95・14 件で rr-fix3-after-*、1950d03c の時点では 38・95・14 件で rr-gap-after-* が合格した。）

Rust の試験で確かめたもの：
- 登録していない鍵の拒否
- prologue の食い違い（接続番号・PC の番号）
- 握手の1通目の流し直し（別の接続・同じ接続）
- 改ざん 20 回で 20 回とも閉じる（両向き・位置は決まった乱数）
- 1通を落としたら閉じて、差分で戻る（両向き）
- 古すぎるときはまとめ
- 1 万通の往復で取りこぼし 0
- 同じ命令番号 1,000 回で実行 1 回（つなぎ直しても同じ。別の端末には見せない。24 時間で忘れる）
- 受付後の失敗は照会で `unknown`
- 停止は何度でも同じ結果
- 紐付けの無い命令は実行しない
- 能力で `view`／`none` になる
- 待機の線 20 秒（設定値・PC の前の操作は止めない）
- 取り消し
- 記録に本文・番号・鍵の印が出ない
- 判定の受け口の各区分と台数（契約が切れても、いまの接続と登録は残る）
- 16KB を暗号化の前に断る
- TS と同じ例（protocol-vectors.json）
- まとめはまとめを作った時点の番号で送り、戻れないときは `history_lost`
- 契約の期限は壁時計で比べる（本番の時計と、起点の違う手の時計の両方）
- 停止は番号の期限（24 時間）を過ぎても、紐付けが残っている間は1回だけ
- 期限を過ぎた番号の照会は `none`
- PC の前の操作も紐付けを確かめる
- 差分 52 件・200 件でも、中継の毎秒 50 通で1枠も捨てられずに全部届く（中継と PC の秒の区切りをずらしても）。待たせた枠の順番は変わらず、取り消しはすぐ閉じる
- 判定を読み直す前に期限を過ぎても、4 台目の新しい接続は `choose_devices`
- 外して付け直した仕事には、前の停止の結果を返さない
- `resume.v1` だけの前の端末とは取り決めが成り立たない
- 相手が読めない深さの入れ子は書かない
- 網の揺れ：時刻はマイクロ秒で数え、PC の時計の切り捨て（本当に送った時刻は、読んだ値より 1ms 未満あと。先頭だけ 0.9ms・全部ばらばら）を入れたうえで、(1) 前の枠だけが 0・50・100・250ms 遅れて続けて着く、(2) 前の枠の 0・50・100・230ms の遅れと 1 枠ごとの 0〜20ms の揺れを同時に、のどちらでも、中継の秒の区切りを 50ms ずつと ±0.5ms ずらして、中継が 1 通も捨てない（揺れは種を固定した乱数で、毎回同じ）。200 件の差分を、端末が順に全部開ける。試験は遅れの差が合わせて 250ms までの組み合わせだけ
- 間隔を外しても、直近1秒に 40 枠の上限は別に効く
- つなぐ試験の道具は、ほかの接続宛ての枠を捨てない（預けて、その接続の端末へ渡す）
- 使う台を選ぶの返事を待たせているあいだに取り消した端末は、その場で閉じ、あとから枠を渡さない
- 中継の側で閉じた線・同じ番号で開き直した線へ、待たせていた枠を渡さない
- 期限の無い判定に読み直したら、前の判定の期限を持ち越さない
- 会話の番号の無い `history_lost` は書かない

### 見直しの指摘（Codex の仕様照合・2026-12-23）への直し

直す前に回帰試験を足し、直す前の実装で落ちることを確かめてから直した。直す前＝rr-fix-before-cargo（Rust）・rr-fix-before-vitest（TS）・rr-fix-before-relay（中継）、直したあと＝上の表の rr-fix-after-*。

| 指摘 | 直したこと | 直す前に落ちた試験 | 直したあとに通った試験 |
|---|---|---|---|
| 中1 古いまとめに最新の番号が付く（history.rs） | まとめを作った時点の番号を持ち、まとめ＋そのあとの続きを送る。戻れないときは `history_lost`（`conv` つき） | review_stale_snapshot_is_never_labelled_with_the_latest_seq・review_snapshot_is_sent_with_its_own_seq_and_the_events_after_it | 左の2件（戻れないときの `history_lost` と、新しいまとめから戻れることを足した）・review_history_edge_cases（新しく足した）・dropped_message_closes_and_resume_restores_delta（もとからある） |
| 中2 契約の期限と起動からの経過を比べる（clock.rs・pc.rs・entitlement.rs） | `Clock::unix_ms`（壁時計）を足し、期限は壁時計と比べる。試験の時計は2つの起点を持つ | review_contract_end_is_compared_on_the_wall_clock（本番の時計で、1時間前の期限が利用中のまま） | 同じ試験（起点の違う手の時計の確かめを足した） |
| 中3 毎秒50通が端末→PC だけ（relay.mjs） | 文書どおり PC→端末にも掛けた（向きごとに別に数える）。文書は直していない | PC から端末へも1本につき毎秒50通まで… | 同じ試験・1本につき毎秒50通まで…（もとからある） |
| 中4 番号の期限で停止の結果まで消える（commands.rs） | 停止の結果は番号の期限で捨てず、紐付けが無くなったときに捨てる | review_stop_runs_once_per_job_even_after_command_ids_expire | 同じ試験（台帳の確かめを足した）・stop_returns_the_same_result_however_many_times（もとからある） |
| 中5 照会が期限を見ない（pc.rs・commands.rs） | 照会の前に期限を過ぎた番号を捨て、台帳の `status`・`seen` も期限を見る | review_query_forgets_after_the_dedupe_period | 同じ試験（台帳だけの確かめを足した） |
| 低 PC 側に枠 32KB が掛からない（relay.mjs） | PC からの枠にも 32KB を掛けた | PC からの枠も、枠そのもので32KBまで | 同じ試験 |
| 低 `local_command` が紐付けを見ない（commands.rs・pc.rs） | 紐付けと仕事の番号を確かめる。`AcceptedCommand` は PC 役の中でしか作れなくした（項目は読むだけ） | review_local_command_needs_a_binding（直す前の形で書いた版） | 同じ試験（`LocalCommand` を渡す形に書き直した） |
| 低 `lastSeq=1.0`・`\uD800` で Rust と TS が違う | Rust は `1.0`・`1e0`・`-0` を整数として読む。TS はサロゲートの欠けを読まない・書かない | Rust：protocol_vectors_match_typescript（1.0）／TS：例の「対になっていない \uD800」「項目名に対になっていない \uDC00」 | 同じ試験・TS の「Rust 側と読みをそろえる」4件（新しく足した） |
| （直す途中で見つけた）入れ子の深さで Rust と TS が違う | どちらも 127 段まで（serde_json の読める深さ） | 直す前には流していない（判定不能） | 例の「入れ子 127 段」「入れ子 128 段」・TS の「入れ子は MAX_DEPTH 段まで」 |
| 低 中継は世代を上げると残りの端末の接続も閉じる | 文書に書いた（上の「試験用の手元の中継」） | ― | ― |
| 低 記録の id の計算式 | 文書に書いた（PC 役・中継それぞれ） | ― | ― |

### 2回目の照合（5677958b・Codex）への直し

同じく、直す前に回帰試験を足し、直す前の実装で落ちることを確かめてから直した。直す前＝rr-fix2-before-cargo・rr-fix2-before-vitest・rr-fix2-before-relay、直したあと＝上の表の rr-fix2-after-*。試験の模擬の会話（`MockSink`）には、直す前に「紐付けを外す」（`unbind`）だけを足した（試験の道具で、守りではない）。

| 指摘 | 直したこと | 直す前に落ちた試験 | 直したあとに通った試験 |
|---|---|---|---|
| 中1 差分の復元で 52 枠を一度に返すと、中継の毎秒 50 通で 51・52 番が捨てられる | PC が1本の接続へ直近1秒に 40 枠までしか渡さず、残りは待たせて `flush` で渡す | review2_resume_burst_fits_the_relay_rate（中継の数え方を写した模擬を通すと、捨てられた） | 同じ試験（`flush` で残りを受け取る所と、秒の区切りをずらした 200 件を足した）・review2_paced_queue_keeps_order_and_closes_at_once_on_revoke（新しく足した） |
| 中2 期限を過ぎても、判定を読み直すまで利用中のまま新しい接続を通す | 判定の期限を区分と一緒に持ち、新しい接続・登録のたびに壁時計と比べる | review2_plan_lapses_at_its_end_without_refresh | 同じ試験・lapsed_contract_keeps_connections_and_registrations（もとからある） |
| 低3 停止の結果を捨てるのが、紐付けの無い間に命令・照会が来ることに頼っている | 紐付けの世代（`CommandSink::binding_gen`）を停止の結果と一緒に持つ | review2_stop_result_does_not_survive_unbind_and_rebind | 同じ試験・review_stop_runs_once_per_job_even_after_command_ids_expire（台帳の確かめを世代つきに書き直した） |
| 低4 history_lost を読めない前の端末とも、同じ v1 で control になる | 続きの依頼の能力を `resume.v2` にした | review2_devices_that_cannot_read_history_lost_do_not_agree（Rust）・「history_lost とまとめのあとの続きを知らない端末とは…」（TS） | 同じ試験・例の取り決め「前の版の続きの依頼（resume.v1）だけ」（新しく足した） |
| 低5 conv の無い history_lost を受ける | 読む・書くの両方で `conv` を必須にした | Rust：protocol_vectors_match_typescript／TS：例「戻れない会話に会話の番号が無い」 | 同じ例 |
| 低6 同じ項目名の前の値（`\uD800`・128 段）を TS がすり抜ける | TS は読む前の文字列で確かめる | TS：例「同じ項目名の前の値に対になっていない \uD800」「同じ項目名の前の値が入れ子 128 段」（Rust は直す前から断っていた） | 同じ例・例「同じ項目名が2つ（どちらも読める値なら、後の値）」（Rust・TS とも event） |
| 低7 PC 側の 32KB が中身の枠だけ | 名乗り・端末の一覧にも掛けた（一覧は当てはめずに PC へ `refused`） | 中継「PC の枠は、名乗り（register）と端末の一覧（devices）も 32KB まで」 | 同じ試験・「PC からの枠も、枠そのもので32KBまで」（もとからある） |
| 低8 3秒目の超過で切るとき、送り元に refused（too_fast）が届かない | 文書どおり、切る前に送り元へ返す（端末→PC・PC→端末とも） | 中継「3秒続けて超えて切るときも、送り元に refused（too_fast）を返してから切る」 | 同じ試験 |
| （毒味で見つけた）Rust の encode_frame の入れ子の確かめに試験が無い | 試験を足した | ―（下の毒味 29：守りを外しても通った） | review2_encode_refuses_nesting_deeper_than_the_peer_can_read |

### 3回目の照合（78d9edef・Codex）への直し

同じく、直す前に回帰試験を足し、直す前の実装で落ちることを確かめてから直した。直す前＝rr-fix3-before-cargo（37 件中 1 件だけ落ちた）・rr-fix3-before-relay（14 件中 2 件落ちた）、直したあと＝上の表の rr-fix3-after-*。

| 指摘 | 直したこと | 直す前に落ちた試験 | 直したあとに通った試験 |
|---|---|---|---|
| 中1 使う台を選ぶの返事を待たせているあいだに取り消しても閉じず、あとの `flush` で返事と Close(Choose) を渡す（pc.rs） | 台数の判定で接続の一覧から外した接続も、待ち行列に端末を持たせ、取り消しのときに見つけてその場で閉じる（`revoked`）。待たせていた枠は捨てる | review3_revoking_a_device_waiting_for_choose_devices_closes_at_once（「その場で閉じない []」） | 同じ試験 |
| 中2 ライブラリの受信上限が先に効き、文書どおりの `refused` が返らない（relay.mjs） | 上限（PC の線 1MB・端末の線 64KB）はもともと 32KB の判定より上にあり、32KB〜上限の枠は自前の判定に届いていた。上限を超えた枠は、ライブラリが 1009 で閉じ始めてから誤りを知らせるので、`refused` は送れない（閉じかけの線）。線の誤りの受け口を足して記録だけ残すことにした。受け口が無いと、誤りが投げられて中継ごと止まっていた | 中継「ライブラリの受信上限を超える枠でも、中継は止まらず、その線と端末の線を閉じる」（`Max payload size exceeded` が受け止められずに投げられた） | 同じ試験 |
| 低2 32KB を超える中身を通数に数えるかが向きで違う（relay.mjs） | いまある接続宛ての PC の中身も、端末→PC と同じく 速さ → 32KB → 16KB の順に見る | 中継「32KB を超える中身も、両向きとも速さを数えてから断る（同じ順）」（PC→端末で時間切れ） | 同じ試験・「PC からの枠も、枠そのもので32KBまで」（もとからある） |
| 低1 `MockSink` を作り直すと世代が戻る | 直していない。下の「分かっている残り」に書いた | ― | ― |
| 低3 同じ項目名の前の値が `1e400` で Rust と TS が違う | 直していない。下の「分かっている残り」に書いた | ― | ― |

### 網の揺れへの直し（1 枠ごとに間を空けて渡す）

abcfccc3 までの形（直近1秒の 40 枠を、間を空けずにまとめて渡す）は、前のまとまりだけが遅れて次と続けて着くと、中継の1秒に 80 通入り 30 通が捨てられた。つなぎ直しが増えるほうが、差分の復元に時間がかかるより利用者に悪いので、1 枠ごとに 25ms 空けて渡す形にした（直近1秒 40 枠の上限も残す）。

| 直したこと | 直す前に落ちた試験 | 直したあとに通った試験 |
|---|---|---|
| 1 枠ごとに 1000÷上限 ms（25ms）空けて渡す（4回目の照合で 26ms にした。下の表）。`flush` 1 回で 1 本につき多くて 1 枠。`next_flush_in_ms` は上限と間隔の両方から次の時刻を返す | review3_network_jitter_does_not_make_the_relay_drop_frames（rr-gap-before-cargo・「中継が 30 通捨てた（起点 0・区切りのずれ 750・5 枠目までが 250ms 遅れた）」。ほかの 37 件は通った） | 同じ試験・review2_resume_burst_fits_the_relay_rate・review2_paced_queue_keeps_order_and_closes_at_once_on_revoke・review3_paced_queue_is_dropped_when_the_line_closes_or_reopens・review3_revoking_a_device_waiting_for_choose_devices_closes_at_once（rr-gap-after-cargo-2） |

- 試験の直し：review2_paced_queue_keeps_order_and_closes_at_once_on_revoke は、1 回の `flush` で残りを全部受け取る形から、`next_flush_in_ms` のとおりに `flush` を繰り返す形にした。つなぐ試験の道具（`connect_with_hello`）は、hello の返事が間隔で待たされたら、間隔の分だけ時計を進めて受け取る。履歴だけを見る試験 3 件（dropped_message_closes_and_resume_restores_delta・review_stale_snapshot_is_never_labelled_with_the_latest_seq・review_snapshot_is_sent_with_its_own_seq_and_the_events_after_it）は、返事をまとめて受け取るため送り出しの上限を外した（rr-gap-after-cargo の1回目は、この 3 件が落ちた）。

#### 4回目の照合（95418d72・Codex）への直し

直す前＝rr-r4-before-cargo（39 件中 2 件が落ちた。ほかの 37 件は通った）、直したあと＝上の表の rr-r4-after-*。

| 指摘 | 直したこと | 直す前に落ちた試験 | 直したあとに通った試験 |
|---|---|---|---|
| 中 時計のミリ秒の切り捨てで本当の間隔が 24.1ms になり、遅れの差 250ms でも中継の1秒に 51 枠入る | 間隔を `RelayConfig::send_gap_ms`（既定 26ms）に分けた。読んだ間が 26ms なら本当の間は 25ms より長い | review3_network_jitter_does_not_make_the_relay_drop_frames（マイクロ秒で数え、送った時刻の 1ms 未満のずれを入れた形に書き直した。「中継が 1 通捨てた（起点 0・1ms 未満ばらばら・区切りのずれ 49500us・110 枠目までが 250ms 遅れた）」） | 同じ試験 |
| 低 hello の試験の道具が、ほかの接続の枠を捨てて「hello の返事なし」を返す | この接続の返事が来るまで flush を続け、ほかの接続宛ての枠は預ける（`take_held` で取り出して、その接続の端末へ渡す） | review4_connecting_one_line_does_not_eat_frames_of_another（「hello の返事なし」） | 同じ試験 |
| 低 直近1秒 40 枠の上限を、間隔と別に確かめる試験が無い | 間隔を外した設定で、上限だけで止まる試験を足した（直す前の形には間隔を外す設定が無かったので、直す前には流していない） | ―（下の毒味 40 で、上限を外すと落ちることを確かめた） | review4_the_one_second_cap_holds_without_the_gap |
| 低 文書の「網の揺れを組み合わせた」が試験より広い | まとまりの遅れと 1 枠ごとの揺れを同時に与える組み合わせを試験に足し、文書を試験の内容に合わせた（遅れの差は合わせて 250ms まで） | ― | review3_network_jitter_does_not_make_the_relay_drop_frames |
- 取り消し・閉じた線・開き直しで待ち行列を捨てる守りは、間隔を入れたあとも効く（上の試験が通る。毒味 43・45・46・69 を流し直して、外すと落ちることも確かめた）。

### 毒味（守りを1つずつ外し、試験が落ちるかを見る）

memjob で1本ずつ流した（名前は rr-poison2-番号-時刻）。1つの守りが2か所にあるもの（20）は両方を外した。外したファイルは毎回 `git checkout` で戻し、34 回とも `git status` が空になったことを確かめた。結果は「落ちた」（守りを外すと試験が落ちる＝試験が守りを見ている）・「通った」（外しても試験が通る）・判定不能の3つで書く。

5677958b の版で流した。0〜14 は前回と同じ守りで、外し方がそのまま当たらなかった 3（命令の重複）・8（Rust の 16KB）・11（中継の毎秒50通）は作り直した。15〜33 は 5677958b で足した守りと、書き方が変わった所。34 回のうち 32 回落ち、2 回通った。

| # | 外した守り | ファイル | 結果 | 落ちた試験 | memjob |
|---|---|---|---|---|---|
| 0 | 登録の照合 | src-tauri/src/remote_relay/pc.rs | 落ちた | records_never_contain_bodies_keys_or_raw_ids・unregistered_key_is_refused | rr-poison2-0-092821 |
| 1 | prologue | src-tauri/src/remote_relay/noise.rs | 落ちた | prologue_mismatch_is_refused・replayed_first_handshake_message_does_not_connect | rr-poison2-1-092927 |
| 2 | 復号の失敗で閉じる | src-tauri/src/remote_relay/pc.rs | 落ちた | dropped_message_closes_and_resume_restores_delta・replayed_first_handshake_message_does_not_connect・tamper_twenty_times_closes_every_time・too_big_is_refused_before_encryption | rr-poison2-2-093014 |
| 3 | 命令の重複（作り直し） | src-tauri/src/remote_relay/pc.rs | 落ちた | failure_after_accept_is_unknown_and_not_rerun・same_command_id_thousand_times_executes_once・tamper_twenty_times_closes_every_time | rr-poison2-3-093055 |
| 4 | 待機の線 | src-tauri/src/remote_relay/pc.rs | 落ちた | owner_line_down_for_twenty_seconds_refuses_remote_commands | rr-poison2-4-093142 |
| 5 | 取り消し | src-tauri/src/remote_relay/pc.rs | 落ちた | revocation_drops_the_key_and_closes_the_connection | rr-poison2-5-093234 |
| 6 | 記録の許可一覧（Rust：番号をハッシュにせず生のまま入れる） | src-tauri/src/remote_relay/record.rs | 落ちた | records_never_contain_bodies_keys_or_raw_ids | rr-poison2-6-093330 |
| 7 | 記録の許可一覧（中継：項目の一覧の確かめを外し、番号を生のまま） | scripts/remote-relay/log.mjs | 落ちた | 記録に札・中身・端末の番号の生の値が出ない | rr-poison2-7-092617 |
| 8 | 16KB を先に断る（Rust の encode_frame・作り直し） | src-tauri/src/remote_relay/protocol.rs | 落ちた | too_big_is_refused_before_encryption | rr-poison2-8-093416 |
| 9 | 16KB を先に断る（TS の encodeFrame） | lib/remote/protocol.ts | 落ちた | 16KB の上限（2件：16KB ちょうどまで・UTF-8 のバイト数で数える） | rr-poison2-9-092747 |
| 10 | 中継の 16KB | scripts/remote-relay/relay.mjs | 落ちた | 1通 16KB（暗号文で印の分を足した大きさ）を超えたら運ばない。接続は続く・記録に札・中身・端末の番号の生の値が出ない | rr-poison2-10-092623 |
| 11 | 中継の毎秒50通（端末→PC 作り直し） | scripts/remote-relay/relay.mjs | 落ちた | 1本につき毎秒50通まで。超えた分は断り、3秒続けて超えたら切る | rr-poison2-11-092640 |
| 12 | 中継の取り消し | scripts/remote-relay/relay.mjs | 落ちた | 取り消し：捨てた端末の接続と古い世代の札の接続を閉じ、同じ札ではつながらない・記録に札・中身・端末の番号の生の値が出ない | rr-poison2-12-092651 |
| 13 | 中継の1台8本 | scripts/remote-relay/relay.mjs | 落ちた | 1台に8本まで。9本目は断る | rr-poison2-13-092703 |
| 14 | 中継の札の署名 | scripts/remote-relay/ticket.mjs | 落ちた | 札：偽物・形が違う・別の中継・期限切れ・古い世代・知らない PC はつながない。取り消した端末・PC 用の札も断る | rr-poison2-14-092710 |
| 15 | 中継の毎秒50通（PC→端末） | scripts/remote-relay/relay.mjs | 落ちた | PC から端末へも1本につき毎秒50通まで。超えた分は運ばず、3秒続けて超えたら切る | rr-poison2-15-092717 |
| 16 | 中継の毎秒50通を向きごとに別に数える | scripts/remote-relay/relay.mjs | 落ちた | PC から端末へも1本につき毎秒50通まで。超えた分は運ばず、3秒続けて超えたら切る | rr-poison2-16-092723 |
| 17 | 中継の外枠 32KB（PC 側） | scripts/remote-relay/relay.mjs | 落ちた | PC からの枠も、枠そのもので32KBまで | rr-poison2-17-092734 |
| 18 | 中継の 16KB（PC 側） | scripts/remote-relay/relay.mjs | 落ちた | 1通 16KB（暗号文で印の分を足した大きさ）を超えたら運ばない。接続は続く | rr-poison2-18-092741 |
| 19 | 台帳：停止の結果を紐付けの間持つ（捨てる形に外す） | src-tauri/src/remote_relay/commands.rs | 落ちた | review_stop_runs_once_per_job_even_after_command_ids_expire・stop_returns_the_same_result_however_many_times | rr-poison2-19-093513 |
| 20 | 照会の期限（台帳の status の期限と、照会の前の prune の両方） | src-tauri/src/remote_relay/commands.rs・src-tauri/src/remote_relay/pc.rs | 落ちた | review_query_forgets_after_the_dedupe_period | rr-poison2-20-093609 |
| 21 | 照会の期限（台帳の status の期限だけ） | src-tauri/src/remote_relay/commands.rs | 落ちた | review_query_forgets_after_the_dedupe_period | rr-poison2-21-094127 |
| 22 | 照会の期限（照会の前の prune だけ） | src-tauri/src/remote_relay/pc.rs | 通った | （全部通った）→ 二重の守りの片方。下の注 | rr-poison2-22-094214 |
| 23 | まとめの番号（いちばん新しい番号を付ける形に外す） | src-tauri/src/remote_relay/history.rs | 落ちた | review_history_edge_cases・review_snapshot_is_sent_with_its_own_seq_and_the_events_after_it | rr-poison2-23-094255 |
| 24 | history_lost（戻れないのに続きを送る形に外す） | src-tauri/src/remote_relay/history.rs | 落ちた | review_history_edge_cases・review_stale_snapshot_is_never_labelled_with_the_latest_seq | rr-poison2-24-094341 |
| 25 | 契約の期限を壁時計で比べる（起動からの経過に戻す） | src-tauri/src/remote_relay/pc.rs | 落ちた | review_contract_end_is_compared_on_the_wall_clock | rr-poison2-25-094413 |
| 26 | local_command の紐付けの確かめ | src-tauri/src/remote_relay/pc.rs | 落ちた | review_local_command_needs_a_binding | rr-poison2-26-094449 |
| 27 | local_command の仕事の番号の確かめ | src-tauri/src/remote_relay/pc.rs | 落ちた | review_local_command_needs_a_binding | rr-poison2-27-094525 |
| 28 | 入れ子 127 段（TS の読む・書く） | lib/remote/protocol.ts | 落ちた | 入れ子は MAX_DEPTH 段まで・例「入れ子 128 段」 | rr-poison2-28-092758 |
| 29 | 入れ子 127 段（Rust の encode_frame）・5677958b | src-tauri/src/remote_relay/protocol.rs | 通った | （全部通った）→ 試験を足した | rr-poison2-29-094552 |
| 29 | 入れ子 127 段（Rust の encode_frame）・525fcc58 で流し直し | src-tauri/src/remote_relay/protocol.rs | 落ちた | review2_encode_refuses_nesting_deeper_than_the_peer_can_read | rr-poison2-29-100056 |
| 30 | 対になっていないサロゲート（TS：文字列の値） | lib/remote/protocol.ts | 落ちた | 対になっていないサロゲートは読まない・書かない・例「本文に対になっていない \uD800」 | rr-poison2-30-092809 |
| 31 | 対になっていないサロゲート（TS：項目名） | lib/remote/protocol.ts | 落ちた | 対になっていないサロゲートは読まない・書かない・例「項目名に対になっていない \uDC00」 | rr-poison2-31-092815 |
| 32 | 整数の読み（Rust：1.0 を整数として読まない形に外す） | src-tauri/src/remote_relay/protocol.rs | 落ちた | protocol_vectors_match_typescript | rr-poison2-32-094638 |
| 33 | 整数の読み（Rust：負・小数を断る） | src-tauri/src/remote_relay/protocol.rs | 落ちた | protocol_vectors_match_typescript | rr-poison2-33-094720 |

- 22（照会の前の prune だけ）が通るのは、21（台帳の `status` が期限を見る）と二重になっているため。片方だけ外しても照会の答えは変わらない（prune は覚えている量を減らすだけ）。21 だけを外すと落ちる。試験は足していない。
- 29（Rust の encode_frame の入れ子）は、外しても試験が通っていた。読む側の 128 段は serde_json が断るので、書く側を見る試験が無かった。試験を足し（525fcc58）、流し直して落ちることを確かめた。

#### 525fcc58 で足した守りの毒味

memjob で1本ずつ流した（名前は rr-poison3-番号-時刻）。40〜68 は 78d9edef（コードは 525fcc58 と同じ）で流した。29 回のうち 22 回落ち、7 回（41・45・46・48・56・58・62）通った。通った 7 つは、どれも外から見える違いがあったので試験を足し（abcfccc3）、流し直して 7 つとも落ちることを確かめた。69〜72 は、3回目の照合で足した守り（abcfccc3）。73 は間隔の守り（1950d03c）で、同じ版で 43・45・46・69 も流し直した。74 は間隔の 26ms（ebb6956f）で、同じ版で 73・40 も流し直した。外したファイルは毎回 `git checkout` で戻し、48 回とも `git status` が空になったことを確かめた。

| # | 外した守り | ファイル | 結果 | 落ちた試験 | memjob |
|---|---|---|---|---|---|
| 40 | 送り出し：直近1秒に40枠の上限 | src-tauri/src/remote_relay/pc.rs | 落ちた | review2_paced_queue_keeps_order_and_closes_at_once_on_revoke・review2_resume_burst_fits_the_relay_rate | rr-poison3-40-101617 |
| 41 | 送り出し：直近1秒で数える（時計の秒の区切りで数える形に外す） | src-tauri/src/remote_relay/pc.rs | 通った | （全部通った）→ 試験を足した | rr-poison3-41-101653 |
| 41 | 送り出し：直近1秒で数える（時計の秒の区切りで数える形に外す）・abcfccc3 で流し直し | src-tauri/src/remote_relay/pc.rs | 落ちた | review2_resume_burst_fits_the_relay_rate | rr-poison3-41-104144 |
| 42 | 送り出し：順番を変えない | src-tauri/src/remote_relay/pc.rs | 落ちた | dropped_message_closes_and_resume_restores_delta・review2_paced_queue_keeps_order_and_closes_at_once_on_revoke・review2_resume_burst_fits_the_relay_rate・review_snapshot_is_sent_with_its_own_seq_and_the_events_after_it | rr-poison3-42-101759 |
| 43 | 送り出し：取り消し・失敗は待たせた枠を捨ててすぐ閉じる | src-tauri/src/remote_relay/pc.rs | 落ちた | review2_paced_queue_keeps_order_and_closes_at_once_on_revoke | rr-poison3-43-101841 |
| 44 | 送り出し：使う台を選ぶは返事のあとに閉じる | src-tauri/src/remote_relay/pc.rs | 落ちた | lapsed_contract_keeps_connections_and_registrations | rr-poison3-44-102203 |
| 45 | 送り出し：同じ番号でつなぎ直したら、前の線の待たせた枠を捨てる | src-tauri/src/remote_relay/pc.rs | 通った | （全部通った）→ 試験を足した | rr-poison3-45-102239 |
| 45 | 送り出し：同じ番号でつなぎ直したら、前の線の待たせた枠を捨てる・abcfccc3 で流し直し | src-tauri/src/remote_relay/pc.rs | 落ちた | review3_paced_queue_is_dropped_when_the_line_closes_or_reopens | rr-poison3-45-104240 |
| 46 | 送り出し：中継の側で閉じたら、待たせた枠を捨てる | src-tauri/src/remote_relay/pc.rs | 通った | （全部通った）→ 試験を足した | rr-poison3-46-102315 |
| 46 | 送り出し：中継の側で閉じたら、待たせた枠を捨てる・abcfccc3 で流し直し | src-tauri/src/remote_relay/pc.rs | 落ちた | review3_paced_queue_is_dropped_when_the_line_closes_or_reopens | rr-poison3-46-104326 |
| 47 | 区分：期限を過ぎたら、読み直す前でも無料の扱い | src-tauri/src/remote_relay/pc.rs | 落ちた | review2_plan_lapses_at_its_end_without_refresh | rr-poison3-47-102341 |
| 48 | 区分：読み直したら期限も入れ替える（前の期限を残す形に外す） | src-tauri/src/remote_relay/pc.rs | 通った | （全部通った）→ 試験を足した | rr-poison3-48-102417 |
| 48 | 区分：読み直したら期限も入れ替える（前の期限を残す形に外す）・abcfccc3 で流し直し | src-tauri/src/remote_relay/pc.rs | 落ちた | review3_a_new_verdict_without_an_end_replaces_the_old_end | rr-poison3-48-104408 |
| 49 | 区分：新しい登録で期限を見る | src-tauri/src/remote_relay/pc.rs | 落ちた | review2_plan_lapses_at_its_end_without_refresh | rr-poison3-49-102454 |
| 50 | 区分：新しい接続で期限を見る | src-tauri/src/remote_relay/pc.rs | 落ちた | review2_plan_lapses_at_its_end_without_refresh | rr-poison3-50-102535 |
| 51 | 紐付けの世代：停止の結果を引くときに世代を比べる | src-tauri/src/remote_relay/commands.rs | 落ちた | review_stop_runs_once_per_job_even_after_command_ids_expire | rr-poison3-51-102606 |
| 52 | 紐付けの世代：捨てるときに世代を比べる | src-tauri/src/remote_relay/commands.rs | 落ちた | review_stop_runs_once_per_job_even_after_command_ids_expire | rr-poison3-52-102642 |
| 53 | resume.v2（Rust） | src-tauri/src/remote_relay/protocol.rs | 落ちた | capabilities_decide_whether_commands_are_allowed・protocol_vectors_match_typescript・review2_devices_that_cannot_read_history_lost_do_not_agree | rr-poison3-53-101328 |
| 54 | resume.v2（TS） | lib/remote/protocol.ts | 落ちた | 例の取り決め4件・history_lost とまとめのあとの続きを知らない端末とは… | rr-poison3-54-101233 |
| 55 | history_lost の conv 必須（Rust・読む） | src-tauri/src/remote_relay/protocol.rs | 落ちた | protocol_vectors_match_typescript | rr-poison3-55-101455 |
| 56 | history_lost の conv 必須（Rust・書く） | src-tauri/src/remote_relay/protocol.rs | 通った | （全部通った）→ 試験を足した | rr-poison3-56-101536 |
| 56 | history_lost の conv 必須（Rust・書く）・abcfccc3 で流し直し | src-tauri/src/remote_relay/protocol.rs | 落ちた | review3_encode_refuses_history_lost_without_conv | rr-poison3-56-104052 |
| 57 | history_lost の conv 必須（TS・読む） | lib/remote/protocol.ts | 落ちた | 例「戻れない会話に会話の番号が無い」 | rr-poison3-57-101244 |
| 58 | history_lost の conv 必須（TS・書く） | lib/remote/protocol.ts | 通った | （全部通った）→ 試験を足した | rr-poison3-58-101251 |
| 58 | history_lost の conv 必須（TS・書く）・abcfccc3 で流し直し | lib/remote/protocol.ts | 落ちた | 3回目の見直し「会話の番号の無い history_lost は書かない」 | rr-poison3-58-103731 |
| 59 | TS の読む前の確かめ（呼ぶのをやめる） | lib/remote/protocol.ts | 落ちた | 例「本文に対になっていない \uD800」「項目名に対になっていない \uDC00」「入れ子 128 段」「同じ項目名の前の値に…\uD800」「同じ項目名の前の値が入れ子 128 段」・対になっていないサロゲートは…・入れ子は MAX_DEPTH 段まで | rr-poison3-59-101257 |
| 60 | TS の読む前の確かめ：深さ | lib/remote/protocol.ts | 落ちた | 例「入れ子 128 段」「同じ項目名の前の値が入れ子 128 段」・入れ子は MAX_DEPTH 段まで | rr-poison3-60-101303 |
| 61 | TS の読む前の確かめ：文字列の終わりの上位サロゲート | lib/remote/protocol.ts | 落ちた | 例「本文に対になっていない \uD800」「同じ項目名の前の値に…\uD800」・対になっていないサロゲートは… | rr-poison3-61-101309 |
| 62 | TS の読む前の確かめ：上位サロゲートのあとが下位でない | lib/remote/protocol.ts | 通った | （全部通った）→ 試験を足した | rr-poison3-62-101316 |
| 62 | TS の読む前の確かめ：上位サロゲートのあとが下位でない・abcfccc3 で流し直し | lib/remote/protocol.ts | 落ちた | 例「同じ項目名の前の値で、\uD800 のあとが下位サロゲートでない」 | rr-poison3-62-103842 |
| 63 | TS の読む前の確かめ：単独の下位サロゲート | lib/remote/protocol.ts | 落ちた | 例「項目名に対になっていない \uDC00」・対になっていないサロゲートは… | rr-poison3-63-101322 |
| 64 | 中継：名乗りの 32KB | scripts/remote-relay/relay.mjs | 落ちた | PC の枠は、名乗り（register）と端末の一覧（devices）も 32KB まで | rr-poison3-64-100806 |
| 65 | 中継：端末の一覧の 32KB | scripts/remote-relay/relay.mjs | 落ちた | PC の枠は、名乗り（register）と端末の一覧（devices）も 32KB まで | rr-poison3-65-101153 |
| 66 | 中継：大きすぎる一覧を断ったことを PC に返す | scripts/remote-relay/relay.mjs | 落ちた | PC の枠は、名乗り（register）と端末の一覧（devices）も 32KB まで | rr-poison3-66-101204 |
| 67 | 中継：切る前に端末へ too_fast | scripts/remote-relay/relay.mjs | 落ちた | 3秒続けて超えて切るときも、送り元に refused（too_fast）を返してから切る | rr-poison3-67-101216 |
| 68 | 中継：切る前に PC へ too_fast | scripts/remote-relay/relay.mjs | 落ちた | 3秒続けて超えて切るときも、送り元に refused（too_fast）を返してから切る | rr-poison3-68-101227 |
| 69 | 取り消し：使う台を選ぶの返事を待たせている接続も閉じる・abcfccc3（3回目の照合で足した守り） | src-tauri/src/remote_relay/pc.rs | 落ちた | review3_revoking_a_device_waiting_for_choose_devices_closes_at_once | rr-poison3-69-104635 |
| 70 | 中継：中身は両向きとも速さを数えてから 32KB・abcfccc3（3回目の照合で足した守り） | scripts/remote-relay/relay.mjs | 落ちた | 32KB を超える中身も、両向きとも速さを数えてから断る（同じ順） | rr-poison3-70-104029 |
| 71 | 中継：PC の線の受信の誤りの受け口・abcfccc3（3回目の照合で足した守り） | scripts/remote-relay/relay.mjs | 落ちた | ライブラリの受信上限を超える枠でも、中継は止まらず、その線と端末の線を閉じる | rr-poison3-71-104040 |
| 72 | 中継：端末の線の受信の誤りの受け口・abcfccc3（3回目の照合で足した守り） | scripts/remote-relay/relay.mjs | 落ちた | ライブラリの受信上限を超える枠でも、中継は止まらず、その線と端末の線を閉じる | rr-poison3-72-104046 |
| 73 | 送り出し：1枠ごとに25ms空ける・1950d03c（間隔の守り） | src-tauri/src/remote_relay/pc.rs | 落ちた | review3_network_jitter_does_not_make_the_relay_drop_frames | rr-poison3-73-110259 |
| 74 | 送り出し：間隔は切り捨てに負けない 26ms（25ms に戻す）・ebb6956f | src-tauri/src/remote_relay/pc.rs | 落ちた | review3_network_jitter_does_not_make_the_relay_drop_frames | rr-poison3-74-112347 |
| 73 | 送り出し：1枠ごとに間を空ける・ebb6956f で流し直し | src-tauri/src/remote_relay/pc.rs | 落ちた | review3_network_jitter_does_not_make_the_relay_drop_frames | rr-poison3-73-112658 |
| 40 | 送り出し：直近1秒に40枠の上限・ebb6956f で流し直し | src-tauri/src/remote_relay/pc.rs | 落ちた | review4_the_one_second_cap_holds_without_the_gap | rr-poison3-40-112740 |
| 43 | 送り出し：取り消し・失敗は待たせた枠を捨ててすぐ閉じる・1950d03c で流し直し | src-tauri/src/remote_relay/pc.rs | 落ちた | review2_paced_queue_keeps_order_and_closes_at_once_on_revoke・review3_revoking_a_device_waiting_for_choose_devices_closes_at_once | rr-poison3-43-110426 |
| 45 | 送り出し：同じ番号でつなぎ直したら、前の線の待たせた枠を捨てる・1950d03c で流し直し | src-tauri/src/remote_relay/pc.rs | 落ちた | review3_paced_queue_is_dropped_when_the_line_closes_or_reopens | rr-poison3-45-110512 |
| 46 | 送り出し：中継の側で閉じたら、待たせた枠を捨てる・1950d03c で流し直し | src-tauri/src/remote_relay/pc.rs | 落ちた | review3_paced_queue_is_dropped_when_the_line_closes_or_reopens | rr-poison3-46-110553 |
| 69 | 取り消し：使う台を選ぶの返事を待たせている接続も閉じる・1950d03c で流し直し | src-tauri/src/remote_relay/pc.rs | 落ちた | review3_revoking_a_device_waiting_for_choose_devices_closes_at_once | rr-poison3-69-110629 |

外しても通った 7 つの理由と、足した試験：
- 41（直近1秒ではなく、時計の秒の区切りで数える）：模擬の中継が PC と同じ時計の秒の区切りで数えていたので、PC の区切りと中継の区切りがいつも重なり、違いが出なかった。中継の区切りを PC の時計からずらす（0・250・500・750ms）組み合わせを、review2_resume_burst_fits_the_relay_rate に足した（PC の秒の終わりに 40・次の秒の始めに 40 を渡すと、ずれた中継の1秒に 80 通入る）。
- 45（同じ番号で開き直したとき、前の線の待ち行列を捨てる）・46（中継の側で閉じたとき、待ち行列を捨てる）：待ち行列が埋まったまま閉じる・開き直す試験が無かった。review3_paced_queue_is_dropped_when_the_line_closes_or_reopens を足した（開き直した線へ前の線の鍵の枠を渡すと、端末が開けない）。
- 48（期限の無い判定に読み直しても、前の期限を残す）：読み直しの試験が、どれも期限つきか、期限の前だった。review3_a_new_verdict_without_an_end_replaces_the_old_end を足した。
- 56（Rust の書く側の `history_lost` の `conv`）・58（TS の書く側）：PC 役は会話の番号つきでしか作らず、書く関数を直に試す試験が無かった。review3_encode_refuses_history_lost_without_conv（Rust）と「会話の番号の無い history_lost は書かない」（TS）を足した。
- 62（TS：上位サロゲートのあとが下位でない）：読む前の確かめを通る例が、文字列の終わりで切れる `\uD800` だけだった（61 の守りが先に断る）。例「同じ項目名の前の値で、\uD800 のあとが下位サロゲートでない」（`\uD800x`）を足した（Rust も bad_frame）。

#### 前回（7175ac28）の毒味

7175ac28 の版で、15 か所とも落ちた（memjob の名前は rr-poison-番号-時刻）。上の表の 0〜14 が、この版での流し直し。

| 外した守り | ファイル | 結果 | 落ちた試験 | memjob |
|---|---|---|---|---|
| 登録の照合 | src-tauri/src/remote_relay/pc.rs | 落ちた | unregistered_key_is_refused・records_never_contain_bodies_keys_or_raw_ids | rr-poison-0-083047 |
| prologue | src-tauri/src/remote_relay/noise.rs | 落ちた | prologue_mismatch_is_refused・replayed_first_handshake_message_does_not_connect | rr-poison-1-083204 |
| 復号の失敗で閉じる | src-tauri/src/remote_relay/pc.rs | 落ちた | tamper_twenty_times_closes_every_time・dropped_message_closes_and_resume_restores_delta・replayed_first_handshake_message_does_not_connect・too_big_is_refused_before_encryption | rr-poison-2-083259 |
| 命令の重複 | src-tauri/src/remote_relay/pc.rs | 落ちた | same_command_id_thousand_times_executes_once・failure_after_accept_is_unknown_and_not_rerun・tamper_twenty_times_closes_every_time | rr-poison-3-083341 |
| 待機の線 | src-tauri/src/remote_relay/pc.rs | 落ちた | owner_line_down_for_twenty_seconds_refuses_remote_commands | rr-poison-4-083427 |
| 取り消し | src-tauri/src/remote_relay/pc.rs | 落ちた | revocation_drops_the_key_and_closes_the_connection | rr-poison-5-083513 |
| 記録の許可一覧（Rust：番号をハッシュにせず生のまま入れる） | src-tauri/src/remote_relay/record.rs | 落ちた | records_never_contain_bodies_keys_or_raw_ids | rr-poison-6-083740 |
| 16KB を先に断る（Rust の encode_frame） | src-tauri/src/remote_relay/protocol.rs | 落ちた | too_big_is_refused_before_encryption | rr-poison-8-083832 |
| 記録の許可一覧（中継：項目の一覧の確かめと番号のハッシュを外す） | scripts/remote-relay/log.mjs | 落ちた | 記録に札・中身・端末の番号の生の値が出ない | rr-poison-7-061322 |
| 16KB を先に断る（TS の encodeFrame） | lib/remote/protocol.ts | 落ちた | 16KB の上限（2 件） | rr-poison-9-061329 |
| 中継の 16KB | scripts/remote-relay/relay.mjs | 落ちた | 16KB を超えたら運ばない・記録 | rr-poison-10-061551 |
| 中継の毎秒 50 通 | scripts/remote-relay/relay.mjs | 落ちた | 毎秒 50 通まで | rr-poison-11-061602 |
| 中継の取り消し | scripts/remote-relay/relay.mjs | 落ちた | 取り消し・記録 | rr-poison-12-083023 |
| 中継の 1 台 8 本 | scripts/remote-relay/relay.mjs | 落ちた | 1 台に 8 本まで | rr-poison-13-083034 |
| 中継の札の署名 | scripts/remote-relay/ticket.mjs | 落ちた | 札の拒否 | rr-poison-14-083041 |

経緯：中継の取り消しを外した最初の回（rr-poison-12-061614）は、試験に待ち時間の上限が無く、閉じない接続を待ったまま止まった（判定不能）。450886eb で上限を付け、上の rr-poison-12-083023 で流し直した。止まった回のあとに待ちのまま残った回（rr-poison-12-064148・13-070653・14-073157・0-075702）は一度も起動しておらず、memjob で取り消した（毒味には数えていない）。

## 確かめていないこと

- 実網・TLS・携帯回線（中継は 127.0.0.1 の平文の WebSocket だけ）
- ブラウザの端末役（snow の wasm）。この段の端末役は Rust の試験の中の snow の initiator だけ（→ 2026-12-24 に手元版で確かめた。「端末側（ブラウザ）の手元版」）
- Rust の PC 役と Node の中継を、実際の WebSocket でつないだ通し試験（PC 役は中継との線を持たず、試験は手で受け渡している）
- 本体の会話への接続（`CommandSink` の本物・会話の出来事を `emit` へ流す所）
- 鍵の保管（PC の静的鍵・端末の公開鍵の保存）と、登録・取り消し・台を選ぶ画面
- 本番の札の発行（UNIHUB）と鍵の持ち方、本番の RUNner の判定先
- rekey（長くつないだままの線の鍵の更新）
- `flush` を時間を置いて呼ぶ所（中継との線を持つ側。この段には無い）
- 網の揺れ（模擬だけで確かめた。実網・携帯回線の揺れの大きさは測っていない。遅れの差が 250ms を超えると、中継が捨てることがある）
- 16KB（暗号化の前）を超える出来事・まとめ・返事の分割。いまは足さない・`too_big` に置き換える
- 第三者による暗号の使い方の見直し（まだ受けていません。「運営や中継が読めない」とは外へ言いません）
- クラウドの中継（Workers・Durable Objects）と費用、多数の PC・端末での負荷（→ 2026-12-24 に、Workers の形を手元の `wrangler dev` で確かめた。本物の Cloudflare・費用・負荷はまだ。「管理と中継を Workers＋Durable Objects の形で書く」）

## 次の段への注意

- `flush` の呼び方：1 回の `flush` で送るのは、1 本の接続につき多くて 1 枠です（間隔を空けるため）。待たせている枠がある間は、`next_flush_in_ms` が返す時間（多くは 26ms 以内）のとおりに呼び続けてください。遅れて呼んでもまとめては送らないので、遅れた分だけ届くのが遅くなります（中継で捨てられることはありません）。差分の復元は 52 枠で約 1.4 秒、200 枠で約 5.2 秒かかります。
- 本物の `CommandSink` では、紐付けの世代を巻き戻さないでください（下の「分かっている残り」）。

## 分かっている残り（直していないこと）

- 試験の模擬の会話（`MockSink`）を作り直すと、紐付けの世代が最初の値に戻り、作り直す前の停止の結果が返ることがある。模擬だけのこと。本物の `CommandSink` では、紐付けの世代を巻き戻さないこと（PC 役を作り直すまで、前より大きい値を使う）。
- 同じ項目名が2つあり、前の値が `1e400` のような読めない数のとき、Rust は `bad_frame`、TS は後の値で受ける（JSON.parse は前の値を Infinity にして、後の値で上書きする）。作り込んだ入力だけで起き、普通の使い方の枠には出てこない。

## 段2：本体へつなぐ（開発用の門の内側だけ・2026-12-23）

段1の PC 役を、本体の会話と、手元の中継（`scripts/remote-relay/relay-server.mjs`）とに本当の線でつなぎました。手元だけで動く範囲です（費用 0・外への通信なし・本番の宛先なし）。配布版の既定では線を起動せず、利用者の画面にも何も出しません。

### 置き場所

| 場所 | 中身 |
|---|---|
| `src-tauri/src/remote_relay/gate.rs` | 閉じた門。開発用の版で、開発用の環境変数があるときだけ開く |
| `src-tauri/src/remote_relay/ws.rs` | 中継との線の最小の WebSocket（文字の枠だけ）。この節を書いた時点では 127.0.0.1 の平文だけだった。TLS の線は、あとで足した（下の「中継への線を TLS でつなぐ部品」） |
| `src-tauri/src/remote_relay/line.rs` | 中継との線（名乗り・`flush`・`owner_beat`・つなぎ直し）。PC 役を1つだけ持つ |
| `src-tauri/src/remote_relay/window.rs` | 本物の `CommandSink`（`WindowSink`。窓へ渡すだけで返事は待たない）・共有中の会話と仕事の紐付け（`Bindings`。会話と仕事の世代つき） |
| `src-tauri/src/remote_relay/app.rs` | Tauri の配線（起動時に門を見る・窓との受け渡しの命令 6 つ・本体の取り消し・共有の始まりと終わりを段2へ届ける `owner_revoked`／`owner_shared`／`owner_stopped`・開発用の情報 `dev_info`） |
| `src-tauri/src/remote_relay/e2e.rs` | 通し試験（Rust の PC 役 ⇔ Node の中継 ⇔ 端末役を、本物の 127.0.0.1 の WebSocket で） |
| `src-tauri/src/owned_link.rs` の `control_request` | 既存の端末接続と同じ形・同じ確かめ（操作の許可で通るもの）を、段2の命令にも使うための入口（足しただけ） |
| `src-tauri/src/owned_link.rs` の `relay_follows`・`activate` | `relay_follows`：本体の取り消し（1台・全部）・サインアウト・共有の終了を、段2にも届ける（`owner_link` が手元で止める所から呼ぶ。足しただけ）。共有の始まりは `activate` が本体の共有を生かした直後に `owner_shared` で届ける（前の共有の紐付けもそこで外す） |
| `lib/remote/relay-link.ts`・`relay-link.test.ts` | 窓の側：共有中の表示を出来事にする・端末の命令を既存の `RemoteView.act` で入れる |
| `lib/office/owner-link.ts` の `startRelay`・`relayContext` | 既存の共有を始めたときだけ、門が開いていれば段2の線へ流す（足しただけ。既存の `receive` は変えていない） |

依存は増やしていません（WebSocket は手で書いた最小のもの。SHA-1 は既存の `ring`、乱数は既存の `getrandom`）。Cargo.lock・package-lock.json は変わっていません。

### 決まり

- 閉じた門（`gate.rs`）
  - 開発用の版（`debug_assertions`）で、`UNICREW_REMOTE_RELAY_DEV_URL` があるときだけ開く。配布版は、環境変数があっても開かない。
  - 行き先は `ws://127.0.0.1:<1〜65535>/pc` の形だけ（つなぐときは、この先に `/<自分の PC の番号>` を付ける。2026-12-24 から）。`localhost`・`[::1]`・`127.0.0.2`・`wss://`・ほかの宛先・道の違うもの・前後の空白は断る。線の側（`ws::connect`）も 127.0.0.1 でない宛先は、つなぐ前に断る（二重の守り）。本番の宛先は持たない。
  - ほかの変数：`UNICREW_REMOTE_RELAY_DEV_TICKET`（手元の中継が出した PC 用の札）・`UNICREW_REMOTE_RELAY_DEV_PC`（PC の番号。無ければ `pc-dev`）・`UNICREW_REMOTE_RELAY_DEV_DEVICES`（登録する端末の公開鍵。`,` 区切り。`:view` か `:control`。付けなければ見るだけ）・`UNICREW_REMOTE_RELAY_DEV_INFO`（任意。端末役が要る値を書く先。絶対の道で `.json` で終わり `..` を含まないものだけ）。
  - 開発用の情報（`dev_info`）：門が開いていて `UNICREW_REMOTE_RELAY_DEV_INFO` があるときだけ、起動時と、共有中の会話が変わるたびに書く。中身は PC の番号・PC の静的公開鍵・いま共有中の会話の番号（共有の番号）の 3 つだけ。秘密鍵・札は書かない。
  - 門が閉じているときは線を始めず、窓との受け渡しの命令はどれも断る（`remote_relay_status` だけは `{active:false}`）。窓（owner-link.ts）は active でなければ何も始めない。
- 共有の選び方・許可（既存の決まりを使う。新しい決まりは作っていない）
  - 流すのは、既存の端末接続（owned_link）で共有を始めた会話だけ。会話の番号は、その共有の番号（scope）。共有が終わる・別の会話へ移る・実際に効く設定が変わると（owner-link.ts の `receive` の `current()` と同じ確かめ）、紐付けを外し、出来事も流さない。
  - 組織の制限：`off` は流さない、`view` は見るだけ（命令は `read_only`）、`control` で操作も（既存の `reviewGrant` と同じ区別）。
  - 端末ごとの見るだけ／操作は、PC 役への登録のときに決める（`DeviceAccess`。既存の「閲覧・操作」の2つ）。見るだけの端末は、能力の取り決めが `control` でも `view` にする（命令も照会も `read_only`）。
  - UNIHUB の許可の一覧（owned_link の grant）と UNIHUB への毎回の照合（`check`）は、段2の線では使っていない（端末の札・登録は本番では UNIHUB が出すが、この段では手元の中継と環境変数で代えている）。
- 命令（`WindowSink`）
  - 端末の命令を owned_link の `Message` と同じ形にする：送る＝`{action:"send",text,stamp}`、止める＝`{action:"stop",stamp}`、承認・却下＝`{action:"answer",prompt,allow}`。`stamp` は共有の表示の印、`prompt` は確認の番号（どちらも UUID v4）。既存の決まりに合わせて、送るにも表示の印が要る（印の無い送るは実行しない）。
  - `owned_link::control_request`（既存と同じ確かめ。文の長さ・制御文字・番号の形）を通ったものだけを、`remote-relay://request` で窓へ渡す。窓へ渡すのは札・共有の番号・命令だけ（端末の番号・命令の番号は渡さない）。
  - 窓では `RelayShare.receive` が、共有がいまも同じか・組織の制限が `control` か・承認／却下なら端末から答えられるとして紐付けた確認か、を確かめたうえで、**会話へ入れる直前に札で Rust へ確かめる**（`remote_relay_check` → 線の糸の `RemotePc::claim`）。通すのは、その命令を出した接続がいまも生きていて（認証済み・操作の取り決め・端末が取り消されていない・その会話をいまの共有の世代で見ている）、仕事と会話の紐付けが渡したときと同じ世代で、期限（8 秒）の内で、本人の部屋との線が来ているときだけ。1 つの札は 1 回だけ通る（通らなかった札は、そのあとも通らない）。確かめのあとに共有を読み直し、既存の `RemoteView.act`（表示の印・確認の番号・動いているか・スラッシュで始まる文を入れない等）で会話へ入れる。返事は `{ok:true}`（入れた）か `{ok:false}`（入れなかった）。
  - 窓の返事は待たない（`Dispatch::Pending`）。PC 役が札ごとに覚え、返事（`remote_relay_reply` → `Ctl::Reply`）か期限で終える。待つ数は 8 まで（owned_link と同じ）。
  - 返事が `ok:false`・窓へ渡せなかった・窓が確かめないまま 8 秒たった → 受け付ける前に断った（`rejected`。番号を覚えないので、同じ番号で送り直せる）。確かめは通ったのに 8 秒返事が無い・確かめを通していない札に「入れた」が来た → 入ったか分からない（`unknown`。送り直しても窓へは渡さない）。結果は、その命令を出した接続がまだあればその場で返し、切れていれば端末は照会で知る。
  - 停止は、窓の返事を待つあいだも「途中」として仕事に残す（同じ仕事への別の番号の停止は、窓へ 2 回渡さずに途中の結果を返す）。
  - 命令は、その接続が見ている会話（`resume` で選んだ会話）にだけ通す（`RelayConfig::commands_need_target`。既定で有効）。停止も、認証済みでいまつながっている接続から、その接続の対象にだけ通す。本人の部屋との線が 20 秒切れていれば、停止も `offline`（段1のまま）。
- 紐付けと世代（`Bindings`）
  - 窓が知らせる「共有中の会話と仕事」（表示の印と、答えられる確認の番号）だけから作る。前からある仕事は同じ世代のまま、新しく現れた仕事には前より大きい世代を付ける。世代はこの起動のあいだ増えるだけ（外して付け直した仕事も、会話ごと外して付け直した仕事も、前より大きい）。PC 役は線をつなぎ直しても作り直さないので、世代も、命令の台帳も、失効の世代も巻き戻らない。
  - 会話にも世代を付ける（共有に現れるたびに新しくなる）。端末の購読（`resume`）と送り待ちの枠はこの世代を覚え、送る直前・命令を通す前に、いまの世代と同じかを確かめる。共有が終わった・切り替わった（同じ番号で付け直したときも）ら、前の購読と送り待ちは届かない（端末は `resume` で選び直す）。
  - 送り待ちの枠は、送る直前に暗号化する（捨てた枠が Noise の番号を飛ばさないように）。終わった共有の出来事は、送る枠に数えずに捨てる。
  - 窓は、共有をやめるときは `remote_relay_unshare`（その共有だけを外す）を使う。新しい共有を始めるときは、前の共有の流しを先に止める（owner-link.ts の `startRelay`）。
- 本体の取り消し（`owned_link::relay_follows`）
  - 本体の「この端末を取り消す」（1台）・「すべての端末を切断」（全部）・サインアウトで、段2の端末を**全部**取り消す（失効の世代を上げる・接続を閉じる・中継へ許した端末の一覧を渡し直す・紐付けをその場で外す）。段2の端末は本体の許可の番号と結び付いていないので、1台の取り消しでも全部の側に倒す。取り消した端末は、この起動のあいだ戻らない。
  - 本体の共有の終了・新しい共有の開始で、段2の紐付けをその場で外す（窓へ渡した命令は、確かめで通らなくなる）。
  - 門が閉じているときは何もしない。既存の取り消しの道（UNIHUB への知らせ・`service.revoke`）は変えていない（呼ぶ所の前に足しただけ）。
- 出来事（`RelayShare.tick`・`line.rs`）
  - 窓が 1 秒ごとに共有の表示（既存の `RemoteView.snapshot`。端末へ渡している範囲そのもの）を読み、変わっていれば、前の表示からの差分（`view-delta.ts` の形）を出来事として、表示全体をまとめの候補として渡す。紐付けを先に渡し、出来事をあとに渡す。
  - 1 つの出来事・まとめは 12KB まで（枠の 16KB から包みの分を残す）。超えるときは古い行から落とし、ターミナルは末尾・差分は先頭だけを残し、最後に文を短くする（コードポイントで切り、サロゲートの片方を残さない）。表示の印・確認の番号・送れるか・動いているかは落とさない。
  - まとめは、出来事ごとに渡し、いちばん新しい 1 つだけを持つ（つなぎ直した端末・途中から見始めた端末は、抜けた分を 1 件ずつ受けずに追いつく）。1 枠に収まらないときは渡さず、出来事だけを足す。それが続いても、50 件（直近の件数 200 の 1/4）ごとには必ず渡そうとし、収まらなければその出来事を足さない。
  - 秘密の入力欄・AI のログイン情報・ファイルシステムは、もともと表示に入っていない。ここでも足していない。
- 中継との線（`line.rs`）
  - つなぐと、PC 用の札・いまの失効の世代・許した端末の一覧で名乗る。`registered` が返ったら本人の部屋との線が来たとみなす（`owner_beat`）。
  - 5 秒ごとに ping を送り、pong が返るたびに `owner_beat` を打つ。
  - 待たせている枠は `next_flush_in_ms` のとおりに `flush` する。
  - 線が切れたら、PC 役の接続と待たせていた枠を全部捨て（`relay_line_lost`）、0.5 秒から倍々（上限 30 秒）で間を空けてつなぎ直す（2026-12-24 から、間は毎回「その半分から全部まで」のどこかに揺らす。中継が落ちて戻ったときに、たくさんの PC が同じ瞬間につなぎ直さないため）。切れている間も、出来事は会話の記録に足し、取り消しは PC 役に当てはめる（つなぎ直すときに、上げた世代と一覧で名乗る）。窓へ渡した命令は、切れている間も期限で終える。
  - 取り消し・登録のたびに、中継へ許した端末の一覧（`devices`）を渡し直す。
  - 窓の返事を待たないので、線の糸は止まらない（窓の確かめ・返事も、この糸に `Ctl` で届く）。
  - 中継から close が来たら、close を返してから閉じる（RFC 6455 §5.5.1）。
- 手書きの WebSocket（`ws.rs`）
  - 分けて届いた文字の途中に ping・pong が来ても、組み立て中の文字は捨てない（§5.4）。1 通の上限（1MB）に数えるのは文字の枠だけ。制御の枠は分けられない・125 バイトまで（§5.5）。
- 鍵の保管
  - PC の Noise 静的鍵は、OS の鍵の保管庫に置き、次の起動でも同じ鍵を使う（2026-12-24 から。下の「PC の鍵を OS の保管庫に置く」。それまでは起動のたびに作っていた）。ファイルには書かない。秘密鍵は落とすときにメモリから消す。登録した端末の公開鍵も、この起動のあいだだけ PC 役が持つ。札は `Zeroizing` で持つ。どの値も記録・画面・ログに出さない（線の様子は数だけ）。
- RUNner の判定
  - 本番の判定先にはつながない。`ReportedJudge` は、呼び出し側が渡した材料（契約の状態と期限）をそのまま返す受け口だけ。材料が無い・RUNner につながっていないときは無料の扱い。trial・comp の扱いと「台」の数え方は段1のまま（設定値。決めていない）。`run-link.ts` が読む記録には契約の状態が書かれていないので、記録から材料は渡していない。

### 試し方（開発用の版・手元だけ）

端末役は、通し試験と同じ道具を手で動かす `dev_device`（`e2e.rs` の `#[ignore]` の試験）を使う。値はすべて手元で作る合成の値で、外へはつながない。

1. 端末の鍵を作る：`UC_DEV_DEVICE_KEY=<鍵を置くファイル>` を付けて `cargo test --manifest-path src-tauri/Cargo.toml --lib remote_relay::e2e::dev_device -- --ignored --nocapture`。ファイルが無ければ作り、端末の公開鍵（`public`）と端末の番号（`device`）だけを出す（秘密鍵は出さない）。
2. `UC_MAX_TTL_MS=3600000` を付けて `node scripts/remote-relay/relay-server.mjs` を起動する（127.0.0.1 で待ち、`{"ready":true,"port":…}` を出す。札の最長の期限は既定 10 分で、手で試すあいだ PC の線が切れないように伸ばす）。標準入力に `{"id":0,"op":"jwks"}` を入れて信頼の一覧（`value` の JSON）を受け取り、`{"id":1,"op":"pcTicket","pc":"pc-dev","ttl":3600000}` で PC 用の札を受け取る（期限は 1 時間。過ぎると中継が PC の線を閉じる）。端末の札はここでは受け取らない（発行から 60 秒で切れるので、5 の直前に受け取る）。
   PC の札を自動で取り替えさせるときは、`UC_PC_TICKET_FILE=<札を書く .json の絶対の道>` も付ける（`UC_PC_TICKET_TTL_MS` で期限。期限の半分ごとに書き直す）。本人の部屋の台帳を残すときは `UC_HUB_STORE=<台帳の .json>`。
3. 開発用の版の UNICREW を、`UNICREW_REMOTE_RELAY_DEV_URL=ws://127.0.0.1:<port>/pc`・`UNICREW_REMOTE_RELAY_DEV_TICKET=<PC 用の札>`・`UNICREW_REMOTE_RELAY_DEV_DEVICES=<1 の public>:control`・`UNICREW_REMOTE_RELAY_DEV_INFO=<開発用の情報を書く .json の絶対の道>`・`UNICREW_REMOTE_RELAY_DEV_TRUST=<2 の信頼の一覧の JSON>` を付けて起動する（信頼の一覧が無いと、PC は端末の札を確かめられず、どの端末もつながない。中身が壊れていれば門が閉じる）。足せるもの：`UNICREW_REMOTE_RELAY_DEV_STATE=<状態を残す .json の絶対の道>`（当てはめた番号・制限・待っている登録・許した端末を残す）、`UNICREW_REMOTE_RELAY_DEV_TICKET_FILE=<2 の UC_PC_TICKET_FILE と同じ道>`（PC の札を自動で取り替える）。端末を環境変数で登録せずに、登録を認める画面を通すときは、`_DEV_DEVICES` を付けずに、2 の中継へ `{"id":3,"op":"enroll","pc":"pc-dev","public":"<1 の public>","access":"control"}` を入れ、UNICREW の右下の「許可を待っている端末があります」から許可する。
4. 既存の「自分の端末」の共有を始める。共有の番号は毎回新しく作られ、開発用の情報（3 の道）に PC の番号・PC の公開鍵と一緒に書かれる。
5. 端末役をつなぐ：直前に 2 の中継の標準入力へ `{"id":2,"op":"deviceTicket","pc":"pc-dev","device":"<1 の device>"}` を入れて端末の札を受け取り（60 秒以内に使う。切れたら番号を変えて取り直す）、`UC_DEV_DEVICE_KEY`（1 と同じ）・`UC_DEV_INFO`（3 の道）・`UC_DEV_PORT=<port>`・`UC_DEV_TICKET=<端末の札>` を付けて、1 と同じ命令をもう一度。共有中の会話を選び（`resume`）、`UC_DEV_SECONDS`（既定 5）秒のあいだ出来事を受けて、受けた数だけを出す。`UC_DEV_STOP=1` を足すと、最後に受けた表示の印で停止を 1 回送り、結果の種類を出す（命令の番号は試すたびに新しく作るので、続けて試しても前回の結果は返らない）。`UC_DEV_CONNECT_ONLY=1` を足すと、共有が無くてもつなぐだけ試し、つながったか（断られた理由）を出して終わる（登録を許されているかの確かめ）。

1〜2 と 5 の道具そのもの（鍵・札・開発用の情報の読み方・つなぎ方）は、通し試験 `e2e_the_device_finds_the_pc_and_share_from_the_dev_info` で、本体と同じ書き方の開発用の情報（`dev_info`・`write_dev_info`）と毎回作る共有の番号だけを使ってつながることを確かめた。3（開発用の版の起動）は流した（下の「実際の画面での通し」）。4（本物の共有）は流していない（下の「確かめていないこと」）。

通し試験は node と node_modules（ws）が要るので、普段の `cargo test` では動かさない（`#[ignore]`）：
`cargo test --manifest-path src-tauri/Cargo.toml --lib remote_relay::e2e -- --ignored --test-threads=1`

### r38 の照合（e8f81843・Codex）への直し

| 指摘 | 直し方 | 試験 |
|---|---|---|
| 高1「すべての端末を切断」で段2の権限が残る | 本体の取り消しの道（`owner_link` が手元で止める所）から `owned_link::relay_follows` を呼び、取り消し（1台・全部）とサインアウトで段2の端末を全部取り消す（失効の世代を上げる・接続を閉じる・一覧を渡し直す・紐付けをその場で外す）。共有の終了・切り替えでは紐付けを外す。窓の側は、出来事を渡せなかったら紐付けから渡し直す | 通し試験 `e2e_revoking_in_the_owner_link_also_revokes_stage2`（本体の取り消しの道 `relay_follows` に `RevokeAll`・`Revoke` を渡す。窓の処理中の停止は入らない・接続は閉じる・札を取り直しても入れない）。vitest「出来事を渡せなかったら…渡し直す」 |
| 高2 窓へ渡した停止命令が、端末の切断後に実行されうる | 窓の返事を待たない（`Dispatch::Pending`。線の糸は止まらない）。窓は会話へ入れる直前に札で Rust へ確かめ（`remote_relay_check` → `RemotePc::claim`：接続が生きている・操作の取り決め・端末が登録されている・その会話をいまの世代で見ている・仕事と会話の紐付けが同じ世代・期限の内・本人の部屋との線）、通ったときだけ入れる。1 札 1 回。確かめのあとに共有を読み直す | Rust `r38_stop_does_not_enter_the_conversation_after_the_device_is_gone`（切断・取り消し・線の切断・共有の終了・仕事の付け直し・期限・本人の部屋との線・同じ接続の番号に別の端末が入った、の 8 通り）・`r38_window_replies_do_not_hold_the_pc_and_results_come_later`・`r38_expired_commands_end_rejected_or_unknown`。通し試験 `e2e_a_stop_waiting_for_the_window_is_dropped_when_the_device_leaves`（窓を 1.2 秒遅らせ、そのあいだに端末を切る。待つあいだもほかの端末へ出来事が届く）。vitest「会話へ入れる直前に Rust へ確かめ…」 |
| 中1 共有の終了後も、送り待ちだった表示が端末へ届きうる | 会話に世代を付け、購読と送り待ちの枠にその世代を覚えさせる。送り待ちは送る直前に暗号化し、世代が違えば捨てる（Noise の番号を飛ばさない）。出来事・命令も、いまの世代の購読にだけ。窓は共有をやめるとき、その共有だけを外す（`remote_relay_unshare`）。新しい共有を始める前に、前の共有の流しを止める | Rust `r38_an_ended_share_drops_its_queued_events_and_subscriptions`（速さの上限で送り待ちを作り、共有を終えて同じ番号で付け直す。前の出来事は届かず、端末は次の枠を開ける）・`conversation_generations_change_when_a_share_ends_and_comes_back`。vitest「止めたあとは紐付けを外し、命令を入れない」（その共有だけを外し、空の一覧で外さない） |
| 中2 許可の文を短く切っても承認できる | `fitView` が許可・確認の文を切ったら `canAnswer: false` にし、「この内容はPCで確認してください。」（`devices.onPc`）の印を付ける。紐付けにも確認の番号を入れない。窓の側も、端末から答えられるとして紐付けた確認にだけ承認・却下を入れる | vitest「長い許可の文（実測 3,887 字）を切ったら答えさせない…」「文を切った許可には、Rust の確かめが通っても窓が答えない…」 |
| 中3 文書の手順だけでは、端末役を実アプリの共有につなげない | 開発用の門が開いているときだけ、端末役が要る値（PC の番号・PC の公開鍵・共有中の会話の番号）を `UNICREW_REMOTE_RELAY_DEV_INFO` の道へ書く（秘密鍵・札は書かない）。端末役を手で動かす `dev_device` を足し、「試し方」をその手順に直した | Rust `dev_info_has_what_the_device_needs_and_no_secret`・`gate_reads_the_dev_info_path_strictly`。通し試験 `e2e_the_device_finds_the_pc_and_share_from_the_dev_info`（毎回作る共有の番号と、開発用の情報だけでつながる） |
| 低1 手書きの WebSocket | 組み立て中の文字を読む側に持ち続ける（途中の ping で捨てない）。上限に数えるのは文字の枠だけ。制御の枠の長さの続き（126・127）を断る。中継の close に close を返す | Rust `a_ping_between_text_fragments_keeps_the_text`・`control_frames_do_not_count_toward_the_message_limit`・`malformed_control_frames_are_refused`・`the_line_answers_a_relay_close_with_a_close` |
| 低2 試験の範囲 | 高1は本体の取り消しの道（`relay_follows`）から呼ぶ通し試験にした。中1は PC 役の試験。表示の組み直し（view-delta）は、窓の側の vitest（`RelayFeed`）だけで、端末役が差分から表示を組み立て直すところは見ていない（下の「確かめていないこと」） | — |

### r39 の照合（896d5c1e・Codex）への直し

| 指摘 | 直し方 |
|---|---|
| 中1 本体が共有を自動で終えても（通信断・期限・方針・UNIHUB からの終了）、窓が終わりを受け取るまで段2が紐付けを持ち続ける | 本体の照会（`OwnerState::poll`。窓からの照会と見張りの両方が通る）を包み、照会の前は共有中で、照会のあとに共有が無くなっていたら、段2の紐付けをその場で外す（`RelayState::owner_stopped`）。門が閉じているときは何もしない |
| 中2 端末役で停止を続けて試すと、前回の結果が返る | `dev_device` の命令の番号を、試すたびに時刻から新しく作る |
| 中3 手順どおりだと、端末の札が使う前に切れる（発行から 60 秒） | 「試し方」の 2 では PC 用の札だけを受け取り、端末の札は 5 の直前に受け取る |
| 低1〜低4 | 直していない（普通の操作では起きない時間差・同じ共有番号の付け直し・本文 1 バイトの close）。`pc.rs` の末尾の空行は消した |

試験から届かない配線：`OwnerState::poll` を包んだ所（本体の照会で共有が終わる場面は、本物の UNIHUB の返事が要る）。

### r40 の照合（d98dcf61・Codex）への直し

| 指摘 | 直し方 | 試験 |
|---|---|---|
| 中1 通信断で共有が終わるとき、UNIHUB への停止の知らせの返事（最長 4 秒）を待ってから段2を止めていた（手元の中継は生きているので、その間も端末の命令が届きうる） | `stop_unexpected` が本体の共有を切った直後に `owner_stopped` を呼ぶ（返事を待たない） | 試験から届かない（本物の UNIHUB の返事が要る） |
| 中2 本体が共有を終えたあと、窓が終わりを受け取る前の表示の更新で、同じ共有の紐付けが付け直されうる | `owner_stopped` で、そのとき付いていた会話を「本体が終えた共有」として覚え、この起動のあいだは `remote_relay_share` で付け直さない（共有は毎回新しい番号なので、新しい共有は付く） | 通し試験 `e2e_a_share_the_owner_ended_is_not_bound_again_by_a_late_window_update` |
| 低3 端末役の命令の番号は、同じミリ秒に試すと重なる | 直していない（開発の試し用の道具で、続けて試す間は 1 ミリ秒より空く） | — |

毒味：`Live::share` の締め出し（`retain`）を外す・`owner_stopped` で終えた共有を覚える所（`extend`）を外す、のどちらでも、上の通し試験が「本体が終えた共有を付け直した」で落ちた（コンパイルの誤りではない）。戻したあとのハッシュが元と同じことを確かめた。

### r41 の照合（10d6812d・Codex）への直し

r40 の「本体が終えた共有を覚えておく」作りをやめ、「段2が紐付けるのは、本体がいま共有している会話だけ」に変えた（下の 2 件が同じ根から出ていたため）。

| 指摘 | 直し方 | 試験 |
|---|---|---|
| 中1 窓が初めて紐付けを知らせる前に本体が共有を終えると、その共有を覚えないので、あとから届いた窓の知らせで付いてしまう | 本体の共有が生きた直後（`activate` で本体の鍵を持ったまま）に `RelayState::owner_shared` でその会話の番号を段2へ渡す。`owner_stopped` はそれを空にする。`remote_relay_share` は、本体がいま共有している会話のほかは付けない（本体が終えた共有も、まだ始めていない共有も付かない） | 通し試験 `e2e_a_share_the_owner_ended_is_not_bound_again_by_a_late_window_update`（始めていない共有・終えた共有・紐付ける前に終えた共有・前と新しい共有をいっしょに知らせたとき） |
| 低1 窓の知らせが「付けてよいか」を確かめてから付けるまでのあいだに本体の終わりが割り込むと、古い共有が付きうる | 確かめと紐付けの更新を、本体がいま共有している会話の鍵を持ったまま行う。`owner_stopped` も同じ鍵を持ったまま紐付けを外す。鍵が壊れていても中身を使う（素通りさせない） | 同上（割り込みの順番そのものは試験で作れない） |

`ended` は無くなったので、起動中に増え続けるものも無くなった。取り消し（`owner_revoked`）は本体の共有を止めないので、これまでどおり、窓が紐付け直せる。

鍵は `std::sync::Mutex`（同じ段2の `window.rs` の紐付けと同じ。鍵を持ったまま待たない・同期の関数の中だけで使う）。`AGENTS.md` の「`tokio::sync::Mutex` 必須」とは食い違う（段2の `window.rs`・`entitlement.rs` も std）。

毒味：`Live::share` の締め出し（`retain`）を外すと「本体が始めていない共有を付けた」で、`owner_stopped` で本体の共有を空にする所を外すと「本体が終えた共有を付け直した」で、上の通し試験が落ちた（コンパイルの誤りではない）。戻したあとのハッシュが元と同じことを確かめた（64a6942b…）。

### r42 の照合（11db75a2・Codex）への直し

| 指摘 | 直し方 | 試験 |
|---|---|---|
| 低1 サインアウトで本体の共有が終わっても、段2の「本体がいま共有している会話」が残り、窓の遅れた知らせで紐付けが戻りうる | `relay_follows` で、サインアウトは端末の取り消し（`owner_revoked`）に加えて `owner_stopped` も呼ぶ | 通し試験 `e2e_a_share_the_owner_ended_is_not_bound_again_by_a_late_window_update`（サインアウトのあとに同じ共有を知らせても付かない） |
| 低2 共有を始める要求が断られても（共有中・方針）、要求の時点で段2の紐付けを外していたので、続いている共有が段2から外れたままになる | 共有を始める要求の時点では何もしない。本体の共有が生きた時点（`activate` の `owner_shared`）で、前の共有の紐付けを外す | 同上（断られうる要求のあとも続いている共有が付いたまま・新しい共有が始まると前の紐付けが外れる） |

r43（076f628f・Codex）の低1（サインアウトで `owner_revoked` が紐付けを外してから `owner_stopped` までのあいだに窓の知らせが来ると、一時的に付き直す）は、サインアウトでは先に `owner_stopped`（本体の共有を空にして紐付けを外す）、次に端末を取り消す順にして消した（r44 で、この2つを `owner_signed_out` 1つにまとめた。下）。

毒味：サインアウトで `owner_stopped` を呼ぶ所を外すと「サインアウトで終えた共有を付け直した」で、共有を始める要求の時点で外す形に戻すと「断られうる共有の開始の要求で、続いている共有を外した」で、`owner_shared` で前の紐付けを外す所を外すと「新しい共有が始まっても、前の共有の紐付けが残った」で、上の通し試験が落ちた（コンパイルの誤りではない）。戻したあとのハッシュが元と同じことを確かめた（c73f1c7c…）。試験：`cargo test --lib` 852 件合格・42 件除外、段2の通し試験 8 件合格（14.9 秒）。

### r44 の照合（076f628f..1cf4e1d7・Codex）への直し

| 指摘 | 直し方 | 試験 |
|---|---|---|
| 低3 サインアウトで、開発用の情報の書き込み（同期）が端末の取り消しの送信より先に入る | サインアウトは `RelayState::owner_signed_out` 1つにした（紐付けてよい共有を空にして紐付けを外す→取り消しを送る→開発用の情報を1回書く） | 通し試験 `e2e_revoking_in_the_owner_link_also_revokes_stage2` にサインアウトを足した（接続が閉じ・札を取り直しても入れない） |
| 低4 サインアウトの通し試験は、2つの処理の順番の逆戻りを見分けられない | 1つの関数にまとめたので、順番を逆にできる所が無くなった。割り込みの順番そのものは試験で作れない | — |

画面側の低1・低2・低5（接続用のプログラムを入れた直後の準備の確かめの失敗も同じ文にする・メインの窓でアプリのフォルダが取れないときの文・画面の試験が前の試験に寄りかかっていた）は、`lib/office/owner-link.ts` の `readInfo` に寄せ、文を「別窓から開いたときは開き直す・それでも出るときは UNICREW を開き直す」にし、試験の中で前の結果を作ってから断らせる形にした（`tests/devices-sign-in.test.tsx`）。

### 確かめたこと（2026-12-23・Windows 11・手元）

| 試験 | 結果 |
|---|---|
| `cargo test --manifest-path src-tauri/Cargo.toml --lib` | 852 件合格・0 件失敗・42 件は普段は動かさない試験（このうち 8 件が段2の通し試験。うち 1 件は手で動かす `dev_device` で、値が無ければ何もせずに通る）。r41 の直しのあと |
| 段2の通し試験（上の `--ignored`） | 8 件合格（r41 の直しのあと・14.2 秒）。r38 の直しのときは 7 件を続けて 3 回流して 3 回とも合格（14.5 秒・14.5 秒・14.3 秒） |
| `npx vitest run` | 392 ファイル・3762 件合格（段2の `lib/remote/relay-link.test.ts` は 13 件） |
| `npx tsc --noEmit -p tsconfig.json`・`npm run lint` | 合格 |
| `node --test --test-timeout=30000 scripts/remote-relay/relay.test.mjs` | 14 件合格 |
| `python scripts/verify_public_repo.py`（`--untracked` も） | ERROR 0 |

段2で足した Rust の試験は、e8f81843 の時点で 23 件（門 4・線 2・窓 3・段2の PC 役 5・窓との受け渡し 5・通し試験 3 と、その道具の確かめ 1）。r38 の直しで、差し引き、普段動く試験が 10 件（PC 役 4・WebSocket 3・線 1・窓との受け渡し 2・門 1。窓の返事を待つ試験 1 件は、返事を待たない作りにしたので外した）、通し試験が 4 件（うち 1 件は `dev_device`）増えた。段1の試験はそのまま通る（段1の試験の道具だけ、命令の前に会話を選ばない書き方なので `commands_need_target: false` で動かす。段2の試験と通し試験は既定のまま）。

通し試験で確かめたこと：

- 見る：操作の端末にも見るだけの端末にも、同じ出来事が同じ順に届く。
- 送る・止める・承認・却下：既存の端末接続と同じ形で窓へ届き、既存の確かめ（表示の印・確認の番号・動いているか）で入る。紐付けの外れた古い確認の番号・紐付けの無い仕事の番号・既存の確かめを通らない文は、窓へ渡さずに `rejected`。止まっている仕事への停止は窓が断り（`rejected`）、実行しない。窓が答えないときは `unknown` で、送り直しても窓へは渡さない。
- 見るだけの端末の命令は `read_only`。組織の制限が見るだけの共有への命令も `read_only`。その接続が見ていない会話への命令は `rejected`。
- 同じ命令を送り直すと、前の結果を返し（`duplicate`）、窓では1回だけ実行する。
- 端末が切れて戻る・PC と中継の線を切って戻る：取りこぼし 0・重複 0。直近の 200 件より前から戻る端末は、まとめと、そのあとの続きで追いつく（300 件で確かめた）。
- 本人の部屋との線が来なくなると（ping の返事で打つ `owner_beat` を止めると）、停止は `offline` で通らない。
- 取り消すと、その端末の接続は閉じ、古い札では入れない。PC と中継の線を切ってつなぎ直しても同じ（名乗りに上げた世代と一覧を入れる）。
- （r38）本体の取り消しの道（`relay_follows` に `RevokeAll`・`Revoke` を渡す）で、段2の端末の接続が閉じ、窓が処理中だった停止は会話へ入らず、札を取り直しても入れない。
- （r38）窓を遅らせているあいだに端末を切ると、その停止は会話へ入らない（窓の確かめが断る）。待つあいだも、ほかの端末へ出来事が届く（線の糸が止まらない）。
- （r38）開発用の情報（`dev_info` と同じ書き方）と、毎回作る共有の番号だけで、端末役が PC と共有を見つけてつながる。

### 毒味（守りを1つずつ外して、試験が落ちるか）

25 の守りを1つずつ外し、そのたびに段2の Rust の試験（通し試験を含む）か TS の試験を流した。**25 件とも落ちた**（どれもコンパイルの誤りではなく、試験の失敗で落ちた）。外した守り：

| 場所 | 外した守り |
|---|---|
| 門 | 配布版でも開く／`localhost` の宛先も受ける |
| 線（ws） | 127.0.0.1 でない宛先へもつなぐ |
| PC 役 | 接続が見ていない会話への命令も通す／見るだけの端末を View にしない／組織の見るだけを見ない／線を失っても接続を捨てない |
| 窓（WindowSink・Bindings） | 窓が断っても実行したことにする／窓が答えないのを「断った」にする／世代を巻き戻す／窓へ渡す前の owned_link の確かめを外す |
| owned_link | `control_request` の操作の許可の確かめを外す |
| 線（line） | `flush` を呼ばない／pong で `owner_beat` を打たない／切れたらつなぎ直さない／名乗りに世代を入れない／取り消しのとき一覧を渡さない／まとめを最初の1回しか渡さない |
| 窓の側（TS） | 組織の見るだけでも操作を許す／表示を 1 枠に収めない／共有が替わっても流す／別の会話への命令も入れる／組織の制限を見ずに命令を入れる／命令のキーの組を見ない／止めたとき紐付けを外さない |

#### r38 の直しの毒味

r38 で足した守りを1つずつ外し、そのたびに、その守りを見る試験（Rust は `--lib` の名前で絞り、通し試験は `--ignored`、窓の側は `lib/remote/relay-link.test.ts`）を流した。外して流し、元のバイト列に戻す。これを 1 件ずつ繰り返した。**28 件とも、コンパイルの誤りではなく試験の失敗で落ちた**。ほかに、片方だけ外しても落ちない二重の守りが 1 組あり、両方を外すと落ちた（表の最後）。

| 指摘 | 外した守り | 落ちた試験 |
|---|---|---|
| 高1 | 本体の取り消しの道（`relay_follows`）が段2へ届けない | 通し試験 `e2e_revoking_in_the_owner_link_also_revokes_stage2` |
| 高1 | 取り消しで紐付けを外さない | 同上 |
| 高1 | 取り消しを線へ渡さない（失効の世代を上げない） | 同上 |
| 高1 | 窓：出来事を渡せなくても紐付けを渡し直さない | vitest「出来事を渡せなかった…渡し直す」 |
| 高2 | 確かめで、命令を出した接続がいまも同じ端末で生きているかを見ない | `r38_stop_does_not_enter_…`（同じ接続の番号に別の端末が入った場合） |
| 高2 | 確かめで仕事の紐付けの世代を見ない | `r38_stop_does_not_enter_…` |
| 高2 | 確かめで期限を見ない | 同上 |
| 高2 | 確かめで本人の部屋との線を見ない | 同上 |
| 高2 | 同じ札を2回通す | `r38_expired_commands_end_rejected_or_unknown` |
| 高2 | 確かめを通していない札の「入れた」を入れたことにする | 同上 |
| 高2 | 確かめないまま期限が来たものを「分からない」にする | 同上 |
| 高2 | 窓の返事を待っている停止を仕事に残さない（2回渡す） | `r38_window_replies_do_not_hold_the_pc_…` |
| 高2 | 窓：入れる前に Rust へ確かめない | vitest「会話へ入れる直前に Rust へ確かめ…」 |
| 高2 | 窓：確かめのあとに共有を読み直さない | 同上 |
| 中1 | 送る直前に共有の世代を見ない（送り待ちを捨てない） | `r38_an_ended_share_drops_its_queued_events_…` |
| 中1 | 命令を前の世代の購読からも通す | 同上 |
| 中1 | 会話の世代を付け直さない | `conversation_generations_change_when_a_share_ends_and_comes_back` |
| 中1 | 窓：やめるときに空の一覧で全部の紐付けを外す | vitest「止めたあとは紐付けを外し、命令を入れない」 |
| 中2 | 許可の文を切っても答えられるまま | vitest「表示は1枠に収め…」「長い許可の文…」「文を切った許可には…」 |
| 中2 | 許可の文を切っても「PCで確認して」の印を付けない | 同上 |
| 中2 | 窓：答えられるとして紐付けていない確認にも答える | vitest「文を切った許可には…窓が答えない…」 |
| 中3 | 開発用の情報に PC の公開鍵を入れない | `dev_info_has_what_the_device_needs_and_no_secret` |
| 中3 | 開発用の情報の書き先に相対の道も受ける | `gate_reads_the_dev_info_path_strictly` |
| 中3 | 開発用の情報を書かない | 通し試験 `e2e_the_device_finds_the_pc_and_share_from_the_dev_info` |
| 低1 | 文字の途中の ping で、組み立て中の文字を捨てる | `a_ping_between_text_fragments_keeps_the_text` |
| 低1 | 制御の枠を 1 通の上限に数える | `control_frames_do_not_count_toward_the_message_limit` |
| 低1 | 中継の close に close を返さない | `the_line_answers_a_relay_close_with_a_close` |
| 中1（二重） | 出来事を前の世代の購読へも送る（`emit` の宛先の絞り込み）**と**、送る直前の世代の確かめ（`pace`）を両方外す | `r38_an_ended_share_drops_its_queued_events_…` |

毒味で分かったこと（直した）：

- 「同じ札を2回通す」は、最初は落ちなかった。試験は返事のあとに 2 回目を確かめていて、そのときには札がもう消えていたため。返事の前の 2 回目も通らないことを足した。
- 「確かめで接続が生きているかを見ない」は、最初は単体の試験でも通し試験でも落ちなかった。切断は、その会話を見ているかの確かめ（`watches`）が先に止めていたため。ほかの確かめでは止まらない場面（中継が接続の番号を使い回し、別の端末が同じ会話を選んだ）を足した。
- `emit` の宛先の絞り込みだけを外しても、試験は落ちない。送る直前に `pace` が、前の世代の枠を捨てるため。2 つは二重の守りとして残し、両方を外すと落ちることを確かめた。

### UNIHUB の毎回の確かめと、段2の受け口（2026-12-23）

「毎回」が指すもの：本体の端末接続（段1）は、端末からの操作（見るだけで直前のまとめた確かめが効いているもの以外）のたびに、UNIHUB へ `check` を送る（`owned_link/port.rs` の `verify_grant` と要求の受け口）。UNIHUB の側（`unichat_unicrew_connect` の `check`。UNIHUB の 0761_unichat_unicrew.sql）が1回ごとに見ているのは次の4つで、契約（RUNner の判定）は入っていない。

| 区分 | UNIHUB が毎回見ているもの |
|---|---|
| 認証 | 見る側の UNIHUB のログイン（auth.sessions の期限）。引き継ぎ先の PC の登録は、PC から PC への許可（`peer_id` のあるもの）だけ |
| 権限 | 許可が `active`・閲覧／操作の別が同じ・PC が当てはめている組織の制限がいまの制限と同じ。`remote` が `control` であることは閲覧以外の許可だけ。招待客の許可は、さらに `outside` が `true` で、`allow` と `check` だけ |
| 失効 | 許可が取り消されていない・期限（最長30分）の内・PC の世代が同じ |
| PC の線 | PC の登録が `live` で、45 秒以内に声が届いている |

段2の承認済みの設計（作業中の 20261221_設計_UNICREW端末接続とRUNner利用特典.md の 8章）は、この「操作ごとに UNIHUB へ聞く」を使わず（照会の費用がかかるため。2026-12-18 の費用の見直し）、次の4つで置き換える。契約は 7-3 のとおり新しい接続だけに効き、操作ごとには見ない。

| 区分 | 段2の設計 | いまの段2（開発用の門の内側） |
|---|---|---|
| 認証 | 端末は初回だけ UNIHUB のログイン＋パスキーで登録。札（5〜10分・管理が署名）を同じ接続のまま取り替える。ログインが切れれば札が出ず、期限で止まる | 端末の登録は環境変数、札は手元の中継が出す。中継は端末からの1通ごとに札の期限を見て、切れていれば閉じる（relay.mjs）。**（足した）PC も札を自分で確かめる**：署名（EdDSA）・宛先の中継・期限・世代・端末の番号。同じ接続のまま札を取り替えて期限を延ばす（下の「段2の部品を手元で本物の形にする」） |
| 権限 | 組織の制限は UNIHUB が正本で、本人の部屋へ写して PC に押す | 本体の照会（段1の `pulse`）で受けた制限を窓が紐付けに入れ、命令を入れる直前の確かめ（`claim`）で見る。**（足した）** 偽の UNIHUB が署名した `limits` を本人の部屋から PC へ押す |
| 失効 | 本人の部屋が失効の世代を上げ、PC と中継へ押す。PC はその端末の鍵を捨てる | **（足した）本人の部屋の取り消しの受け口**：中継の線で `{t:"revoke", seq, device}` を受け、PC が鍵を捨てて接続を閉じる。PC の前の取り消し・サインアウトは前から届いている |
| PC の線 | PC と本人の部屋の待機の線が20秒切れたら、遠隔の命令を受けない | 手元の中継の ping の返事を本人の部屋の線の代わりにして、命令を受ける前と `claim` で見る（前から） |

足したもの（費用0・手元だけ・既存の承認の範囲）：

- `RemotePc::owner_revoke(seq, device)`：本人の部屋の番号 `seq` は増えるだけ。いまの番号以下は流し直しとして当てはめない（全部の取り消しの流し直しで、あとから登録した端末を消さない）。失効の世代は PC の側で1つ上げる（PC の前の取り消しで世代が先に進んでいても、本人の部屋の新しい取り消しを捨てない）。
- 線（`line.rs`）：`revoke` を受けたら当てはめ、許した端末の一覧を中継へ渡し直す。番号の無いものは数えるだけで当てはめない。端末の番号の形が違うときは全部を取り消す（広げない側）。つなぎ直すときの名乗りに、受けた番号（`owner_seq`）を入れる。
- 手元の中継（模擬の本人の部屋）：`ownerRevoke`（その端末・全部）と、形をそのまま渡す `ownerRaw`（試験だけ）。PC が線に居ない間の取り消しは控えておき、PC が名乗った番号より新しいものだけを、つなぎ直したときに渡し、中継の側の一覧にも当てはめる。
- 試験：Rust `owner_room_revocation_is_numbered_and_never_replayed`（PC の前の取り消しとの重なりはここで見る）、通し試験 `e2e_the_owner_room_revocation_reaches_the_pc_and_is_not_replayed`（線・中継・流し直し・範囲の外の番号・つなぎ直しの名乗り）、node「本人の部屋からの取り消し…」。
- 結果：cargo --lib 853 合格・43 除外、通し試験 9 合格、node の中継の試験 15 合格。毒味（memjob uc388P・uc387P。守りを1か所外して流し、戻したあとは3ファイルの sha256 が元と同じことを確かめた）は4本とも落ちた：route（線が `revoke` を受けない）＝通し試験が「PC の失効の世代が上がらない」で落ちる／seq（番号で流し直しを見分けない）＝Rust と通し試験の両方／gen（本人の部屋の番号を PC の世代に使う）＝Rust／resend（線が無い間の取り消しをつなぎ直しで渡さない）＝node。
- 中継は、世代が上がると古い世代の札の接続も閉じる（前からの決まり）。本人の部屋の1台の取り消しでも、ほかの端末は札を取り直してつなぎ直す（閉じる理由は `old_gen`。2026-12-28 までは取り消しと同じ `revoked` で、ほかの端末もそこで終わっていた）。

r45（Codex・d1bff4f5）の照合への直し：

| 指摘 | 直し | 確かめ |
|---|---|---|
| 中1 PC が取り消しを当てはめる前に渡した端末の一覧で、中継の一覧に取り消した端末が戻る | PC は一覧に当てはめ済みの番号（`owner_seq`）を付ける。中継は、それより新しい本人の部屋の取り消しを重ねてから一覧を使う。番号の無い一覧は、何も当てはめていない側に倒す | node「PC が本人の部屋の取り消しを当てはめる前に渡した一覧でも…」 |
| 中3 窓の確かめ（`Ctl::Check`）と、中継から届いた取り消し・切断が同時に待っているとき、確かめが先に通りうる | 確かめの前に、中継から届いている分を先に当てはめる（`run_line`）。境界：PC が取り消しを当てはめる前に通った確かめの命令は会話に入る（段1で UNIHUB が通したあとに取り消された命令と同じ）。当てはめたあとの確かめは通らない | 既存の通し試験・Rust 試験（取り消したあとの確かめは通らない） |
| 中4 切れた接続の命令が、同じ端末が同じ接続の番号で開き直した接続で通りうる（この直しの前から） | 窓へ渡した命令を、接続を開いた順の番号（`Conn::opened`）に結び付け、開き直した接続では通さない | Rust `r38_stop_does_not_enter_the_conversation_after_the_device_is_gone` に「同じ端末が同じ接続の番号で開き直した」を足した |
| 中5 番号の範囲が PC（u64）と中継（JavaScript の安全な整数）で違う | PC も安全な整数の範囲だけを当てはめる（範囲の外は数えるだけで、番号を進めない） | 通し試験（2^53 の番号を渡しても世代が上がらず、あとの全部の取り消しは当てはまる） |
| 中2 手元の中継を起動し直すと、届けていない取り消しと番号が消える | 直さない（試験用の模擬。起動のたびに札の鍵も作り直すので、前の札では PC が名乗れない）。本番の本人の部屋は、番号と届けていない取り消しを残す必要がある（下の「まだ無いもの」） | ― |
| 低6 線が無い間の全部の取り消しは、当てはめた時点の全部（そのあいだに登録した端末も）を消す | 直さない（いまの配線に `Ctl::Register` を送る所は無い）。全部＝当てはめた時点の全部、と決める | ― |
| 低7 段1の表の条件の掛かり方 | 表を直した | ― |
| 低8 試験の件数と確かめた範囲 | 通し試験の件数のうち1件は手で動かす `dev_device`（環境変数が無ければすぐ終わる）。つなぎ直しの名乗りの番号は、中継が観測した値（`ownerState`）で見るようにした | 通し試験・node |

r45 の直しの結果（memjob uc389）：cargo --lib 853 合格・43 除外、通し試験 9 合格、node の中継の試験 16 合格。毒味は8本とも落ち、戻したあとは sha256 が元と同じことを確かめた：route・seq・gen（上と同じ）／opened（命令を接続の開き直しに結び付けない）＝Rust「同じ端末が同じ接続の番号で開き直した」／range（PC が安全な整数の外の番号を当てはめる）＝通し試験／hello（つなぎ直しの名乗りに当てはめた番号を載せない）＝通し試験／resend＝node／overlay（PC の一覧に取り消しを重ねない）＝node の r45 の試験。中3（確かめの前に届いている分を当てはめる）は、同時に待つ順番を試験で作れないので、決まった形で落ちる試験は無い（毒味もしていない）。

r46（Codex・9f867e71 の直しの照合）への直し：

| 指摘 | 直し | 確かめ |
|---|---|---|
| 中1 確かめの前に当てはめるとき、線の読み手が終わっていても確かめに進む | 読み手が終わっていて待つ分も無ければ、確かめを通さずに線を失ったとして終える（`reader.recv()` が終わりを返したときと同じ） | 決まった形で落ちる試験は無い（中3 と同じ理由） |
| 中2 受け続けると、確かめに進めない | 当てはめるのは、確かめを選んだ時点で待っていた分（`reader.len()`）だけにする。当てはめの中の書き込みは、ふだんの受け取りと同じ待ち方 | 同上 |
| 低3 当てはめ済みの取り消しまで重ねる退行・PC が一覧に番号を載せない退行を見逃す | node：取り消したあとに PC が登録し直した端末が、番号つきの一覧でつながることを見る。通し試験：PC が当てはめたあとの一覧で渡した番号（中継の `ownerState().listed`）を見る | 毒味 reapply・listed |
| 低4 当てはめを外しても試験が落ちない | 直さない（線の読み手と窓の確かめを同時に待たせる形を試験で作れない）。この表と上に、試験の無い所として残す | ― |
| 要確認 番号の書き方（`1.0`・`1e0`）を中継は 1 と読み、PC は捨てる | 直さない。PC へ番号を渡すのは中継だけで、中継は整数で書く。本番の本人の部屋も整数で書くこと | ― |

r46 の直しの結果（memjob uc391）：cargo --lib 853 合格・43 除外、通し試験 9 合格、node 16 合格。毒味 reapply＝node の r45 の試験が落ちる／listed＝通し試験が `listed` 0 で落ちる。どちらも戻したあと sha256 が元と同じ。

この段の「まだ無いもの」のうち、手元で作れる部品（署名の札と取り替え・PC が札を確かめること・取り消しの台帳を残すこと・組織の制限・端末の登録の受け口）は、下の「段2の部品を手元で本物の形にする」で足した。本番の段に残るものはその節の終わりにまとめた。

### 段2の部品を手元で本物の形にする（署名の札・取り消しの台帳・組織の制限・端末の登録・2026-12-23）

費用 0・手元だけ。本番の鍵を作る・配る、契約、公開（デプロイ）、有料の呼び出しはしていない（別の段）。暗号は標準の形と既存の道具だけを使い、自分で作った方式は無い。

札の形（Node と Rust で同じもの）：

- JWS の compact 形式（RFC 7515）＋ EdDSA／Ed25519（RFC 8037）。頭は `{"alg":"EdDSA","kid":…,"typ":"uc-ticket"}`。中身は `pc`・`relay`・`device`・`gen`（0 以上の安全な整数）・`exp`（ミリ秒）・PC 用だけ `role:"pc"`。長さは 2048 字まで。
- 署名と確かめは既存の道具：Node は `node:crypto`、Rust は `ring`（前から入っている）。`alg` が EdDSA 以外（`none`・HS256 など）・`typ` が違う・知らない `kid`・3 つに分かれていない・中身の差し替えは、全部通さない。
- 信頼の一覧は JWKS（`kty:"OKP"`・`crv:"Ed25519"`・`kid`・`x`）。同じ `kid` が 2 つあれば、その `kid` は使わない（ほかの `kid` は使う）。
- 共通の試験ベクトル `scripts/remote-relay/ticket-vectors.json`（決まった種から作る。`node scripts/remote-relay/ticket-vectors.mjs --write` で作り直しても同じ中身）：札 16 件・本人の部屋の知らせ 7 件。Node（`relay.test.mjs`）と Rust（`ticket.rs`）が同じファイルを読み、同じ答えになることを見る。

鍵の取り替えの約束（`ticket.mjs` の `makeKeyRing`）：

1. `prepare`：次の鍵を一覧に足す（まだ署名には使わない）。
2. 確かめる側（中継・PC）が新しい一覧を受け取る。
3. `promote`：次の鍵で署名を始め、前の鍵は「退いた鍵」として一覧に残す。
4. 退いた鍵は「退いた時刻＋札の最長の期限＋ずれ 30 秒」を過ぎたら `prune` で一覧から外す。札の期限は最長 10 分（PC の札も同じ）に切り詰めるので、取り替えの前に出た札もこの間は通り、そのあとは通らない。

信頼の一覧は中継の線では渡さない（中継が一覧を差し替えれば、偽の札を通せてしまうため）。PC は本体から `Ctl::Trust` で受け取る。開発用の版では `UNICREW_REMOTE_RELAY_DEV_TRUST`、本番では UNIHUB との別の HTTPS の線で受け取る想定（未実装）。

偽の UNIHUB（`scripts/remote-relay/hub.mjs`）：

- 札を出す（端末用・PC 用）・鍵を取り替える・本人の部屋の台帳を持つ。鍵はメモリの中だけで、ファイルに書かない。
- 台帳は PC ごとに `{seq, applied, log, enrolls}`。`UC_HUB_STORE` を付けるとファイルに残し、一時ファイルに書いてから名前を替える（途中で落ちても半端なファイルを残さない）。読めないファイルは `.broken-<時刻>` に名前を替えて、空から始める。
- 本人の部屋から PC への知らせ（取り消し `revoke`・組織の制限 `limits`・端末の登録 `enroll`）は 1 本の番号で数え、全部に署名（`typ:"uc-owner"`、中に `pc` を入れる）を付ける。PC は署名の中身だけを使い、署名の外の値は見ない。
- 台帳は PC ごとに 1000 件まで残す。外した分より前しか当てはめていない PC には、先に「全部の取り消し」を渡す（取り消しを取りこぼすより、全部を消す側に倒す）。
- 組織の制限で `remote:false` にすると `control` も `false` にする。端末の登録は 1 日 20 件まで（それより多いと `too_many_today`）。鍵の形が違えば `bad_key`。
- 中継（`relay.mjs`）は偽の UNIHUB を使って札を確かめ、PC の札の期限が過ぎた線を `4001 expired` で閉じる。期限の過ぎた部屋には端末を入れない。

PC の側（Rust）：

- `ticket.rs`：信頼の一覧の読み方・JWS の確かめ・札の中身（`Claims`）・本人の部屋の知らせの確かめ（`verify_owner`。`pc` が自分でなければ捨てる）。
- `line.rs`：端末が開いたら、PC も札を自分で確かめる（署名・宛先の中継・期限・世代・端末の番号・PC 用の札でないこと）。期限切れは `expired`、古い世代は、許可の残る端末なら `old_gen`・外した端末なら `revoked`、それ以外は `bad_ticket` で閉じる。同じ接続のまま新しい札を受けたら確かめて期限を延ばす（通らない札では延ばさない）。期限の過ぎた接続は、次の 1 通を読む前に閉じる。
- 本人の部屋の知らせは署名が通ったものだけを当てはめ、通らないものは数える（`owner_refused`）。
- 組織の制限（`pc.rs` の `OrgLimits`）：`remote:false` で全部の接続を閉じ、新しい接続も入れない。`control:false` で操作の命令を見るだけに倒し、`claim` も通さない。取り消しと同じ番号の流れなので、古い番号の流し直しでは戻らない。
- 端末の登録：本人の部屋から届いた登録は「PC の前の人が認めるのを待つ」列に入る（16 件まで）。認めたら、本人の部屋が選んだ見る／操作の別のまま許す（`approve_enroll`）。

「既に届いた取り消しを当てはめてから判定する」の試験（r45 中3・r46 中1・中2・低4 で試験が無かった所）：

- 同時に起きる競争を狙わず、入る順を決めて作った。線の読み手（中継から届いた分）に、取り消しを先に入れておき、そのあとで窓の確かめ（`Ctl::Check`）を渡す。`on_ctl` は確かめの前に、そのとき待っていた分だけを当てはめる。
- Rust `a_revocation_that_already_arrived_is_applied_before_the_window_check`：①待つ分が無い→確かめは通る、②署名のある取り消しが待っている→確かめは通らず、世代が 1 上がる、③読み手が終わっている→線を失ったとして終え（`End::Lost`）、確かめの返事は送らない。
- これで r46 の低4（当てはめを外しても試験が落ちない）を閉じた。毒味 r_drain・r_closed で、それぞれ②・③が落ちることを確かめた（下）。

Mutex（`AGENTS.md` の「`tokio::sync::Mutex` 必須（std 版は NG、`!Send` 制約）」との食い違い）：

| 場所 | いまの錠 | 錠を持つ間 | tokio の錠に替えたときの影響 |
|---|---|---|---|
| `app.rs` の `Live.owner`（本体が共有している会話） | std | 同期の関数の中だけ（`share`・`owner_*`）。`.await` をまたがない | 同期の Tauri の命令から呼ぶので `blocking_lock` が要る。非同期の中から呼ぶと止まって落ちる |
| `window.rs` の `Bindings`（会話の紐付け） | std | 同期の関数の中だけ（`set`・`is_bound`・`gen` ほか）。`.await` をまたがない | 線の非同期の処理と同期の命令の両方から呼ぶので、片方は必ず `blocking_lock` になり、非同期の側から呼べば落ちる |
| `entitlement.rs` の判定の材料 | std | 値を写すだけ | 同上 |

- このルールの理由（`!Send`）は「錠を持ったまま `.await` すると、その非同期の処理を別のスレッドへ渡せない」こと。上の 3 つはどれも `.await` をまたがないので、いまはこの問題が起きない。`cargo clippy --lib -- -A clippy::all -W clippy::await_holding_lock -W clippy::await_holding_refcell_ref`（錠を持ったまま `.await` する所を探す）をクレート全体に掛けて、指摘 0（memjob uc415C）。毒味（uc416C）：`remote_relay_check` で錠を持ったまま `.await` させると、clippy より先にコンパイルが止まる（Tauri の非同期の命令は `Send` でないと通らない）。戻したあとは sha256 が元と同じ。
- 段2の新しい部品（`ticket.rs`・`line.rs`・`pc.rs` の足した所）は錠を使わない（状態は線の処理が 1 本で持つ）。
- 既存の 3 つは替えない（替えると上の表のとおり落ちる所ができる）。リポジトリ全体では std の錠が 56 ファイル、tokio の錠が 36 ファイル（2026-12-23 数えた）。ルールの書き方を「`.await` をまたいで持つ錠は tokio の錠」に直すかは、メンテナが決める。

開発用の値：`UNICREW_REMOTE_RELAY_DEV_TRUST`（PC の信頼の一覧。JWKS の JSON をそのまま）。手元の中継は `UC_HUB_STORE`（台帳のファイル）・`UC_MAX_TTL_MS`（札の最長の期限）。中継の操作に `jwks`・`setLimits`・`enroll`・`ownerSigned`・`rotatePrepare`・`rotatePromote`・`rotatePrune`・`hubState` を足した。

確かめたこと（memjob）：node の中継の試験 23 合格（uc406N）、cargo --lib 859 合格・46 除外（uc412R）、通し試験 12 合格（uc413X。足したのは「PC が端末の札を自分で確かめ、同じ接続のまま取り替える」「署名の鍵を信頼していない PC は新しい一覧を受けるまで何も開かない」「組織の制限と端末の登録が本人の部屋から署名つきで届く」の 3 件）。

毒味（memjob uc414P。守りを 1 つずつ外して流し、戻したあとは 6 ファイルの sha256 が元と同じことを確かめた）：

| 毒味 | 外した守り | 落ちた試験 |
|---|---|---|
| n_kid | Node：`kid` で鍵を選ばず、一覧の最初の鍵で確かめる | node「鍵の取り替え…」・共通の試験ベクトル |
| n_sig | Node：署名を確かめない | node「札：偽物…」・「同じ接続のまま札を取り替える」・共通の試験ベクトル |
| n_swapdev | 中継：取り替えの札が同じ端末かを見ない | node「同じ接続のまま札を取り替える」 |
| n_roomexp | 中継：PC の札の期限が過ぎた部屋にも端末を入れる | node「PC の札にも期限がある」 |
| n_save | 偽の UNIHUB：台帳を保存しない | node「本人の部屋の台帳はファイルに残る」 |
| n_bump | 偽の UNIHUB：PC が台帳より新しい番号を名乗っても、その先から数えない | node「端末の登録は1日の上限まで…」 |
| n_floor | 偽の UNIHUB：台帳から外した分より前しか当てはめていない PC に全部の取り消しを渡さない | 同上 |
| r_open | PC：端末の札を確かめない | 通し試験「PC が端末の札を自分で確かめ…」「署名の鍵を信頼していない PC は…」 |
| r_dev | PC：札の端末が開く端末と同じかを見ない | 通し試験「PC が端末の札を自分で確かめ…」 |
| r_owner | PC：本人の部屋の知らせの署名を見ない（外側の値を使う） | 通し試験「組織の制限と端末の登録…」「本人の部屋の取り消し…」 |
| r_exp | PC：札の期限を過ぎた接続の中身も受ける | Rust `a_connection_whose_ticket_has_expired_is_closed_before_its_data_is_read` |
| r_control | PC：組織が操作を止めても命令を通す | Rust `org_limits_from_the_owner_room_narrow_and_share_one_number_with_revocations` |
| r_remote | PC：組織が遠隔を止めても接続を開く | 同上 |
| r_pending | PC：待っていない端末も許す | Rust `an_enrolled_device_waits_for_the_person_at_the_pc_and_keeps_the_access_the_owner_room_chose` |
| r_drain | PC：確かめの前に、届いている取り消しを当てはめない | Rust `a_revocation_that_already_arrived_is_applied_before_the_window_check` |
| r_closed | PC：読み手が終わっていても確かめる | 同上 |
| r_typ | PC：札の型（`typ`）を見ない（札を本人の部屋の知らせとして使える） | Rust 共通の試験ベクトル |
| r_dup | PC：同じ `kid` が 2 つある一覧も使う | Rust `keys_of_the_wrong_shape_or_with_a_duplicate_kid_are_not_trusted` |

18 本とも落ちた（どれも試験が通らなかった）。

r47（Codex・未コミットの差分の照合。指摘 20 件＝高4・中10・低5・要確認1）への直し。メンテナの方針（2026-12-24「普通に使ってて起こらない問題は直さなくていい」）で、ふだんの使い方で起きるものだけを直した：

| 指摘 | 直し | 確かめ |
|---|---|---|
| 高1 端末の札が切れたあとでも、窓が待っている命令の確かめが通る | 確かめ（`claim`）で、命令を出した接続の札の期限もいまの時刻で見る | Rust `a_device_that_only_watches_stops_getting_events_when_its_ticket_expires`・毒味 claim |
| 高2 端末が何も送らずに見ているだけだと、札が切れても出来事が届き続ける（ログインが切れても止まらない） | PC：出来事を送る前と、札の期限の時刻（次に起きる時に入れた）に、期限の過ぎた接続を閉じる。中継：PC からの中身を、期限の過ぎた端末へは渡さずに閉じる | 同上・node「見ているだけの端末も…」・毒味 emit・sweep・relay |
| 中4 PC が、期限の過ぎた接続の札を取り替えで延ばす | 期限の過ぎた接続は延ばさずに閉じる | 同上・毒味 swap |
| 中5 取り消したあとに、前から待っていた登録を PC の前で許せる | 取り消しで、その端末の待っている登録を外す（全部の取り消しは全部外す） | Rust `a_revocation_also_drops_the_enrollment_that_was_waiting`・毒味 enroll |
| 低 鍵を外したあとの試験のコメントが、実際の入力と違う | コメントを実際（期限より先に知らない鍵で断る）に合わせた | ― |
| 低 文書の「同じ kid は一覧ごと読まない」が実装と違う | 文書を実装（その kid だけ使わない）に合わせた | ― |

直さなかったもの（ふだんの使い方では起きない。発行するのは自分たちの道具で、偽の UNIHUB は試験用）：`crit` を見ない・Node の base64url と UTF-8 の読み方が緩い・`role` と整数の書き方の差（中・低。発行側は決まった形しか出さない）／本人の部屋の知らせを途中で落としたとき（高3。同じ線で順に届き、鍵の取り替えは先に一覧を配る約束）／台帳の 1000 件の上限で組織の制限が消える（高4。1 台の PC に 1000 件を超える知らせが要る。本番の UNIHUB の台帳では、現在の制限を必ず残すこと）／PC の札の期限で中継が上りを止めない・`Ctl::PcTicket` の断られた札の扱い（中。PC の札を取り替える元がまだ無い）／承認が表示した時の範囲に結び付かない（中。認める画面がまだ無い）／`ack` が台帳の番号を越える・構造の壊れた台帳・保存に失敗したときのメモリ（中。偽の UNIHUB の試験用の作り）／登録の鍵の形の確かめが PC より緩い（低）／`alg`・`typ` の不正な札の試験が署名で先に落ちる（低）／既存の接続の世代を PC でも見るか（要確認。中継が閉じる）。

r47 の直しの結果（memjob uc417・uc418）：node の中継の試験 24 合格、cargo `remote_relay` 79 合格・12 除外、通し試験 12 合格。毒味 6 本（relay・emit・sweep・claim・swap・enroll）とも落ち、戻したあとは 3 ファイルの sha256 が元と同じ。

r48（Codex・r47 の直しの照合。指摘 6 件＝中3・低3）：ふだんの使い方で起きる道として、通し試験を直した（見ているだけの端末が、何も送らなくても札の期限で閉じることを、PC の線の処理の時計で確かめる。`e2e_the_pc_checks_device_tickets_itself…`。毒味 sweep＝PC の期限の時刻の閉じ方を外す、で落ちる。memjob uc420）。直さなかったもの（まれな競合。メンテナ 2026-12-24「まれならいいよ直さなくて」）。既知の制限として、起きる条件と影響を残す：

| 起きる条件 | 影響 | いまの守り・残る差 |
|---|---|---|
| 同じ端末が同じ接続の番号でつなぎ直した直後に、PC が前の接続の期限切れで閉じる知らせを出し、中継の側で新しい接続とすれ違う（スリープ明けのつなぎ直しが、ちょうど前の札の期限の時刻に重なったとき） | 新しい接続が `expired` で切れる。端末はもう一度つなぎ直せば入れる（権限は広がらない） | 中継は接続を番号だけで見分ける。接続ごとの番号（開いた回）を中継と PC の close に載せていない |
| 端末が札を取り替え、中継が「成功」を返したあと、PC に取り替えが届く前に前の札の期限の時刻が来る（期限の間際に取り替え、通信が遅れたとき） | 「取り替えた」と受けた直後に切れる。つなぎ直しが要る（権限は広がらない） | 中継は PC の当てはめを待たずに成功を返す |
| 期限の内に受けた resume の返事・命令の結果が送り待ちになり、PC の期限の時刻の処理より先に送り出される | 期限を過ぎた端末へ、その 1 通が届きうる | PC は `emit` と期限の時刻に閉じるが、送り待ち（`pace`）から出すときは期限を見ない。**中継が下りで期限を見て止める**（中継の時計で過ぎていれば渡さずに閉じる）。中継の時計が PC より遅れているときだけ、その差のあいだ届く |
| 期限で閉じた接続から、窓がまだ確かめていない命令が残る | その命令は最長 8 秒（命令の返事の期限）まで待ち枠（8 件）を占める。そのあいだ同じ命令を送り直すと `unknown` | 8 秒で必ず終わる（有界）。確かめは接続が無いので通らない（実行されない） |
| 中継の 1 台 8 本の上限に、期限が過ぎて何も送っていない接続が残っている | 9 本目の新しい接続が `too_many` で断られる | PC が期限の時刻に閉じると中継から外れる。PC の線が遅れている間だけ枠に残る |

本番の段に残るもの（別の判断・別の段）：本番の鍵を作る・保管する・配る（UNIHUB 側）・PC へ信頼の一覧を届ける HTTPS の線・UNIHUB の本物の台帳と取り消しの出し方・Workers の契約と公開・端末の登録のログイン＋パスキー・PC の札の送り元を UNIHUB の線にすること（いまは開発用のファイル。下の「残りの3件」）・残した状態の置き場所を本番の保存先にすること（いまは開発用の環境変数の道）・PC の鍵を起動し直しても残すこと（下の「分かっている残り」）。

### 残りの3件：登録を認める画面・PC の札の送り元・当てはめた番号を残す（2026-12-24）

開発用の門の内側だけ（配布版では動かない）。**この 3 件ができたのは、開発用の門の内側での話で、配布版の端末の機能が完成したのではない**（相手側の UNIHUB の管理・本人の部屋・本番の中継・スマホ側の画面が残っている）。費用 0・手元だけ。本番の鍵・契約・公開はしていない。札の確かめは前からの `ticket.rs` をそのまま使い、足した暗号の方式は無い。

**1. 当てはめた番号を、起動し直しても残す**（`pc.rs` の `OwnerState`、`line.rs` の `load_owner_state`・`save_owner_state`・`Driver::persist`）

- 残すもの：`{v:1, pc, owner_seq, gen, limits, enrolls, devices}`。端末の公開鍵と、見る／操作の別だけ。秘密（PC の鍵・札）は入れない。
- 置き場所：開発用の `UNICREW_REMOTE_RELAY_DEV_STATE`（絶対の道・`.json`。道の決まりは `_INFO` と同じで、合わなければ門を開けない）。付けなければ、アプリ専用フォルダの `remote-relay/state-<PC の番号>.json` に残す（2026-12-24 から。それまでは、付けなければ残さなかった。アプリ専用フォルダが分からないときだけ残さない）。
- 残す時：線の処理の 1 周ごとに、前に残したものと比べ、変わっていれば書く（一時ファイルに書いてから名前を替える）。線が切れているあいだと、止めるときにも書く。
- 読む時：起動のとき、環境変数の端末を登録する前に読む。番号（`owner_seq`）と世代（`gen`）は大きい方を取り、組織の制限・待っている登録・許した端末を戻す。
- 前後関係：取り消し・組織の制限・端末の登録は 1 本の番号で数えるので、残した番号より古い知らせを流し直されても当てはめない（起動し直す前と同じ扱い）。偽の UNIHUB は、PC が名乗った番号の次から渡す。
- 使わない場合（0 から始める）：ファイルが無い・64KB を超える・JSON でない・`v` が 1 でない・別の PC の番号・番号が安全な整数の外・鍵の形が違う・見る／操作の別が知らない値・端末が 64 台を超える・待っている登録が 16 件を超える。0 から始めた PC には、台帳が最初から渡し直す（台帳から外した分より前の PC には「全部の取り消し」が先に来る＝広げない側）。
- 残せなかった時：前のファイルを消す。古い状態のまま起動すると、そのあとに届いた取り消し・PC の前で取り消した端末が戻るため。消せれば次の起動は 0 から（上と同じで広げない側）。消すこともできなければ `state_stale` を立てる。失敗の数は `state_save_failed`。次の 1 周でもう一度書く。この 2 つは数えるだけで、画面には出していない。

**2. PC の札の送り元**（`line.rs` の `read_pc_ticket`・`pc_ticket_ok`・`offer_pc_ticket`・`poll_pc_ticket`・`refresh_pc_ticket_for_register`）

- PC の札は最長 10 分で切れる。これまでは受け口（`Ctl::PcTicket`）だけで、新しい札を送る所が無かった（切れると中継が PC の線を閉じ、同じ札ではつなぎ直せない）。
- 送り元：開発用の `UNICREW_REMOTE_RELAY_DEV_TICKET_FILE`（絶対の道・`.json`。中身は `{"ticket": …}`、8KB まで）。本番では UNIHUB との別の HTTPS の線（未実装）が代わる。線の処理が 20 秒ごとに読む。
- 確かめてから使う：新しい札は、まず PC が自分で確かめる（署名・PC 用の札・自分の PC の番号・期限の内・いまの札と同じ中継）。通らない札は中継へ送らずに数える（`pc_ticket_refused`）。通った札は線のまま中継へ渡し、中継が `ok:true` を返してから「いまの札」にする（`pc_ticket_swapped`）。中継が断ったら、前の札のまま。
- つなぎ直す前（線が無いとき）にも送り元を読み、確かめを通れば、その札で名乗る。起動し直したときに環境変数の札が切れていても、送り元の札でつながる。
- 本体からの `Ctl::PcTicket` も同じ確かめを通す（確かめずに中継へ渡す道は無い）。
- 手元の中継（`relay-server.mjs`）：`UC_PC_TICKET_FILE`（書く先）・`UC_PC_TICKET_PC`（既定 `pc-dev`）・`UC_PC_TICKET_TTL_MS`（既定 5 分。`UC_MAX_TTL_MS` まで）。起動のときと期限の半分ごとに、一時ファイルに書いてから名前を替える。

**3. PC の前で登録を認める画面と、組織の制限の表示**（`app.rs` の `remote_relay_owner_view`・`remote_relay_approve`、`components/DeviceRelayOwner.tsx`）

- Tauri の命令は 2 つ。`remote_relay_owner_view`＝待っている端末（公開鍵・端末の番号・見る／操作の別）と組織の制限。`remote_relay_approve(key, allow)`＝許可（`allow:true`）か断る（`allow:false`＝`Ctl::Decline`。待っている一覧から外すだけ）。どちらもメインの窓からだけ・門が開いているときだけ通る。
- 画面は、端末の画面（`DevicesPanel`）の中。`remote_relay_status` が `active` のときだけ、5 秒ごとに読む（門が閉じていれば、何も読まず何も出さない）。
- 待っている端末があるあいだ、右下に「許可を待っている端末があります」のボタンを出す。開くと、端末の番号・できること（見るだけ／操作）・「断る」「許可」。
- 「許可」は、端末の番号とできることを書いた確認の窓で、もう一度「許可」を選んだときだけ Rust へ渡す（自動では許可しない）。許す範囲は本人の部屋が決めたままで、画面からは広げられない。
- 押すまでのあいだに取り消された・もう答えていた登録は、Rust が `false` を返し、「この端末の登録は、もうありません」と出す。
- 組織の制限：遠隔を止めていれば「ほかの端末とは共有できません。」、操作を止めていれば「ほかの端末では見ることだけができます。」（文言は前からある UNIHUB の制限と同じ）。

確かめたこと（memjob。足した試験）：

- Rust `the_owner_order_survives_a_restart_together_with_limits_enrollments_and_devices`：残した状態を別の PC 役に戻すと、番号・世代・制限・待っている登録・許した端末が同じで、残した番号より古い知らせを当てはめない。別の PC の番号・`v` 違い・範囲外の値は読まない。
- Rust `when_the_owner_state_cannot_be_saved_the_old_file_is_removed`：書けたら一時ファイルは残らない。書けない道では前のファイルが消え、消せたことを返す。壊れたファイルは読まない。
- Rust `a_new_pc_ticket_is_checked_by_the_pc_and_used_only_after_the_relay_accepts_it`：偽の署名・端末用の札・別の PC・期限切れ・別の中継の札は中継へ送らない。通った札も、中継の `ok:true` までは「いまの札」にしない。
- 通し試験 `e2e_the_pc_refreshes_its_ticket_from_the_source_and_keeps_the_owner_order_across_restarts`：本物の線の処理と手元の中継で、①送り元の短い札に線のまま取り替わり、最初の札の期限を過ぎても線が続く、②PC 役を作り直しても（切れた札を渡しても）送り元の札でつながり、制限と許した端末が戻り、台帳は続きの番号から渡す。
- vitest `tests/device-relay-owner.test.tsx`（7 件）：門が閉じていれば何も読まない・待っている端末と制限が出る・許可は確認で「許可」を選んだときだけ渡す・断るは確認なしで渡す・もう無い登録の文言・右下のボタン。

毒味（memjob uc425P。守りを 1 つずつ外して流し、戻したあとは sha256 が元と同じ）：

| 毒味 | 外した守り | 落ちた試験 |
|---|---|---|
| limits | 戻すときに組織の制限を戻さない | Rust `the_owner_order_survives_a_restart…` |
| otherpc | 別の PC の状態も読む | 同上 |
| stale | 残せなかったとき、前のファイルを消さない | Rust `when_the_owner_state_cannot_be_saved…` |
| check | PC の札の候補を確かめずに中継へ渡す | Rust `a_new_pc_ticket_is_checked_by_the_pc…` |
| adopt | 中継の返事を待たずに「いまの札」にする | 同上 |
| confirm | 画面：確認を出さずに許可を渡す | vitest「許可は、番号とできることを確かめる画面で…」 |

6 本とも落ちた。

全体（memjob uc426。この 3 件を足したあと）：node の中継の試験 24 合格、通し試験 13 合格、cargo `--lib` 864 合格・47 除外、clippy（`await_holding_lock`）指摘 0、vitest 394 ファイル・3771 件 合格、tsc と eslint は指摘 0。

Mutex：この 3 件で足した所は錠を使っていない（状態は線の処理が 1 本で持ち、命令は `Ctl` と `oneshot` の返事で渡す）。前からの std の錠 3 つは触っていない。`AGENTS.md` の決まりの書き方（上の表）は、メンテナが決めるまで変えていない。

#### 実際の画面での通し（2026-12-24・Windows 11・手元だけ）

- 版：コミット b808ee26 の中身を、別の名前（`jp.unilinks.ucqa-s2`）・更新先なしに差し替えて作った開発用の版（`cargo build`。段2の門が開く）。保存先は QA 用のフォルダ（`USERPROFILE`・`APPDATA` などを QA 用に向けて起動。本物の利用者フォルダには何も作られなかった）。入っている UNICREW（2 つ）は止めず、通しの前後で pid と起動時刻が同じ。
- 相手：手元の中継（`relay-server.mjs`。`UC_HUB_STORE`・`UC_PC_TICKET_FILE`・`UC_PC_TICKET_TTL_MS=120000`）と、端末役（`dev_device` の `UC_DEV_CONNECT_ONLY=1`。合成の鍵 2 つ）。端末は環境変数では登録せず、登録を認める画面を通した。画面は CDP で押し、OS の確認の窓は窓の部品を読んで押した。

| 見たこと | 結果 |
|---|---|
| 起動 | `remote_relay_status` は `active`・`connected` とも true。待ちのボタンは出ない |
| 本人の部屋から登録（操作）を送る | 4.9 秒で右下に「許可を待っている端末があります」。開くと、端末の番号・「追加の依頼、停止、承認もできる」・「断る」「この端末を許可」 |
| 許可の前に端末がつなぐ | 断られる（`revoked`） |
| 「この端末を許可」を押す | 確認の窓に端末の番号とできることが出る。「取り消す」では登録されず、待ちのまま |
| もう一度押して、確認の窓で「この端末を許可」 | 待ちの一覧から消え、残した状態の `devices` に入る。端末がつながる |
| 組織の制限（操作を止める）を送る | 1.4 秒で「組織で決めた利用範囲／ほかの端末では見ることだけができます。」 |
| 2 台目の登録（見るだけ）を「断る」 | 確認の窓は出ずに一覧から消える。その端末はつながらない。1 台目はつながる |
| PC の札（期限 2 分） | 最初の札が切れて 209 秒たっても線は続く。中継の記録は、名乗り 1 回のあと、札の取り替えの `ok` が 60 秒ごと |
| 起動し直す（切れてから 643 秒たった札を渡して起動） | 送り元の札でつながる。制限の表示・許した端末・番号（3）が戻り、台帳からの流し直しは無い。PC の公開鍵は変わる。許した端末はつながり、断った端末はつながらない |
| 取り消してから起動し直す | 取り消した端末はつながらない。起動し直しても戻らない（世代 1・番号 4 のまま） |
| 残せないようにして（一時ファイルの場所をふさぐ）、制限を変える | 前の状態のファイルが消える。ふさぐのをやめると、22 秒以内に今の状態（番号 5）を書き直す |
| 状態のファイルが無いまま起動し直す（0 から） | 台帳が最初から流し直す。取り消した端末・断った端末はつながらない。断った登録は「待ち」に戻る（許可はされない） |
| 共有していない会話を `remote_relay_share` で直接渡す | 紐付かない（開発用の情報の `shares` は空のまま） |

- 中継の記録（通し全体）：PC の名乗り 4（起動 4 回）・札の取り替えの `ok` 15・端末の接続 3・断り 7（どれも `revoked`）。
- 外への通信：起動のたびの見張り（起動から十数回）で、UNICREW の本体からの外向きの接続は 0。WebView2 自身の Microsoft 宛て（443）だけ。
- 流していないこと：本物の共有（「試し方」の 4）と、共有中の会話を端末が見る・操作するところ。共有を始めるには UNIHUB へのサインインが要り（`startSharing` は、サインインが済んだ状態 `paired` のときだけ通る）、この通しではサインインをしていない。この道は、通し試験（窓の代わりの `FakeWindow`）と vitest で確かめている。
- 気づいて直したこと（16324fbe）：右下に出していた知らせのボタン（共有中・許可を待っている端末がある、など）が、窓の幅 900・1100・1400 で入力欄の「送る」「音声入力」「AI とモデルを選ぶ」に重なっていた（実測）。見出しの下の中央へ移し、直した版で幅 900・1100・1400・1920 の 4 つとも、押せる部品との重なり 0 を測った。押すと端末の画面が開く。
- 気づいたこと（直していない）：確認の窓は、最初から「この端末を許可」のボタンが選ばれている（確認の窓の部品の決まり。ほかの確認と同じ）。自動では許可されず、人が押すことが要る。
- **この通しは、開発用の門の内側の確かめ。配布版の端末の機能ができた、という意味ではない**（配布版では門が閉じていて動かない。配布版で動かすまでに残ることは、作業中の `20261224_台帳_UNICREW端末接続_配布までの残り.md`）。

### PC の鍵を OS の保管庫に置く（2026-12-24・開発用の門の内側）

端末は、登録のときに受け取った PC の公開鍵で PC を確かめる。起動のたびに鍵が変わると、起動し直すたびに端末の登録をやり直すことになるので、秘密鍵を OS の鍵の保管庫に置く（`src-tauri/src/remote_relay/keystore.rs`）。

- 置き場：既にある `keyring`（Windows の資格情報・macOS のキーチェーン・Linux の Secret Service）。サービス名は API キーと同じ `unicrew`、名前は `remote-relay-pc-key.<PC の番号>`（API キーの名前と重ならない）。ファイル・記録・画面・開発用の情報には出さない。
- 起動のとき：置いてあれば使う（`kept`）。無ければ作って置く（`new`）。
- 保管庫を読めない・中身の形が違う・置けないときは、置いてあるものに手を付けず、その起動だけの鍵で動かす（`temporary`。読めないだけで中身は残っているかもしれないので、上書きしない）。このとき標準エラーに1行出す。
- どれだったかは `remote_relay_status` の `pcKey` に入る（`kept`・`new`・`temporary`。値そのものは入らない）。画面にはまだ出していない。
- 公開鍵は、置いた秘密鍵から snow の同じ道具（`DefaultResolver` の X25519）で出す。自前の計算は足していない。
- これも開発用の門の内側だけで動く。配布版では線そのものを起動しないので、保管庫にも触れない。

確かめたこと（uc431。名前は memjob の状態ファイルの名前）：

- `remote_relay` の試験 88 件合格（うち `keystore` が 6 件：初回は作って置き次は同じ鍵／置いた秘密鍵から出した公開鍵が作ったときと同じ／読めないときは上書きしない・読めるようになれば元の鍵に戻る／形の違う中身は使わず上書きもしない／置けないときはその起動だけ／名前が PC ごとに分かれ API キーと重ならない）。
- 本物の Windows の保管庫で、置く→読む→同じ鍵→消す、を 1 回（`cargo test --lib remote_relay::keystore -- --ignored`。試験用の名前 `remote-relay-pc-key.selftest-only` だけを使い、最後に消す。ふだんの試験では動かない）。
- 毒味 3 つ（守りを外すと試験が落ちるか）：読めないときに上書きする→落ちる／置いてあっても作り直す→落ちる／形の違う中身を上書きする→落ちる。

- 実際の画面（QA 用の版・a130af91 を組み立てたもの・identifier `jp.unilinks.ucqa-s2`）で 2 回起動：1 回目 `pcKey: new`・線はつながる／止めて起動し直した 2 回目 `pcKey: kept`・開発用の情報の PC の公開鍵が 1 回目と同じ（前の版では起動のたびに変わっていた）。終わったあと、この通しで保管庫にできた `remote-relay-pc-key.pc-dev` は消した（残り 0）。配布版の UNICREW（pid 47320・46272）は起動の時刻が変わっていない。
- clippy（`await_holding_lock`）の警告 0。

確かめていないこと：`temporary` になる道を実際の画面で起こすこと（保管庫を読めない状態は手元で作っていない。メモリの置き場の試験で確かめた）。macOS・Linux の保管庫。保管庫が鍵を返すのに時間がかかるとき（起動の途中で待つ）。

### 残す状態の置き場所と、つなぎ直しのゆらぎ（2026-12-24・開発用の門の内側）

- 残す状態の置き場所（`app.rs` の `state_path`）：開発用の環境変数があればそれ。無ければアプリ専用フォルダの `remote-relay/state-<PC の番号>.json`。フォルダは起動のときに作る（作れなければ標準エラーに1行。残せないあいだの扱いはこれまでと同じ）。
- つなぎ直しのゆらぎ（`line.rs` の `jittered`）：間は「その半分から全部まで」。上限（30 秒）は超えない。乱数は OS のもの（`getrandom`。取れなければいちばん短い間）。
- 確かめたこと（uc433・uc434）：`remote_relay` の試験 90 件合格／通し試験 13 件合格／cargo --lib 全体 872 合格・48 除外／clippy（`await_holding_lock`）警告 0。毒味 3 つ：ゆらぎが全部より長くなる→落ちる／ゆらぎを足さない→落ちる／環境変数の置き場所を無視する→落ちる。戻したあとは sha256 が元と同じ。
- 確かめていないこと：環境変数を付けずに開発用の版を起動して、アプリ専用フォルダにファイルができるところ（置き場所を決める関数は試験した。フォルダを作る3行は実際の画面で流していない）。

### 中継への線を TLS でつなぐ部品（2026-12-24・まだどこからも呼ばれない）

本番の中継は `wss://`（TLS）なので、その部品を先に作った。**門にも配布版にもつないでいない**（本番の中継の名前の範囲が決まっていないため。開発用の門は、これまでどおり `ws://127.0.0.1` だけ）。

- 行き先の決まり（`dest.rs` の `parse_wss`）：`wss://<名前>[:<番号>]/pc` の形だけ（つなぐときは、この先に `/<自分の PC の番号>` を付ける。2026-12-24 から）。名前は、許可の一覧の名前そのものか、その下の名前だけ（似た名前・上の名前・番地の形・大文字・利用者の名前つき・問い合わせつきは受け付けない）。通ったものだけが `SecureDest` になり、`ws::connect_tls` は `SecureDest` しか受け取らない。
- 本番の名前の範囲（`dest::RELAY_HOSTS`）は空。決まるまで、本番の行き先は 1 つも作れない。
- TLS は rustls（`tokio-rustls`。reqwest が使っているものと同じ系統で、ロックの版はそのまま）に任せる。証明書と名前の確かめは外さない。管理経由では `dest::system_tls_config` が OS の信頼元を読み、試験では `dest::tls_config` に渡したものだけを使う。自前の暗号は足していない。
- 線（`line.rs`）：`LineConfig::secure` があれば TLS の行き先だけを使う（無ければ、これまでの 127.0.0.1）。握手・名乗り・枠の読み書きは同じ道具を通る（`ws.rs` の読む側・書く側を、線の種類によらない形にした）。
- 依存：`tokio-rustls` を直接の依存に足した（ロックには前からあった）。試験の相手役の証明書をその場で作るために、試験だけの依存 `rcgen` を足した（鍵をリポに置かないため）。ロックは 15 個の追加だけで、前からある版は変えていない（うち実際に組み立てるのは試験のときの rcgen と yasna。残りは rcgen の使っていない機能の分）。
- 確かめたこと（uc436R・uc437）：`remote_relay` の試験 100 件合格（行き先の決まり 5・TLS の線 4・線の名乗り 1 を含む）／通し試験 13 件合格／cargo --lib 全体 882 合格・48 除外／clippy（`await_holding_lock`）警告 0／配布の形の `cargo check --release` が通る。
  - TLS の線：握手して枠をやり取りできる／信頼の一覧に無い証明書の相手にはつながない（相手役は握手まで進まない）／証明書の名前が行き先と違う相手にはつながない／TLS でない相手にはつながらない。
  - 毒味 4 つ：範囲の確かめを「後ろが同じなら通す」にする→落ちる／番地の形を通す→落ちる／証明書の名前を行き先でなく決め打ちで確かめる→落ちる／TLS の行き先があっても平文でつなぐ→落ちる。戻したあとは sha256 が元と同じ。
- 決まっていないこと：本番の中継の名前の範囲／札の「行き先」（いまは中継の番号の文字列）と、つなぐ名前との照らし合わせ方／本番で信頼する証明書（OS の一覧にするか、決めた発行元だけにするか）。
- 確かめていないこと：本物の証明書（公開の発行元）を持つ相手／名前を引く所（試験は番地を直に指す）／macOS・Linux。

### 信頼の一覧と PC の札を HTTP で受け取る口（2026-12-24・開発用の門の内側）

これまで、信頼の一覧（札の署名を確かめる鍵）は起動のときの環境変数だけ、PC の札は手元のファイルだけから受けていた。決まった間で取りに行く口を足した（`src-tauri/src/remote_relay/feed.rs`）。

- 動き：60 秒ごと（毎回、その半分から全部までに揺らす）に、信頼の一覧 → PC の札の順で取りに行き、前と変わったものだけを線へ渡す（`Ctl::Trust`・`Ctl::PcTicket`）。確かめるのは線の側のまま（署名・PC の番号・行き先）。線が終われば、これも終わる。
- 取れない・番号が 200 でない・形が違う・鍵が 1 つも読めない一覧・札に使えない文字・64KB を超える返事は、何も渡さない（線は前の一覧・前の札のまま動く）。転送（リダイレクト）は追わない。プロキシは使わない。待つのは 10 秒まで。
- 行き先：開発用の門では `UNICREW_REMOTE_RELAY_DEV_HUB=http://127.0.0.1:<番号>` だけ（`localhost`・`https://`・ほかの番地・道つきは門を開けない）。`UNICREW_REMOTE_RELAY_DEV_HUB_TOKEN` は札を取るときの合い言葉（合成の値・任意）。HTTPS の行き先（`FeedBase::Secure`。`dest` の決まりを通った名前だけ）は部品と試験まで。**本番の管理（UNIHUB）にはつないでいない**。
- 手元の偽の管理：`scripts/remote-relay/relay.mjs` の HTTP の口（`UC_HUB_HTTP=1` のときだけ開く。既定は 404）。`GET /hub/jwks`＝信頼の一覧（公開鍵だけ）、`GET /hub/pc-ticket?pc=<PC の番号>`＝その PC の札（`UC_HUB_TOKEN` があれば `Authorization: Bearer` が要る）。
- **仮の形**：道の名前と、PC が自分を示す方法（合い言葉）は、手元の偽の管理との間だけの決まり。本番の管理の口と、PC のサインインとの結び付けは決まっていない。
- 確かめたこと（uc438・uc439）：`remote_relay` の試験 111 件合格（`feed` 10 件・門 1 件を含む）／通し試験 14 件合格（鍵を取り替えたあと、人が何も渡さなくても、取りに行く口だけで新しい一覧と PC の札が届き、端末がつながる）／node の中継の試験 25 件合格（HTTP の口 1 件を含む）。
  - `feed` の試験：手元から受け取る／HTTPS から受け取る／信頼していない証明書からは受け取らない／HTTPS の行き先に平文の相手がいても受け取らない／合い言葉が違えば札は受け取らない／転送は追わない／形の違う返事 7 種は受け取らない／相手がいなければ戻る／平文は 127.0.0.1 だけ／変わったものだけを一覧→札の順で渡し、線が終われば止まる。
- 毒味（uc439・11 本とも狙いどおり落ち、元に戻して全部合格）：
  - 転送を追うようにする →「転送は追わない」が落ちる
  - 大きさの上限を外す／鍵が 1 つも読めない一覧を受ける／札の形を見ない →「形の違う返事は受け取らない」が落ちる
  - 平文の行き先を 127.0.0.1 以外にも許す →「平文の行き先は 127.0.0.1 だけ」が落ちる
  - 変わっていなくても毎回渡す →「変わったものだけを、一覧・札の順で線へ渡す」が落ちる
  - 合い言葉を付けずに札を取りに行く →「手元の管理から」「https の管理から」の 2 件が落ちる
  - 門が合い言葉の文字を見ない／門が `localhost` も通す →「手元の偽の管理の行き先は 127.0.0.1 の http だけ」が落ちる
  - 偽の管理が合い言葉を見ない／口を既定で開ける → node の「偽の管理の HTTP の口」が落ちる
- 全体（uc439）：node の試験 25 件合格／通し試験 14 件合格／`cargo test --lib` 893 件合格・49 件は対象外（ignored）／clippy の警告 0／配布用の設定での `cargo check --release` も通る。
- 確かめていないこと：開発用の版の実際の画面でこの口を使う確かめ（起動の道具 `qa_launch.py` に行き先の変数をまだ足していない）／本物の管理（HTTPS）との間。`FeedBase::Secure`（HTTPS の行き先）は試験の中の偽の相手とだけ通した部品で、門にも配布版にもつないでいない。

### つないでいる PC の数と区分の行（2026-12-24・開発用の門の内側・値は模擬）

設定「スマホ・ほかの端末」に、設計 10 章の文を出す行を足した（`lib/remote/plan-view.ts`・`components/DeviceRelayOwner.tsx` の `RelayPlanLine`）。文字だけで、押すものは無い。

| 状態 | 出る文 |
|---|---|
| 無料の扱いで、上限より少ない | 「つないでいる PC 1/3台」 |
| 無料の扱いで、上限ちょうど | 「つないでいる PC 3/3台」「4台目をつなぐには、使っていない PC を外してください。」「RUNner を有料で使っている人は、20台までつなげます。」 |
| 契約が切れて、上限より多い（または選び直しの印） | 「つないでいる PC 5/3台」「使う PC を3台選んでください。ブラウザで UNIHUB の「自分のPCにつなぐ」を開くと選べます。」「RUNner の有料の利用が終わったため、無料の3台に戻りました。PC の登録は消えません。PC の上の作業も止まりません。」 |
| RUNner を有料で使っている | 「RUNner 利用中・PC は20台まで」「つないでいる PC 5台」（分母は出さない） |

- 配布先が許可された版では `relayPc` の返事を通して UNIHUB の有料判定と本人の部屋の台数を表示する。手元の開発用の線は `UNICREW_REMOTE_RELAY_DEV_PLAN` の模擬の値。形が合わなければ表示しない。
- 形の決まりは Rust（`gate::dev_plan`）と画面（`planOf`）で同じ：`pcs` は 0〜1000、`limit` は 1〜100 か null、RUNner 利用中なら上限なし・選び直しなし、無料の扱いなら上限あり。項目はこの 4 つだけ。形が違えば、Rust は門を開けず、画面は行を出さない。
- PC の取り外しと 3 台の選択は UNIHUB の本人画面に置く。無料の 3 台は本人に登録された PC を数える。PC ごとの端末は契約区分に関係なく、保存形式に合わせて 64 件、申請は 24 時間に 20 回まで。上限ごとに対処を案内する。開発用の `SeatBook` の既定値は単体試験用。
- 確かめたこと（uc440〜uc443）：画面の側の試験 16 件合格（4 つの状態で、出る行と文言の表の鍵をそのまま突き合わせる）／`remote_relay` の試験 113 件合格（門の `台数と区分の模擬の値は_形が合うものだけ`・`台数と区分は_画面の側と同じ形で渡す` を含む）。
- 毒味（7 本とも狙いどおり落ち、元に戻して全部合格）：
  - 画面：区分と上限の組み合わせが合わない値を通す／上限ちょうどで外す案内を出さない／範囲の外の数を通す／RUNner 利用中に分母を出す → それぞれの試験が落ちる
  - Rust：RUNner 利用中なのに上限つきの値を通す／形の違う値を通す → `台数と区分の模擬の値は_形が合うものだけ` が落ちる。画面へ渡す項目の名前を変える → `台数と区分は_画面の側と同じ形で渡す` が落ちる
- 全体（uc443）：`cargo test --lib` 895 件合格・49 件は対象外（ignored）／clippy の警告 0／配布用の設定での `cargo check --release` も通る／`tsc` と `eslint` はエラー 0／vitest は、この行に関わる試験を含めて、この時点の全ファイルが合格（同じ回に置いてあった端末側の下書きの試験 1 件だけ落ち、下の節で直した）。
- 確かめていないこと：開発用の版の実際の画面でこの行を見る確かめ（起動の道具 `qa_launch.py` に `UNICREW_REMOTE_RELAY_DEV_PLAN` をまだ足していない）。

### 端末側（ブラウザ）の手元版（2026-12-24・開発用・手元の中継とだけつながる）

端末の側（スマホ・ほかの PC のブラウザ）で動く部品を、手元で確かめられる形にした。**配布版の機能ではない**。本番の端末のページは UNIHUB の側に置くもので、サインイン・端末の登録・札の発行はまだ無い（台帳の B3）。

| 置き場 | 中身 |
|---|---|
| `scripts/remote-relay/device-noise/` | 端末側の Noise。PC と同じ `snow` を WebAssembly にしたもの（`wasm-bindgen` 0.2.121）。暗号を自分では書いていない。型（`Noise_IK_25519_ChaChaPoly_BLAKE2s`）・`snow` の指定・暗号の部品の版が PC 側（`src-tauri`）と同じことを、試験が 2 つのファイルを突き合わせて確かめる。乱数はブラウザの `crypto.getRandomValues` |
| `lib/remote/device/view.ts` | PC から届く「まとめ」と「出来事（差分）」から、会話の表示を組み立て直す。決まりは既存の端末接続の受け側（UNIHUB の `view-delta.ts` の `merge`）と同じ。食い違ったら一部だけを出さず、最初から読み直す |
| `lib/remote/device/session.ts` | 接続の進め方：中継への名乗り → 握手 → 能力の取り決め → 続きから → 出来事と命令。通信・暗号・札・時計は呼ぶ側が渡す |
| `lib/remote/device/notice.ts` | 端末に出す案内の文（日本語・英語） |
| `scripts/remote-relay/device-page/` | 開発用のページ（`index.html`・`main.ts`）、組み立て（`build.mjs`）、試験用の端末役（`cli.mjs`＝ページと同じ部品を node で動かす）、本物のブラウザで開く道具（`browser.py`） |
| `scripts/remote-relay/relay.mjs` | 手元の中継に 2 つの口を足した：`GET /device/…`（`UC_DEVICE_PAGE=<フォルダ>` のときだけ。決めた名前と種類だけを返す）、`GET /hub/device-ticket?pc=&device=`（偽の管理の口。`UC_HUB_HTTP=1` のときだけ・合い言葉は PC の札と同じ） |

端末の側の動き：

- **切れたとき**：1・2・4…秒（上限 10 秒）を半分から全部までに揺らしてつなぎ直し、最後に受けた番号から続きを頼む。10 秒より長くつながったあとは、間を最初に戻す。画面が表に戻ったら、待たずにつなぐ。
- **札**：同じ接続のまま、期限の 60 秒前に取り替える。断られたら 10 秒あけてやり直す。
- **命令**（送る・止める・承認・却下）：つながっていて、PC がこの端末の操作を受けると分かっているときだけ送る。切れているあいだの命令はためない。送ったあとに切れた命令は、つなぎ直したときに結果だけを問い合わせる（もう一度は実行させない）。
- **見るだけの端末**：PC は見るだけの端末にも同じ能力の一覧を返すので、つながった直後に「存在しない命令の結果」を 1 回問い合わせて知る（`read_only` が返れば見るだけ）。分かるまでは操作の欄を出さない。
- **自動ではつなぎ直さないもの**：取り消し／使う PC の選び直し／札が 3 回続けて断られた／版が合わない。「もう一度つなぐ」を押したときだけ試す。

| 起きたこと | 端末に出る文 |
|---|---|
| つなぎ直しているあいだ | 「つなぎ直しています」 |
| PC が線に居ない | 「PC がつながっていません。接続が戻ると自動で再開します。」 |
| つながっていないときに命令を押した | 「つながっていないので、送っていません。つながってから、もう一度試してください。」 |
| PC と本人の部屋の線が切れていて、命令を受けない | 「いまは遠くから操作できません。PC の作業は止まっていません。」 |
| 取り消された | 「この端末の接続は取り消されました。もう一度つなぐには、PC で改めて許可してください。」 |
| 共有が終わった | 「この会話は、いま共有されていません。PC で共有を始めると出ます。」 |
| 使う PC の選び直し | 「使う PC を選び直す必要があります。PC の登録は消えていません。」 |
| 見るだけの端末 | 「この端末は見るだけです。操作は PC でしてください。」 |

組み立て方（出力はリポジトリに置かない）：

```
node scripts/remote-relay/device-noise/build.mjs <wasm-bindgen の実行ファイル> <A>    （wasm-bindgen の道具は 0.2.121。Cargo.toml の指定と同じ版。組み立てた PC のフォルダの名前を残さない）
node scripts/remote-relay/device-page/build.mjs <A> <B>
UC_HUB_HTTP=1 UC_HUB_TOKEN=<合い言葉> UC_DEVICE_PAGE=<B> node scripts/remote-relay/relay-server.mjs
→ http://127.0.0.1:<番号>/device/#pc=<PC の番号>&pcPublic=<PC の公開鍵>&conv=<会話の番号>&token=<合い言葉>
```

**仮の形・決まっていないこと**

- **端末の鍵の置き方**：`snow` には生の秘密鍵を渡すので、ブラウザの「取り出せない鍵」（WebCrypto）にはできない。開発用のページは、このブラウザの保存領域にそのまま置く。本番でどこに置くか（保存領域・パスキーで包む・毎回作り直す）は決まっていない。「運営や中継が読めない」と外へ言う前の第三者の見直し（台帳の B7）と合わせて決める。
- **端末の札の口**（`/hub/device-ticket`）と、URL の `#` のあとで PC の番号・公開鍵・合い言葉を受け取る形は、手元の偽の管理との間だけの決まり。本番は、サインインした本人の、登録済みの端末にだけ札を出す。
- ページの CSP は、同じ出どころの台本・WebAssembly と、この中継への線だけを許す（`connect-src 'self'` が `ws:` を含まないブラウザがあるので、`ws://127.0.0.1:<番号>` を名指しする）。本番の出どころでの CSP は別に決める。
- つなぎ直しの最初の間は、端末側は設計どおり 1 秒。PC 側（中継への線）は 0.5 秒から始めている（食い違いとして記録だけ）。

**確かめたこと（uc444〜uc451・2026-12-24）**

- 暗号（設計 9-1 の段A の受入）：Rust の PC 役（`snow`）⇔ WebAssembly の端末役（node で読み込む）で、両向きに 1 万通ずつ（片道 4,235,205 バイト）を取りこぼしなく読めた。改ざん（両向き・握手の返事）・順番の入れ替え・同じ暗号文の使い回し・別の PC の鍵・前置きの違い・大きすぎる平文（8 通りの確かめ）は、どちらの側でも必ず失敗した。端末側の Noise の試験 8 件合格（PC 側と型・`snow` の指定・暗号の部品の版が同じことを含む）。
- 端末の側の進め方と表示の組み立て直し（vitest・`lib/remote/device`）：27 件合格。表示は、PC が実際に作る差分（`RelayFeed`）を順に当てはめると、毎回 PC のまとめと同じになることを確かめた。
- 手元の中継（node）：27 件合格（ページを配る口・端末の札の口の 2 件を含む）。
- 通し（`cargo test … remote_relay::e2e -- --ignored`）：17 件合格（cargo の ok の数。環境変数が無ければ何もしない開発の小道具 `dev_device` を 1 件含むので、確かめたのは 16 件。数え方は、下の「管理と中継を Workers＋Durable Objects の形で書く」の節で改めた）。うち新しい 3 件：
  - PC 役（Rust）⇔ 中継 ⇔ 端末役（ページと同じ部品を node で動かす）：つながる → まとめ → 差分 → 止める・送る（窓の代わりが受ける）→ 同じ仕事の 2 回目の停止は実行しない → 線を切る → 切れていたあいだの 3 件を続きから順に受ける（番号の後戻り・重なりなし）→ 取り消しで閉じ、つなぎ直さない
  - PC が線に居ない →PC の接続待ち→ PC が来たら自分でつながる／見るだけの端末は命令を送らない／共有が終わったら表示を消す／許していない端末は断られてつなぎ直さない
  - **本物のブラウザ**（Microsoft Edge・画面なし・使い捨ての入れ物・幅 390）で開発用のページを開く：ページが鍵を作る → PC が来てつながる → 行が出る → 「止める」「送る」「承認する」をボタンから → 取り消しの知らせと「もう一度つなぐ」。ページの中のエラー（部品の読み込み・CSP の違反）が 0 件であることも見る。絵 4 枚を撮って目で見た（リポジトリには置いていない）
- 毒味（18 本とも狙いどおり落ち、元に戻して全部合格）：
  - 表示の組み立て直し（3 本）：前の表示の印を見ない／番号の欠けを見ない／前の表示に無い項目を「同じ」と言われても通す
  - 接続の進め方（10 本）：切れたあとの命令を問い合わせない／取り消しでもつなぎ直す／確かめる前から操作できる扱いにする／中継が運ばなかった知らせを無視する／間の上限を外す／札を期限まで取り替えない／札が断られ続けてもやめない／つながっていなくても命令を出す／続きからでなく最初から頼む／取り消しのあとも会話を残す
  - 中継（3 本）：ページの名前の確かめを外す／フォルダの指定が無くてもページの口を開く／合い言葉を見ない
  - 通し（2 本）：続きからでなく最初から頼むページ → node の端末役の通しが落ちる／WebAssembly を許さない CSP → 本物のブラウザの通しが落ちる
  - 経緯：「ページの名前の確かめを外す」は 1 回目は生き残った（試験が、実在するのに返してはいけないファイルを置いていなかった）。下のフォルダの中のファイルと、点で始まる名前のファイルを試験に足して、落ちるようにした。「フォルダの指定が無くてもページの口を開く」は、試験は落ちたが node が終わらず、自分のプロセスを止めた（以後 `--test-timeout` を付ける）。
- 全体：`cargo test --lib` 895 件合格・52 件は対象外（ignored）／clippy の警告 0／`tsc`・`eslint` エラー 0／vitest 396 ファイル・3,805 件合格。配布用の設定での `cargo check --release` は流していない（この節で変えた Rust は試験の中だけ＝`#[cfg(test)]` の `e2e.rs`）。
  - `cargo test --lib` の 1 回目は、この節と関係のない `preview_services` の試験が 1 件、手元の線の切れ方（`ConnectionReset`）で落ちた。同じコードの流し直しでは 895 件とも合格（時々落ちる試験として記録だけ。直していない）。

**確かめていないこと**

- スマホの実機、Safari・Firefox、携帯回線、TLS の上（`wss`）。確かめたのは、この PC の Edge と node だけ。
- 画面を裏へ回して戻したとき・回線が切り替わったときの、実機での動き（試験は、その合図を受けたらすぐつなぎ直すところまで）。
- 長い時間つないだまま（札の取り替えを何度も挟む）の動き。
- 本物の管理（UNIHUB）からの札・端末の登録。端末の鍵の本番での置き方。暗号の使い方の第三者の見直し。
- 既存の端末接続（段1）のページとの統合（どちらのページを残すか・見た目）。

### 管理と中継の Workers＋Durable Objects 実装（2026-12-24〜26）

段2の中継と本人の部屋を、手元の `wrangler dev`（中身は workerd）で試した。12月25〜26日には本番から分離した無料の環境でも一部を確認し、試験用の配置を片付けた。配布版の受付は閉じたまま。本番の鍵・契約・費用は別に承認が要る。

#### 12月26日の確認範囲

- `UC_RELAY_BACKEND=remote` は、`workers/remote.mjs` が配置の開始と終了を担当するプログラムを呼ぶ。手元では `UC_REMOTE_PROVIDER=fake` を指定し、`remote-fake.mjs` と合成証明書で TLS を通す。外部への配置プログラムは同梱しない。指定がなければ起動しない。
- `DEV_CONTROL=admin` は試験用の管理操作に限定する。登録・取り消し・鍵の切替・状態の読み取り・登録済み PC への札の発行ができる。時計の操作、任意の札、任意の通知、故意の送信失敗は手元専用。既定で管理の口は閉じている。実運用の本人確認には使わない。
- 中継と測定側で時計の刻みが異なる。試験の期限比較だけに 250 ms の余裕を設けた。測定側を 16 ms 遅らせると両試験に合格し、300 ms 遅らせると端末の 60 秒と PC の 90 秒の上限で失敗した。発行・受理の期限は変えていない。
- 手元の Workers 固有の試験は 16 件。共通試験は Node 31 件、Workers 28 件（Node 専用 3 件を除く）。Rust の通しは両方とも 17 件が対象。手元の Workers でも Edge での操作を追加確認した。
- 無料の実環境での当初の通しは 9 件合格、1 件不成立、6 件対象外。別に 30 分で 109 周・10,410 件の欠けと重複は 0、休止をまたぐ確認は 13 件合格（PC 6 台）。終了後は試験の Worker・Durable Objects ともに 0。使用量は削除後に読めなくなることがあり、累計は判定不能。待機 300 本、商用負荷、実アカウントでの共有は未実施。

受入の基準は「手元の Node の中継と同じ試験に通る」。同じ試験（`relay.test.mjs`）と、Rust の PC 役との通し試験（`e2e.rs`）を、相手を切り替えるだけで両方の形に掛けられるようにして、両方で通した。

| 置き場 | 中身 |
|---|---|
| `scripts/remote-relay/room-core.mjs` | 中継の決まりの本体（札の確かめ・1台8本・16KB・毎秒 50 通・取り消し・本人の部屋の知らせ・名乗る前の線の時間と本数の値・「この PC は、いま使える PC か」を入れ物に聞く口）。`relay.mjs` から出した。Node の中継と Workers の中継が、同じこのファイルを使う |
| `scripts/remote-relay/ledger.mjs` | 本人の部屋の台帳の決まり（番号つきの取り消し・組織の制限・端末の登録、PC が当てはめた番号）。`hub.mjs` から出した。偽の UNIHUB（ファイルに残す）と Workers の本人の部屋が、同じこのファイルを使う |
| `scripts/remote-relay/relay.mjs`・`hub.mjs` | Node の線（`ws`）とファイルにつなぐ所だけになった。決まりは上の2つ |
| `scripts/remote-relay/workers/wrangler.jsonc` | Workers の設定。部屋（Durable Object）3つ。このファイルだけでは何も開かない（下の「既定では開かないもの」） |
| `scripts/remote-relay/workers/src/index.mjs` | 管理の Worker（入口）。道の名前で PC の部屋へ回す。偽の管理の口・試験の操作の口は、設定で開いたときだけ |
| `scripts/remote-relay/workers/src/pc-room.mjs` | PC の部屋（PC 1台に1つ）＝中継。線は「休止できる WebSocket」で受ける |
| `scripts/remote-relay/workers/src/owner-room.mjs` | 本人の部屋（1人に1つ）。登録した PC・区分（無料／RUNner 利用中）・使う PC の選択・PC ごとの台帳 |
| `scripts/remote-relay/workers/src/keys.mjs` | 鍵の部屋（1つ）。開発用の合成の鍵だけ（`DEV_KEYS=1` のとき）。本番の鍵の置き方は決めていない |
| `scripts/remote-relay/workers/driver.mjs` | 手元の `wrangler dev` を起こして操作する道具（試験と開発用） |
| `scripts/remote-relay/backend.mjs`・`relay-server.mjs` | 相手を選ぶ道具。`UC_RELAY_BACKEND` が無い・`node`＝Node の中継、`workers`＝Workers の形。どちらでも同じ操作・同じ返事 |
| `scripts/remote-relay/relay.test.mjs`・`testkit.mjs` | どちらの形にも掛ける試験（31 件。うち 3 件は Node だけ） |
| `scripts/remote-relay/workers/workers.test.mjs` | Workers の形にしかない物の試験（16 件） |
| `scripts/remote-relay/relay-server.test.mjs` | 中継サーバーの終わり方の試験（4 件）。中継・標準入出力・終了・時計を代役にして、`relay-server.mjs` をメモリの中で読み込む（node に `--experimental-vm-modules` が要る） |

wrangler はこのリポジトリの依存に入れていない（`package.json` を変えていない）。別の場所に入れた wrangler の `bin/wrangler.js` の道を `UC_WRANGLER` で渡す。確かめた版は wrangler 4.177.0・miniflare 5.20261217.1・workerd 1.20261217.1。

**道の名前が変わった（どちらの中継も）**

- PC の口は `/pc/<PC の番号>`、端末の口は `/ws/<PC の番号>`。前の `/pc`・`/ws`（番号なし）は受けない。入口が、最初の1通を読む前に、道の名前だけでその PC の部屋を選べるようにするため。
- 道の名前の PC と、札に書かれた PC が違う線は断る（`bad_ticket`）。PC の線も端末の線も同じ。
- PC 側（`line.rs`）は、行き先の先に自分の PC の番号を付けてつなぐ。行き先の文字列の形（`UNICREW_REMOTE_RELAY_DEV_URL=ws://127.0.0.1:<番号>/pc`・`wss://<名前>[:<番号>]/pc`）は変えていない。`ws.rs` の道の確かめは、英数字と `/` に加えて `-`・`_` を通す（PC の番号に使える字。空白・改行・`?`・`#`・`%`・`.`・`:` は通さない）。
- 端末側（`device-page/cli.mjs`・`main.ts`）も `/ws/<PC の番号>` でつなぐ。

**3つの部屋**

- **PC の部屋**：決まりは Node の中継と同じ（同じ `room-core.mjs`）。違うのは入れ物だけ。
  - 札の期限だけが替わるたびに部屋の保存行も更新する方式と、PC の線の控えに期限を置く方式を比較した。後者では同じ登録の線の期限を休止後も参照する。旧形式は保存行の期限を読む。手元の計数は保存処理を呼んだ回数で、クラウドの課金単位ではない。
  - だれも話していない間は、部屋がメモリから降りる（線は Cloudflare の入口が持ったまま）。降りる前の状態（世代・許した端末）は部屋の保存場所に、線ごとの状態（どの接続か、札を確かめて読み取った項目＝PC と端末の番号・世代・期限など）は線に付けた控えに残し、起きたときに組み立て直す。札の文字そのものと、運んでいる中身（暗号文）は残さない。
  - PC からの ping（WebSocket の ping の枠）には、部屋を起こさずに、線を持っている側（Cloudflare の土台。手元では workerd）が pong を返す。PC 役は pong を「本人の部屋との線が生きている印」に使っているので、Workers の形ではこの印は「線を持っている土台まで届いている」ことを表す（部屋の中まで届いた印ではない）。
  - 札の期限は、1通が来たときに見る（Node の中継と同じ。部屋が自分で時刻を見て閉じることはしない）。
  - 札を確かめる鍵の一覧は、札の付いた1通（名乗り・札の取り替え）のたびに鍵の部屋から取る。本人の部屋の台帳は、PC の名乗りと端末の一覧のたびに取りに行く（取りに行ったときに、PC が当てはめた番号を本人の部屋が覚える）。
  - だれも登録していない PC は、札が通っても名乗らせない（`unknown_pc`）。PC を外したあとも、前に出した札は期限まで署名が通るため。
  - 名乗る前の線は、時間と本数を限る（下の「名乗る前の線の時間と本数」）。
  - 端末の新しい接続を入れる前に、本人の部屋へ「この PC は、いま使える PC か」を聞く（下の「無料に戻って、登録が上限を超えているとき」）。
- **本人の部屋**：登録できる PC は、無料は 3 台まで・RUNner 利用中は上限なし（設計 7-1）。ほかの人が登録した PC は登録できない（`taken`）。登録していない PC へは台帳に積まない。
  - 枠が足りないとき（4台目の登録、無料に戻って上限を超えている一覧）だけ、UNIHUB に登録が残っていない PC の分を空ける（`trim`）。UNIHUB が要求に添える `live`（残っている PC の一覧）と照らす。期限の切れた PC と、外す知らせが中継に届かなかった PC がこれに当たり、画面の一覧に出ないので本人は外せない。足りている間は残し、同じ PC が戻ったときに端末の許可を使えるようにする。登録や結び直しから60秒のうちは外さない（一覧が作られた後の登録かもしれないため）。
  - 台帳に積んだ1件は、鍵の部屋で署名を付けて PC の部屋へ押す。押せなかったときは目覚まし（alarm）でやり直す（1 秒後から倍々・間は長くて 60 秒）。
    - やり直しの回数は、PC ごとではなく、本人の部屋で 1 つに数える。新しい押し出しの失敗が無いあいだ、続けて 8 回まで。新しく失敗が起きると 0 回から数え直し、前に 8 回を使い切った PC の分も一緒にやり直す。
    - 8 回を使い切ったあとは、PC がつなぎ直したとき（名乗り）に渡る。
  - 押せなかった分が残っている PC へ次の1件を積んだときは、まだ渡していない分を、番号の順に全部まとめて押す。後の番号だけを先に渡すと、PC は番号を進め、先の1件（取り消しでも）を古いものとして捨てるため。PC の部屋は、渡し済みの番号をもう一度は渡さず、渡せなかった1件より先の番号は渡さない。
  - PC を外すと、PC の線とその PC の端末の線を閉じ、台帳の中身（取り消し・組織の制限・端末の登録、1日の登録の数、PC が当てはめた番号）を捨てる。振った番号だけは残す（同じ PC を登録し直したとき、PC が覚えている番号より小さい番号を振ると、PC がその知らせを古いものとして捨てるため）。外す前に当てはめていない分があった PC には、登録し直したあとの名乗りで「全部の取り消し」が渡る。
  - 区分（無料／RUNner 利用中）の正本は UNIHUB。ここにあるのは写しで、写す口（本番）はまだ無い。試験の操作からだけ変えられる。
- **鍵の部屋**：札と、本人の部屋の知らせに署名する鍵の束（`ticket.mjs` の `makeKeyRing`）。`DEV_KEYS=1` のときだけ合成の鍵を作り、この部屋の保存場所（手元のディスク）に残す。無ければ鍵は無い＝信頼の一覧は空で、札は1枚も出せず、どの札も通らない。

**名乗る前の線の時間と本数（どちらの中継も）**

札を出さずに線だけをつないだままにされると、Node の中継では線が、Workers の形では線と部屋が、いつまでも残る。前の版には、待つ時間の上限も本数の上限も無かった。

- 1つの PC の部屋が同時に持てる「名乗る前の線」は 16 本まで。超えた分は、線として受けずに 429 を返す（記録は `too_many`）。名乗った線（名乗りが通った PC の線・部屋に入った端末の線）は数えない。断った線・閉じた線の分は空く。ほかの PC の部屋とは別に数える。
- 線を受けてから 10 秒（実時間）のうちに名乗りの1通が届かなければ、4001・`timeout` で閉じる（記録は `timeout`）。名乗りが通らなかった線は、いままでどおり、その場で閉じる。
  - 見るのは「時間までに名乗りの1通が届いたか」。時間までに届いた名乗りは、確かめ（Workers の形では、鍵の部屋と本人の部屋への問い合わせ）が 10 秒をまたいでも、最後まで確かめて結果を返す。
  - Workers の形では、時間切れの確かめも、部屋の順番待ちに並ぶ。部屋がほかの1通の確かめで別の部屋の返事を待っているあいだは、黙っている線を閉じるのも、その分だけ遅れる。Node の中継は線ごとの時計で、時間どおりに閉じる。
- 値は `room-core.mjs` の `HELLO_WAIT_MS`・`MAX_WAITING`（どちらの形も同じ）。手元では環境変数で変えられる（Node＝`UC_HELLO_WAIT_MS`・`UC_MAX_WAITING`、Workers＝`HELLO_WAIT_MS`・`MAX_WAITING`。試験は短い値で流す）。10 秒・16 本は仮の値で、決まっていない（設計 7-2 の「値はすべて提案で未決」と同じ扱い）。
- 入れ物ごとの作り：Node の中継は、線ごとの時計。Workers の形は、部屋の中の時計1つ（いちばん早い時間切れの時刻に仕掛ける）。線を受けた時刻は線に付けた控えに残すので、部屋がメモリから降りても、起きたときに残りの時間から数え直す。名乗る前の線が無くなったら時計を止める。目覚まし（alarm）にしなかったのは、線を1本受けるたびに保存場所へ2回書くことになるため（仕掛ける・外す）。
- この決まりで絞れないもの：たくさんの PC の番号へ1本ずつつなぐ形（上限は PC の部屋ごとで、入口全体の本数の上限は無い）。本番では、入口の Worker か Cloudflare の側の絞りで見る（未決）。

**無料に戻って、登録が上限を超えているとき（使う PC を選ぶ。Workers の形だけ）**

設計 7-3 の 2 と 3（いまつながっている接続は切らない／4 台目からの PC への新しい接続は「使う 3 台を選んでください」に替える。PC の登録は消さない。選び直しはいつでもできる）のうち、中継と本人の部屋の側を書いた。**選ぶ画面はまだ無い**（UNIHUB の側の画面。設計 10 章）。手元では、試験の操作から選ぶ。

- 使える PC（本人の部屋の `usable`）：登録が上限の中なら、登録した PC の全部。上限を超えているあいだは、本人が選んだ PC（3 台まで）。選んでいないとき・選んだ PC を全部外したあとは、登録した順に 3 台。
- 選ぶ（`choosePcs`）：登録した PC だけ（ほかは `not_registered`）・3 台まで（超えたら `pc_limit`）。空の一覧は「選んでいない」に戻す。登録は変えない。選んだ分は本人の部屋の保存場所に残る（起動し直しても残る）。
- 断るのは、端末の新しい接続（端末の名乗り）だけ。PC の部屋が、札が通り・PC が許した端末の名乗りのときに本人の部屋へ聞き（`gate`）、使える PC でなければ `choose_pcs` で断って線を閉じる（4001。記録は `choose_pcs`）。
  - 札が通らない名乗り・PC が許していない端末の名乗りは、いままでどおりの理由（`bad_ticket`・`revoked` など）で断る。選び直しが要ることは、札の通った端末にだけ伝える。
  - いまつながっている端末の線は切らない（その線が切れるまで続く）。PC の線は断らない（PC の上の作業と、PC と本人の部屋のあいだの知らせは止めない）。札を出す口も断らない（つながらない理由を `choose_pcs` で端末に伝えるため）。
  - 本人の部屋を呼べなかったときは、入れずに断る（`failed`。端末がつなぎ直す）。
  - 選び直す・RUNner 利用中に戻る・PC を外して上限の中に戻ると、次の名乗りから入れる。
- 端末の側：`choose_pcs` で閉じられた端末は、つなぎ直しを繰り返さずに止まり、「使う PC を選び直す必要があります。PC の登録は消えていません。」を出す（前からある知らせ `choose_devices` と同じ文）。「もう一度」で、つなぎ直す。
- 新しい登録は、いままでどおり上限で断る（上限を超えているあいだは、新しい PC を登録できない）。
- 設計 7-3 の 4 と 5（支払いの再試行中・外されたメンバーの期限・お試しの期限）は、UNIHUB の判定の側の話で、ここには無い。ここが見るのは、写された区分（無料か RUNner 利用中か）だけ。

**既定では開かないもの**

| 物 | 開く条件 | 無いとき |
|---|---|---|
| 札の鍵 | `DEV_KEYS=1` | どの札も通らない・出せない |
| 偽の管理の口（`/hub/jwks`・`/hub/pc-ticket`・`/hub/device-ticket`） | `HUB_HTTP=1` と `HUB_TOKEN` の両方 | 404 |
| 試験の操作の口（`POST /dev/op`。時計を止める・何でも札を作る・鍵を取り替える・本人の部屋の操作（区分を変える・PC を登録する／外す・使う PC を選ぶ・取り消す）・部屋の中を見る） | `DEV_CONTROL=1` と `DEV_TOKEN` の両方 | 404 |

`wrangler.jsonc` にはどれも書いていない。試験の道具（`driver.mjs`）が、起動のたびに `--var` で渡す（試験の操作の合い言葉は、起動のたびに作る乱数）。

**2つの形で違うところ**（同じ試験の中で、形ごとに分けて見ている）

- 偽の管理の口：Workers の形は、合い言葉（`HUB_TOKEN`）が無いと開かず、「だれかが登録した PC」にだけ札を出す（登録していない PC は 403）。Node の偽の UNIHUB は、合い言葉が無くても開けられ、どの PC にも出す。
- とても大きな枠：Node の中継は、ライブラリの受信の上限（PC の線 1MB・端末の線 64KB）を超えた線を 1009 で閉じる。Workers の形は、枠が部屋まで届くので、32KB の決まりで断って `refused`（`too_big`）を返し、線は続く（2MB の端末の一覧・128KB の中身で見た。どちらも当てはめない・運ばない）。
- 台帳の置き場所：Node の偽の UNIHUB はファイル、Workers の形は本人の部屋の保存場所。
- pong：Node の中継は中継のプロセスが返す。Workers の形は、部屋を起こさずに土台が返す（上の「PC の部屋」）。
- 開発用の端末ページは手元の両方で配れる。Workers は UC_DEVICE_PAGE 指定時だけ一時設定に静的ファイルを追加し、Worker が先に名前・種類・接続先を確かめる。外部用の設定には含めない。
- 区分・台数の上限・使う PC の選択は、Workers の形にだけある（Node の中継と偽の UNIHUB には、本人の部屋が無い）。
- 名乗る前の線の時計：Node の中継は線ごと、Workers の形は部屋に1つ（上の「名乗る前の線の時間と本数」）。決まり（10 秒・16 本・429・`timeout`）は同じで、同じ試験で見ている。違うのは、閉じる時刻の正確さ：Node の中継は時間どおり。Workers の形は、時間切れの確かめが部屋の順番待ちに並ぶので、部屋が別の部屋の返事を待っているあいだは遅れる。

**設計書と違うところ（PC の番号の持ち主・本人の部屋の入口・端末のページの配り方）**

設計書（`20261221_設計_UNICREW端末接続とRUNner利用特典`）の 3 章・7 章・8 章・10 章と、いまのコードを突き合わせた。ここに書く「本番で決めること」は、契約・鍵・UNIHUB の側の作りが要るもので、この節の作業（手元・費用 0）では決めていない。

| 項目 | 設計書 | いまのコード（手元） | 本番で決めること（未決） |
|---|---|---|---|
| PC の番号と、その持ち主 | 本人の部屋は 1 人に 1 つで、登録した PC と端末の公開鍵を持つ（3 章）。接続は本人の PC と本人の端末だけ（7-1）。札に PC の番号を入れ、番号から部屋が 1 つに決まる（8 章）。番号をだれが振るかは書かれていない | UNIHUB が PC の登録と本人を照合し、本人ごとの PC 公開鍵から番号を計算する。中継の管理側でも照合する。開発時に指定する `pc-dev` は試験用 | 本番の鍵の保管と復旧手順、実機での確認 |
| 本人の部屋の入口 | 本人確認（UNIHUB のログイン＋端末の鍵）のあと、管理の Worker が本人の部屋を呼ぶ（3 章）。UNIHUB は、組織の制限・RUNner の判定が変わったときだけ本人の部屋へ知らせる（3 章）。端末の登録は、UNIHUB のログイン＋パスキー（8 章） | UNIHUB のサーバー専用の `POST /manage`。本人・契約・組織を確認して選択、承認申請、取り消しを渡す。`POST /dev/op` は独立した開発用の口 | 本番の管理先、認証設定と切り替えの手順 |
| 端末のページの配り方 | スマホ・タブレットのブラウザかアプリで開く（3 章の図）。開くと PC の一覧が出て、押すと会話が出る（10 章）。どこから配るかは書かれていない | UNIHUB の本人画面で同じ版の `relay.mjs` と `uc_device_noise_bg.wasm` を使う。手元では開発用ページも配れる | 配布物の取り込みと本番公開、実機確認 |
| 台数の表示（PC の設定画面） | 「つないでいる PC 1/3台」「RUNner 利用中・PC は20台まで」「使う PC を 3 台選んでください」（10 章） | UNIHUB の管理を通して本人の部屋の数を取得する。開発用の門からは模擬の値 | 配布先を有効にした実環境の確認 |

**wrangler を手元で動かすときに止めたもの**（`driver.mjs` が環境変数で止める。どれも wrangler 4.177.0 の束を読んで確かめた名前）

| 止めたもの | 既定の動き | 止め方 |
|---|---|---|
| 利用状況の送信 | Cloudflare へ送る | `WRANGLER_SEND_METRICS=false`（設定ファイルにも `send_metrics: false`） |
| 版の確かめ | 題字を出すときに npm へ問い合わせる | `WRANGLER_HIDE_BANNER=true` |
| 接続元の情報の取り寄せ | `https://workers.cloudflare.com/cf.json` を取り寄せ、作業の場所の `.wrangler/cache/cf.json` に残す（中身は接続元の地域・郵便番号・緯度経度・回線の事業者など） | `CLOUDFLARE_CF_FETCH_ENABLED=false` |
| 保存場所をのぞく口 | `/cdn-cgi/local/explorer/api/…` が開く。Durable Objects の一覧と、その保存場所へ問い合わせる口がある（miniflare の束で道の名前を確かめた。鍵の部屋も同じ並びにある。実際に鍵を読み出すところまでは試していない） | `X_LOCAL_EXPLORER=false` |
| 通信の控え | 手元の通信を控える | `X_LOCAL_OBSERVABILITY=false` |

wrangler は、設定ファイルのあるフォルダに作業用のフォルダ（`.wrangler`）を作る。リポジトリの中に作らせないよう、`driver.mjs` は設定の写し（入口の台本を絶対の道で指したもの）を、状態のフォルダの中に起動のたびに新しく作るフォルダ（`wrangler-project-<乱数>`）に置いて、そこを作業の場所にする。止めるときに消すのは、自分が作ったそのフォルダだけ（状態のフォルダに前からある物には触らない）。起こしている途中で失敗したときも、起こした wrangler を止めてフォルダを消してから失敗を返す。状態のフォルダ・wrangler の道は、相対の道で渡しても絶対の道に直して使う。手で wrangler を動かしたときの備えに、`.gitignore` に `.wrangler/` を足した。

**動かし方**

```sh
# Node の中継（31 件）
node --test --test-timeout=30000 scripts/remote-relay/relay.test.mjs

# 同じ試験を Workers の形に掛ける（28 件。Node だけの 3 件は飛ばす）
UC_RELAY_BACKEND=workers UC_WRANGLER=<wrangler の bin/wrangler.js> \
  node --test --test-timeout=180000 scripts/remote-relay/relay.test.mjs

# Workers の形にしかない物（16 件）
UC_WRANGLER=<wrangler の bin/wrangler.js> \
  node --test --test-timeout=180000 scripts/remote-relay/workers/workers.test.mjs

# 中継サーバーの終わり方（4 件。入出力を代役にする。--experimental-vm-modules が無いと「判定不能」で飛ぶ）
node --experimental-vm-modules --test scripts/remote-relay/relay-server.test.mjs

# Rust の PC 役との通し（17 件のうち、通しは 16 件。前もって端末役を組み立て、その置き場を UC_DEVICE_OUT で渡す）
# UC_E2E_STRICT=1 を付けると、前提が欠けて確かめられない試験は「ok」ではなく失敗になる
UC_E2E_STRICT=1 UC_DEVICE_OUT=<端末役の置き場> UC_DEVICE_BROWSER=1 \
  cargo test --manifest-path src-tauri/Cargo.toml --lib remote_relay::e2e -- --ignored --test-threads=1 --skip dev_device
# Workers の形に掛けるときは UC_RELAY_BACKEND=workers と UC_WRANGLER を足す。UC_DEVICE_BROWSER は付けたまま。
# 外部を相手にする remote のときだけブラウザの 1 件を除く。
```

- `UC_WRANGLER` が無いとき：`workers.test.mjs` の 16 件は「判定不能」として飛ばす（合格に数えない）。同じ試験を Workers の形に掛ける回と Rust の通しは、飛ばさずに失敗する（`UC_RELAY_BACKEND=workers` と一緒に渡す）。CI には入れていない。
- `UC_WORKERS_TMP` で、Workers の状態のフォルダ（起動のたびに作って、終わるときに消す）を置く場所を変えられる（無ければ OS の一時フォルダ）。`relay-server.mjs` は、`UC_WORKERS_STATE` にフォルダを渡すと、状態（鍵・登録・台帳・使う PC の選択）をそこに残す。
- Workers の形で飛ばす 3 件：台帳がファイルに残ること（Node の偽の UNIHUB の置き場所の試験。Workers の形では、同じことを `workers.test.mjs` の「起動し直しても、部屋の保存場所に残る」で見る）／札の共通の試験ベクトル（中継の形に依らないので、Node の回で見る）／中継サーバーが PC の札のファイルを書き直せないときの動き（どちらの形でも同じ台本なので、Node の回で見る）。
- 開発の小道具 `dev_device` を除外して数える。手元の両方でブラウザを含める。
- `UC_E2E_STRICT=1` が無いとき、前提（端末役の置き場・ブラウザを使う印）が欠けた試験は、標準エラーに「判定不能」と書いて何もせずに戻る。そのとき cargo は「ok」と数えるので、**ok の数をそのまま合格の数に読まない**（`UC_E2E_STRICT=1` を付けて流すと、その試験は失敗になる）。
- 起動は 1 つにつき約 2.5 秒。node の 2 本と workerd の 2 本が起きる。`driver.mjs` の `stop()` が、自分の起こした 1 本を、子ごと番号（pid）で止める（名前では止めない）。
- `relay-server.mjs` は、標準入力が終わっても、受け取った操作に返事をして、その返事が標準出力の先へ渡り終わるのを待ってから終わる（終了コード 0）。入力が終わって 10 秒たっても返事の終わらない操作があるときは、標準エラーに 1 行書いて、待たずに止め、終了コード 1 で終わる。親（試験）が先にいなくなって返事を書けなくなったときも、起こしたもの（wrangler）を止めてから、終了コード 1 で終わる。PC の札のファイルを書き直せないときは、誤りの種類を標準エラーに 1 回だけ書き、1 秒ごとにやり直し、書けるようになったらそのことを書く（札の値は出さない）。最初の 1 回を書けないときは、起こしたものを止めてから誤りで終わる。

**確かめたこと（2026-12-24・Windows 11・手元。名前は memjob の状態ファイルの名前）**

数は「合格／飛ばした／判定不能」に分けて書く。飛ばした＝その形に無い物で、試験の中で理由を出して飛ばしたもの。判定不能＝前提が欠けて確かめられなかったもの。どちらも合格に数えない。

- 同じ試験（`relay.test.mjs`・31 件）：Node の中継＝合格 31／飛ばした 0／判定不能 0（ucs4_node・7.6 秒）。Workers の形＝合格 27／飛ばした 4（Node だけの 4 件）／判定不能 0（ucs4_wsh・58.7 秒）。
- Workers の形にしかない物（`workers.test.mjs`・13 件）：合格 13／飛ばした 0／判定不能 0（ucs4_won・53.5 秒）。見ているのは、何も足さない素の形（試験の操作の口・偽の管理の口・保存場所をのぞく口が 404、偽物の札は通らない、接続元の情報の控えができない、リポジトリの中に `.wrangler` ができない）／合い言葉が違うと 401／だれも話していない間に部屋がメモリから降りても、世代・端末の一覧・本人の部屋の取り消し・札の期限が残る／起動し直しても、鍵・登録した PC・区分・使う PC の選択・台帳が残り、札の文字は保存場所に残らず、状態のフォルダに前からあったフォルダも残る／無料は PC 3 台まで・ほかの人の PC は登録できない／PC を外すと線が閉じ、前の札では名乗れず、番号は続きから振られる／押し出しが失敗しても目覚ましでやり直して届き、同じ 1 件を 2 回は届けない／押し出しが失敗したままの PC へ次の 1 件を積んでも、番号の順に届く／断った線・閉じた線を部屋に残さない／無料に戻って登録が上限を超えているあいだ、使う PC にだけ端末の新しい接続を入れる（使う PC に入っていない PC にも、本人の部屋の知らせは届く。選んだ PC を外すと選択から消え、登録し直しても戻らない）／起こしている途中で失敗したら、起こした wrangler と作業の場所を残さない／中継サーバーは、相対の道でも起き、入力が終わっても返事をしてから終わる／親が先にいなくなって返事を書けなくなっても、wrangler と作業の場所を残さない。
  - 「部屋がメモリから降りても残る」の試験は、16 秒置いても部屋が降りていなければ「判定不能」として飛ばす作りにしてある。この回は降りていて、飛ばしていない。
  - wrangler を渡さないと、13 件とも「判定不能」で飛ぶ（合格 0／飛ばした 13。ucs2_nowr）。
  - コミットした形（別の木に取り出したもの。改行が CRLF になる）でも、上の 3 つと、下の終わり方の試験を流して同じ結果だった（コードのコミット 8cd4d683 を取り出した木。Node の中継＝ucu3_node・7.6 秒、Workers の形＝ucu3_wsh・56.6 秒、Workers の形にしかない物＝ucu3_won・52.5 秒、終わり方＝ucu3_eof・2.0 秒）。
- Rust の PC 役との通し（`remote_relay::e2e`・`--ignored`。17 件のうち `dev_device` は開発の小道具なので外し、16 件。`UC_E2E_STRICT=1` で流した）：
  - Node の中継：合格 16／飛ばした 0／判定不能 0（本物の Edge を使う 1 件を含む。ucs2_e2en・41.0 秒）。
  - Workers の形：合格 15／判定不能 0。**本物のブラウザを使う 1 件は、Workers の形では流していない**（ページを配る口が無いので、`--skip` で外した。ucs2_e2ew・56.9 秒）。
  - 頼んだ形と違う中継が起きていたら落ちるように、起動の返事の `backend` を見ている。
  - 前の版（b0f02487）の説明は「Workers の形は 17 件が ok、実際に確かめたのは 15 件」と書いていた。ok の数（17）と確かめた数（15）が食い違って読めるので、上の形（外した物は ok に入れない）に改めた。
- 中継サーバーの終わり方（`relay-server.test.mjs`・4 件。入出力・時計・終了を代役にする）：合格 4／飛ばした 0／判定不能 0（ucs4_eof・2.0 秒）。見ているのは 7 つの場面＝入力の終わり・quit（それぞれ、書き込みがすぐ終わる・遅い）／返事の終わらない操作がある／読む側が受け取らない／読む側がいなくなって書けない。`--experimental-vm-modules` を付けないと、4 件とも「判定不能」で飛ぶ（ucs3_eofs）。
  - 直す前の形（4feb19dd）に同じ 7 つの場面を掛けると、5 つが違う結果になる：書き込みが遅いと、返事 4 通が 1 通も渡らないまま終了コード 0 で終わる（入力の終わり・quit の 2 つ）／非常停止が終了コード 0 で、何も知らせない／読む側が受け取らなくても終了コード 0／書けなくなると、止める処理に届かずに落ちる。
  - 本物のプロセスでも見た（Node の中継＝ucp2_node、Workers の形＝ucp2_wk）：quit は、その前の操作と quit に返事をしてから終了コード 0／40 件を書いてすぐ入力を終えると、40 件に順に返事をしてから終了コード 0（どちらの形でも）。既定の値のまま、名乗らない線が 4001・`timeout` で閉じるまでの時間は、Node の中継 10.0 秒・Workers の形 10.5 秒（端末の道・PC の道とも。Workers の形の 0.5 秒は、閉じる合図のあと線が切れるのを待つ時間を含む）。
  - 親がいなくなったとき（読む側を閉じてから、操作を 1 つ書いて入力を終える）に残る物を、Workers の形の本物で比べた（こちらからは中継の口へ何も送らず、プロセスの一覧と作業の場所だけを 1・5・15・30 秒後に見る。直す前の形＝ucg1_old、直したあとの形＝ucg1_new）：直す前の形は、0.3 秒で終了コード 1。wrangler と workerd の 4 本は 1 秒後には無く、作業の場所が 30 秒後も残っていた。直したあとの形は、0.4 秒で終了コード 1。プロセスも作業の場所も残らない。
- 足した 2 つの決まりを、試験とは別の台本でも見た（4feb19dd・既定の値のまま。Node の中継＝ucp1N、Workers の形＝ucp1W）：1 つの PC へ 24 本を同時につなぐと 16 本が入り 8 本が 429／名乗った線（PC 1 本と端末 7 本）は数えず、さらに 16 本入る／ほかの PC とは別に数える／Workers の形で、無料の本人が 6 台を同時に登録すると 3 台が入り 3 台が `pc_limit`／2 人が同じ PC を同時に登録すると 1 人だけ入る／使う PC の選び方（重なり・4 台・登録していない PC・同時の選び直し・区分の行き来）。Node の中継 6 項目・Workers の形 18 項目とも OK。
- Rust の単体（`remote_relay`）：116 件合格。
- 端末の側の進め方（`lib/remote/device/session.test.ts`）：22 件合格（`choose_pcs` で断られたら、選び直しを知らせてやめる、の 1 件を足した）。
- 全体：`cargo test --locked --lib`（CI の Windows と同じ命令）は 898 件合格・52 件は対象外（ignored。ucr3U）／clippy（await をまたいで鍵を持たない、の見方）の警告 0（ucr3C）／`tsc` エラー 0（ucr3t）／`eslint .` エラー 0・警告 0（ucs4_lint）／vitest 398 ファイル・3,823 件合格（ucr3v）／公開の境界の検査 ERROR 0（追跡と未追跡のファイル 1,739 件を見る形。検査そのものの毒味は 36/36）。
  - このうち Rust の単体・clippy・`tsc`・vitest と、下の `UC_E2E_STRICT=1` の毒味は、930c765e で流した結果。そのあと変えたのは `scripts/remote-relay` の台本 4 本（`relay-server.mjs`・`relay-server.test.mjs`・`testkit.mjs`・`workers/workers.test.mjs`）と、この説明書だけで、どれもこの 4 つの検査が読むファイルではない（`tsc` は `.ts`・`.tsx` だけ、vitest は `lib/` と `tests/` だけ、Rust の単体が読むのは `ticket-vectors.json` だけ）。台本を使う検査（上の中継の試験・Rust の通し・`eslint .`・公開の境界の検査）は、8cd4d683 で流し直した。
- 残り物：試験のあとに、この作業の wrangler（node）と workerd が 1 本も残っていないこと（実行ファイルの置き場所で探す）、状態のフォルダが残っていないこと、リポジトリの中に `.wrangler` が無いことを見た。探し方が働くことは、試験が走っている間に同じ探し方で この作業のプロセス（控えたのは node の 2 本と workerd の 2 本。外への線の見張りの側では、多いときで 8 本）が見えることで確かめた（1 つ起こすと node 2 本と workerd 2 本）。
- 外への線：Workers の形の試験が走っている間（見張りは 170 秒。そのうち試験が走っていたのは約 123 秒）、この作業の wrangler と workerd が開いている TCP の線を見続けた（245 回見て、127.0.0.1 の外への線は 0 本。同じ見方で、この PC のほかのプロセスの外への線は、のべ 45,056 本見えている＝見方は働いている。作業の木の ucs4_wsh と ucs4_won の横で）。見えるのは「見た瞬間に開いている TCP の線」だけで、すぐ閉じる線と UDP（名前を引く問い合わせなど）は見落とす。
  - 経緯：最初の版の見張りは 1 回も測れていなかった（PowerShell が、台本の日本語の注釈を別の文字コードで読み、秒数の引数の行まで注釈にしてしまった。「見た回数 0」と出たので気づいた）。台本の文字コードを直して測り直した。

**毒味（守りを1つずつ外して、試験が落ちるか）**

守りを 1 つずつ外して、そのたびに決めた試験を流した。3 回に分けて流している。

**1 回目（b0f02487 までの形）**：42 か所。**42 本とも狙いどおり落ち、生き残りは 0 本**（どれも構文の誤りではなく、試験の失敗で落ちた。落ちた理由は 1 本ずつ読んだ）。外したあとは元のバイトに戻してから、全部の試験を流し直した（中継の 37 本は、外す前とあとでファイルの SHA-256 が同じことを確かめた。PC 側・端末側の 5 本は、控えておいた元のバイトを書き戻した）。

| 場所 | 外した守り |
|---|---|
| 決まりの本体・台帳（5 本。Node と Workers の両方の形で落ちた） | 端末の線で、道の名前の PC と札の PC を比べない／PC の線で比べない／本人の部屋の取り消しで端末の線を閉じない／外した分より前しか当てはめていない PC に「全部の取り消し」を渡さない／PC が台帳より新しい番号を名乗っても、その先から数えない |
| Node の中継（2 本） | 道の先に何か付いていても受ける／道の PC の番号の形を見ない |
| Workers の入口（7 本） | 道の先に何か付いていても受ける／道の PC の番号の形を見ない／だれも登録していない PC にも札を出す／設定が無くても試験の操作の口を開く／設定が無くても偽の管理の口を開く／偽の管理の口が合い言葉を見ない／試験の操作の口が合い言葉を見ない |
| 鍵の部屋（2 本） | 設定が無くても鍵を作る／鍵の束を保存場所に残さない |
| 本人の部屋（8 本） | 無料の台数の上限を見ない／取りに来たときに、PC が当てはめた番号を覚えない／PC を外したら番号も捨てる／押し出しが失敗しても目覚ましを掛けない／登録していない PC にも積む／登録した PC の一覧を保存場所に残さない／台帳を保存場所に残さない／PC を外しても PC の部屋へ知らせない |
| PC の部屋（11 本） | だれも登録していない PC でも、札が通れば名乗らせる／1通の種類を文字の一部で見分ける／起きたときに、保存した部屋の状態を読まない／線ごとの控えを残さない／ほかの人が登録した PC でも登録させる／PC を外しても線を閉じない／渡し済みの番号をもう一度渡す／端末の一覧の前に、本人の部屋の取り消しを取りに行かない／名乗りの前に、線が無い間の分を取りに行かない／登録した本人を保存場所に残さない／閉じた線を覚えたままにする |
| 道具と試験（2 本） | 保存場所をのぞく口（wrangler の既定）を止めない／この PC の全部の口を「中継の口」として数える（127.0.0.1 の外で待つ口を見つけられるかの確かめ） |
| PC 側（Rust・3 本） | 道に自分の PC の番号を入れない（握手の1行目が `GET /pc HTTP/1.1` になって落ちる）／道の形の確かめを緩める（空白・`?`・改行を通す）／つなぐ前の道の形の確かめを外す（「形が違う道で、つなぎに来た」で落ちる） |
| 端末側（2 本） | node の端末役が道に PC の番号を入れない → 通し 2 件が落ちる／開発用のページが入れない → 本物のブラウザの通しが落ちる |

経緯：PC 側の「つなぐ前の確かめ」は、最初は「道の形の確かめを緩める」の 1 本で両方の試験が落ちると見込んでいたが、片方（つなぐ前に断る試験）は生き残った。試験が使う道（`/pc/a\r\nX-Other: 1`）には `:` が入っていて、緩めた確かめでもまだ断られたため。守りそのもの（つなぐ前の確かめ）を外す 1 本を足して、落ちることを見た。足した 1 本の最初の回は、書き換えの台本の誤り（`&&` の前に余計な `\`）で Rust が組み立てられず、判定不能だった（毒味には数えていない。台本を直して流し直した）。

**2 回目（この回に足した決まりと、見直しで直した所）**：27 か所。**26 本が狙いどおり落ち、1 本は「外しても落ちない」と見込んだとおり落ちなかった**。落ちた 26 本は、落ちた理由を 1 本ずつ読んだ（構文の誤りで落ちたものは無い）。27 本とも、外したあとにファイルの SHA-256 が元と同じことを確かめた。

| 場所 | 外した守り |
|---|---|
| 名乗る前の線：Node の中継（4 本） | 本数の上限を外す／時間が来ても閉じない／入った端末の線を、名乗る前の線に数えたままにする／名乗った PC の線を、名乗る前の線に数えたままにする |
| 名乗る前の線：Workers の形（4 本） | 本数の上限を外す／時間が来ても閉じない／時計を仕掛けない／名乗った線も、名乗る前の線に数える |
| 使う PC を選ぶ（7 本） | 決まりの本体が、入れ物の答え（`choose_pcs`）を見ない／札より先に、選び直しの答えで断る／選ぶ数の上限を見ない／登録していない PC も選べる／選んだ分を見ない（いつも登録した順）／本人の部屋がいつも「使える」と答える／選んだ PC を保存しない |
| 番号つきの知らせの順番（2 本） | 失敗したままの PC へ、いまの1件だけを押す（前の形）／名乗りのとき、線が無い間の分を逆の順で渡す |
| 起動し直し（1 本） | 起動し直したとき、区分を無料に戻してしまう |
| 道具（7 本） | 起こすときに、状態のフォルダの `wrangler-project` を消す（前の形）／途中で失敗しても、起こした wrangler を止めない（前の形）／札のファイルを書けないとき、起こしたものを止めずに終わる（前の形）／入力が終わったら、返事を待たずに止める（前の形）／状態のフォルダの道を絶対にしない（前の形）／札のファイルを書き直せないことを黙って流す（前の形）／同じ誤りを毎回知らせる |
| 端末の側（1 本） | `choose_pcs` を、選び直しの知らせにしない |
| 落ちないと見込んだ 1 本 | PC の部屋が、札を確かめずに本人の部屋へ聞く。断る理由の順番は決まりの本体が守るので、外しても試験からは見えない（違いは、札の通らない線のために本人の部屋を呼ぶ手間だけ）。見込みどおり落ちなかった＝この守りは試験で見張れていない |

**3 回目（2 回目の見直しのあとに足した守り）**：7 か所。**6 本が狙いどおり落ち、1 本は「外しても落ちない」と見込んだとおり落ちなかった**。7 本とも、外したあとにファイルの SHA-256 が元と同じことを確かめた。

| 場所 | 外した守り |
|---|---|
| 使う PC を選ぶ（2 本） | 選んだ PC を外しても、選択から消さない／使う PC に入っていない PC へは、本人の部屋の知らせを押さない |
| 中継サーバーの終わり方（4 本） | 入力が終わったら、返事を待たずに止める（2 回目の同じ毒味を、直したあとの形で流し直した）／返事が渡り終わるのを待たずに終わる（前の形）／非常停止を、ふつうの終わりと同じ終了コードにする（前の形）／親がいなくなって書けなくなっても、起こしたものを止めずに落ちる（前の形） |
| 落ちないと見込んだ 1 本 | 試験道具が、子の出力を読み切る前に「終わった」とする（前の形）。Windows では、パイプへの書き込みがその場で終わるので、どちらの形でも返事は読み切れる。見込みどおり落ちなかった＝この直しは、Windows の試験では見張れていない |

- 「返事が渡り終わるのを待たずに終わる」と「非常停止の終了コード」の 2 本は、入出力を代役にした試験（`relay-server.test.mjs`）で落ちた（Windows の本物のプロセスでは、書き込みがその場で終わって差が出ない）。
- 「起こしたものを止めずに落ちる」の 1 本は、Workers の形の試験（作業の場所が残る）と、入出力を代役にした試験（止める処理に届かない）の両方で落ちた。この回、wrangler と workerd は自分で終わっていて、番号で止める物は無かった（毒味のあとに、残りが 0 本であることを見た）。
- Rust の通しの `UC_E2E_STRICT=1` は、端末役の置き場を渡さずに流して確かめた（ucr3Z：16 件のうち 13 件合格・3 件失敗。失敗したのは、端末役を使う 3 件。`UC_E2E_STRICT=1` を付けずに同じ形で流すと、16 件とも ok と数えられ、「判定不能」の行が 3 本出る＝ucr3Q）。
- 経緯 1：端末の側の 1 本は、最初「落ちない」と出た。毒味の台本が、vitest の色つきの出力から数を読めず、見出しの「Failed Tests 1」を集計の行と取り違えていた（記録を読むと、狙った試験が狙った理由で落ちていた）。数を読めない回を「判定不能」と出すように台本を直し、流し直して「落ちた」を確かめた。
- 経緯 2：wrangler を残す毒味（道具の 2 本目）は、最初、狙った理由（「起こした wrangler が残っている」）ではなく、後片付けの誤り（残った wrangler がフォルダをつかんでいて消せない）で落ちた。後片付けの誤りが、先に出た失敗を隠していた。試験を直して（先に落ちた回は、後片付けの誤りで上書きしない）、狙った理由で落ちることを見た。この 2 本は、残した wrangler と workerd を、命令行と実行ファイルの置き場所で見分けて番号で止めている。

**wrangler を手元で動かして分かったこと**

- 最初の煙試験（2026-12-24 10:40）は、上の表の「接続元の情報の取り寄せ」を止める前だった。そのとき wrangler は `https://workers.cloudflare.com/cf.json` を 1 回取り寄せ、`scripts/remote-relay/workers/.wrangler/cache/cf.json` に残していた（中身は見ていない。項目の名前だけを見た：`city`・`latitude`・`longitude`・`postalCode`・`asn` など）。あとで気づいて消した（コミットには入れていない）。それからは止めてあり、「止めてあること」を試験で見ている（状態のフォルダにもリポジトリにも `cf.json` ができないこと）。分かっている外への通信は、この取り寄せの 1 回（利用状況の送信と版の確かめは、`driver.mjs` を最初に書いたときから止めてあった。止める前後の通信そのものは記録していないので、「ほかに無かった」は、止めた設定と、あとで取った標本からの推定）。この 1 回は取り消せない（相手の側に、接続元の IP アドレスからの問い合わせが 1 回あった、という記録が残りうる）。
- 同じフォルダに、束の作業用のフォルダ（`tmp/bundle-*`）が 324 個残っていた。試験の終わりに wrangler を番号で止める（`taskkill /T /F`）と、wrangler は自分の作業用のフォルダを片付けない。いまは状態のフォルダの中に作らせ、状態のフォルダごと消している。
- workerd の命令行には状態のフォルダの道が出ない（出るのは workerd.exe の置き場所だけ）。残った物を探すときは、命令行ではなく実行ファイルの置き場所で探す。
- 1通も送っていない線を、部屋の側から閉じたとき：閉じる合図（4001 と理由）は時間どおりに相手へ届くが、TCP の線が実際に切れるのは、部屋がメモリから降りるとき（約 10 秒後）か、相手が自分で切るときだった。1通でも送ったことのある線は、すぐ切れる。試験用の小さな Worker で、部屋の側の 7 通りの閉じ方（その場・時計・目覚まし・別の要求・別の線の1通 など）を比べて、どれも同じだった。Node の `ws`（8.20.0）は、合図を受けてから線が切れるまで待ち（既定 30 秒）、切れたときに「閉じた」と知らせるので、試験の端末役はこの待ち時間を 0.5 秒にしている。本物の Cloudflare とブラウザで同じかは確かめていない。
  - 経緯：最初は「目覚まし（alarm）の中で閉じたから届かない」と見立てて、部屋の中の時計に替えたが、結果は同じだった（見立ては外れ）。小さな Worker で切り分けて、届いていないのは合図ではなく TCP の切断だと分かった。時計の形は、保存場所へ書かない利点があるので残した。

**別のモデルによる見直し（1 回目・2026-12-24）で直したこと**

b0f02487 の形を、書いた本人でない別のモデルに読んでもらった（読むだけ・費用 0）。出た 10 件を、コードと試験に当たって確かめ、次のとおり直した。

| 出た指摘 | 直したこと |
|---|---|
| 押し出しが失敗したままの PC へ次の1件を積むと、後の番号だけが先に届き、PC が先の1件（取り消しでも）を捨てる | 失敗したままの PC へは、まだ渡していない分を番号の順に全部まとめて押す。PC の部屋は、渡せなかった1件より先を渡さない。試験を足した |
| 起こすときに、状態のフォルダの `wrangler-project` を、中を確かめずに消していた | 起動のたびに新しいフォルダ（`wrangler-project-<乱数>`）を作り、消すのは自分が作ったそのフォルダだけ。前からあるフォルダが残ることを試験で見る |
| 起こしている途中で失敗すると、起こした wrangler が残る。中継サーバーが札のファイルを書けないときも同じ | 失敗したら、止めてから誤りを返す。試験を足した |
| 中継サーバーは、標準入力が終わると、受け取った操作に返事をしないまま終わる | 返事をしてから終わる。試験を足した |
| 状態のフォルダ・wrangler の道を相対で渡すと、起きない | 絶対の道に直して使う。試験を足した |
| PC の札のファイルを書き直せないことを、黙って流していた | 誤りの種類を 1 回だけ知らせ、やり直す。試験を足した |
| Rust の通しは、前提が欠けると何もせずに「ok」になる（15 件しか確かめていないのに 17 件が ok と出る） | `UC_E2E_STRICT=1` で失敗にする。説明書の数を「合格／飛ばした／判定不能」に分けた |
| 「番号の順に届く」試験が、届いた順ではなく番号で探して読んでいた（順が入れ替わっても通る） | 届いた順に読む。順を逆にする毒味で落ちることを見た |
| 「起動し直しても残る」試験が、区分（RUNner 利用中）を見ていなかった | RUNner 利用中で 4 台を登録した本人と、使う PC を選んだ本人が、起動し直しても残ることを見る |
| 説明書が「wrangler を渡さないと判定不能で飛ぶ」と書いていたが、飛ぶのは Workers だけの試験で、ほかは失敗する | 上の「動かし方」を実物に合わせた |

この見直しが見たのは、ふつうの動き・説明書と実装の一致・試験の効き・道具の動き。**札・期限・持ち主・台数の決まりを破る道が無いかを探すことは、この見直しの対象に入っていない**（見直した側が対象から外した。下の「確かめていないこと」）。

**別のモデルによる見直し（2 回目・2026-12-24）でしたこと**

1 回目の直し 10 件と、足した 2 つの決まり（名乗る前の線の時間と本数・使う PC を選ぶ）を入れた形（4feb19dd）を、書いた本人でない別のモデルに、もう一度読んでもらった（読むだけ・費用 0）。頼んだのは「直しと足した決まりが、説明書のとおりに動き、試験がそれを見張れているか」の 13 の問い。13 の問いのどれも、対象から外されなかった。重い指摘は無く、5 件が出た。コードに当たって確かめ、次のとおりにした。

| 出た指摘 | したこと |
|---|---|
| 中継サーバーが、標準出力へ書いた返事が渡り終わるのを待たずに終わる（Windows 以外では、最後の返事が欠けることがある）。10 秒の非常停止が、ふつうの終わりと見分けられない。試験道具は、子の出力を読み切る前に「終わった」と数える | 直した。返事が渡り終わるのを待ってから終わる。非常停止は、標準エラーに 1 行書いて終了コード 1。試験道具は、出力を読み切ってから「終わった」とする。書き込みを遅らせる・終わらせない試験（`relay-server.test.mjs`）を足した |
| 「選んだ PC を外すと、選択から消える」を、試験が見張れていない（外した直後は、差が見えない） | 試験を足した：選んだ PC を外し、登録し直しても、前の選択が戻らないこと。選んだ最後の 1 台を外すと、登録した順の 3 台に戻ること |
| Workers の形では、時間切れの確かめが部屋の順番待ちに並ぶ。名乗りの確かめが 10 秒をまたいだ線は閉じられず、黙っている線を閉じるのも遅れることがある | コードは直していない（部屋の返事が遅いときだけで、害が小さい）。説明書を実物に合わせた（上の「名乗る前の線の時間と本数」「2つの形で違うところ」）。順番待ちの外で閉じる形にすると、閉じた線に接続の控えが残る道ができるので、いまの形を残した |
| やり直しの「8 回まで」は、PC ごとではなく、本人の部屋で 1 つに数えている | コードは直していない（届く順番や重なりには影響しない）。説明書を実物に合わせた（上の「本人の部屋」） |
| wrangler を起こす前の用意で失敗すると、作ったばかりの空の作業の場所が残る | 直していない（ディスクの空きが無いときなど）。下の「分かっている残り」に書いた |

見直した側が、試験の足りない所として挙げたものから、1 つを試験に足した：使う PC に入っていない PC にも、本人の部屋の知らせ（取り消し）は届くこと。

直しを自分で確かめている途中で、もう 1 つ見つけて直した：親（試験）が先にいなくなり、中継サーバーが返事を書けなくなると、その場で落ちて、起こしたものを止める処理に届かなかった。手元の実物（Workers の形・直す前の 4feb19dd）で測ると、wrangler と workerd は 1 秒以内に自分で終わっていたが、作業の場所（一時フォルダ）が残った。書けなくなったら、起こしたものを止めてから誤りで終わるようにして、試験を足した（同じ測り方で、直したあとは、プロセスもフォルダも残らない）。

2 回目の見直しは、読むことと、入出力を代役にした小さな台本 2 本で確かめている（終わり方の試験は、その台本のやり方を借りて書いた）。中継の試験・wrangler・Rust は、見直した側では流していない（上の数は、書いた本人の記録）。1 回目に対象から外された「決まりを破る道を探すこと」は、2 回目にも頼んでいない。

**分かっている残り（本番に出す段で決める・直す。いまは直していない）**

- 名乗る前の線の上限は PC の部屋ごと。入口全体の本数の上限は無い（たくさんの PC の番号へ 1 本ずつつなぐ形は絞れない）。名乗る前の線からの1通のたびに、PC の部屋は鍵の部屋へ信頼の一覧を取りに行く。本番に出す前に、入口の側で数を絞る。
- UNIHUB で使う PC を選ぶ画面は手元のみ。運用の許可先も本番の署名の鍵も未設定。
- 設計 7-2 の「同時に見ている PC の数（1 人）」「帯域」「異常な使い方の検知」は無い（値が決まっていない）。
- PC を外したあと、同じ PC の番号を別の人が登録できる。PC の番号は、いまは開発用の環境変数の値（既定は `pc-dev`）で、本番でだれが・どう振るかは決めていない。振り方を決めるときに、ほかの人の番号とぶつからない・当てられない形にする（中身は、端末と PC の間の暗号で守られている）。
- 鍵の部屋の鍵は開発用の合成の値で、部屋の保存場所に平文（JWK）で置いている。本番の鍵の置き方（Cloudflare の秘密の値・取り替えの手順）は決めていない。
- 記録（`log.mjs` の形）は、部屋のメモリに最新 5,000 件を持つだけで、部屋が降りると消える。本番でどこへ出すかは決めていない。
- PC の番号が道の名前に出る（入口の通信の記録に残る形）。本番で番号を振るときは、本人や端末の名前のような読める値を入れない。
- 本人の番号は、試験の操作から本人の部屋へ渡している。本番の入口（UNIHUB が本人を確かめて呼ぶ口）はまだ無い。
- 本番で端末のページを配る場所は未決。
- 端末の一覧の1通では、本人の部屋の「まだ渡していない分」を PC へ渡さない（渡すのは、押し出し・目覚まし・PC の名乗りのとき）。
- 状態のフォルダを残す使い方（`UC_WORKERS_STATE`）で wrangler が異常に終わると、その回の作業の場所（`wrangler-project-<乱数>`）が状態のフォルダに残る（次の起動では消さない。手で消す）。wrangler を起こす前の用意（設定の写しを書く所）で失敗したとき（ディスクの空きが無い、など）も、作ったばかりの空の作業の場所が残る（状態のフォルダを渡していないときは、一時フォルダごと）。
- 使う PC を選ぶ口（`choosePcs`）は、形の違う入力をゆるく受ける（一覧でない値は「選んでいない」に戻す扱いにし、文字でない値は読み飛ばす）。本番の入口を作るときに、形の違う入力は断る。

**確かめていないこと**

- 本番相当の費用・多数の PC と端末での負荷・地域をまたぐ遅れ。無料の実環境での範囲は上記参照。
- 本人の部屋と鍵の部屋がメモリから降りた時機（PC の部屋は実環境で確認）。名乗る前の線を閉じたあとの TCP の切れ方（上の「分かったこと」）。
- 部屋を起こさずに返す pong が、本物の Cloudflare でも同じに返ること。
- とても大きな枠の、本物の Cloudflare での扱い（手元の workerd では 2MB の枠が部屋まで届いた。本物の土台の受信の上限は確かめていない）。
- 使う PC に入っていない PC へ、ブラウザのページからつなぎに行ったときの画面（確かめたのは、端末の側の進め方の単体試験と、中継の試験まで）。
- 目覚まし（alarm）のやり直しが 8 回で尽きたあとの動き（つなぎ直しで渡ることは、台帳の決まりの試験で見ている）。
- 部屋の保存場所を読み直す所（`load()` の2回目）と、合い言葉が空のときに断る所（`bearer`）は、外して落ちるかを別には見ていない。端末の名乗りの前に本人の部屋へ聞く所の「札を先に確かめる」は、外しても試験が落ちない（断る理由の順番は決まりの本体が守るので、外から見えない。毒味で確かめた）。
- 0.0.0.0 で待たせる毒味と、接続元の情報の取り寄せを戻す毒味は、流していない（Windows の防火壁の窓が出る・外へ通信が出るため。自分の判断）。
- Workers の形で、名乗りの確かめが 10 秒をまたぐ場面と、部屋が別の部屋の返事を待っているあいだに時間切れが来る場面（読んで確かめた。実物では起こしていない）。
- 中継サーバーの終わり方の直し（返事が渡り終わるのを待つ）を、Windows 以外の実機で流すこと。確かめたのは、入出力を代役にした試験（書き込みを遅らせる・終わらせない・誤りにする）と、Windows の実物。Windows では、パイプへの書き込みがその場で終わるので、直す前の形でも返事は欠けない。
- **札・期限・持ち主・台数の決まりを破る道が無いかを、書いた本人でない目で探すこと。** 1 回目の見直しは、この部分を対象から外した（札を持たない線・登録していない PC・ほかの人の PC への操作・取り消し・期限・素の設定、の 6 つの問いは「判定不能」のまま）。2 回目の見直しにも、この部分は頼んでいない。書いた本人の試験と毒味（上）はあるが、別の目での確かめは済んでいない。

### 門を開ける切り替えの設計（2026-12-24・設計と試験だけ・配布版の動きは変えていない）

台帳の A10、A12〜A14。`app/managed.rs` から `switch.rs` を呼ぶ。開発用の門と管理経由の線を同時には使わない。配布版の許可先は空のまま。

#### 開ける条件（6 つ全部）

| 順 | 条件 | 決める人 | 分かる場所 | いまの値 |
|---|---|---|---|---|
| 1 | この版に、行き先の範囲が入っている（`dest::RELAY_HOSTS` が空でない） | 版を出す側 | 手元（版そのもの） | 空（入れていない） |
| 2 | 利用者が、設定で「使う」を選んでいる | 利用者 | 手元（設定） | PC ごとに設定。既定 OFF、許可先が空の版では非表示 |
| 3 | UNIHUB にサインインしている | 利用者 | 手元 | 既にある（本体の端末接続のサインイン） |
| 4 | 運営が受付を開けている | 運営 | 管理の返事 | 手元で実装。本番の受付は無効（台帳 B3） |
| 5 | 管理が渡した行き先が、1 の範囲の `wss://<名前>[:<番号>]/pc`（`dest::parse_wss`） | 運営 | 管理の返事 | 同上 |
| 6 | 管理が PC の札を渡した（署名・PC の番号・行き先を確かめるのは、線の側） | 運営 | 管理の返事 | 同上 |

- 1〜3 がそろうまで、管理へは聞きに行かない（`may_ask`）。いまの配布版は 1 が欠けているので、この機能のための通信は起きない。
- 理由は 1 つだけ返す（表の順で、最初に欠けたもの）。行き先・札の値は、理由に入れない。
- UNIHUB は組織の制限を本人の確認時に読み、遠隔または外部接続が禁止なら新しい札を出さない。PC の元の共有が終了した時点で会話の紐付けも外す。
- 開発用の門（`gate`）とは別の入口。開発用の版で環境変数があるときは、これまでどおり `gate` だけが決める。

#### 閉じ方（版を出し直さずに閉じられるか）

| だれが | どう閉じる | 効くまで | 版の出し直し |
|---|---|---|---|
| 運営 | 管理の返事で「受付を閉じている」を返す（条件 4） | PC が次に聞きに行ったとき（管理の再照会は応答後 30〜60 秒を過ぎた次の本人確認。PC が動いていても約 2 分と通信の時間がかかる場合がある） | 要らない |
| 運営 | 札を出すのをやめる | 出ている札の期限まで（最長 10 分） | 要らない |
| 利用者 | 設定を「使わない」に戻す・サインアウトする | すぐ（`decide` が `Off` を返す） | 要らない |
| 組織の管理者 | 組織の制限で遠隔を止める | 本人の部屋の知らせが PC へ届いたとき | 要らない |
| 版を出す側 | 行き先の範囲を空に戻した版を出す | 利用者が更新したとき | 要る |

- 開いている間に管理へ聞けなかったとき（通信が切れたとき）は、いまの線をそのままにする（`Keep`）。管理が落ちただけで、全員の線を切らないため。線の側の守り（PC の札の期限・本人の部屋との線が 20 秒切れたら命令を受けない）は、別に効く。
- 閉じても、PC の上の AI の作業は止まらない（止まるのは遠隔の接続だけ）。登録した端末は消さない。
- サインアウトと「すべての端末を切断」は、これまでどおり、登録した端末を全部外す（`owner_signed_out`・`owner_revoked`）。切り替えが `Off` を返すこととは別の動き。

#### PC の設定と失効

- 「端末」の「この PC で中継接続を使う」。設定はアプリ専用フォルダの `remote-relay/enabled` に置く。起動時に Rust が読み、メイン画面の `remote_relay_configure` で変更する。OFF は線を止める。期限切れは再サインインの案内に戻す。
- 明示的な全切断とサインアウトでは、再起動後の OFF 中にも PC 共通の `owner.generation` を進める。古い世代の許可と申請は次の名乗り前に除く。期限が切れただけなら失効中の接続を止め、許可は残す。旧版は共通世代を認識できない。戻す場合は PC の再承認と中継の登録の見直しが必要。
- UNIHUB の PC 全体の切断は中継にも渡す。途中で通信が切れた場合は次の PC の札の前に再処理する。メールから単一端末の許可だけを取り消したときは PC 全体を切らない。
- 期限切れとアプリ終了では PC 専用の `endSession` を送る。以前の経路の後始末だけを行い、中継の全解除は行わない。配布前に UNIHUB がこの命令を受け取れる版になっていることを確認する。
- 共有中に PC が一時的に切れ、先に端末が札を求めたときは `offline` で待つ。PC の名乗りがあり許可が無いときだけ `pending`。共有の変更や終了、接続先の選び直し、アカウントの再確認が必要なときは自動復帰を止める。
- 条件 1 が欠けている版では、項目を出さない（押しても開かないものを見せない）。いまの配布版がこれに当たる。

#### 配布版で門を開けるとき（台帳 B6）に変える所

1. `dest::RELAY_HOSTS` に、本番の中継の名前の範囲を入れる（`switch.rs` の試験「配布版の値では_どの組み合わせでも開かず_管理へも聞かない」が落ちるので、試験と、この節の「いまの値」を一緒に直す）
2. 版の許可先と UNIHUB サーバーの許可先を同じ運用先にする。
3. UNIHUB と中継の受付設定、管理専用の認証、署名の鍵、組織の方針を実環境で検証する。
4. 実機で既定 OFF、設定、時刻、接続失敗、期限、取り消しを確認する。
5. PRIVACY・README・DESIGN を合わせる（下書きは別に用意した。公開していない）

段2の受付には、1 の範囲を入れた版への更新が要る。README は受付時に必要な版を案内する形に変更した。

2026-12-26 の実装では、`app/managed.rs` が本人の確認後に `switch.rs` を通して照会する。配布先の表は空のままで、設定も照会も無効。許可先が入った版だけで、メイン画面の「端末」から PC ごとに選ぶ（既定 OFF）。設定の一括取り込みには含めない。管理の返事を使うには OS の保管庫、登録した PC 用の署名付きの札、指定の wss 行き先と TLS の確認が必要。本人の確認が切れたら止め、OFF 後に届いた応答は使わない。待機中の本人確認の目安を、有効な PC だけ約 1 分に縮める。管理の照会はその間に 1 回以上休む場合がある。管理の一時的な通信断では現在の線を維持し、閉鎖の返事では止める。

#### 運用構成の準備（受付停止中）

[設定の雛形・配置前の照合・停止と復旧](../scripts/remote-relay/workers/production/README.md) は手元の候補。前節までの開発用の鍵の部屋と別に、非公開の署名サービス、管理からの取消、計測と新規受付を扱う。運用先の候補は `relay.zuboland.jp`。ひな形は受付停止で、月の上限と受付の枠は空欄（実際の値は公開しない設定案にだけ書く）。鍵と外部通知先は含めない。計測前は新規を受けない。

#### 管理と費用を見積もるときの前提

- PC の札は 5 分。端末の札は 60 秒で、残りの半分を目安に更新する。PC を丸一日つないだ概算では、待機時の本人確認、`relayProfile`、`relayPc` を毎分各 1 回と置くと、PC 1 台あたり 4,320 要求／日。従来の待機時の本人確認だけなら 10 分おきで 144 要求／日。端末側の更新や会話中の照会、中継の内部呼び出し、DB の処理は別に数える。
- PC の札 3 回の更新で 0 回になったのは、PC の部屋の保存行への追加の書き込みだけ。線の控えの更新、署名の確認や鍵の取得、休止からの復帰は残る。旧形式は保存行の期限を引き継ぐ。控えに移した後で旧版に戻すと旧版は新しい期限を読めないため、更新中の線はつなぎ直す。
- `/manage` は既定で閉じ、開発用の `/dev/op` と分離。本人確認、利用区分、組織の制限は UNIHUB が確認する。手元の管理試験は `workers/management.test.mjs`。配布の許可先と本番の鍵が決まるまでは、開発用の鍵で配布版を開けない。

#### 確かめたこと（`switch.rs` の試験 8 件）

- 配布版の値（`dest::RELAY_HOSTS`）では、手元の条件 4 通り × 管理の返事 21 通り × いま開いているか 2 通りの 168 通りのどれでも開かず、管理へも聞かない。同じ 168 通りを、範囲の入った版で回すと、開く組み合わせがある（確かめが空回りでないことの確かめ）
- 6 つがそろったときだけ開く／1 つ欠けると、その理由で閉じる／理由は、決めた順で最初に欠けたもの／手元の 3 つがそろうまで、管理へ聞かない
- 行き先は、版の範囲の `wss` だけ（`ws://127.0.0.1`・範囲の外・似た名前・番地・道つきは閉じる）
- 開いている間に聞けなかったら、いまの線のまま。閉じる合図・設定・サインアウトは、開いていても効く
- 版に入れる名前は、そのまま行き先として通る形だけ（いまは空なので、何も確かめていない＝名前を入れたときのための見張り）
- 毒味 9 本（`switch.rs` と `dest.rs` を 1 か所ずつ壊して、`remote_relay` の試験を回す）：9 本とも試験が落ちた。壊していない形は 125 件が合格

| 壊し方 | 落ちた試験 |
|---|---|
| 手元の条件を見ずに、管理の返事だけで決める | 5 件（配布版の値では開かない・6 つがそろったときだけ開く・1 つ欠けると閉じる・理由の順・開いている間） |
| 運営が受付を閉じていても開ける | 4 件 |
| PC の札が無くても開ける | 2 件 |
| 管理に聞けていないとき、開いていなくても「そのまま」を返す | 2 件 |
| 設定が「使わない」でも管理へ聞く | 5 件 |
| サインインしていなくても管理へ聞く | 5 件 |
| 行き先を、版の範囲と照らさない | 2 件 |
| 版に、行き先の範囲を入れる（試験と説明書を直さずに門を開ける変更を入れた形） | 2 件（`switch.rs` の「配布版の値では…」と、`dest.rs` の「本番の名前の範囲が空のあいだは…」） |
| 理由の順を入れ替える（設定より先にサインインを見る） | 1 件 |

#### 決まっていないこと

- 手元の候補では通常停止と予算300%で次回の更新も拒否する。予算100%または72時間以上の未計測では新規だけを止め、既存線は更新する。UNIHUB が `/manage` で計測と配信確認を行い、退会時には本人と PC の部屋を空にする。運用先の実測、費用と制限値の承認、計測・通知の実接続は別途必要。
- 受付が閉じている間に、PC が管理へ聞きに行く間（案：60 秒より長くする）
- 管理の本番の口の形（道の名前・返事の項目・PC が自分を示す方法）。`feed` の形は、手元の偽の管理との間の仮のもの

### 長い時間つないだままの通し（2026-12-24・手元だけ・費用 0）

台帳の A11。時間がたっただけでは合格にしない作りにした。札の取り替え・つなぎ直し・失効などを決めた数だけ起こして、起きた数と比べ、端末が受けた出来事の取りこぼしと重複を数える。

#### やり方

- 試験は `e2e.rs` の `e2e_soak_renewals_reconnects_and_revocations_lose_nothing_and_repeat_nothing`。短い回（ふだんの通しの中で 5 周）と、長い回（`UC_SOAK_MINUTES=<分>`。決めた時間のあいだ、周を重ねる）がある
- 端末は 3 台（無料の扱いの上限）。A＝つないだまま、札を取り替え続ける（操作もできる）。B＝周ごとに離れて戻る（見るだけ）。3 台目＝札を取り替えずに期限で閉じられる役と、取り消される役
- 長い回の設定：端末の札 45 秒・PC の札 90 秒（どちらも、期限の 3 分の 1 を過ぎたら取り替える）・取り替えない端末の札 4 秒・何もしない時間 20 秒・1 日の登録の上限 400 件・閉じた跡を待つ長さ 5 秒
- どの周でも、出来事を流し、命令を送り（同じ番号での送り直しを含む）、札を取り替え、取り替えない札の期限切れを見て、B が離れて戻る。決めた周ごとに、次を足す

| 足すこと | 長い回での間 | 見ること |
|---|---|---|
| 長く離れて戻る | 4 周に 1 回 | B が、まとめ 1 つと、その続きで追いつく（PC が持っている直近 200 件より前の分は、まとめに入る） |
| 取り消し（4 つの形を順に） | 8 周に 1 回 | 取り消した端末の接続は `revoked`、残る端末の古い世代の札の接続は `old_gen` で閉じる。前の札・取り直した札が断られる。残る端末は、取り直した札でつながり、続きから受ける |
| PC の線が切れて戻る | 8 周に 1 回 | 端末の接続が閉じる。PC が名乗り直し、端末がつなぎ直して、続きから受ける。切れる前の命令を送り直しても、実行は 1 回 |
| 何もしない時間 | 4 周に 1 回 | そのあとも線が生きていて、出来事と命令が通る。Workers の形では、部屋がメモリから降りて起き直した数を数える |
| 組織の制限の切り替え | 8 周に 1 回 | 操作を止めているあいだ、命令は見るだけの扱いで断られる。戻せば通る |
| 本人の部屋で登録して、PC の前で断る | 8 周に 1 回 | 断った端末の札では、つながらない |
| 署名の鍵の取り替えと外し | 5 分ごと | 取り替えたあとも線が続く。使わなくなった鍵は、外せる時刻を過ぎてから一覧から外れる |

- 取り消しの 4 つの形＝本人の部屋から 1 台・PC の線の命令で 1 台・本人の部屋から全部・PC の側から全部。全部の取り消しのあとは、残す端末も登録し直す（本人の部屋で登録して、PC の前で許す）
- 接続が閉じたら、中継の記録に残った理由（`revoked`・`expired`・`ok`・`failed`）を、その場で確かめる。閉じるのを待つだけでは、札の期限で閉じたのと見分けられない（下の毒味で分かった）
- 予定と違うことは、その場では止めずに覚えて続け、終わりに失敗にする。記録（JSON）は周ごとに書き直すので、途中で止まっても、そこまでの数と止まった場所が残る。予定と違うことの行には、始めてからの秒を付ける。記録（JSON）に残す行は 200 行までで、それより後の行は、標準エラーにだけ出る（行の数の全部は、記録の `problems_total` に入る。下の 180 分の回は、この数を入れる前の試験なので、行の数は標準エラーから数えた）
- 終わりに、1 日の登録の上限（残りを使い切って、次の登録が断られること）・PC が名乗る本人の部屋の番号・外した鍵の数・予定した数と起きた数・札の期限より長く続いた線があったかを見る。札の期限より長く続いた線が 1 本も無い回は、判定不能として失敗にする（取り替えを見られていないため）
- 長い回は、コミットの写し（中継の台本と、試験の実行ファイル）から起こす。作業中の木を触っても、回っている通しには混ざらない。下の 180 分の回は、a14628ab の写し（下の「切れた札の境目と時計」の直しを入れる前の形）

#### 結果（長い回 180 分・両方の形を同時に）

| 形 | 周 | かかった時間 | 流した出来事 | 予定と違うことの行 | A（つないだまま）が受けた出来事 | B（離れて戻る）が受けた出来事 | 終わり方 |
|---|---|---|---|---|---|---|---|
| Node の中継 | 851 | 180.4 分 | 80,105 | 468 | 80,105 件・欠け 0・重なり 0・後戻り 0・中身の違い 0 | 34,832 件＋まとめ 213 つ（45,060 件分）・欠け 0・重なり 0・後戻り 0・中身の違い 0 | 終わりまで回って、失敗（終了コード 101。予定と違うことがあるため） |
| Workers の形 | 845 | 180.2 分 | 79,640 | 0 | 79,640 件・欠け 0・重なり 0・後戻り 0・中身の違い 0 | 34,588 件＋まとめ 212 つ（44,840 件分）・欠け 0・重なり 0・後戻り 0・中身の違い 0 | 終わりまで回って、合格（終了コード 0） |

予定と違うことの行の中身：

- Node の中継：468 行・4 種類。5 行＝「切れた札でつなぐと、理由なしで閉じた」（最初は周 394・始めてから 4,959 秒）／458 行＝「PC が断った端末の札の数が 1（0 のはず）」（最初は周 394・始めてから 4,962 秒）／4 行＝「期限（4000 ms）より早く閉じた（1068 ms）」（最初は周 718・始めてから 9,108 秒）／1 行＝「予定した数と起きた数が違う（ticket_expiries：予定 851・起きた 850）」（最初は周 851・始めてから 10,825 秒）
- Workers の形：0 行

Node の中継の回は、通しとしては失敗で終わった。行の中身は、取り替えない札の期限切れの確かめが外れた 5 周の行と、その回を周の終わりと終わりの確かめで数え直した行だけ。どの回も、中継の時計と PC の時計が合っていなかった回で、試験の比べ方が原因だった（下の「切れた札の境目と時計」。切れた札は、どの回も通っていない）。出来事の欠け・重なり・後戻り・中身の違いは、どちらの形も 0。

予定した出来事と、起きた数（予定／起きた）：

| 出来事 | Node の中継 | Workers の形 |
|---|---|---|
| 命令（A が送る） | 1,312／1,312 | 1,302／1,302 |
| 同じ番号での命令の送り直し（実行は 1 回） | 1,312／1,312 | 1,302／1,302 |
| つなぎ直したあとの、前の命令の送り直し | 106／106 | 105／105 |
| 見るだけの端末（B）の命令を断る | 851／851 | 845／845 |
| 端末の札の取り替え（同じ接続のまま） | 709／709 | 704／704 |
| PC の札の取り替え（同じ線のまま） | 324／324 | 339／339 |
| 取り替えない札の期限切れ（PC が閉じる・切れた札ではつなげない） | 851／850 **違う** | 845／845 |
| B が離れて戻る | 851／851 | 845／845 |
| 長く離れたあとのまとめ | 213／213 | 212／212 |
| 閉じられたあとのつなぎ直し（A・B） | 426／426 | 422／422 |
| PC の線が切れて戻る | 106／106 | 105／105 |
| 何もしない時間 | 213／213 | 211／211 |
| 取り消し：本人の部屋から 1 台 | 27／27 | 27／27 |
| 取り消し：PC の線の命令で 1 台 | 27／27 | 27／27 |
| 取り消し：本人の部屋から全部 | 27／27 | 26／26 |
| 取り消し：PC の側から全部 | 26／26 | 26／26 |
| 端末を足す：本人の部屋で登録して、PC の前で許す | 186／186 | 183／183 |
| 端末を足す：PC の線の命令で | 27／27 | 27／27 |
| 本人の部屋で登録した端末を、PC の前で断る | 106／106 | 105／105 |
| 1 日の登録の上限を越えた登録を断る | 1／1 | 1／1 |
| 組織の制限の切り替え（操作を止めて、戻す） | 106／106 | 106／106 |
| 署名の鍵の取り替え | 35／35 | 35／35 |
| 使わなくなった鍵を一覧から外す | 35／35 | 34／34 |

Node の中継の「取り替えない札の期限切れ（PC が閉じる・切れた札ではつなげない）」は、記録では 851／850 だが、起きた数は、正しくは 846（確かめが外れた 5 周は、起きた数に入らない。直す前の試験は、予定と違うことの行が 200 に達したあとの 4 周を、問題が出ていても、起きた数に入れていた。中継が切れた札を `expired` で断った数は 846 で、合っている）。この数え方は、下の「試験の直し 2」で直した

閉じた接続と、中継の記録に残った理由（どの行も、決まりどおりの理由のときだけ数える。違う理由・跡が無いときは「予定と違うこと」に入る）：

| どの接続が：中継の記録に残った理由 | Node の中継 | Workers の形 |
|---|---|---|
| a・PC の線が切れたあとの接続：failed | 107 | 106 |
| a・取り消しで世代が上がったあとの、古い札の接続：revoked | 107 | 106 |
| b が自分で切った接続：ok | 851 | 845 |
| b・PC の線が切れたあとの接続：failed | 107 | 106 |
| b・取り消しで世代が上がったあとの、古い札の接続：revoked | 107 | 106 |
| 取り消した端末の接続：revoked | 107 | 106 |
| 札を取り替えなかった接続：expired | 851 | 845 |
| 足した端末が自分で切った接続：ok | 213 | 210 |

断られた札と、その理由：

| どの札が：断られた理由 | Node の中継 | Workers の形 |
|---|---|---|
| 上限を越えた登録：too_many_today | 1 | 1 |
| 全部の取り消しのあとの端末・取り直した札：revoked | 106 | 104 |
| 切れた札：expired | 846 | 845 |
| 取り消した端末・前の札：old_gen | 107 | 106 |
| 取り消した端末・取り直した札：revoked | 107 | 106 |
| 断った端末：revoked | 106 | 105 |
| 許す前の端末：revoked | 186 | 183 |

かかった時間（ms。平均／最大／回数）：

| 何の時間か | Node の中継 | Workers の形 |
|---|---|---|
| 命令の返事 | 22／55／1,312 | 24／62／1,302 |
| 端末の札の取り替えの返事 | 0／5／709 | 7／60／704 |
| PC の札の取り替えが当てはまるまで | 10／16／324 | 23／46／339 |
| 札の期限の時刻から、接続が閉じるまで | 7／26／851 | 11／31／845 |
| A が、流した分を受け終わるまで | 453／1,824／4,098 | 452／1,640／4,071 |
| B が、流した分を受け終わるまで | 2／42／3,033 | 0／45／3,011 |
| B が戻って、追いつくまで | 947／1,837／851 | 954／1,954／845 |
| 閉じられた A と B がつなぎ直して、追いつくまで | 1,185／1,757／213 | 1,202／1,657／211 |
| PC の線が切れてから、戻るまで | 406／544／106 | 407／534／105 |
| 取り消しから、その端末の接続が閉じるまで | 0／1／107 | 5／16／106 |
| 取り消しから、古い札の接続が全部閉じるまで | 6／13／107 | 42／59／106 |
| 閉じた跡が、中継の記録に出るまで | 6／77／2,450 | 12／70／2,430 |
| 周の終わりに、中継の接続の数が落ち着くまで | 0／0／851 | 3／14／845 |

- 線と接続の長さ：Node の中継＝PC の線 108 本のうち、PC の札の期限（90 秒）より長く続いた線 105 本・いちばん長い線 1.7 分。A の接続 214 本のうち、札の期限（45 秒）より長く続いた接続 211 本・いちばん長い接続 0.9 分／Workers の形＝PC の線 107 本のうち、PC の札の期限（90 秒）より長く続いた線 105 本・いちばん長い線 1.7 分。A の接続 212 本のうち、札の期限（45 秒）より長く続いた接続 211 本・いちばん長い接続 0.9 分
- 終わりの数：Node の中継＝失効の世代 107・PC の線 108 本・PC の札の取り替え 324 回（どれも、こうなっているはずの値と同じ）。PC が断った端末の札 5（下の「切れた札の境目と時計」の 5 周。0 のはずの数）。PC が断った本人の部屋の知らせ、中継が断った PC の札の取り替え・運ばなかった数、流せなかった出来事・残せなかった状態は、どれも 0。本人の部屋の登録 400 件・番号 666。鍵の取り替え 35 回・外した鍵 35 本・一覧に載っている鍵 1 本／Workers の形＝失効の世代 106・PC の線 107 本・PC の札の取り替え 339 回（どれも、こうなっているはずの値と同じ）。PC が断った端末の札・本人の部屋の知らせ、中継が断った PC の札の取り替え・運ばなかった数、流せなかった出来事・残せなかった状態は、どれも 0。本人の部屋の登録 400 件・番号 665。鍵の取り替え 35 回・外した鍵 34 本・一覧に載っている鍵 2 本
- Workers の形：何もしない時間 211 回のうち、部屋がメモリから降りて起き直したのは 211 回。周の終わりに部屋が持っていた線は、いちばん多いときで 3 本（PC と A と B）
- 短い回（ふだんの通しの中。下の直しを 2 つとも入れた形＝コミット 0b5102ec）：Node の中継＝5 周・出来事 460 件・欠け 0・重なり 0・予定した 22 種類がどれも予定した数だけ起きた・閉じた 34 本の理由が記録に残った・予定と違うこと 0 件／Workers の形＝5 周・出来事 460 件・欠け 0・重なり 0・予定した 22 種類がどれも予定した数だけ起きた・閉じた 34 本の理由が記録に残った・予定と違うこと 0 件

12月24日に長い通しを足した当時の記録。Node の中継の通し＝合格 17／飛ばした 0／判定不能 0（本物の Edge を使う 1 件と、この通しの短い回を含む。ucd5_en・64.7 秒）。Workers の形の通し＝合格 16／判定不能 0（**本物のブラウザを使う 1 件は、Workers の形では流していない**。ucd6_ew・91.8 秒）。Rust の全体＝合格 907（ほかに、ふだんは流さない印の付いた 53 件。ucd6_lib・41.4 秒）。どれも、コミット 0b5102ec の中身で流した。JS の試験と lint は、JS と TS が同じ中身の e0fef868 で流した：`relay.test.mjs` は Node の中継＝合格 31／飛ばした 0、Workers の形＝合格 27／飛ばした 4（Node だけの 4 件）。`workers.test.mjs`＝合格 13。`relay-server.test.mjs`＝合格 4。lint＝指摘 0

#### 切れた札の境目と時計（長い回で出た「予定と違うこと」の中身）

- 起きたこと：180 分の回（直す前の試験＝a14628ab）で、Node の中継 851 周のうち 5 周で、確かめが外れた（周 394＝始めてから 4,959 秒。周 718〜721＝9,108〜9,138 秒）。Workers の形 845 周では 0 回。どれも、取り替えない札の期限切れの確かめで出た。残りの行は、PC が断った端末の札の数（0 のはず）を周の終わりごとに数え直した 458 行と、終わりの確かめの 1 行
- この確かめが見ていること：期限の短い札（長い回は 4 秒）でつなぎ、取り替えずに待つ。期限の時刻に PC が接続を閉じることと、そのあと同じ札でつなぐと、中継が `expired` で断ることを見る。札の期限の時刻は、中継が自分の時計で決めて札に書き、中継と PC が、それぞれ自分の時計で見る。直す前の試験は、①閉じたのが早すぎないか・遅すぎないかを、札を出してからの長さで比べ、②閉じたすぐ後に、同じ札でつなぎ直していた。2 つの時計が合っていない回は、①か②が外れる
- 周 394（②が外れた）：中継が札を通し（中継の時計では、まだ期限の前）、PC が期限切れで断って、線を閉じた。切れた札ではつながらない、という結果は同じ。この道筋は、下の再現で確かめたもの（あの回そのものの閉じた理由は、直す前の試験が記録していなかった）。OS の時計が合わせ直された記録は、この時刻には無い。この PC で 4 分測ると（4,751 回）、Node の `Date.now()` は、OS の精密な時計より少し遅れていて、遅れは 60 秒ごとに段になって変わった（1 分ごとの中央値：0.68・0.16・0.12・0.05 ミリ秒）。OS の粗い時計の、精密な時計からの遅れは、最大 0.86 ミリ秒だった。Node の時計は、1 分ごとに OS の粗い時計へ合わせ直す作りと読める。接続が閉じるのは、期限の時刻から平均 7 ミリ秒・最大 26 ミリ秒あと（上の表）で、切れた札でつなぐのは、その直後。あの回は、中継の時計の遅れが、その回の「期限から、閉じて、つなぎ直すまで」の時間（数ミリ秒〜数十ミリ秒）より大きかったことになる。その瞬間に、そこまで遅れた理由は、確かめていない（見立て：OS の時計の刻みが粗いあいだは、合わせ直しのたびに、刻み 1 つ分＝最大 15.6 ミリ秒まで遅れうる）
- 再現（少しの遅れの形）：作業の木の外の写しで、中継の時計を 30 ミリ秒遅らせると（下の `UC_CLOCK_LAG_MS` と同じ仕掛け）、直す前の試験は、短い回の 5 周とも、周 394 と同じ 2 つの文で落ちた（ucd1_lag30）。遅らせなければ、5 周とも通った（ucd1_lag0）
- 周 718〜721（①と②が外れた。4 周続けて）：Windows の記録（システムの記録にある、時計が変わった知らせ）では、20:06:26 に、この PC の時計が 2,935 ミリ秒進められている（時刻合わせ。過去 14 日に 9 回、1,144〜2,935 ミリ秒ずつ進められていた）。周 718 の札を出す数秒前に当たる。PC 役は OS の時計をそのまま読むので、すぐに進んだ時刻になった。Node の中継は、次に自分の時計を合わせ直すまで、進められる前の時刻のままだった。そのあいだに中継が出した 4 秒の札は、PC の時計では、残りが約 1,065 ミリ秒しかない。PC は、札に書いてある期限の時刻どおりに閉じた（札を出してから 1,068・1,076・1,078・1,080 ミリ秒）。①は、これを「早すぎる」と数えた。②は、周 394 と同じ形で外れた（中継の時計では、まだ期限の前）。周 722 からは出ていない
- 製品の扱い：直していない。切れた札は、どの回も通っていない（中継が通した回は、PC が断った。中継の記録に残る閉じた理由は `expired`＝つないでいた接続が期限で閉じるときと同じ理由。端末のページは、閉じた理由を同じ道で受ける＝コードを読んだ範囲）。PC が断った札の数は、状態の数として持つだけで、画面や知らせには使っていない。PC は、札の期限を自分の時計だけで見るので、PC の時計がずれている分だけ、閉じる時が動く（下の「分かっている残り」に書いた）。本物の端末は、回線の往復のぶん遅れてつなぐので、②の境目に入るのは、同じ PC の中でつなぐ試験にほぼ限られる、と見ている
- 試験の直し 1（コミット e0fef868）：切れた札でつなぐ前に、150 ミリ秒待つ。待っても中継が断らなければ、問題に数え、中継の記録にある閉じた理由を文に添える。中継の時計を遅らせる口（`UC_CLOCK_LAG_MS`。Node の中継だけ・試験だけ）を足した。この形で、中継の時計を 30 ミリ秒遅らせた短い回は、5 周とも通った（ucd2_lag30）。待つ長さより長く、200 ミリ秒遅らせると、5 周とも「切れた札を、中継が断らなかった（線は閉じた。中継の記録の理由：expired）」で落ちた（ucd2_lag200）。少しの遅れには効くが、時計が秒の単位で進められた直後の遅れには効かない。中継が切れた札を断らない毒（S6）は、この形でも、狙った理由で落ちた（短い回と、長い回の設定の 5 分）
- 試験の直し 2（コミット 0b5102ec）：①は、札に書いてある期限の時刻と、閉じた時の PC の時計で比べる（PC が見ているのと同じ比べ方。期限の時刻より 300 ミリ秒より早いか、3 秒より遅ければ問題）。②は、中継の時計も期限を過ぎてからつなぐ（札を受け取った時から数えて、札の長さと 150 ミリ秒がたったあと。中継の時計が遅れていても、中継の時計で見た期限は、この時までに過ぎる）。待っても中継が断らなければ、これまでどおり問題に数える。札を出した時の、中継の時計と PC の時計の差を、記録に残す（`clock_gap`）。頼んだ長さの札が出ているかは、この通しでは見ない（時計を止めた単体の試験が見る）。あわせて、数え方を 2 つ直した。予定と違うことの数は、全部を数える（`problems_total`。手順ごとの「起きた」は、この数で決める。直す前は、行が 200 に達したあとの手順を、問題が出ていても「起きた」に入れていた）。0 のはずの数は、増えた周だけを行にする（直す前は毎周書いて、1 回の出来事で、記録が同じ行で埋まった）。製品のコードは変えていない
- 直し 2 のあとの確かめ：中継の時計を遅らせた回（Node の中継）。短い回：30 ミリ秒＝5 周とも通り、記録に残った時計の差は平均 30・最大 31 ミリ秒／200 ミリ秒＝5 周とも通り、記録に残った時計の差は平均 200・最大 201 ミリ秒（遅らせない回は平均 0・最大 1 ミリ秒）。2,900 ミリ秒（時計が進められた直後と同じ大きさ）は、長い回の設定で 5 分回して、23 周とも通った（時計の差は平均 2,900 ミリ秒。切れた札は 23 回とも、中継が `expired` で断った。短い回の切れる札は 1.2 秒で、この遅れより短く、出した時にもう切れているので、長い回の設定で見た）。期限切れの確かめに当たる毒は、3 本とも、狙った理由で落ちた（下の毒味）
- 直した試験での長い回（どちらも、コミットの写しから起こして、両方の形を同時に。180 分の回り直しは、していない）：直し 1 だけ（e0fef868・60 分）＝Node の中継＝278 周・60.2 分・出来事 26,265 件・合格（終了コード 0）・予定と違うこと 0 行・予定した 23 種類が、どれも予定した数だけ起きた・欠け 0・重なり 0・後戻り 0・中身の違い 0・取り替えない札の期限切れ 278 回・PC が断った端末の札 0／Workers の形＝275 周・60.2 分・出来事 25,925 件・失敗（終了コード 101）・予定と違うこと 2 行・予定と数が違う種類：取り替えない札の期限切れ（PC が閉じる・切れた札ではつなげない）・欠け 0・重なり 0・後戻り 0・中身の違い 0・取り替えない札の期限切れ 274 回・PC が断った端末の札 0。Workers の形の行は、上の時刻合わせの瞬間の①（周 58・始めてから 748 秒。札を出してから 3,421 ミリ秒で閉じた）と、それを終わりの確かめで数え直した行：札の期限を待っているあいだに時計が進められ、PC が、進んだ時計で期限を見て閉じた。Workers の形の中継では、そのあとの周に遅れは出ていない。Node の中継の回は、同じ時刻をまたいで 0 行だった（時計が進められたあと、次の切れる札を出すまでに、中継の時計が合わせ直されたと読める。確かめてはいない）／直し 2 まで（0b5102ec・30 分）＝Node の中継＝139 周・30.4 分・出来事 13,135 件・合格（終了コード 0）・予定と違うこと 0 行・予定した 23 種類が、どれも予定した数だけ起きた・欠け 0・重なり 0・後戻り 0・中身の違い 0・取り替えない札の期限切れ 139 回・PC が断った端末の札 0・時計の差 平均 0／最大 1 ミリ秒／Workers の形＝138 周・30.1 分・出来事 13,095 件・合格（終了コード 0）・予定と違うこと 0 行・予定した 23 種類が、どれも予定した数だけ起きた・欠け 0・重なり 0・後戻り 0・中身の違い 0・取り替えない札の期限切れ 138 回・PC が断った端末の札 0・時計の差 平均 0／最大 0 ミリ秒

#### 毒味（壊した版で、通しが落ちるか）

コミット a14628ab の形で回した結果。製品のコード（PC 役・中継）を 1 か所ずつ壊して、短い回を回した。11 本のうち 11 本が、狙った理由で落ちた。壊していない形は通った。

| 壊し方 | 壊した所 | 結果 | 通しが出した文（最初の 1 件） |
|---|---|---|---|
| S1 つなぎ直しの続きで、出来事を1つ落とす | `pc.rs` | 落ちた（狙った理由） | 周 2（周の終わりの確かめ・14 秒）：a：受けた並びが違う（Follow { last: 300, events: 299, snapshots: 0, covered: 0, missing: 1, duplicat… |
| S2 つなぎ直しの続きで、出来事を1つ二重に送る | `pc.rs` | 落ちた（狙った理由） | 周 2（周の終わりの確かめ・14 秒）：a：受けた並びが違う（Follow { last: 300, events: 301, snapshots: 0, covered: 0, missing: 0, duplicat… |
| S3 同じ番号の命令を、もう一度実行する（覚えを使わない） | `commands.rs` | 落ちた（狙った理由） | 周 1（命令・0 秒）：送り直しの返事が違う：Result { command_id: CommandId("00000000-0000-4000-8000-000050000001"), state: Done, du… |
| S4 札を取り替えても、接続の期限を延ばさない | `line.rs` | 落ちた（狙った理由） | a：出来事の前に線が閉じた（158 まで・いま 153） |
| S5 取り消しで世代が上がっても、中継が古い札の接続を閉じない | `room-core.mjs` | 落ちた（狙った理由） | 周 2（取り消し（本人の部屋から 1 台）・18 秒）：a・取り消しで世代が上がったあとの、古い札の接続：中継が閉じた理由が expired（revoked のはず） |
| S6 中継が、期限の切れた札を断らない | `ticket.mjs` | 落ちた（狙った理由） | 周 1（札の期限切れ・1 秒）：切れた札でつなぐと、理由なしで閉じた |
| S7 PC が、当てはめた本人の部屋の番号を名乗らない | `line.rs` | 落ちた（狙った理由） | 周 5（終わりの確かめ・37 秒）：PC が名乗りで渡した本人の部屋の番号が 0（24 のはず） |
| S8 端末が切っても、中継が接続を覚えたままにする | `room-core.mjs` | 落ちた（狙った理由） | 周 1（長く離れて戻る・3 秒）：b が自分で切った接続：中継の記録に、閉じた跡が無い（中継が接続を覚えたまま） |
| S9 PC が、全部の取り消しで端末を外さない | `pc.rs` | 落ちた（狙った理由） | 周 4（取り消し（本人の部屋から全部）・22 秒）：取り消した端末・取り直した札がつながった |
| S10 PC の線が切れても、中継が端末の接続を閉じない | `room-core.mjs` | 落ちた（狙った理由） | 周 3（PC の線が切れて戻る・28 秒）：a・PC の線が切れたあとの接続が、閉じずに残った |
| S11 中継が、端末の札の取り替えで期限を延ばさない | `room-core.mjs` | 落ちた（狙った理由） | a：出来事の前に線が閉じた（158 まで・いま 152） |

最初の毒味（コミット e317a9da の形）では、次の 2 本が、狙いどおりには落ちなかった。通しの見落としだったので、試験を直した（a14628ab）。製品のコードは変えていない。

| 壊し方 | 壊した所 | 結果 | 通しが出した文（最初の 1 件） |
|---|---|---|---|
| S5 取り消しで世代が上がっても、中継が古い札の接続を閉じない | `room-core.mjs` | 落ちない |  |
| S8 端末が切っても、中継が接続を覚えたままにする | `room-core.mjs` | 落ちた（狙った言葉は出ていない＝理由を読む） | 札の取り替えの返事の前に線が閉じた |

- 1 本目：接続が閉じるのを待つだけだったので、短い回の札の期限（6 秒）で PC が閉じたのを、取り消しで閉じたものと数えていた（取り消しから全部が閉じるまで：壊した版 平均 5,502ms・壊していない版 7ms）。直し＝閉じた理由を、中継の記録で確かめる
- 2 本目：周の終わりに、接続の数を 10 秒まで待っていたので、そのあいだに札の期限で数が合っていた（待ち：壊した版 最大 4,791ms・壊していない版 0ms）。直し＝端末が自分で切った接続も、その場で跡を確かめる。周の終わりの待ちを、札の期限より十分に短くする

長い回の設定（札 45 秒・待ち 5 秒）でも回した（3 本を 2 分ずつ、残りの 8 本を 5 分ずつ）：2 分ずつの 3 本は、3 本が、狙った理由で落ちた（S5・S8・S10）。5 分ずつの 8 本は、7 本が、狙った理由で落ちた（S1・S2・S3・S4・S6・S9・S11）。残りの 1 本（S7）は、落ちたが、狙った文に届く前に、周 22 の「PC の線が切れて戻る」で「a がつながらない（Relay("revoked")）」で止まった（下の注。狙った理由で落ちた数には入れていない）。壊していない形の 5 分の回は通った。壊していない形の 2 分の回は、「判定不能：PC の札の期限（90000 ms）より長く続いた線が無い（いちばん長くて 68963 ms）」の 1 件で止まり、ほかの確かめは通った（2 分では、札の期限より長く続く線を見られない＝判定不能。合格には数えていない）

注（S7 の長い設定の回）：S7 は、PC が、当てはめた本人の部屋の番号の代わりに 0 を名乗る壊し方。中継は、PC が名乗った番号より新しい取り消しを、PC の一覧に重ねてから使う。0 と名乗ると、前の周の「本人の部屋から全部」の取り消しが、そのあと登録し直した端末にもう一度かかり、PC の線が戻ったあとの A のつなぎ直しが `revoked` で断られた。壊した結果として起きることなので、通しが壊れを見つけたことは同じ。短い回では、終わりの確かめ（名乗った番号の食い違い）で落ちている

直し 2 を入れた形（コミット 0b5102ec）で、期限切れの確かめに当たる毒を回した（S12・S13 は、このとき足した）：S6 中継が、期限の切れた札を断らない＝落ちた（狙った理由）。出た文は「切れた札を、中継が断らなかった（線は閉じた。中継の記録の理由：expired）」／S12 PC が、札の期限より 1 秒早く接続を閉じる＝落ちた（狙った理由）。出た文は「期限の時刻より 996 ms 早く閉じた」／S13 PC が、札の期限から 4 秒たつまで接続を閉じない＝落ちた（狙った理由）。出た文は「期限から 4005 ms 遅れて閉じた」／壊していない形は通った

#### 通しを書いて分かったこと

- 製品のコードが送る取り消しは「全部」だけ（`app.rs` の `owner_revoked`・`owner_signed_out`）。1 台だけの取り消し（`Ctl::Revoke` に端末を付けた形）と、PC の線の命令での端末の登録（`Ctl::Register`）は、線の処理にはあるが、本体の画面からは送らない。通しでは、本人の部屋から 1 台を取り消す道（本番では UNIHUB の側の操作）と合わせて、4 つとも回している
- 無料の扱いでは、PC 役が 4 台目の端末を断る。通しの端末を 3 台にして、取り消した台の空きへ次の端末を足す形にした（最初の版は、4 台目を足そうとして止まった）
- 取り消しのあと、PC は、外した端末の接続を自分で閉じる。残る端末の、古い世代の札の接続は、PC は閉じない。閉じるのは中継（世代の上がった一覧を受けたとき）

#### この通しで見ていないこと

- PC の起動し直し・中継の起動し直し（起動し直しそのものは、別の試験で見ている）
- PC の眠りと復帰、本物の端末、携帯の回線
- 直した試験が、本当に OS の時計が合わせ直された回を受けること（この PC では、OS の時刻合わせは 1〜2 日に 1 回（過去 14 日に 9 回）。直し 2 の長い回のあいだには、起きなかった。中継の時計を遅らせる口で、同じ大きさの遅れを作って確かめただけ。札の期限を待っているあいだに時計が進められる形（直し 1 だけの Workers の回で出た形）は、手元では作れないので、直し 2 では受けていない）
- 切れたことに気づかない線（端末が黙って消えたとき、中継は、札の期限までその接続を持つ。端末ごとの生存確認は無い）
- 24 時間をまたぐ覚え（命令の番号・1 日の登録の数）
- 実際の Cloudflare での 180 分の通し。ブラウザのページを使った長い通し
- 毒味は Node の形だけ（Workers の形では回していない）
- 長い回のあいだ、同じ PC で、ほかの重い作業も動かした：180 分の回を始めてから 2〜35 分＝短い回の毒味。41〜89 分＝門の切り替えの毒味・全体の試験・clippy・Node の中継の通し。90〜134 分＝長い設定の毒味。135 分〜終わり＝試験の直し 1 の組み立て・通し・時計を遅らせた回・毒味・最後の確かめと、直し 1 の 60 分の回 2 本。この PC では、ほかの会話の作業も動いていて、その時間は記録していない

### 確かめていないこと

- 本物の会話を共有して流す確かめ（「試し方」の 4〜5。UNIHUB へのサインインが要る）。開発用の版の起動・線・登録を認める画面・PC の札の取り替え・起動し直しは、上の「実際の画面での通し」で流した。共有中の会話の出来事と命令は、窓の側は vitest で、Rust の側は窓の代わり（`FakeWindow`。`RemoteView.act` の要る所だけを写し、確かめ→入れる→返事の順に動くもの）で確かめた。
- 試験から届かない配線：owner-link.ts の `startRelay`（前の共有の流しを先に止める所を含む）、`owned_link::owner_link` が `relay_follows` を呼ぶ所（`relay_follows` そのものは通し試験で呼んだ）、app.rs の Tauri の命令の本体（`remote_relay_share` が開発用の情報を書き直す所・`remote_relay_check` の 2 秒の待ち。中で使う `dev_info`・`write_dev_info`・札の読み方は試験した）。
- 端末の側で、出来事の差分（`view-delta.ts` の形）から表示を組み立て直すところは、手元版で確かめた（上の「端末側（ブラウザ）の手元版」）。本物の会話の表示（道具の行・長い会話・確認の種類）をそのまま流した確かめはまだ。
- 配布版を作っての確かめ（門が閉じることは `gate::read` に配布版の値を渡す試験で確かめた。`cfg!(debug_assertions)` を渡す配線そのものは試験していない）。
- macOS・Linux。
- 長い時間つないだままにしたときは、手元で数時間の通しを流した（上の「長い時間つないだままの通し」）。その通しで見ていないこと（PC と中継の起動し直し・眠りと復帰・本物の端末と携帯の回線・切れたことに気づかない線・24 時間をまたぐ覚え・実環境での 180 分）は、まだ。中継が遅いとき・枠が詰まったとき。
- 出来事が 16KB を超えたとき（窓の側で 12KB に収めるので届かない見込み。超えたときは記録に足さず、数だけ数える）。

### 分かっている残り

- 段2の命令は、UNIHUB の `check` を毎回呼ばない。管理経由では短期の札と PC の許可を使う。開発用の手元の中継と環境変数を使う経路は別に残る。
- PC の鍵は本人ごとに OS の保管庫に置く。保管庫が使えないとき、管理経由の接続は停止する。その起動だけ有効な鍵を使うのは開発用の経路だけ。
- 状態を残せずに 0 から始めた PC では、PC の前で許可した端末も、台帳の流し直しで「待ち」に戻る（もう一度、PC の前で許可する）。PC の前で断った登録も「待ち」に戻る（断ったことは台帳に無い）。どちらも、勝手に許可されることはない。
- 取り消した端末を「この起動のあいだ戻さない」一覧は残さない。起動し直したあとは、世代（`gen`）が残っているので古い札は通らず、許した端末の一覧からも外れている。開発用の環境変数（`_DEV_DEVICES`）に書いた端末は、起動のたびに登録し直される。
- 本体で 1 台を取り消しても、段2の端末は全部取り消す（段2の端末は本体の許可の番号と結び付いていない）。取り消した端末は、この起動のあいだ戻らない。
- `dev_device` の鍵のファイルには、端末役の合成の秘密鍵が入る（開発の試し用。中身は画面・記録に出さない。使い終わったら消す）。
- 窓へ渡した命令は、窓が確かめるまで最長 8 秒、PC 役が覚えている（8 件まで。それより多いと、受け付ける前に `rejected`）。
- まとめが 1 枠に収まらないあいだは、前のまとめと、そのあとの続きを使う（直近の 200 件の中なので、追いつくのに足りる）。
- 1 秒ごとに表示を読んで比べるので、変わったことが端末へ届くまで最長 1 秒ほどかかる。
- PC は、端末の札の期限を、自分の時計だけで見る（札に書いてあるのは期限の時刻だけで、出した時刻は無い）。PC の時計が中継より進んでいると、進んでいる分だけ早く接続を閉じ、残りの長さがその分より短い札は、期限切れで断る。遅れていると、遅れている分だけ長く通す（中継は、つなぐ時と、中身を渡す時に、自分の時計で期限を見る）。手元の PC の時計は、14 日のあいだに 9 回、1.1〜2.9 秒ずつ進められていた（OS の時刻合わせ。上の「切れた札の境目と時計」）。秒の単位のずれは、札の長さ（手元の既定は 60 秒）に比べて小さい。時計が分の単位でずれた PC では、段2の接続が `expired` で閉じる・断られる。UNIHUB の管理の返事と PC の時計が 1 分以上違えば、PC は線を止め、時刻合わせを案内する。札の期限そのものは変えない。
- DESIGN.md の「本人の PC 間や UNIHUB からの接続は別経路。`owned_link.rs` が接続を管理し…」と、PRIVACY.md の「UNIHUB を通して PC につなぐ場合」（経路は Cloudflare と Tailscale）は、段2の線について書いていない。段2は開発用の門の内側だけで、配布版では動かないので、どちらも書き換えていない（配布版で動かす段で、両方を直す）。足す文の下書きは用意した（リポの外・公開していない。決まっていない所は【未決】のまま）。README の「受付を始めるときに、アプリの更新は要りません」という旧案内は削除し、受付時に必要な版を案内する形に直した（上の「門を開ける切り替えの設計」）。
