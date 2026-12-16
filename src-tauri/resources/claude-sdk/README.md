# Claude をつなぐ SDK の置き場

- `bridge.mjs` と `LICENSE-claude-agent-sdk.md` は `node scripts/build_claude_sdk.mjs` が作る（配布のビルドでは `npm run build:tauri` の中で作る）
- `bridge.mjs` は Anthropic の Claude Agent SDK を含み、Apache-2.0 ではなく Anthropic の条件（https://code.claude.com/docs/en/legal-and-compliance）で使う部品なので、リポジトリには入れない
- このファイルは、`bridge.mjs` がまだ無いときも同梱の指定（tauri.conf.json の resources）が空にならないように置いている
