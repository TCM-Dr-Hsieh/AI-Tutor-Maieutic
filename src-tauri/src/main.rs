// 正式版在 Windows 不顯示主控台視窗
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    ai_tutor_maieutic_lib::run()
}
