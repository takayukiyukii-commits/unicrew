//! 端末接続（本人のスマホなどから、自分の PC の会話を見て操作する）の PC 側の核。
//!
//! この段で作るのは、手元だけで動く決まりの部分です（外への通信なし・費用 0）。
//! - 通信の約束事（`protocol`。lib/remote/protocol.ts と同じ形）
//! - 端末との暗号の線（`noise`。Noise_IK_25519_ChaChaPoly_BLAKE2s を snow の公開 API のまま使う。PC は responder）
//! - 命令の重複・停止の扱い（`commands`）、会話ごとの出来事と差分の復元（`history`）
//! - 記録（`record`。許可した項目だけ。本文・札・鍵の生の値を入れる道を作らない）
//! - RUNner の判定の受け口と台数（`entitlement`。本番の判定先にはつながない）
//! - 上をまとめる PC 役（`pc`）
//!
//! 段2（開発用の門の内側だけ）：
//! - 本物の命令の受け口（`window`。既存の端末接続 owned_link と同じ道で窓へ渡し、lib/office/owner-link.ts の確かめを通す）
//! - 中継との線（`line`・`ws`。127.0.0.1 の手元の中継だけ）と、閉じた門（`gate`）、Tauri との配線（`app`）
//! - 中継の行き先の決まりと TLS の線（`dest`・`ws::connect_tls`。本番の名前の範囲が決まるまで、どこからも呼ばれない部品）
//! - 信頼の一覧と PC の札を HTTP で受け取る口（`feed`。開発用の門では手元の偽の管理だけ）
//! - PC の鍵の置き場（`keystore`。OS の鍵の保管庫。次の起動でも同じ鍵を使う）
//! - 配布版で門を開けるときの決まり（`switch`。設計と試験だけで、まだどこからも呼ばれない）
//!
//! 配布版の既定では線を起動しない（`gate`）。設計と確かめたことは docs/remote-relay.md。
//! 模擬（`mock`）と、段1の道具のうち段2でまだ使っていないものがあるので、`dead_code` を許している。
#![allow(dead_code)]

pub mod app;
pub mod clock;
pub mod commands;
pub mod dest;
pub mod entitlement;
pub mod feed;
pub mod gate;
pub mod history;
pub mod keystore;
pub mod line;
pub mod mock;
pub mod noise;
pub mod pc;
pub mod protocol;
pub mod record;
pub mod switch;
pub mod ticket;
pub mod window;
pub mod ws;

#[cfg(test)]
mod e2e;
#[cfg(test)]
mod tests;
