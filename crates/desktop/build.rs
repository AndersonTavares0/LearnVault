//! Build script of the desktop crate.
//!
//! `try_build` reads `tauri.conf.json`, resolves the ACL from `capabilities/` and, with
//! [`tauri_build::AppManifest`], generates the `allow-<command>` permissions of the application's IPC commands
//! (`desktop_catalog`, `desktop_import_course`, `desktop_remove_course`,
//! `desktop_import_course_cover`, `desktop_remove_course_cover`, `desktop_rescan`,
//! `desktop_study_progress`, `desktop_record_position`, `desktop_set_completed` and
//! `desktop_recent_study`, `desktop_set_course_order` and `desktop_reset_course_order`). It
//! opens no sockets nor depends on a display; runtime validation belongs to
//! `tauri dev`/`tauri build`.

fn main() {
    let attributes =
        tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(&[
            "desktop_catalog",
            "desktop_import_course",
            "desktop_remove_course",
            "desktop_import_course_cover",
            "desktop_remove_course_cover",
            "desktop_rescan",
            "desktop_search",
            "desktop_study_progress",
            "desktop_record_position",
            "desktop_set_completed",
            "desktop_recent_study",
            "desktop_study_state",
            "desktop_study_summary",
            "desktop_list_notes",
            "desktop_create_note",
            "desktop_update_note",
            "desktop_delete_note",
            "desktop_list_bookmarks",
            "desktop_create_bookmark",
            "desktop_delete_bookmark",
            "desktop_list_pdf_annotations",
            "desktop_create_pdf_annotation",
            "desktop_update_pdf_annotation",
            "desktop_delete_pdf_annotation",
            "desktop_list_flashcards",
            "desktop_list_all_flashcards",
            "desktop_create_flashcard",
            "desktop_update_flashcard",
            "desktop_delete_flashcard",
            "desktop_review_flashcard",
            "desktop_list_flashcard_reviews",
            "desktop_due_flashcard_count",
            "desktop_list_favorites",
            "desktop_set_course_favorite",
            "desktop_set_lesson_favorite",
            "desktop_record_focus_session",
            "desktop_list_focus_sessions",
            "desktop_focus_summary",
            "desktop_reward_summary",
            "desktop_claim_daily_mission",
            "desktop_weekly_goal",
            "desktop_set_weekly_goal",
            "desktop_media_removal_impact",
            "desktop_remove_media",
            "desktop_set_course_order",
            "desktop_reset_course_order",
            "desktop_check_update",
            "desktop_download_update",
            "desktop_restart_to_update",
            "desktop_media_capabilities",
            "desktop_open_in_system_player",
            "desktop_read_media_slice",
            "desktop_playback_preferences",
            "desktop_save_playback_preferences",
            "desktop_sync_state",
            "desktop_sync_configure",
            "desktop_sync_login",
            "desktop_sync_logout",
            "desktop_sync_now",
        ]));
    tauri_build::try_build(attributes).expect("falha ao executar o tauri-build do LearnVault");
}
