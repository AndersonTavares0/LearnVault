//! LearnVault domain.
//!
//! This crate holds the domain rules shared by the server (Axum) and the desktop
//! application (Tauri). It knows nothing of HTTP, Tauri, async or response formats:
//! it exposes typed operations and errors and receives, as explicit parameters, the library
//! root already resolved by the platform integration, the `library_id` and the `owner_id`.
//!
//! Current state: workspace and SQLite persistence with a single migration chain (1.2),
//! library scanner and media identity (1.3), rescan policy (1.4), derived catalog
//! (1.5), safe media resolution (1.6), study progress (1.7) and explicit media
//! removal (1.8).

#![forbid(unsafe_code)]
#![warn(missing_docs)]

pub mod annotations;
pub mod auth;
pub mod catalog;
pub mod course_detect;
pub mod courses;
pub mod db;
pub mod error;
pub mod ids;
pub mod legacy_import;
pub mod media;
pub mod migration_backup;
pub mod ordering;
pub mod paths;
pub mod player;
pub mod pomodoro;
pub mod removal;
pub mod rescan;
pub mod roots;
pub mod scanner;
pub mod search;
pub mod source;
pub mod structure;
pub mod study;
pub mod subtitles;
pub mod sync;
pub mod titles;
pub mod transcript;

mod migrations;

