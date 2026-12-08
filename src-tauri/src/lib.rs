mod calendar;
mod commands;
mod db;
mod engine;
mod error;
mod ics;
mod imap;
mod models;
mod oauth;
mod render;
mod secrets;
mod smtp;

use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            let dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&dir)?;
            let db = db::Db::open(&dir.join("mail.db"))?;
            let engine = engine::Engine::new(db, app.handle().clone());
            let calendars = calendar::Calendars::new(engine.db.clone(), app.handle().clone());
            calendars.spawn_refresh_loop();
            app.manage(calendars);
            app.manage(engine.clone());
            tauri::async_runtime::spawn(async move { engine.start_all().await });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_settings,
            commands::set_setting,
            commands::list_accounts,
            commands::save_imap_account,
            commands::add_google_account,
            commands::update_account,
            commands::reorder_accounts,
            commands::set_account_notify,
            commands::delete_account,
            commands::list_folders,
            commands::list_messages,
            commands::search_messages,
            commands::get_message,
            commands::set_flag,
            commands::move_messages,
            commands::delete_messages,
            commands::archive_messages,
            commands::sync_now,
            commands::sync_folder,
            commands::load_older,
            commands::send_message,
            commands::save_attachment,
            commands::open_attachment,
            commands::attachment_files,
            commands::list_calendars,
            commands::add_calendar,
            commands::update_calendar,
            commands::delete_calendar,
            commands::refresh_calendars,
            commands::calendar_events,
            commands::open_external,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
