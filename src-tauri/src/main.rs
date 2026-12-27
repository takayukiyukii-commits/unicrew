// Prevent additional console window on Windows in release
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(all(test, windows))]
mod conversation_window_tests;
#[cfg(all(test, windows))]
mod runner_approvals_tests;

fn main() {
    // 端末用の unicrew.exe（本体の写し）として起動されたときは、本物にフォルダを渡してすぐ終わる（追補635）。
    unicrew_lib::run_if_shim();
    unicrew_lib::run_if_stdio();
    unicrew_lib::run()
}