pub use annotations::{
    MAX_PDF_PAGE, MAX_PDF_RECTS, NewPdfAnnotation, PdfAnnotation, PdfAnnotationColor,
    PdfAnnotationKind, PdfRect, create_pdf_annotation, delete_pdf_annotation,
    list_all_pdf_annotations, list_pdf_annotations, pdf_annotation_media_id, update_pdf_annotation,
};
pub use auth::{
    AuthSession, AuthUser, LocalUserSummary, MAX_DISPLAY_NAME_CHARS, SessionSummary,
    bootstrap_admin, bootstrap_admin_with_change_required, can_user_access_course, create_session,
    create_session_for_verified_password, create_user, delete_session, delete_user,
    find_user_by_username, has_admin, list_user_course_access, list_user_sessions, list_users,
    prune_expired_sessions, record_session_activity, revoke_user_session, session_user,
    set_user_course_access, touch_session, update_credentials, update_credentials_and_session,
    update_user_admin, update_user_display_name,
};
pub use catalog::{
    Availability, Catalog, CatalogFile, CatalogNode, CatalogScanStatus, NodeRole,
    SubtitleLessonOwner, build_catalog, build_catalog_below, course_file_lessons, natural_cmp,
    shape_course_catalog, subtitle_lesson_owners,
};
pub use course_detect::{
    auto_promote_roots, detect_course_folders, dismiss_root_prefix, dismissed_keys,
    restore_root_prefix,
};
pub use courses::{
    CourseRoot, CourseRootError, LEGACY_LIBRARY_ID, MAX_COURSE_DESCRIPTION_CHARS,
    course_id_from_path, course_source_folder, course_title, list_course_descriptions,
    list_course_titles, preserve_unreadable, set_course_description, set_course_title,
};
pub use db::{
    CURRENT_SCHEMA_VERSION, Database, PrivateTempDir, file_has_current_schema, file_schema_version,
    private_staging_dir, private_staging_file,
};
pub use error::{Error, Result};
pub use legacy_import::{LegacyImportOptions, LegacyImportReport, import_go_database};
pub use media::{
    MediaReference, OpenMedia, find_media_by_path, find_media_library_id, open_media,
    open_media_file, open_media_reference, validate_media_reference,
};
pub use ordering::{CatalogOrder, apply_order, order_siblings, sibling_paths, validate_siblings};
pub use paths::{KeyMode, relative_path_key};
pub use player::{
    DEFAULT_PLAYBACK_SPEED_PERCENT, MAX_PLAYBACK_SPEED_PERCENT, MAX_SUBTITLE_LANGUAGE_CHARS,
    MIN_PLAYBACK_SPEED_PERCENT, PlayerPreference, player_preference, set_player_preference,
};
pub use pomodoro::{
    DEFAULT_DAILY_FOCUS_MINUTES, DailyMission, FocusDay, FocusKind, FocusSession,
    FocusSessionInput, FocusSummary, MAX_DAILY_FOCUS_MINUTES, MIN_DAILY_FOCUS_MINUTES,
    RewardSummary, claim_daily_mission, claim_daily_mission_today, daily_focus_goal, focus_summary,
    focus_summary_on, list_focus_sessions, record_focus_session, reward_summary, reward_summary_on,
    set_daily_focus_goal, set_weekly_goal, weekly_goal,
};
pub use removal::{MediaRemovalImpact, MediaRemovalOutcome, media_removal_impact, remove_media};
pub use rescan::{
    MediaMetadataUpdate, PROBE_BATCH_LIMIT, RescanSummary, UnprobedBatch, UnprobedMedia,
    apply_incremental_scan, apply_rescan_result, apply_scan, apply_source_scan, is_pdf_path,
    is_probable_av_extension, list_unprobed_media, probe_media_hash, probe_pdf_page_count, rescan,
    try_probe_pdf_page_count, update_media_metadata,
};
pub use roots::{
    Partition, RootError, SourceRoot, demote_root, list_roots, partition_scan, promote_root,
    root_source,
};
pub use scanner::{MediaKind, ScanOutcome, ScannedFile, scan};
pub use search::{
    MAX_SEARCH_QUERY_CHARS, MAX_SEARCH_RESULTS, MIN_SEARCH_QUERY_CHARS, SearchBookmarkHit,
    SearchFlashcardHit, SearchLessonHit, SearchNoteHit, SearchResults, SearchSubtitleHit,
    fts_query, search, sync_course_index,
};
pub use source::{
    CourseSource, LocalSource, MAX_SOURCE_READ, SourceEntry, SourceError, SourceResult, scan_source,
};
pub use study::{
    Flashcard, FlashcardReview, FlashcardReviewStats, GlobalStudyNote, MAX_BOOKMARK_LABEL_CHARS,
    MAX_FLASHCARD_REVIEWS, MAX_RECENT_STUDY, MAX_STUDY_PAGE, MediaBookmark, ReviewRating,
    StudyCursor, StudyDay, StudyFavorites, StudyNote, StudyPage, StudyProgress, StudySummary,
    count_due_flashcards, count_flashcard_reviews, create_flashcard, create_media_bookmark,
    create_study_note, delete_flashcard, delete_media_bookmark, delete_study_note,
    flashcard_media_id, flashcard_media_id_for_owner, flashcard_review_stats, list_all_flashcards,
    list_all_media_bookmarks, list_all_study_notes, list_favorites, list_flashcard_reviews,
    list_flashcards, list_media_bookmarks, list_study_notes, media_bookmark_media_id,
    media_bookmark_media_id_for_owner, recent_study, record_position, reset_flashcard,
    review_flashcard, set_completed, set_completed_elsewhere, set_course_favorite,
    set_flashcard_suspended, set_lesson_favorite, study_note_media_id,
    study_note_media_id_for_owner, study_page, study_progress, study_summary, study_summary_on,
    undo_flashcard_review, update_flashcard, update_study_note,
};
pub use subtitles::{
    GeneratedSubtitle, MAX_SUBTITLE_BYTES, ParsedCue, RemoteSubtitleCandidate, RemoteSubtitleRead,
    SubtitleIndexSummary, TranscriptionSource, apply_remote_subtitle_read,
    available_generated_subtitle, clear_remote_subtitles_for_libraries,
    clear_unavailable_remote_subtitles, delete_generated_subtitle, generated_subtitle,
    generated_subtitle_cues, has_subtitle_cues, index_subtitles, parse_subtitle_cues,
    publish_generated_subtitle, remote_subtitle_candidates, render_webvtt, transcription_source,
};
pub use sync::{
    DEFAULT_RETENTION_SECS, MAX_PULL_BATCH, MAX_SYNC_BATCH, MAX_SYNC_ID_CHARS,
    MAX_SYNC_POSITION_SECONDS, MediaPair, OutboxTally, PruneOutcome, PushOperationResult,
    PushOperationStatus, PushOutcome, RefusedOperations, RefusedReason, SERVER_DEVICE_ID,
    SYNC_PROTOCOL_VERSION, SyncBatch, SyncMedia, SyncOperation, SyncOperationInput, SyncPayload,
    SyncState, acknowledge_operations, apply_operations, browser_write, discard_refused,
    enqueue_operation, journal_enabled, list_local_sync_media, list_sync_media_for_user,
    load_sync_media_pairs, match_media, outbox_tally, pending_count, pending_operations,
    prune_sync, pull_operations, pull_operations_for_user, push_operations,
    push_operations_for_user, queue_bookmark_create, queue_bookmark_delete, queue_completed,
    queue_completed_elsewhere, queue_flashcard_create, queue_flashcard_delete,
    queue_flashcard_update, queue_note_create, queue_note_delete, queue_note_update,
    queue_position, queue_preference, queue_review, queue_review_undo, record_push_results,
    reset_pull_cursor, store_sync_media_pairs, sync_state,
};

pub use transcript::{LessonTranscript, lesson_transcript};

/// Exposes the raw SQLite migration steps for integration tests.
#[doc(hidden)]
pub fn migration_steps_for_test() -> &'static [&'static str] {
    migrations::MIGRATIONS
}

pub use db::restore_from_with_rollback_path_for_test;
