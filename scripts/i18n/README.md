# T3 の翻訳候補を照合する

Python 3.10 以降と Git を使う。T3 の指定コミットが手元に必要。ネットワークや翻訳 API は使わない。

```sh
python scripts/i18n/t3_translation_candidates.py --t3 ../t3code_src
python scripts/i18n/t3_translation_candidates.py --t3 ../t3code_src --out ../translation-review
python -m unittest discover -s scripts/i18n -p test_t3_translation_candidates.py
```

出力先を省くと件数だけを表示する。指定すると両リポジトリの外に新しいフォルダを作る。既存フォルダには書き込まない。

- `summary.json` の数は英語の種類数ではなく、UNICREW の辞書とキーの組で数える。`exact` は英語の文字列完全一致。`simple_gt` は GT の単純な差し込みを変換した追加分。`aligned_ja` は日本語が全出典で一致した数。`any` と `all` は1言語以上と9言語すべてで残った項目。`pairs` は項目と言語の組の総数。
- `review.json` には英語が一致した項目ごとに、日英、T3 のアプリと原文キー、各言語で保留した理由を記録する。保留理由は重複する。言語別のファイルは候補だけを収録する。
- `t3_translation_contexts.json` には日英の意味と用途を見た項目だけを登録した。追加時は実際の使用箇所を確認し、辞書名・キー・日英の両方を記録する。許可、削除、金額、認証、製品名などを自動採用しない。文が変わった項目は再確認する。
- 同じ英語が別の日本語に対応する場合、各言語で訳が割れる場合、差し込みの名前や回数が変わる場合は保留。未翻訳と同じ綴りの語も保留する。各言語の自然さや操作の意味は人が最後に確認する。アプリの辞書には自動反映しない。

翻訳元は T3 Code 64fe9a63 の web・desktop・mobile。Copyright (c) 2026 T3 Tools Inc.（MIT）。候補と一緒に `LICENSE` と `NOTICE.md` を保管する。
