#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    if let Some(code) = deck_lib::theme_asset_worker::run_worker_if_requested() {
        std::process::exit(code);
    }
    deck_lib::run()
}
