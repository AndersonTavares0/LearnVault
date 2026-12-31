// Tauri's `invoke` enters only the desktop bundle: in the HTTP bundle the `DesktopTransport` is
// eliminated by dead-code elimination together with this import, so neither Tauri enters
// the web SPA nor does a `fetch` enter the desktop.
import { invoke } from '@tauri-apps/api/core';
import { isSourceFailure, sourceFailure } from '@/lib/source-failure';
import { tr } from './i18n';
import { SESSION_EXPIRED_EVENT } from './session-guard';

/** What the learner reads when the server cannot be reached at all; the browser's "Failed to fetch" never reaches the UI. */
export const unreachableMessage = () => tr('Cannot reach the LearnVault server. Check your connection and try again.', 'Não foi possível falar com o servidor do LearnVault. Verifique sua conexão e tente novamente.');

// Every HTTP call below goes through this: a network failure (a TypeError from the browser) becomes a
// readable, translated error, while a cancellation (AbortError) still passes through as it is.
const request = async (...request: Parameters<typeof globalThis.fetch>): Promise<Response> => {
	try {
		return await globalThis.fetch(...request);
	} catch (error) {
		throw error instanceof TypeError ? new Error(unreachableMessage(), { cause: error }) : error;
	}
};

// All tabs share one cookie, so another tab can sign in as someone else. A page stays with the first account it saw
// until that account signs out; every call but the session probe and the sign-in names it, and the server refuses
// the call when the cookie opens another one. It is a check, never a credential (docs/design/security.md).
let account: string | null = null;
export const pageAccount = () => account;

const fetch = async (...call: [url: string, init?: RequestInit]): Promise<Response> => {
	if (!account) return request(...call);
	const [url, init] = call;
	const headers = new Headers(init?.headers);
	headers.set('X-LearnVault-User', account);
	const response = await request(url, { ...init, headers });
	// Thrown here, so no caller mistakes it for a 409 of its own and drops what it was saving.
	if (response.status === 409 && await responseError(response.clone()) === 'account_changed') {
		window.dispatchEvent(new CustomEvent(SESSION_EXPIRED_EVENT));
		throw new Error(tr('Another account signed in to this browser, so nothing was saved.', 'Outra conta entrou neste navegador, então nada foi salvo.'));
	}
	return response;
};
/** The same request, for clients that live outside this file (lib/ai.ts, lib/transcription.ts). */
export { fetch as accountFetch };

/** Ends a read that hangs, where the browser can. */
const timeoutSignal = (ms: number): RequestInit | undefined =>
	typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function' ? { signal: AbortSignal.timeout(ms) } : undefined;

/** Stable code the server answers with (403) until the temporary credentials are replaced. */
export const CREDENTIALS_CHANGE_CODE = 'credentials_change_required';

/** What the learner reads when a request is refused for that reason; the raw code never reaches the UI. */
export const credentialsChangeMessage = () => tr('Change your temporary password in Settings before continuing.', 'Troque sua senha temporária em Ajustes antes de continuar.');

/** True for the localized message and for the raw code, so a caller never has to know which one it holds. */
export const isCredentialsChange = (error: unknown): boolean => error instanceof Error && (error.message === CREDENTIALS_CHANGE_CODE || error.message === credentialsChangeMessage());

export type User = { userId: string; username: string; displayName?: string | null; role: string; isAdmin: boolean; mustChangeCredentials: boolean; canTranscribe?: boolean; canUseAi?: boolean; avatarVersion?: number | null };
export type LocalUser = { userId: string; username: string; displayName?: string | null; isAdmin: boolean; createdAt: number; lastSeenAt?: number | null; disabled?: boolean; canTranscribe: boolean; canUseAi: boolean; allowedCourseIds: string[] | null };
export type UserSession = { sessionId: number; createdAt: number | null; lastSeenAt: number | null; expiresAt: number; userAgent: string | null; isCurrent: boolean };
/** A remote WebDAV source as the API reports it: never the secret, only whether one is stored. */
export type RemoteSource = { id: string; name: string; url: string; username: string | null; hasPassword: boolean; credentialError: boolean };
export type SourceConnectionTest = { ok: boolean; entries: number | null; error: string | null };
/** `free` can be chosen; the others already are, or contain, a chosen course. */
export type SourceFolder = { name: string; path: string; state: 'free' | 'root' | 'inside_root' | 'contains_root' };
export type SourceListing = { path: string; folders: SourceFolder[]; mediaFiles: number; otherFiles: number; truncated: boolean };
export type SourceRootEntry = { id: string; name: string; path: string };
export type SourceRootsResult = { created: SourceRootEntry[]; skipped: { path: string; reason: string }[] };
export type SourceScanSummary = { complete: boolean; inserted: number };
export type FileEntry = { name: string; path: string; size: number; mediaId?: string; mtimeSeconds?: number; kind?: string; availability?: string; unverified?: boolean; durationSeconds?: number; pageCount?: number; /** Set on a subtitle track the server generated: where it is read, instead of the course folder. */ generatedUrl?: string };
export type Lesson = { title: string; path: string; media: FileEntry[]; subtitles: FileEntry[]; materials: FileEntry[]; availability?: string; unverified?: boolean };
// Each top-level catalog node is a course with an opaque identity (`courseId`). Inner nodes
// do not carry the identity: the whole tree belongs to the top-level course.
/** How clear the course folder's organization is, and the facts that lowered it. */
export type CourseStructure = { confidence: 'high' | 'medium' | 'low'; concerns: string[] };
export type CatalogScanStatus = 'not_started' | 'incomplete' | 'complete';
export type CatalogNode = { title: string; path: string; role: string; courseId?: string; coverVersion?: number; sourceFolder?: string; description?: string; remote?: boolean; scanStatus?: CatalogScanStatus; structure?: CourseStructure; files: FileEntry[]; looseFiles: FileEntry[]; children: CatalogNode[] };
export type Catalog = { complete: boolean; looseFiles: FileEntry[]; nodes: CatalogNode[] };
// Native selection of a course folder is desktop-specific: over HTTP the server
// registers courses by path and no path crosses the frontend.
export type TransportKind = 'http' | 'desktop';
export type StudyProgress = { mediaId: string; positionSeconds: number; completed: boolean; updatedAt: number | null; recorded: boolean };
/** Per-user playback preferences. Speeds arrive as percentages of normal speed. */
export type PlaybackPreferences = { videoSpeed: number; audioSpeed: number; subtitleLanguage: string };
export type RecentStudy = { items: StudyProgress[] };
/** One page of the complete study state; `nextCursor` is opaque and `null` on the last page. */
export type StudyStatePage = { items: StudyProgress[]; nextCursor: string | null };
export type StudyDay = { day: string; active: boolean };
export type StudySummary = {
	currentStreak: number;
	longestStreak: number;
	today: string;
	todayActive: boolean;
	atRisk: boolean;
	weekActiveDays: number;
	completedLessons: number;
	days: StudyDay[];
	/** Days with activity in the last 365 days, in ascending order (`YYYY-MM-DD`). */
	activeDaysYear: string[];
};
export type FocusKind = 'focus' | 'short' | 'long';
export type FocusSessionInput = { id: string; kind: FocusKind; plannedSeconds: number; actualSeconds: number; completed: boolean; startedAt: number; endedAt: number };
export type FocusSessionRecord = FocusSessionInput;
export type FocusDaySummary = { day: string; minutes: number; sessions: number };
export type FocusSummary = { todayMinutes: number; weekMinutes: number; weekSessions: number; totalMinutes: number; totalSessions: number; completionRate: number; bestDay: string | null; days: FocusDaySummary[]; yearDays?: FocusDaySummary[] };
export type MissionId = 'lesson' | 'focus-two' | 'focus-fifty';
export type DailyMission = { id: MissionId; progress: number; target: number; claimed: boolean };
export type RewardSummary = { xp: number; completedLessons: number; weeklyGoal: number; dailyFocusMinutes?: number; missions: DailyMission[]; study: StudySummary };
// State of the update check, as the local server returns it from `/api/update`.
// A network failure on the server never becomes an HTTP error: it arrives as a filled-in `error` and
// `available: false`. `enabled: false` means the check is turned off by
// configuration (no network call happens).
export type UpdateStatus = {
	current: string;
	enabled: boolean;
	available: boolean;
	latest: string | null;
	releasedAt: string | null;
	url: string | null;
	changelog: string | null;
	checkedAt: string | null;
	error: string | null;
};
export type UpdateHistoryEntry = {
	timestamp: string;
	status: string;
	from: string;
	to: string;
	message: string;
};
/** State of the server's automatic indexing job (the desktop indexes only through rescan). */
export type IndexingStatus = 'idle' | 'running' | 'done' | 'cancelled' | 'error';
export type IndexingSnapshot = {
	status: IndexingStatus;
	startedAt: number | null;
	finishedAt: number | null;
	/** End of the last run that left the catalog different. */
	changedAt: number | null;
	/** Server time of the answer. */
	checkedAt: number | null;
	progress: { filesSeen: number; added: number; changed: number; removed: number; moved: number; probed: number };
	coursesTotal: number;
	coursesCompleted: number;
	lastError: string | null;
	cancelable: boolean;
};
export type StudyNote = {
	noteId: string;
	mediaId: string;
	relativePath?: string;
	positionSeconds: number;
	content: string;
	createdAt: number;
	updatedAt: number;
};
/** A note matched by global search; `snippet` wraps matches in `<mark>`/`</mark>`. */
export type SearchNoteResult = {
	noteId: string;
	mediaId: string;
	courseId: string;
	courseTitle: string;
	lessonPath: string;
	lessonTitle: string;
	positionSeconds: number;
	updatedAt: number;
	snippet: string;
};
export type SearchCourseResult = { courseId: string; title: string };
export type SearchLessonResult = { courseId: string; courseTitle: string; mediaId: string; path: string; title: string };
export type SearchFlashcardResult = { cardId: string; mediaId: string; courseId: string; courseTitle: string; lessonPath: string; lessonTitle: string; positionSeconds: number | null; snippet: string };
export type SearchBookmarkResult = { bookmarkId: string; kind: 'bookmark' | 'pdf'; mediaId: string; courseId: string; courseTitle: string; lessonPath: string; lessonTitle: string; positionSeconds: number; snippet: string };
/** A subtitle cue matched by global search; `snippet` wraps matches in `<mark>`/`</mark>`. */
export type SearchSubtitleResult = {
	cueId: number;
	mediaId: string;
	courseId: string;
	courseTitle: string;
	lessonPath: string;
	lessonTitle: string;
	subtitleName?: string;
	startMs: number;
	endMs: number;
	snippet: string;
};
export type SearchResults = { notes: SearchNoteResult[]; courses: SearchCourseResult[]; lessons: SearchLessonResult[]; flashcards?: SearchFlashcardResult[]; bookmarks?: SearchBookmarkResult[]; subtitles?: SearchSubtitleResult[] };
export type DiscoveredCourse = { id: string; title: string; folder: string };
export type RescanResult = { discovered: DiscoveredCourse[]; complete?: boolean; failedCourses?: number };

function normalizeRescanResult(data: Record<string, unknown>): RescanResult {
	const discovered = Array.isArray(data.discovered)
		? data.discovered.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
			.map((item) => ({ id: typeof item.id === 'string' ? item.id : '', title: typeof item.title === 'string' ? item.title : '', folder: typeof item.folder === 'string' ? item.folder : '' }))
			.filter((item) => item.id && item.folder)
		: [];
	return { discovered, complete: typeof data.complete === 'boolean' ? data.complete : undefined, failedCourses: indexingCount(data.failed_courses) };
}
export type PdfAnnotationKind = 'highlight' | 'underline' | 'note';
export type PdfAnnotationColor = 'yellow' | 'green' | 'blue' | 'pink';
/** A rectangle on a page, as fractions of its width and height, origin at the top left. */
export type PdfRect = { x: number; y: number; width: number; height: number };
/** The reader's mark on a PDF page. It lives in the database; the PDF file is never written. */
export type PdfAnnotation = {
	annotationId: string;
	mediaId: string;
	page: number;
	kind: PdfAnnotationKind;
	color: PdfAnnotationColor;
	rects: PdfRect[];
	quote: string;
	content: string;
	createdAt: number;
	updatedAt: number;
};
export type NewPdfAnnotation = { page: number; kind: PdfAnnotationKind; color: PdfAnnotationColor; rects: PdfRect[]; quote?: string; content?: string };
export type Flashcard = {
	cardId: string;
	mediaId: string;
	/** Moment in the lesson where the card was made, when it was created from the player. */
	positionSeconds: number | null;
	front: string;
	back: string;
	intervalDays: number;
	nextDue: number;
	createdAt: number;
	updatedAt: number;
	suspended?: boolean;
	lapses?: number;
};
export type FlashcardReviewStats = {
	today: number;
	week: number;
	month: number;
	year: number;
	total: number;
};
/** A labelled moment in one lesson, private to its owner. */
export type MediaBookmark = {
	bookmarkId: string;
	mediaId: string;
	positionSeconds: number;
	label: string;
	createdAt: number;
};
export type ReviewRating = 'again' | 'hard' | 'good' | 'easy';
/** One row of a card's append-only review log. */
export type FlashcardReview = {
	reviewId: number;
	cardId: string;
	rating: ReviewRating;
	previousIntervalDays: number;
	nextDue: number;
	reviewedAt: number;
};
/** Recent reviews plus the full log count, so "reviewed N times" survives the limit. */
export type FlashcardReviews = {
	items: FlashcardReview[];
	total: number;
};
export type StudyFavorites = {
	courseIds: string[];
	mediaIds: string[];
};
export const STUDY_NOT_AVAILABLE = 'study_not_available';

/** Outcome of one desktop sync run. `error` is a stable code, never a message. */
export type SyncResult = { pushed: number; pulled: number; pending: number; error: string | null };
/** Desktop sync settings, queue and last run. The session cookie never reaches the webview. */
export type SyncState = {
	deviceId: string;
	pullCursor: number;
	serverUrl: string;
	signedIn: boolean;
	pending: number;
	/** Changes to lessons the server does not list for this account; retried by every sync. */
	refusedUnmatched: number;
	refusedForbidden: number;
	refusedRejected: number;
	/** Identifies exactly these undelivered changes; a discard sends it back. */
	refusedToken: string;
	lastError: string | null;
	lastResult: SyncResult | null;
};

export type DeleteOptions = { keepalive?: boolean };

export type MediaCapabilities = {

	transcoding: boolean;
	systemPlayer?: boolean;
	supportedCodecs?: string[];
};

// Custom desktop protocol for local media. The webview points only at the authorized
// `mediaId`; no path crosses the webview boundary.
export const DESKTOP_MEDIA_SCHEME = 'learnvault-media';
export const DESKTOP_MEDIA_HOST = 'localhost';

// Custom desktop protocol for the courses' custom covers. The webview points only at
// the course's opaque identity: the Rust handler resolves the file in the application's own
// covers directory.
export const DESKTOP_COVER_SCHEME = 'learnvault-cover';

// Formats and limit accepted for a custom cover. The real validation happens on the initial bytes
// (magic bytes) on the server/Rust side; here the list only guides the file picker.
export const COVER_ACCEPT = 'image/png,image/jpeg,image/webp';
export const MAX_COVER_BYTES = 4 * 1024 * 1024;

// In the embedded Chromium (WebView2 on Windows and the Android webview) a custom Tauri
// scheme is only resolved in the form `http://<scheme>.localhost`; the runtime reverts that
// prefix per request before calling the handler, which keeps seeing
// `learnvault-media://localhost/...`. On Linux (WebKitGTK) and macOS (WKWebView) the scheme
// is resolved directly. Without the right prefix Chromium does not resolve the scheme and the resource does not
// load. Detection uses only the current webview's `userAgent`, with no new dependency.
function desktopProtocolBase(scheme: string, userAgent: string): string {
	return /Windows|Android/i.test(userAgent) ? `http://${scheme}.localhost` : `${scheme}://${DESKTOP_MEDIA_HOST}`;
}

export function desktopMediaUrl(mediaId: string, userAgent: string): string {
	return `${desktopProtocolBase(DESKTOP_MEDIA_SCHEME, userAgent)}/${encodeURIComponent(mediaId)}`;
}

/** URL of the custom cover on the desktop, addressed by the course's opaque identity. */
export function desktopCoverUrl(courseId: string, userAgent: string): string {
	return `${desktopProtocolBase(DESKTOP_COVER_SCHEME, userAgent)}/${encodeURIComponent(courseId)}`;
}

/** Daily copy of the database kept in the server's backup folder. Times are Unix seconds. */
export type AutomaticBackup = { enabled: boolean; keep: number; lastBackupAt: number | null; lastBackupName: string | null; lastError: string | null };

export interface Transport {
	me(): Promise<User | null>;
	login(username: string, password: string): Promise<User>;
	logout(): Promise<void>;
	catalog(): Promise<Catalog>;
	// Desktop: triggers the native picker and registers the chosen folder as a course.
	importCourse(): Promise<void>;
	// Server: registers a course by the path the admin gives, or a relative folder under --library-root.
	importCoursePath(path: string, folder?: string): Promise<void>;
	// Removes a course from the registry, without touching the files.
	removeCourse(courseId: string): Promise<void>;
	setCourseDescription?(courseId: string, description: string | null): Promise<string | null>;
	/** Title shown instead of the folder name; `null` goes back to it. The folder is never renamed. */
	setCourseTitle?(courseId: string, title: string | null): Promise<void>;
	rescan(): Promise<RescanResult | void>;
	/** State of the automatic indexing job; the desktop returns `idle`. */
	indexingStatus(): Promise<IndexingSnapshot>;
	/** Requests cancellation of the running job; `false` when there was no active job. */
	cancelIndexing(): Promise<boolean>;
	updateCredentials(username: string, password: string, currentPassword?: string): Promise<User>;
	updateProfile?(displayName: string | null): Promise<User>;
	listSessions?(): Promise<UserSession[]>;
	revokeSession?(sessionId: number): Promise<boolean>;
	listUsers?(): Promise<LocalUser[]>;
	createUser?(username: string, password: string, allowedCourseIds?: string[] | null): Promise<LocalUser>;
	updateUser?(userId: string, patch: { displayName?: string | null; disabled?: boolean; canTranscribe?: boolean; canUseAi?: boolean }): Promise<LocalUser>;
	setUserCourseAccess?(userId: string, allowedCourseIds: string[] | null): Promise<string[] | null>;
	deleteUser?(userId: string): Promise<boolean>;
	listSources?(): Promise<RemoteSource[]>;
	createSource?(input: { name: string; url: string; username?: string; password?: string }): Promise<RemoteSource>;
	testSource?(sourceId: string): Promise<SourceConnectionTest>;
	deleteSource?(sourceId: string): Promise<boolean>;
	browseSource?(sourceId: string, path: string): Promise<SourceListing>;
	listSourceRoots?(sourceId: string): Promise<SourceRootEntry[]>;
	chooseSourceRoots?(sourceId: string, path: string, mode: 'course' | 'children'): Promise<SourceRootsResult>;
	removeSourceRoot?(sourceId: string, rootId: string): Promise<boolean>;
	// Server admin: downloads a passphrase-encrypted backup (.lvbackup); the passphrase never leaves the request body.
	downloadEncryptedBackup?(passphrase: string): Promise<void>;
	// Server admin: state of the daily copy the server makes by itself.
	automaticBackup?(): Promise<AutomaticBackup>;
	// Server admin: replaces the whole database with a .sqlite or .lvbackup file; everyone must sign in again.
	restoreBackup?(file: File, passphrase?: string): Promise<{ safetyCopy: string | null }>;
	scanSource?(sourceId: string): Promise<SourceScanSummary>;
	studyProgress(mediaId: string): Promise<StudyProgress>;
	recordPosition(mediaId: string, positionSeconds: number): Promise<StudyProgress>;
	/** `elsewhere`: studied somewhere else, so it changes no streak, mission, XP or date. */
	setCompleted(mediaId: string, completed: boolean, elsewhere?: boolean): Promise<StudyProgress>;
	/** HTTP only: the desktop build keeps preferences in the webview storage. */
	getPlaybackPreferences?(): Promise<PlaybackPreferences>;
	savePlaybackPreferences?(preferences: PlaybackPreferences): Promise<PlaybackPreferences>;
	recentStudy(limit?: number): Promise<RecentStudy>;
	/** The whole authorized study state, newest first, one page per call (recentStudy stops at 100). */
	studyState(cursor?: string | null, limit?: number): Promise<StudyStatePage>;
	studySummary(): Promise<StudySummary>;
	listNotes(mediaId?: string): Promise<StudyNote[]>;
	/** Global search: the owner's notes plus shared course and lesson titles. */
	search(query: string, limit?: number): Promise<SearchResults>;
	createNote(mediaId: string, positionSeconds: number, content: string): Promise<StudyNote>;
	updateNote(noteId: string, content: string): Promise<StudyNote>;
	listBookmarks(mediaId?: string): Promise<MediaBookmark[]>;
	createBookmark(mediaId: string, positionSeconds: number, label: string): Promise<MediaBookmark>;
	deleteBookmark(bookmarkId: string, options?: DeleteOptions): Promise<void>;
	listPdfAnnotations(mediaId?: string): Promise<PdfAnnotation[]>;
	createPdfAnnotation(mediaId: string, input: NewPdfAnnotation): Promise<PdfAnnotation>;
	updatePdfAnnotation(annotationId: string, change: { color?: PdfAnnotationColor; content?: string }): Promise<PdfAnnotation>;
	deletePdfAnnotation(annotationId: string, options?: DeleteOptions): Promise<void>;
	deleteNote(noteId: string, options?: DeleteOptions): Promise<void>;
	/** Without a media id: every card of the user, soonest due first (the review hub). */
	listFlashcards(mediaId?: string): Promise<Flashcard[]>;
	createFlashcard(mediaId: string, front: string, back: string, positionSeconds?: number | null): Promise<Flashcard>;
	updateFlashcard(cardId: string, front: string, back: string): Promise<Flashcard>;
	deleteFlashcard(cardId: string, options?: DeleteOptions): Promise<void>;
	reviewFlashcard(cardId: string, rating: ReviewRating): Promise<Flashcard>;
	suspendFlashcard?(cardId: string, suspended: boolean): Promise<Flashcard>;
	resetFlashcard?(cardId: string): Promise<Flashcard>;
	undoFlashcardReview?(cardId: string): Promise<Flashcard>;
	/** Newest reviews first, capped by the server; `total` counts the whole log. */
	listFlashcardReviews(cardId: string, limit?: number): Promise<FlashcardReviews>;
	/** Cards due now for the whole user, so the review hub does not have to count them. */
	dueFlashcardCount(): Promise<number>;
	flashcardStats?(): Promise<FlashcardReviewStats>;
	listFavorites(): Promise<StudyFavorites>;
	setCourseFavorite(courseId: string, favorite: boolean): Promise<boolean>;
	setLessonFavorite(mediaId: string, favorite: boolean): Promise<boolean>;
	recordFocusSession(session: FocusSessionInput): Promise<FocusSessionRecord>;
	listFocusSessions(limit?: number): Promise<FocusSessionRecord[]>;
	focusSummary(): Promise<FocusSummary>;
	rewardSummary(): Promise<RewardSummary>;
	claimDailyMission(missionId: MissionId): Promise<boolean>;
	setWeeklyGoal(goal: number): Promise<number>;
	setDailyFocusGoal?(minutes: number): Promise<number>;
	// Desktop only: offline study sync against a configured LearnVault server.
	syncState?(): Promise<SyncState>;
	syncConfigure?(serverUrl: string): Promise<SyncState>;
	syncSignIn?(username: string, password: string): Promise<SyncState>;
	syncSignOut?(): Promise<SyncState>;
	syncNow?(): Promise<SyncResult>;
	syncDiscardRefused?(token: string): Promise<SyncState>;
	userAvatarUrl(version?: number | null, userId?: string): string;
	uploadUserAvatar(file: File | Blob): Promise<{ version: number }>;
	deleteUserAvatar(): Promise<void>;
	// Checks for the update; `force` ignores the server's minimum cache interval.
	checkUpdate(force?: boolean): Promise<UpdateStatus>;
	// Desktop: fetch the signed update and hold it, then install it and restart on request.
	downloadUpdate?(): Promise<boolean>;
	restartToUpdate?(): Promise<boolean>;
	updateHistory(): Promise<UpdateHistoryEntry[]>;
	mediaCapabilities(): Promise<MediaCapabilities>;
	mediaUrl(file: FileEntry, courseId?: string): string | null;
	readMediaSlice(file: FileEntry, courseId?: string, maxBytes?: number): Promise<{ bytes: Uint8Array; total: number }>;
	transcodeUrl(file: FileEntry, courseId?: string, startSeconds?: number, reencode?: boolean): string | null;
	openInSystemPlayer?(file: FileEntry): Promise<boolean>;
	// URL of the custom cover, derived from the version the catalog exposes. Without a version (no
	// cover) it returns `null`, and the interface falls back to the thumbnail or the generated cover.
	coverUrl(courseId: string, coverVersion?: number | null): string | null;
	// Desktop: triggers the native image picker in Rust (the file does not cross the IPC).
	// Server: uploads the file the user chose in the browser.
	importCourseCover(courseId: string, file?: File | null): Promise<void>;
	removeCourseCover(courseId: string): Promise<boolean>;
	// Manual ordering of modules and lessons among siblings. `parent` is the relative path of the
	// parent node (empty for the top-level list); `children` is the desired order of the children, which
	// must be an exact permutation of the siblings.
	setCourseOrder(courseId: string, parent: string, children: string[]): Promise<void>;
	// Restores the automatic order of a specific parent or, without `parent`, of the whole course.
	// Returns `true` when there was a preference to remove.
	resetCourseOrder(courseId: string, parent?: string): Promise<boolean>;
}

type RustFile = { media_id?: string; name?: string; path?: string; size?: number; mtime_seconds?: number; kind?: string; availability?: string; unverified?: boolean; duration_seconds?: unknown; page_count?: unknown };
type RustNode = { title?: string; path?: string; role?: string; course_id?: string; cover_version?: number; source_folder?: string; description?: unknown; remote?: unknown; scan_status?: unknown; structure?: { confidence?: unknown; concerns?: unknown }; files?: RustFile[]; loose_files?: RustFile[]; children?: RustNode[] };
type RustCatalog = { complete?: boolean; categories?: RustNode[]; nodes?: RustNode[]; loose_files?: RustFile[]; looseFiles?: RustFile[] };

// The detail is technical and stays as written; only the prefix follows the locale. The
// error is named so callers can rethrow a payload failure without matching localized text.
function invalidPayload(en: string, ptBr: string): Error {
	const error = new Error(tr(`Invalid server response: ${en}`, `Resposta inválida do servidor: ${ptBr}`));
	error.name = 'InvalidPayloadError';
	return error;
}

// Explicit limits of catalog normalization. A hostile payload must not exhaust the stack
// (depth) nor memory (nodes and files): a payload that exceeds a limit is refused
// whole, never truncated. They are generous for a real library and apply to both
// transports, since both go through `normalizeCatalog`.
export const CATALOG_LIMITS = { depth: 32, nodes: 50_000, files: 200_000 } as const;

// Budget shared by the normalization of one catalog: it counts nodes and files
// deterministically to refuse oversized payloads before amplifying them.
type CatalogBudget = { nodes: number; files: number };

function newCatalogBudget(): CatalogBudget { return { nodes: 0, files: 0 }; }

function countNode(budget: CatalogBudget, depth: number): void {
	if (depth > CATALOG_LIMITS.depth) throw invalidPayload('catalog is nested too deeply.', 'catálogo profundo demais.');
	budget.nodes += 1;
	if (budget.nodes > CATALOG_LIMITS.nodes) throw invalidPayload('catalog has too many nodes.', 'catálogo com nós demais.');
}

function countFile(budget: CatalogBudget): void {
	budget.files += 1;
	if (budget.files > CATALOG_LIMITS.files) throw invalidPayload('catalog has too many files.', 'catálogo com arquivos demais.');
}

export function fileStatus(file: FileEntry): string {
	return [
		file.availability === 'missing' ? tr('missing', 'ausente') : '',
		file.unverified ? tr('unverified', 'não verificado') : ''
	].filter(Boolean).join(' · ');
}

/** Identity of a course in the catalog: the contract's opaque one or the legacy node's path. */
export function courseIdOf(node: CatalogNode): string {
	return node.courseId ?? node.path;
}

// Optional field present on a file: it accepts absence, but a present value of the wrong
// type (for example `media_id: 42`) is refused instead of leaking into the interface.
function optionalFileString(value: unknown, key: string): string | undefined {
	if (value === undefined) return undefined;
	if (typeof value !== 'string') throw invalidPayload(`invalid ${key} field in file.`, `campo ${key} do arquivo inválido.`);
	return value;
}

function optionalFileBoolean(value: unknown, key: string): boolean | undefined {
	if (value === undefined) return undefined;
	if (typeof value !== 'boolean') throw invalidPayload(`invalid ${key} field in file.`, `campo ${key} do arquivo inválido.`);
	return value;
}

// The contract declares the size as `u64`: it must be a safe, non-negative integer.
// A fractional or negative value, or one beyond JavaScript's safe integer, is refused instead
// of rendering an impossible size.
function fileSize(value: unknown): number {
	if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw invalidPayload('file has an invalid size.', 'arquivo com tamanho inválido.');
	return value;
}

// Old revisions may omit mtime; a present value must be a whole Unix second
// safely representable by JavaScript.
function optionalMtimeSeconds(value: unknown): number | undefined {
	if (value === undefined) return undefined;
	if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
		throw invalidPayload('file has an invalid mtime.', 'arquivo com mtime inválido.');
	}
	return value;
}

function optionalDurationSeconds(value: unknown): number | undefined {
	if (value === undefined || value === null) return undefined;
	if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
		throw invalidPayload('file has an invalid duration.', 'arquivo com duração inválida.');
	}
	return value;
}

function optionalPageCount(value: unknown): number | undefined {
	if (value === undefined || value === null) return undefined;
	if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
		throw invalidPayload('file has an invalid page count.', 'arquivo com contagem de páginas inválida.');
	}
	return value;
}

// File of the canonical Rust/desktop contract: requires a non-empty `media_id` identity so that
// the file is addressable.
function normalizeFile(value: unknown): FileEntry {
	if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalidPayload('invalid file.', 'arquivo inválido.');
	const file = value as RustFile;
	const name = file.name;
	const path = file.path;
	if (typeof name !== 'string' || typeof path !== 'string') throw invalidPayload('file without a name or path.', 'arquivo sem nome ou caminho.');
	const mediaId = optionalFileString(file.media_id, 'media_id');
	if (!mediaId) throw invalidPayload('file without media_id.', 'arquivo sem media_id.');
	const durationSeconds = optionalDurationSeconds(file.duration_seconds);
	const pageCount = optionalPageCount(file.page_count);
	return {
		name,
		path,
		size: fileSize(file.size),
		mtimeSeconds: optionalMtimeSeconds(file.mtime_seconds),
		mediaId,
		kind: optionalFileString(file.kind, 'kind'),
		availability: optionalFileString(file.availability, 'availability'),
		unverified: optionalFileBoolean(file.unverified, 'unverified'),
		...(durationSeconds !== undefined ? { durationSeconds } : {}),
		...(pageCount !== undefined ? { pageCount } : {})
	};
}

// File of a canonical Rust node: consumes the file budget.
function normalizeRustFile(value: unknown, budget: CatalogBudget): FileEntry {
	countFile(budget);
	return normalizeFile(value);
}

function lesson(title: string, path: string, files: FileEntry[]): Lesson {
	return {
		title, path,
		media: files.filter((file) => file.kind === 'media'),
		subtitles: files.filter((file) => file.kind === 'subtitle'),
		// `materials` is the catch-all bucket of the legacy grammar: an unknown (or
		// missing) `kind` must not make a useful file disappear from the lesson.
		materials: files.filter((file) => file.kind !== 'media' && file.kind !== 'subtitle')
	};
}

function nodeFiles(node: CatalogNode): FileEntry[] { return [...node.files, ...node.looseFiles]; }

// Lesson of a canonical node. `materials` is the catch-all bucket (see `lesson`), so an unknown
// `kind` stays reachable: this is the single routine used by the projection, the router and
// the UI, so that opening or routing a lesson never drops a file.
export function lessonFromNode(node: CatalogNode): Lesson {
	const files = nodeFiles(node);
	return { ...lesson(node.title, node.path, files), availability: files.find((file) => file.availability)?.availability, unverified: files.some((file) => file.unverified) };
}

// Resolves a mirrored snake_case/camelCase pair deterministically. The absence of both
// fields counts as an empty list; an explicit `null` or a non-list type is refused
// (never treated as absent). When both are filled in, snake_case is the canonical
// contract; diverging values are refused as an ambiguous payload instead of picking a side.
function mirroredArray(source: object, snake: string, camel: string): unknown[] {
	const record = source as Record<string, unknown>;
	const hasSnake = Object.prototype.hasOwnProperty.call(record, snake);
	const hasCamel = Object.prototype.hasOwnProperty.call(record, camel);
	if (hasSnake && hasCamel && JSON.stringify(record[snake]) !== JSON.stringify(record[camel])) throw invalidPayload(`conflicting ${snake} and ${camel} fields.`, `campos ${snake} e ${camel} conflitantes.`);
	if (!hasSnake && !hasCamel) return [];
	const raw = hasSnake ? record[snake] : record[camel];
	if (raw === null || !Array.isArray(raw)) throw invalidPayload(`invalid ${snake} field.`, `campo ${snake} inválido.`);
	return raw;
}

// Optional node field: absent counts as an empty list; an explicit `null` or
// a wrong type is refused instead of silently discarded.
function optionalArray(source: object, key: string): unknown[] {
	const record = source as Record<string, unknown>;
	if (!Object.prototype.hasOwnProperty.call(record, key) || record[key] === undefined) return [];
	const raw = record[key];
	if (raw === null || !Array.isArray(raw)) throw invalidPayload(`invalid ${key} field.`, `campo ${key} inválido.`);
	return raw;
}

// Version of a course's custom cover: a non-negative whole Unix second. An old
// server revision simply does not send the field (no cover).
function optionalCoverVersion(value: unknown): number | undefined {
	if (value === undefined) return undefined;
	if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw invalidPayload('course has an invalid cover version.', 'curso com versão de capa inválida.');
	return value;
}

/** Accepts only a known confidence level; anything else is treated as absent. */
function parseStructure(value: { confidence?: unknown; concerns?: unknown } | undefined): CourseStructure | undefined {
	const confidence = value?.confidence;
	if (confidence !== 'high' && confidence !== 'medium' && confidence !== 'low') return undefined;
	const concerns = Array.isArray(value?.concerns) ? value.concerns.filter((item): item is string => typeof item === 'string') : [];
	return { confidence, concerns };
}

function normalizeRustNode(value: unknown, depth: number, budget: CatalogBudget): CatalogNode {
	countNode(budget, depth);
	if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalidPayload('invalid Rust node.', 'node Rust inválido.');
	const node = value as RustNode;
	if (typeof node.title !== 'string' || typeof node.path !== 'string' || typeof node.role !== 'string') throw invalidPayload('incomplete Rust node.', 'node Rust incompleto.');
	if (node.course_id !== undefined && typeof node.course_id !== 'string') throw invalidPayload('Rust node with an invalid course identity.', 'node Rust com identidade de curso inválida.');
	const description = node.description === null ? undefined : optionalFileString(node.description, 'description');
	return {
		title: node.title,
		path: node.path,
		role: node.role,
		courseId: node.course_id,
		coverVersion: optionalCoverVersion(node.cover_version),
		sourceFolder: optionalFileString(node.source_folder, 'source_folder'),
		...(description !== undefined ? { description } : {}),
		// Only remote courses carry the flag, so the normalized local node is unchanged.
		...(node.remote === true ? { remote: true } : {}),
		...(node.scan_status === 'not_started' || node.scan_status === 'incomplete' || node.scan_status === 'complete' ? { scanStatus: node.scan_status } : {}),
		structure: parseStructure(node.structure),
		files: optionalArray(value, 'files').map((file) => normalizeRustFile(file, budget)),
		looseFiles: optionalArray(value, 'loose_files').map((file) => normalizeRustFile(file, budget)),
		children: optionalArray(value, 'children').map((child) => normalizeRustNode(child, depth + 1, budget))
	};
}

// Canonical tree of a Rust payload: `nodes` is preferred. When the `nodes` key is
// present, the value must be a list — a `null`, string or any non-list type is
// refused instead of being masked by `categories`. An empty `nodes` falls back to
// `categories` (compatibility with the categories projection) and, without `categories`, counts as an empty list.
function canonicalNodeList(value: RustCatalog): unknown {
	const record = value as Record<string, unknown>;
	const hasNodes = Object.prototype.hasOwnProperty.call(record, 'nodes') && record.nodes !== undefined;
	if (hasNodes) {
		if (!Array.isArray(record.nodes)) throw invalidPayload('invalid nodes field.', 'campo nodes inválido.');
		if (record.nodes.length > 0) return record.nodes;
	}
	const rawCategories = record.categories;
	if (rawCategories === undefined) return [];
	if (!Array.isArray(rawCategories)) throw invalidPayload('invalid categories field.', 'campo categories inválido.');
	return rawCategories;
}

function normalizeRustCatalog(value: RustCatalog): Catalog {
	const rawNodes = canonicalNodeList(value);
	if (!Array.isArray(rawNodes)) throw invalidPayload('Rust catalog without nodes.', 'catálogo Rust sem nodes.');
	const budget = newCatalogBudget();
	const looseFiles = mirroredArray(value, 'loose_files', 'looseFiles').map((file) => { countFile(budget); return normalizeFile(file); });
	const nodes = rawNodes.map((node) => normalizeRustNode(node, 1, budget));
	return { complete: value.complete === true, looseFiles, nodes };
}

export function normalizeUser(value: unknown): User {
	if (!value || typeof value !== 'object' || typeof (value as { username?: unknown }).username !== 'string') throw invalidPayload('user without a username.', 'usuário sem username.');
	const user = value as { user_id?: unknown; username: string; display_name?: unknown; role?: unknown; is_admin?: unknown; must_change_credentials?: unknown; can_transcribe?: unknown; can_use_ai?: unknown; avatar_version?: unknown };
	const avatarVersion = user.avatar_version === null
		? null
		: typeof user.avatar_version === 'number' && Number.isSafeInteger(user.avatar_version) && user.avatar_version > 0
			? user.avatar_version
			: undefined;
	return {
		userId: typeof user.user_id === 'string' || typeof user.user_id === 'number' ? String(user.user_id) : '',
		username: user.username,
		...(user.display_name !== undefined ? { displayName: typeof user.display_name === 'string' ? user.display_name : null } : {}),
		isAdmin: user.is_admin === true || user.role === 'admin',
		role: user.is_admin === true || user.role === 'admin' ? 'admin' : 'user',
		mustChangeCredentials: user.must_change_credentials === true,
		canTranscribe: user.is_admin === true || user.can_transcribe === true,
		canUseAi: user.is_admin === true || user.can_use_ai === true,
		...(avatarVersion !== undefined ? { avatarVersion } : {})
	};
}

export function normalizeLocalUser(value: unknown): LocalUser {
	if (!value || typeof value !== 'object') throw invalidPayload('missing local user.', 'usuário local ausente.');
	const raw = value as { user_id?: unknown; username?: unknown; display_name?: unknown; is_admin?: unknown; created_at?: unknown; last_seen_at?: unknown; disabled?: unknown; can_transcribe?: unknown; can_use_ai?: unknown; allowed_course_ids?: unknown };
	if (typeof raw.user_id !== 'string' || typeof raw.username !== 'string') throw invalidPayload('invalid local user.', 'usuário local inválido.');
	const allowed = Array.isArray(raw.allowed_course_ids)
		? raw.allowed_course_ids.filter((id): id is string => typeof id === 'string')
		: null;
	return {
		userId: raw.user_id,
		username: raw.username,
		...(raw.display_name !== undefined ? { displayName: typeof raw.display_name === 'string' ? raw.display_name : null } : {}),
		isAdmin: raw.is_admin === true,
		createdAt: typeof raw.created_at === 'number' ? raw.created_at : 0,
		...(raw.last_seen_at !== undefined ? { lastSeenAt: typeof raw.last_seen_at === 'number' ? raw.last_seen_at : null } : {}),
		...(raw.disabled !== undefined ? { disabled: raw.disabled === true } : {}),
		canTranscribe: raw.is_admin === true || raw.can_transcribe === true,
		canUseAi: raw.is_admin === true || raw.can_use_ai === true,
		allowedCourseIds: allowed
	};
}

export function normalizeUserSession(value: unknown): UserSession {
	if (!value || typeof value !== 'object') throw invalidPayload('missing session.', 'sessão ausente.');
	const raw = value as Record<string, unknown>;
	if (typeof raw.session_id !== 'number' || !Number.isInteger(raw.session_id) || typeof raw.expires_at !== 'number') throw invalidPayload('invalid session.', 'sessão inválida.');
	return {
		sessionId: raw.session_id,
		createdAt: typeof raw.created_at === 'number' ? raw.created_at : null,
		lastSeenAt: typeof raw.last_seen_at === 'number' ? raw.last_seen_at : null,
		expiresAt: raw.expires_at,
		userAgent: typeof raw.user_agent === 'string' ? raw.user_agent : null,
		isCurrent: raw.is_current === true
	};
}

export function normalizeRemoteSource(value: unknown): RemoteSource {
	if (!value || typeof value !== 'object') throw invalidPayload('missing remote source.', 'fonte remota ausente.');
	const raw = value as { id?: unknown; name?: unknown; url?: unknown; username?: unknown; has_password?: unknown; credential_error?: unknown };
	if (typeof raw.id !== 'string' || typeof raw.name !== 'string' || typeof raw.url !== 'string') throw invalidPayload('invalid remote source.', 'fonte remota inválida.');
	return {
		id: raw.id,
		name: raw.name,
		url: raw.url,
		username: typeof raw.username === 'string' && raw.username ? raw.username : null,
		hasPassword: raw.has_password === true,
		credentialError: raw.credential_error === true
	};
}

export function normalizeSourceConnectionTest(value: unknown): SourceConnectionTest {
	if (!value || typeof value !== 'object') throw invalidPayload('missing test result.', 'resultado do teste ausente.');
	const raw = value as { ok?: unknown; entries?: unknown; error?: unknown };
	return {
		ok: raw.ok === true,
		entries: typeof raw.entries === 'number' ? raw.entries : null,
		error: typeof raw.error === 'string' ? raw.error : null
	};
}

const FOLDER_STATES = ['free', 'root', 'inside_root', 'contains_root'] as const;

function rootEntry(value: unknown): SourceRootEntry {
	const raw = (value && typeof value === 'object' ? value : {}) as { id?: unknown; name?: unknown; path?: unknown };
	if (typeof raw.id !== 'string' || typeof raw.name !== 'string' || typeof raw.path !== 'string') throw invalidPayload('invalid course folder.', 'pasta de curso inválida.');
	return { id: raw.id, name: raw.name, path: raw.path };
}

export function normalizeSourceListing(value: unknown): SourceListing {
	if (!value || typeof value !== 'object') throw invalidPayload('missing folder listing.', 'listagem da pasta ausente.');
	const raw = value as { path?: unknown; folders?: unknown; media_files?: unknown; other_files?: unknown; truncated?: unknown };
	if (typeof raw.path !== 'string' || !Array.isArray(raw.folders)) throw invalidPayload('invalid folder listing.', 'listagem da pasta inválida.');
	const folders = raw.folders.map((folder): SourceFolder => {
		const entry = (folder && typeof folder === 'object' ? folder : {}) as { name?: unknown; path?: unknown; state?: unknown };
		if (typeof entry.name !== 'string' || typeof entry.path !== 'string') throw invalidPayload('invalid folder.', 'pasta inválida.');
		const state = FOLDER_STATES.find((known) => known === entry.state);
		// An unknown state is treated as not choosable rather than guessed.
		return { name: entry.name, path: entry.path, state: state ?? 'inside_root' };
	});
	return { path: raw.path, folders, mediaFiles: typeof raw.media_files === 'number' ? raw.media_files : 0, otherFiles: typeof raw.other_files === 'number' ? raw.other_files : 0, truncated: raw.truncated === true };
}

export function normalizeSourceRoots(value: unknown): SourceRootEntry[] {
	const raw = (value && typeof value === 'object' ? value : {}) as { roots?: unknown };
	return Array.isArray(raw.roots) ? raw.roots.map(rootEntry) : [];
}

export function normalizeSourceRootsResult(value: unknown): SourceRootsResult {
	const raw = (value && typeof value === 'object' ? value : {}) as { created?: unknown; skipped?: unknown };
	const skipped = Array.isArray(raw.skipped) ? raw.skipped.flatMap((item) => {
		const entry = (item && typeof item === 'object' ? item : {}) as { path?: unknown; reason?: unknown };
		return typeof entry.path === 'string' ? [{ path: entry.path, reason: typeof entry.reason === 'string' ? entry.reason : '' }] : [];
	}) : [];
	return { created: Array.isArray(raw.created) ? raw.created.map(rootEntry) : [], skipped };
}

export function normalizeSourceScan(value: unknown): SourceScanSummary {
	const raw = (value && typeof value === 'object' ? value : {}) as { complete?: unknown; inserted?: unknown };
	return { complete: raw.complete === true, inserted: typeof raw.inserted === 'number' ? raw.inserted : 0 };
}

export function normalizeStudyProgress(value: unknown): StudyProgress {
	if (!value || typeof value !== 'object') throw invalidPayload('missing study progress.', 'progresso de estudo ausente.');
	const progress = value as { media_id?: unknown; position_seconds?: unknown; completed?: unknown; updated_at?: unknown; recorded?: unknown };
	if (typeof progress.media_id !== 'string' || typeof progress.position_seconds !== 'number' || typeof progress.completed !== 'boolean' || typeof progress.recorded !== 'boolean') throw invalidPayload('incomplete study progress.', 'progresso de estudo incompleto.');
	return { mediaId: progress.media_id, positionSeconds: progress.position_seconds, completed: progress.completed, updatedAt: typeof progress.updated_at === 'number' ? progress.updated_at : null, recorded: progress.recorded };
}

export function normalizeRecentStudy(value: unknown): RecentStudy {
	if (!value || typeof value !== 'object' || !Array.isArray((value as { items?: unknown }).items)) throw invalidPayload('invalid study history.', 'histórico de estudo inválido.');
	return { items: (value as { items: unknown[] }).items.map(normalizeStudyProgress) };
}

export function normalizeStudyState(value: unknown): StudyStatePage {
	const next = (value as { next_cursor?: unknown } | null)?.next_cursor;
	if (next !== undefined && next !== null && typeof next !== 'string') throw invalidPayload('invalid study state.', 'estado de estudo inválido.');
	return { items: normalizeRecentStudy(value).items, nextCursor: next ?? null };
}

export function normalizePlaybackPreferences(value: unknown): PlaybackPreferences {
	if (!value || typeof value !== 'object') throw invalidPayload('missing playback preferences.', 'preferências de reprodução ausentes.');
	const preferences = value as { video_speed?: unknown; audio_speed?: unknown; subtitle_language?: unknown };
	if (typeof preferences.video_speed !== 'number' || typeof preferences.audio_speed !== 'number' || typeof preferences.subtitle_language !== 'string') throw invalidPayload('incomplete playback preferences.', 'preferências de reprodução incompletas.');
	return { videoSpeed: preferences.video_speed / 100, audioSpeed: preferences.audio_speed / 100, subtitleLanguage: preferences.subtitle_language };
}

export function normalizeStudySummary(value: unknown): StudySummary {
	if (!value || typeof value !== 'object') throw invalidPayload('missing study summary.', 'resumo de estudo ausente.');
	// Older servers do not send the yearly list; absence means no activity to draw.
	const yearDays = (value as { active_days_year?: unknown }).active_days_year ?? [];
	const summary = value as {
		current_streak?: unknown;
		longest_streak?: unknown;
		today?: unknown;
		today_active?: unknown;
		at_risk?: unknown;
		week_active_days?: unknown;
		completed_lessons?: unknown;
		days?: unknown;
		active_days_year?: unknown;
	};
	if (
		!Number.isInteger(summary.current_streak) ||
		!Number.isInteger(summary.longest_streak) ||
		typeof summary.today !== 'string' ||
		!/^\d{4}-\d{2}-\d{2}$/.test(summary.today) ||
		!Number.isInteger(summary.week_active_days) ||
		!Number.isInteger(summary.completed_lessons) ||
		typeof summary.today_active !== 'boolean' ||
		typeof summary.at_risk !== 'boolean' ||
		!Array.isArray(summary.days) ||
		summary.days.length !== 7 ||
		!Array.isArray(yearDays) ||
		!yearDays.every((day) => typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day))
	) throw invalidPayload('incomplete study summary.', 'resumo de estudo incompleto.');
	const days = summary.days.map((entry) => {
		if (!entry || typeof entry !== 'object') throw invalidPayload('invalid summary day.', 'dia do resumo inválido.');
		const day = entry as { day?: unknown; active?: unknown };
		if (typeof day.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day.day) || typeof day.active !== 'boolean') throw invalidPayload('invalid summary day.', 'dia do resumo inválido.');
		return { day: day.day, active: day.active };
	});
	return {
		currentStreak: summary.current_streak as number,
		longestStreak: summary.longest_streak as number,
		today: summary.today as string,
		todayActive: summary.today_active as boolean,
		atRisk: summary.at_risk as boolean,
		weekActiveDays: summary.week_active_days as number,
		completedLessons: summary.completed_lessons as number,
		days,
		activeDaysYear: yearDays as string[]
	};
}

function safeInteger(value: unknown): value is number {
	return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export class FocusSessionConflict extends Error {
	constructor() { super(tr('This session was already recorded with different data.', 'Esta sessão já foi registrada com outros dados.')); this.name = 'FocusSessionConflict'; }
}

export class InvalidFocusSession extends Error {
	constructor() { super(tr('Invalid focus session data.', 'Os dados da sessão de foco não são válidos.')); this.name = 'InvalidFocusSession'; }
}

export function normalizeFocusSession(value: unknown): FocusSessionRecord {
	if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalidPayload('missing focus session.', 'sessão de foco ausente.');
	const session = value as Record<string, unknown>;
	if (typeof session.id !== 'string' || !session.id || !['focus', 'short', 'long'].includes(String(session.kind)) || !safeInteger(session.planned_seconds) || !safeInteger(session.actual_seconds) || typeof session.completed !== 'boolean' || !safeInteger(session.started_at) || !safeInteger(session.ended_at) || session.actual_seconds > session.planned_seconds || session.ended_at < session.started_at || session.actual_seconds > session.ended_at - session.started_at) throw invalidPayload('invalid focus session.', 'sessão de foco inválida.');
	return { id: session.id, kind: session.kind as FocusKind, plannedSeconds: session.planned_seconds, actualSeconds: session.actual_seconds, completed: session.completed, startedAt: session.started_at, endedAt: session.ended_at };
}

export function normalizeFocusSummary(value: unknown): FocusSummary {
	if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalidPayload('missing focus summary.', 'resumo de foco ausente.');
	const summary = value as Record<string, unknown>;
	if (!safeInteger(summary.today_minutes) || !safeInteger(summary.week_minutes) || !safeInteger(summary.week_sessions) || !safeInteger(summary.total_minutes) || !safeInteger(summary.total_sessions) || !safeInteger(summary.completion_rate) || summary.completion_rate > 100 || !(summary.best_day === null || typeof summary.best_day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(summary.best_day)) || !Array.isArray(summary.days) || summary.days.length !== 7) throw invalidPayload('incomplete focus summary.', 'resumo de foco incompleto.');
	const parseDay = (entry: unknown): FocusDaySummary => {
		if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw invalidPayload('invalid focus day.', 'dia de foco inválido.');
		const day = entry as Record<string, unknown>;
		if (typeof day.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day.day) || !safeInteger(day.minutes) || !safeInteger(day.sessions)) throw invalidPayload('invalid focus day.', 'dia de foco inválido.');
		return { day: day.day, minutes: day.minutes, sessions: day.sessions };
	};
	const days = summary.days.map(parseDay);
	const yearDays = summary.year_days === undefined
		? undefined
		: Array.isArray(summary.year_days)
			? summary.year_days.map(parseDay)
			: (() => { throw invalidPayload('incomplete focus summary.', 'resumo de foco incompleto.'); })();
	return { todayMinutes: summary.today_minutes, weekMinutes: summary.week_minutes, weekSessions: summary.week_sessions, totalMinutes: summary.total_minutes, totalSessions: summary.total_sessions, completionRate: summary.completion_rate, bestDay: summary.best_day as string | null, days, ...(yearDays !== undefined ? { yearDays } : {}) };
}

export function normalizeRewardSummary(value: unknown): RewardSummary {
	if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalidPayload('missing rewards summary.', 'resumo de recompensas ausente.');
	const summary = value as Record<string, unknown>;
	if (!safeInteger(summary.xp) || !safeInteger(summary.completed_lessons) || !Number.isInteger(summary.weekly_goal) || (summary.weekly_goal as number) < 1 || (summary.weekly_goal as number) > 7 || !Array.isArray(summary.missions)) throw invalidPayload('incomplete rewards summary.', 'resumo de recompensas incompleto.');
	if (summary.daily_focus_minutes !== undefined && (!Number.isInteger(summary.daily_focus_minutes) || (summary.daily_focus_minutes as number) < 5 || (summary.daily_focus_minutes as number) > 600)) throw invalidPayload('invalid daily focus goal.', 'meta diária de foco inválida.');
	const missions = summary.missions.map((value) => {
		if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalidPayload('invalid mission.', 'missão inválida.');
		const mission = value as Record<string, unknown>;
		if (!['lesson', 'focus-two', 'focus-fifty'].includes(String(mission.id)) || !safeInteger(mission.progress) || !safeInteger(mission.target) || mission.target === 0 || mission.progress > mission.target || typeof mission.claimed !== 'boolean') throw invalidPayload('invalid mission.', 'missão inválida.');
		return { id: mission.id as MissionId, progress: mission.progress, target: mission.target, claimed: mission.claimed };
	});
	if (!summary.study) throw invalidPayload('missing activity summary.', 'resumo de atividade ausente.');
	return { xp: summary.xp, completedLessons: summary.completed_lessons, weeklyGoal: summary.weekly_goal as number, ...(summary.daily_focus_minutes !== undefined ? { dailyFocusMinutes: summary.daily_focus_minutes as number } : {}), missions, study: normalizeStudySummary(summary.study) };
}

function normalizeWeeklyGoal(value: unknown): number {
	if (!value || typeof value !== 'object' || !Number.isInteger((value as { weekly_goal?: unknown }).weekly_goal) || ((value as { weekly_goal: number }).weekly_goal < 1 || (value as { weekly_goal: number }).weekly_goal > 7)) throw invalidPayload('invalid weekly goal.', 'meta semanal inválida.');
	return (value as { weekly_goal: number }).weekly_goal;
}

function normalizeDailyFocusGoal(value: unknown): number {
	if (!value || typeof value !== 'object' || !Number.isInteger((value as { daily_focus_minutes?: unknown }).daily_focus_minutes) || ((value as { daily_focus_minutes: number }).daily_focus_minutes < 5 || (value as { daily_focus_minutes: number }).daily_focus_minutes > 600)) throw invalidPayload('invalid daily focus goal.', 'meta diária de foco inválida.');
	return (value as { daily_focus_minutes: number }).daily_focus_minutes;
}

function normalizeClaim(value: unknown): boolean {
	if (!value || typeof value !== 'object' || typeof (value as { claimed?: unknown }).claimed !== 'boolean') throw invalidPayload('invalid mission claim.', 'resgate de missão inválido.');
	return (value as { claimed: boolean }).claimed;
}

// Optional update field: `null`/absent count as null; a type that is not a
// string is refused instead of leaking into the interface.
function optionalUpdateString(value: unknown, key: string): string | null {
	if (value === undefined || value === null) return null;
	if (typeof value !== 'string') throw invalidPayload(`invalid update field ${key}.`, `campo ${key} da atualização inválido.`);
	return value;
}

export function normalizeUpdateStatus(value: unknown): UpdateStatus {
	if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalidPayload('missing update status.', 'estado de atualização ausente.');
	const status = value as { current?: unknown; enabled?: unknown; available?: unknown; latest?: unknown; releasedAt?: unknown; url?: unknown; changelog?: unknown; checkedAt?: unknown; error?: unknown };
	if (typeof status.current !== 'string' || typeof status.enabled !== 'boolean' || typeof status.available !== 'boolean') throw invalidPayload('incomplete update status.', 'estado de atualização incompleto.');
	return {
		current: status.current,
		enabled: status.enabled,
		available: status.available,
		latest: optionalUpdateString(status.latest, 'latest'),
		releasedAt: optionalUpdateString(status.releasedAt, 'releasedAt'),
		url: optionalUpdateString(status.url, 'url'),
		changelog: optionalUpdateString(status.changelog, 'changelog'),
		checkedAt: optionalUpdateString(status.checkedAt, 'checkedAt'),
		error: optionalUpdateString(status.error, 'error')
	};
}

const INDEXING_STATUSES: readonly string[] = ['idle', 'running', 'done', 'cancelled', 'error'];

function indexingCount(value: unknown): number {
	return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

/** Validates the indexing job snapshot; an unknown shape is rejected whole. */
export function normalizeIndexingStatus(raw: unknown): IndexingSnapshot {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw invalidPayload('missing indexing status.', 'estado de indexação ausente.');
	const data = raw as Record<string, unknown>;
	const status = String(data.status ?? '');
	if (!INDEXING_STATUSES.includes(status)) throw invalidPayload('invalid indexing status.', 'estado de indexação inválido.');
	const progress = (data.progress && typeof data.progress === 'object' ? data.progress : {}) as Record<string, unknown>;
	const timestamp = (value: unknown): number | null => (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null);
	return {
		status: status as IndexingStatus,
		startedAt: timestamp(data.started_at),
		finishedAt: timestamp(data.finished_at),
		changedAt: timestamp(data.changed_at),
		checkedAt: timestamp(data.checked_at),
		progress: {
			filesSeen: indexingCount(progress.files_seen),
			added: indexingCount(progress.added),
			changed: indexingCount(progress.changed),
			removed: indexingCount(progress.removed),
			moved: indexingCount(progress.moved),
			probed: indexingCount(progress.probed)
		},
		coursesTotal: indexingCount(data.courses_total),
		coursesCompleted: indexingCount(data.courses_completed),
		lastError: typeof data.last_error === 'string' ? data.last_error : null,
		cancelable: typeof data.cancelable === 'boolean' ? data.cancelable : status === 'running'
	};
}

/** The desktop has no background indexer: its rescan is explicit. */
export const IDLE_INDEXING: IndexingSnapshot = {
	status: 'idle',
	startedAt: null,
	finishedAt: null,
	changedAt: null,
	checkedAt: null,
	progress: { filesSeen: 0, added: 0, changed: 0, removed: 0, moved: 0, probed: 0 },
	coursesTotal: 0,
	coursesCompleted: 0,
	lastError: null,
	cancelable: false
};

/**
 * Mirrors the Rust rule for the sync server address: http or https, a host, and nothing else
 * (no userinfo, query, fragment or path). The Rust side stays the authority.
 */
export function validSyncServerUrl(raw: string): boolean {
	try {
		const url = new URL(raw.trim());
		return (url.protocol === 'http:' || url.protocol === 'https:')
			&& Boolean(url.hostname)
			&& !url.username && !url.password
			&& !url.search && !url.hash
			&& (url.pathname === '' || url.pathname === '/')
			&& !raw.trim().includes('?'); // An empty query (`?`) is dropped by the URL parser but rejected by Rust.
	} catch {
		return false;
	}
}

function syncCount(value: unknown): number {
	return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

export function normalizeSyncResult(raw: unknown): SyncResult {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw invalidPayload('invalid sync result.', 'resultado de sincronização inválido.');
	const result = raw as Record<string, unknown>;
	return {
		pushed: syncCount(result.pushed),
		pulled: syncCount(result.pulled),
		pending: syncCount(result.pending),
		error: typeof result.error === 'string' ? result.error : null
	};
}

export function normalizeSyncState(raw: unknown): SyncState {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw invalidPayload('missing sync state.', 'estado de sincronização ausente.');
	const state = raw as Record<string, unknown>;
	if (typeof state.device_id !== 'string' || typeof state.server_url !== 'string' || typeof state.signed_in !== 'boolean') throw invalidPayload('incomplete sync state.', 'estado de sincronização incompleto.');
	return {
		deviceId: state.device_id,
		pullCursor: syncCount(state.pull_cursor),
		serverUrl: state.server_url,
		signedIn: state.signed_in,
		pending: syncCount(state.pending),
		refusedUnmatched: syncCount(state.refused_unmatched),
		refusedForbidden: syncCount(state.refused_forbidden),
		refusedRejected: syncCount(state.refused_rejected),
		refusedToken: typeof state.refused_token === 'string' ? state.refused_token : '',
		lastError: typeof state.last_error === 'string' ? state.last_error : null,
		lastResult: state.last_result == null ? null : normalizeSyncResult(state.last_result)
	};
}

export function normalizeStudyNote(raw: unknown): StudyNote {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw invalidPayload('invalid study note.', 'anotação de estudo inválida.');
	const note = raw as Record<string, unknown>;
	const res: StudyNote = {
		noteId: String(note.note_id ?? note.noteId ?? ''),
		mediaId: String(note.media_id ?? note.mediaId ?? ''),
		positionSeconds: Number(note.position_seconds ?? note.positionSeconds ?? 0),
		content: String(note.content ?? ''),
		createdAt: Number(note.created_at ?? note.createdAt ?? 0),
		updatedAt: Number(note.updated_at ?? note.updatedAt ?? 0)
	};
	if (note.relative_path || note.relativePath) {
		res.relativePath = String(note.relative_path ?? note.relativePath);
	}
	return res;
}

function searchString(value: unknown, key: string): string {
	if (typeof value !== 'string') throw invalidPayload(`invalid search field ${key}.`, `campo ${key} da busca inválido.`);
	return value;
}

function searchInteger(value: unknown, key: string): number {
	if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw invalidPayload(`invalid search field ${key}.`, `campo ${key} da busca inválido.`);
	return value;
}

/** Validates the grouped global search payload; an unknown shape is rejected whole. */
export function normalizeSearchResults(value: unknown): SearchResults {
	if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalidPayload('missing search results.', 'resultados da busca ausentes.');
	const payload = value as Record<string, unknown>;
	const list = (key: string): unknown[] => {
		const raw = payload[key];
		if (raw === undefined) return [];
		if (raw === null || !Array.isArray(raw)) throw invalidPayload(`invalid search field ${key}.`, `campo ${key} da busca inválido.`);
		return raw;
	};
	const record = (raw: unknown, key: string): Record<string, unknown> => {
		if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw invalidPayload(`invalid ${key} search item.`, `item ${key} da busca inválido.`);
		return raw as Record<string, unknown>;
	};
	return {
		notes: list('notes').map((raw) => {
			const note = record(raw, 'notes');
			return {
				noteId: searchString(note.note_id, 'note_id'),
				mediaId: searchString(note.media_id, 'media_id'),
				courseId: searchString(note.course_id, 'course_id'),
				courseTitle: searchString(note.course_title, 'course_title'),
				lessonPath: searchString(note.lesson_path, 'lesson_path'),
				lessonTitle: searchString(note.lesson_title, 'lesson_title'),
				positionSeconds: searchInteger(note.position_seconds, 'position_seconds'),
				updatedAt: searchInteger(note.updated_at, 'updated_at'),
				snippet: searchString(note.snippet, 'snippet')
			};
		}),
		courses: list('courses').map((raw) => {
			const course = record(raw, 'courses');
			return { courseId: searchString(course.course_id, 'course_id'), title: searchString(course.title, 'title') };
		}),
		lessons: list('lessons').map((raw) => {
			const lesson = record(raw, 'lessons');
			return {
				courseId: searchString(lesson.course_id, 'course_id'),
				courseTitle: searchString(lesson.course_title, 'course_title'),
				mediaId: searchString(lesson.media_id, 'media_id'),
				path: searchString(lesson.path, 'path'),
				title: searchString(lesson.title, 'title')
			};
		}),
		flashcards: list('flashcards').map((raw) => {
			const card = record(raw, 'flashcards');
			const pos = card.position_seconds;
			return {
				cardId: searchString(card.card_id, 'card_id'),
				mediaId: searchString(card.media_id, 'media_id'),
				courseId: searchString(card.course_id, 'course_id'),
				courseTitle: searchString(card.course_title, 'course_title'),
				lessonPath: searchString(card.lesson_path, 'lesson_path'),
				lessonTitle: searchString(card.lesson_title, 'lesson_title'),
				positionSeconds: typeof pos === 'number' && Number.isSafeInteger(pos) && pos >= 0 ? pos : null,
				snippet: searchString(card.snippet, 'snippet')
			};
		}),
		bookmarks: list('bookmarks').map((raw) => {
			const mark = record(raw, 'bookmarks');
			return {
				bookmarkId: searchString(mark.bookmark_id, 'bookmark_id'),
				kind: mark.kind === 'pdf' ? 'pdf' : 'bookmark',
				mediaId: searchString(mark.media_id, 'media_id'),
				courseId: searchString(mark.course_id, 'course_id'),
				courseTitle: searchString(mark.course_title, 'course_title'),
				lessonPath: searchString(mark.lesson_path, 'lesson_path'),
				lessonTitle: searchString(mark.lesson_title, 'lesson_title'),
				positionSeconds: searchInteger(mark.position_seconds, 'position_seconds'),
				snippet: searchString(mark.snippet, 'snippet')
			};
		}),
		subtitles: list('subtitles').map((raw) => {
			const subtitle = record(raw, 'subtitles');
			return {
				cueId: searchInteger(subtitle.cue_id, 'cue_id'),
				mediaId: searchString(subtitle.media_id, 'media_id'),
				courseId: searchString(subtitle.course_id, 'course_id'),
				courseTitle: searchString(subtitle.course_title, 'course_title'),
				lessonPath: searchString(subtitle.lesson_path, 'lesson_path'),
				lessonTitle: searchString(subtitle.lesson_title, 'lesson_title'),
				...(subtitle.subtitle_name === undefined ? {} : { subtitleName: searchString(subtitle.subtitle_name, 'subtitle_name') }),
				startMs: searchInteger(subtitle.start_ms, 'start_ms'),
				endMs: searchInteger(subtitle.end_ms, 'end_ms'),
				snippet: searchString(subtitle.snippet, 'snippet')
			};
		})
	};
}

const PDF_KINDS: readonly string[] = ['highlight', 'underline', 'note'];
const PDF_COLORS: readonly string[] = ['yellow', 'green', 'blue', 'pink'];

export function normalizePdfAnnotation(raw: unknown): PdfAnnotation {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw invalidPayload('invalid PDF annotation.', 'anotação de PDF inválida.');
	const item = raw as Record<string, unknown>;
	const kind = String(item.kind ?? '');
	const color = String(item.color ?? '');
	if (!PDF_KINDS.includes(kind) || !PDF_COLORS.includes(color) || !Array.isArray(item.rects)) throw invalidPayload('invalid PDF annotation.', 'anotação de PDF inválida.');
	return {
		annotationId: String(item.annotation_id ?? item.annotationId ?? ''),
		mediaId: String(item.media_id ?? item.mediaId ?? ''),
		page: Number(item.page ?? 0),
		kind: kind as PdfAnnotationKind,
		color: color as PdfAnnotationColor,
		rects: item.rects.map((rect: Record<string, unknown>) => ({ x: Number(rect?.x), y: Number(rect?.y), width: Number(rect?.width), height: Number(rect?.height) })),
		quote: String(item.quote ?? ''),
		content: String(item.content ?? ''),
		createdAt: Number(item.created_at ?? item.createdAt ?? 0),
		updatedAt: Number(item.updated_at ?? item.updatedAt ?? 0)
	};
}

export const MAX_BOOKMARK_LABEL = 200;

export function normalizeBookmark(raw: unknown): MediaBookmark {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw invalidPayload('invalid timestamp.', 'marcador inválido.');
	const item = raw as Record<string, unknown>;
	const bookmarkId = item.bookmark_id ?? item.bookmarkId;
	const mediaId = item.media_id ?? item.mediaId;
	const positionSeconds = item.position_seconds ?? item.positionSeconds;
	const label = item.label;
	const createdAt = item.created_at ?? item.createdAt;
	if (typeof bookmarkId !== 'string' || !bookmarkId || typeof mediaId !== 'string' || !mediaId || !Number.isInteger(positionSeconds) || (positionSeconds as number) < 0 || typeof label !== 'string' || !label.trim() || Array.from(label).length > MAX_BOOKMARK_LABEL || !Number.isInteger(createdAt) || (createdAt as number) < 0) throw invalidPayload('invalid timestamp.', 'marcador inválido.');
	return { bookmarkId, mediaId, positionSeconds: positionSeconds as number, label, createdAt: createdAt as number };
}

export function normalizeFlashcard(raw: unknown): Flashcard {	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw invalidPayload('invalid study card.', 'cartão de estudo inválido.');
	const card = raw as Record<string, unknown>;
	const position = card.position_seconds ?? card.positionSeconds;
	return {
		cardId: String(card.card_id ?? card.cardId ?? ''),
		mediaId: String(card.media_id ?? card.mediaId ?? ''),
		positionSeconds: position == null ? null : Number(position),
		front: String(card.front ?? ''),
		back: String(card.back ?? ''),
		intervalDays: Number(card.interval_days ?? card.intervalDays ?? 0),
		nextDue: Number(card.next_due ?? card.nextDue ?? 0),
		createdAt: Number(card.created_at ?? card.createdAt ?? 0),
		updatedAt: Number(card.updated_at ?? card.updatedAt ?? 0),
		...(card.suspended !== undefined ? { suspended: Boolean(card.suspended) } : {}),
		...(card.lapses !== undefined ? { lapses: Number(card.lapses) } : {})
	};
}

export function normalizeFlashcardReviewStats(raw: unknown): FlashcardReviewStats {
	const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
	return {
		today: Number(obj.today ?? 0),
		week: Number(obj.week ?? 0),
		month: Number(obj.month ?? 0),
		year: Number(obj.year ?? 0),
		total: Number(obj.total ?? 0)
	};
}

export function normalizeFlashcardReviews(raw: unknown): FlashcardReviews {
	const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
	const items = Array.isArray(obj.items)
		? obj.items.map((item) => {
				const review = item && typeof item === 'object' && !Array.isArray(item) ? (item as Record<string, unknown>) : {};
				const rawRating = review.rating;
				const rating: ReviewRating =
					rawRating === 'again' || rawRating === 'hard' || rawRating === 'good' || rawRating === 'easy'
						? rawRating
						: 'good';
				return {
					reviewId: Number(review.review_id ?? review.reviewId ?? 0),
					cardId: String(review.card_id ?? review.cardId ?? ''),
					rating,
					previousIntervalDays: Number(review.previous_interval_days ?? review.previousIntervalDays ?? 0),
					nextDue: Number(review.next_due ?? review.nextDue ?? 0),
					reviewedAt: Number(review.reviewed_at ?? review.reviewedAt ?? 0)
				};
			})
		: [];
	return { items, total: Number(obj.total ?? items.length) };
}

export function normalizeStudyFavorites(raw: unknown): StudyFavorites {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
		return { courseIds: [], mediaIds: [] };
	}
	const obj = raw as Record<string, unknown>;
	const rawCourses = Array.isArray(obj.course_ids)
		? obj.course_ids
		: Array.isArray(obj.courseIds)
			? obj.courseIds
			: [];
	const rawMedia = Array.isArray(obj.media_ids)
		? obj.media_ids
		: Array.isArray(obj.mediaIds)
			? obj.mediaIds
			: [];
	return {
		courseIds: rawCourses.filter((item): item is string => typeof item === 'string'),
		mediaIds: rawMedia.filter((item): item is string => typeof item === 'string')
	};
}

// Category envelope of the categories projection: `{ children }`.
function isCategoryEnvelope(item: unknown): boolean {
	return item !== null && typeof item === 'object' && !Array.isArray(item) && 'children' in item;
}

// `categories[].courses` was the legacy shape exclusive to the discontinued Go service.
function hasLegacyCourses(categories: unknown): boolean {
	if (!Array.isArray(categories) || categories.length === 0) return false;
	for (const item of categories) {
		if (item !== null && typeof item === 'object' && !Array.isArray(item) && 'courses' in item) {
			return true;
		}
	}
	return false;
}

export function normalizeCatalog(value: unknown): Catalog {
	if (!value || typeof value !== 'object') throw invalidPayload('missing catalog.', 'catálogo ausente.');
	const record = value as Record<string, unknown>;
	// The canonical Rust/desktop contract explicitly requires `complete: bool`.
	// Payloads without the marker, or with a non-boolean value, are rejected (fail-closed).
	const hasComplete = Object.prototype.hasOwnProperty.call(record, 'complete') && record.complete !== undefined;
	if (!hasComplete || typeof record.complete !== 'boolean') throw invalidPayload('missing or invalid complete field.', 'campo complete ausente ou inválido.');

	// A present `nodes` must be a list: `null`, a string or an invalid type is a malformed payload and
	// can never be hidden by a silent fallback to `categories`.
	const hasNodes = Object.prototype.hasOwnProperty.call(record, 'nodes') && record.nodes !== undefined;
	if (hasNodes && !Array.isArray(record.nodes)) throw invalidPayload('invalid nodes field.', 'campo nodes inválido.');
	const payload = value as { categories?: unknown };

	// With canonical nodes, `categories` is the legacy projection and is ignored.
	if (Array.isArray(record.nodes) && record.nodes.length > 0) return normalizeRustCatalog(value as RustCatalog);

	// Without canonical nodes, Go-only fields (`categories[].courses`) must not be consumed
	// as nodes nor become empty content: fail closed.
	if (hasLegacyCourses(payload.categories)) throw invalidPayload('canonical catalog with legacy Go fields.', 'catálogo canônico com campos legados do Go.');
	if (Array.isArray(payload.categories) && payload.categories.every(isCategoryEnvelope)) return normalizeRustCatalog(value as RustCatalog);
	if (hasNodes || Array.isArray(payload.categories)) return normalizeRustCatalog(value as RustCatalog);
	throw invalidPayload('unknown catalog format.', 'formato de catálogo desconhecido.');
}

// Reads the stable `error` from the JSON body of a failed response, when there is one.
async function responseError(response: Response): Promise<string | null> {
	try {
		const payload = await response.json() as { error?: unknown };
		return typeof payload?.error === 'string' ? payload.error : null;
	} catch {
		return null;
	}
}

// Server code 'payload_too_large' (HTTP 413) on study creates.
const tooLargeMessage = () => tr('This is too long to save. Shorten it and try again.', 'Isto é longo demais para salvar. Encurte e tente de novo.');

async function importErrorMessage(response: Response): Promise<string> {
	switch (await responseError(response)) {
		case 'invalid_course_path': return tr('The specified folder does not exist or cannot be read on the server.', 'A pasta informada não existe ou não pode ser lida no servidor.');
		case 'overlapping_course': return tr('This folder is inside, or contains, a course that is already in the library.', 'Esta pasta está dentro de um curso já importado, ou contém um.');
		case 'course_already_registered': return tr('This course is already imported.', 'Este curso já está importado.');
		default: return response.status === 503 ? tr('The server is busy; please try again in a moment.', 'O servidor está ocupado; tente de novo em instantes.') : tr('Could not import course.', 'Não foi possível importar o curso.');
	}
}

// Stable codes from the source endpoint, translated once at the transport seam.
async function sourceErrorMessage(response: Response): Promise<string> {
	switch (await responseError(response)) {
		case 'invalid_source_name': return tr('Give the source a name of up to 120 characters.', 'Dê à fonte um nome de até 120 caracteres.');
		case 'unsupported_source_scheme': return tr('Use a dav://, davs://, http:// or https:// address.', 'Use um endereço dav://, davs://, http:// ou https://.');
		case 'source_url_contains_credentials': return tr('Remove the username and password from the address.', 'Remova o usuário e a senha do endereço.');
		case 'invalid_source_url': return tr('Enter a valid WebDAV address.', 'Informe um endereço WebDAV válido.');
		case 'duplicate_source': return tr('This source is already added.', 'Esta fonte já foi adicionada.');
		case 'username_required': return tr('A username is required when a password is set.', 'Um usuário é obrigatório quando há senha.');
		default: return response.status === 503 ? tr('The server is busy; please try again in a moment.', 'O servidor está ocupado; tente de novo em instantes.') : tr('Could not add the source.', 'Não foi possível adicionar a fonte.');
	}
}


const invalidCourseTitle = () => tr('Use a title of at most 200 characters.', 'Use um título de até 200 caracteres.');

// A 409 without a code: another scan holds the server's rescan lock.
const scanRunningMessage = () => tr('A library scan is running. Try again when it finishes.', 'Uma varredura da biblioteca está em andamento. Tente de novo quando terminar.');

// Stable codes from the backup endpoints, translated once at the transport seam.
export async function backupErrorMessage(response: Response): Promise<string> {
	const code = await responseError(response);
	if (response.status === 403) {
		if (code === 'csrf_failed') return tr('The request was refused because it came from another site. Reload the page and try again.', 'A solicitação foi recusada porque veio de outro site. Recarregue a página e tente de novo.');
		if (code === CREDENTIALS_CHANGE_CODE) return credentialsChangeMessage();
	}
	switch (code) {
		case 'passphrase_too_short': return tr('Use a password of at least 12 characters.', 'Use uma senha de pelo menos 12 caracteres.');
		case 'backup_decrypt_failed': return tr('Wrong password, or the file is damaged or has been changed.', 'Senha incorreta, ou o arquivo está danificado ou foi alterado.');
		case 'backup_integrity_failed': return tr('The backup file is damaged and failed its integrity check.', 'O arquivo de backup está danificado e falhou na verificação de integridade.');
		case 'backup_schema_too_new': return tr('This backup comes from a newer LearnVault version. Update this server first.', 'Este backup vem de uma versão mais nova do LearnVault. Atualize este servidor primeiro.');
		case 'backup_not_learnvault': return tr('This file is not a LearnVault backup.', 'Este arquivo não é um backup do LearnVault.');
		case 'backup_legacy': return tr('This is a legacy (Go) database. Migrate it with the command line first.', 'Este é um banco legado (Go). Migre-o primeiro pela linha de comando.');
		case 'invalid_backup_database': return tr('The backup database is invalid or damaged.', 'O banco de dados do backup é inválido ou está danificado.');
		case 'no_admin_user': return tr('This backup does not contain an administrator account.', 'Este backup não contém uma conta de administrador.');
		case 'restore_failed_rolled_back': return tr('The backup could not be opened, so the previous data was put back.', 'Não foi possível abrir o backup, então os dados anteriores foram restaurados.');
		case 'payload_too_large':
		case 'backup_too_large': return tr('The backup is larger than the 1 GiB limit.', 'O backup excede o limite de 1 GiB.');
		default:
			if (response.status === 409) return scanRunningMessage();
			if (response.status === 413) return tr('The backup is larger than the 1 GiB limit.', 'O backup excede o limite de 1 GiB.');
			return response.status === 503 ? tr('The server is busy; please try again in a moment.', 'O servidor está ocupado; tente de novo em instantes.') : tr('The backup request failed. Your current data was not changed.', 'A solicitação de backup falhou. Seus dados atuais não foram alterados.');
	}
}

// Stable codes from the course-root endpoints, translated once at the transport seam.
async function rootsErrorMessage(response: Response, fallback: string): Promise<string> {
	if (response.status === 403) return credentialsChangeMessage();
	const code = await responseError(response);
	switch (code) {
		case 'invalid_path': return tr('That folder path is not valid.', 'O caminho dessa pasta não é válido.');
		case 'not_found': return tr('That folder was not found on the source.', 'Essa pasta não foi encontrada na fonte.');
		case 'overlaps_existing_root': return tr('That folder overlaps a course you already chose.', 'Essa pasta se sobrepõe a um curso que você já escolheu.');
		case 'too_many_folders': return tr('There are too many folders to choose at once. Open a folder and choose fewer.', 'Há pastas demais para escolher de uma vez. Abra uma pasta e escolha menos.');
		case 'source_scan_timeout': return tr('Reading the source took too long. Try again.', 'Ler a fonte demorou demais. Tente de novo.');
		default:
			if (isSourceFailure(code)) return sourceFailure(code);
			if (response.status === 409 && !code) return scanRunningMessage();
			return response.status === 503 ? tr('The server is busy; please try again in a moment.', 'O servidor está ocupado; tente de novo em instantes.') : fallback;
	}
}

// Actionable message for the cover upload. The server decides the format from the initial bytes,
// so `415` also covers a file renamed with an image extension.
function coverUploadErrorMessage(status: number): string {
	if (status === 403) return credentialsChangeMessage();
	if (status === 404) return tr('Course not found.', 'Curso não encontrado.');
	if (status === 413) return tr('The image is larger than 4 MiB.', 'A imagem é maior que 4 MiB.');
	if (status === 415) return tr('The cover must be PNG, JPEG or WebP.', 'A capa precisa ser PNG, JPEG ou WebP.');
	if (status === 503) return tr('The server is busy; please try again in a moment.', 'O servidor está ocupado; tente de novo em instantes.');
	return tr('Could not save course cover.', 'Não foi possível salvar a capa do curso.');
}

// The value of `removed` comes from the JSON body; a response without a valid body counts as `false`,
// never as a silent success of a removal that did not happen.
async function removalFlag(response: Response): Promise<boolean> {
	const payload = await response.json().catch(() => null) as { removed?: unknown } | null;
	return payload?.removed === true;
}

// Actionable message for the ordering endpoints. A `422` indicates a stale list
// (no longer a permutation of the siblings), so the interface must reload.
function orderErrorMessage(status: number): string {
	if (status === 403) return credentialsChangeMessage();
	if (status === 404) return tr('Course not found.', 'Curso não encontrado.');
	if (status === 422) return tr('The submitted order is not valid; reload the page.', 'A ordem enviada não é válida; recarregue a página.');
	if (status === 503) return tr('The server is busy; please try again in a moment.', 'O servidor está ocupado; tente de novo em instantes.');
	return tr('Could not save order.', 'Não foi possível salvar a ordem.');
}

export class HttpTransport implements Transport {
	private meRequest: Promise<User | null> | null = null;
	async me() {
		if (this.meRequest) return this.meRequest;
		this.meRequest = (async () => {
			const response = await request('/api/me', timeoutSignal(10_000));
			if (response.status === 401) return null;
			// Any other failure says nothing about the session, so it must not look like a sign-out.
			if (!response.ok) throw new Error(tr('Could not check your session.', 'Não foi possível verificar sua sessão.'));
			const user = normalizeUser(await response.json());
			account ??= user.userId;
			return user;
		})().finally(() => { this.meRequest = null; });
		return this.meRequest;
	}
	async login(username: string, password: string) {
		const response = await request('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password }) });
		if (!response.ok) {
			// The server limits attempts per username over a 60-second window (crates/server/src/state.rs).
			if (response.status === 429) throw new Error(tr('Too many sign-in attempts. Wait a minute and try again.', 'Muitas tentativas de entrada. Aguarde um minuto e tente de novo.'));
			if (response.status === 503) throw new Error(tr('The server is busy. Try again in a moment.', 'O servidor está ocupado. Tente de novo em instantes.'));
			throw new Error(response.status === 401 ? tr('Incorrect username or password.', 'Usuário ou senha incorretos.') : tr('Could not sign in.', 'Não foi possível entrar.'));
		}
		const user = normalizeUser(await response.json());
		account ??= user.userId;
		return user;
	}
	async logout() {
		// The session cookie is HttpOnly: only the server can end it, so anything but its answer means still signed in.
		const response = await fetch('/api/logout', { method: 'POST' });
		if (!response.ok) throw new Error(tr('Could not sign out.', 'Não foi possível sair.'));
		this.lastCatalog = null;
		account = null;
	}
	importCourse() { return Promise.reject(new Error(tr('The desktop application selects folders on disk; on the server provide the course path.', 'O desktop é quem escolhe pastas no disco; no servidor informe o caminho do curso.'))); }
	async importCoursePath(path: string, folder?: string) {
		const payload = folder ? { folder } : { path };
		const response = await fetch('/api/admin/courses', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
		if (!response.ok) throw new Error(await importErrorMessage(response));
	}
	async removeCourse(courseId: string) {
		const response = await fetch(`/api/admin/courses/${encodeURIComponent(courseId)}`, { method: 'DELETE' });
		if (!response.ok) throw new Error(response.status === 403 ? credentialsChangeMessage() : tr('Could not remove course.', 'Não foi possível remover o curso.'));
	}
	async setCourseTitle(courseId: string, title: string | null): Promise<void> {
		const response = await fetch(`/api/admin/courses/${encodeURIComponent(courseId)}/title`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title }) });
		if (!response.ok) throw new Error(response.status === 403 ? credentialsChangeMessage() : response.status === 422 ? invalidCourseTitle() : tr('Could not save the course title.', 'Não foi possível salvar o título do curso.'));
	}
	async setCourseDescription(courseId: string, description: string | null): Promise<string | null> {
		const response = await fetch(`/api/admin/courses/${encodeURIComponent(courseId)}/description`, {
			method: 'PUT',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ description })
		});
		if (!response.ok) {
			throw new Error(
				response.status === 403
					? credentialsChangeMessage()
					: response.status === 422
						? tr('Description must be at most 2000 characters.', 'A descrição deve ter no máximo 2000 caracteres.')
						: tr('Could not save course description.', 'Não foi possível salvar a descrição do curso.')
			);
		}
		const payload = await response.json() as { description?: unknown };
		return typeof payload?.description === 'string' && payload.description.trim() ? payload.description : null;
	}
	// An unchanged catalog keeps its object: no second parse of a large body, and every derivation stays memoized.
	private lastCatalog: { etag: string; catalog: Catalog } | null = null;
	async catalog() {
		const response = await fetch('/api/catalog');
		if (!response.ok) throw new Error(response.status === 403 ? credentialsChangeMessage() : tr('Could not load catalog.', 'Não foi possível carregar o catálogo.'));
		const etag = response.headers.get('etag');
		if (etag && this.lastCatalog?.etag === etag) {
			void response.body?.cancel();
			return this.lastCatalog.catalog;
		}
		const catalog = normalizeCatalog(await response.json());
		this.lastCatalog = etag ? { etag, catalog } : null;
		return catalog;
	}
	async rescan(): Promise<RescanResult> {
		const response = await fetch('/api/admin/catalog/rescan', { method: 'POST', headers: { Prefer: 'respond-async' } });
		if (response.status === 202) {
			const accepted = await response.json().catch(() => null) as { id?: unknown } | null;
			if (typeof accepted?.id !== 'string' || !/^[a-f0-9]{32}$/.test(accepted.id)) throw new Error(tr('Could not index courses.', 'Não foi possível indexar os cursos.'));
			let transportFailures = 0;
			const deadline = Date.now() + 30 * 60 * 1000;
			while (true) {
				if (Date.now() > deadline) throw new Error(tr('Indexing is still running. Check the Library for progress.', 'A indexação ainda está em andamento. Confira o progresso na Biblioteca.'));
				await new Promise((resolve) => setTimeout(resolve, 1000));
				let job: Response;
				try {
					job = await fetch(`/api/admin/catalog/rescan/${accepted.id}`);
				} catch {
					if (++transportFailures < 5) continue;
					throw new Error(tr('Could not check rescan progress. Try again.', 'Não foi possível verificar o andamento da indexação. Tente novamente.'));
				}
				if (job.status >= 500) {
					if (++transportFailures < 5) continue;
					throw new Error(tr('Could not check rescan progress. Try again.', 'Não foi possível verificar o andamento da indexação. Tente novamente.'));
				}
				transportFailures = 0;
				if (job.status === 401) throw new Error(tr('Your session has expired. Sign in again.', 'Sua sessão expirou. Entre novamente.'));
				if (job.status === 403) throw new Error(credentialsChangeMessage());
				if (job.status === 404) throw new Error(tr('The rescan result expired. Try again.', 'O resultado da indexação expirou. Tente novamente.'));
				if (!job.ok) throw new Error(tr('Could not index courses.', 'Não foi possível indexar os cursos.'));
				const status = await job.json() as { complete?: unknown; result?: unknown; error?: unknown };
				if (status.complete === false) continue;
				if (status.complete !== true) throw new Error(tr('Could not index courses.', 'Não foi possível indexar os cursos.'));
				if (status.error === 'no_courses_registered') {
					const error = new Error(tr('No courses imported yet.', 'Nenhum curso foi importado ainda.'));
					error.name = 'NoCoursesError';
					throw error;
				}
				if (!status.result || typeof status.result !== 'object') throw new Error(tr('Could not index courses.', 'Não foi possível indexar os cursos.'));
				if (status.error) throw new Error(tr('Could not index courses.', 'Não foi possível indexar os cursos.'));
				return normalizeRescanResult(status.result as Record<string, unknown>);
			}
		}
		if (response.ok) {
			const data = await response.json().catch(() => null) as { discovered?: unknown; complete?: unknown; failed_courses?: unknown } | null;
			return normalizeRescanResult(data ?? {});
		}
		const error = new Error(response.status === 403 ? credentialsChangeMessage() : response.status === 409 ? tr('A rescan is already in progress.', 'Já existe um rescan em andamento.') : response.status === 400 ? tr('No courses imported yet.', 'Nenhum curso foi importado ainda.') : tr('Could not index courses.', 'Não foi possível indexar os cursos.'));
		// These two have names of their own, so callers never match translated text.
		if (response.status === 400) error.name = 'NoCoursesError';
		if (response.status === 409) error.name = 'RescanBusyError';
		throw error;
	}
	async indexingStatus() { const response = await fetch('/api/indexing'); if (!response.ok) throw new Error(tr('Could not load indexing status.', 'Não foi possível carregar o estado da indexação.')); return normalizeIndexingStatus(await response.json()); }
	async cancelIndexing() {
		const response = await fetch('/api/indexing/cancel', { method: 'POST' });
		if (!response.ok) return false;
		const payload = await response.json().catch(() => null) as { cancelled?: unknown } | null;
		return payload?.cancelled === true;
	}
	async updateCredentials(username: string, password: string, currentPassword = password) { const response = await fetch('/api/account/credentials', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ current_password: currentPassword, username, password }) }); if (!response.ok) throw new Error(response.status === 422 ? tr('Invalid username or password.', 'Usuário ou senha inválidos.') : response.status === 401 ? tr('Current password incorrect.', 'Senha atual incorreta.') : tr('Could not update credentials.', 'Não foi possível atualizar as credenciais.')); return normalizeUser(await response.json()); }
	async updateProfile(displayName: string | null): Promise<User> {
		const response = await fetch('/api/account/profile', {
			method: 'PUT',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ display_name: displayName })
		});
		if (!response.ok) throw new Error(response.status === 422 ? tr('Display name is invalid or exceeds 80 characters.', 'Nome de exibição inválido ou maior que 80 caracteres.') : response.status === 403 ? credentialsChangeMessage() : tr('Could not update profile.', 'Não foi possível atualizar o perfil.'));
		return normalizeUser(await response.json());
	}
	async listSessions(): Promise<UserSession[]> {
		const response = await fetch('/api/account/sessions');
		if (!response.ok) throw new Error(response.status === 403 ? credentialsChangeMessage() : tr('Could not load active sessions.', 'Não foi possível carregar as sessões ativas.'));
		const data = await response.json();
		return (Array.isArray(data?.items) ? data.items : []).map(normalizeUserSession);
	}
	async revokeSession(sessionId: number): Promise<boolean> {
		const response = await fetch(`/api/account/sessions/${sessionId}`, { method: 'DELETE' });
		if (!response.ok) throw new Error(response.status === 404 ? tr('Session not found.', 'Sessão não encontrada.') : tr('Could not sign out session.', 'Não foi possível encerrar a sessão.'));
		const data = await response.json();
		return data?.revoked === true;
	}
	async listUsers(): Promise<LocalUser[]> {
		const response = await fetch('/api/admin/users');
		if (!response.ok) throw new Error(response.status === 403 ? credentialsChangeMessage() : tr('Could not load local users.', 'Não foi possível carregar os usuários locais.'));
		const data = await response.json();
		return (Array.isArray(data?.items) ? data.items : []).map(normalizeLocalUser);
	}
	async createUser(username: string, password: string, allowedCourseIds: string[] | null = null): Promise<LocalUser> {
		const response = await fetch('/api/admin/users', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ username, password, allowed_course_ids: allowedCourseIds })
		});
		if (!response.ok) {
			throw new Error(
				response.status === 409
					? tr('A user with this username already exists.', 'Já existe um usuário com este nome.')
					: response.status === 422
						? tr('Invalid username (2–64 characters) or password (minimum 12 characters).', 'Nome de usuário (2–64 caracteres) ou senha (mínimo 12 caracteres) inválidos.')
						: tr('Could not create user.', 'Não foi possível criar o usuário.')
			);
		}
		return normalizeLocalUser(await response.json());
	}
	async updateUser(userId: string, patch: { displayName?: string | null; disabled?: boolean; canTranscribe?: boolean; canUseAi?: boolean }): Promise<LocalUser> {
		const body: Record<string, unknown> = {};
		if (patch.displayName !== undefined) body.display_name = patch.displayName;
		if (patch.disabled !== undefined) body.disabled = patch.disabled;
		if (patch.canTranscribe !== undefined) body.can_transcribe = patch.canTranscribe;
		if (patch.canUseAi !== undefined) body.can_use_ai = patch.canUseAi;
		const response = await fetch(`/api/admin/users/${encodeURIComponent(userId)}`, {
			method: 'PATCH',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify(body)
		});
		if (!response.ok) {
			const payload = await response.json().catch(() => null) as { error?: unknown } | null;
			if (payload?.error === 'cannot_disable_self') throw new Error(tr('You cannot disable your own administrator account.', 'Você não pode desativar sua própria conta de administrador.'));
			if (payload?.error === 'invalid_display_name') throw new Error(tr('Display name is invalid or exceeds 80 characters.', 'Nome de exibição inválido ou maior que 80 caracteres.'));
			throw new Error(tr('Could not update account.', 'Não foi possível atualizar a conta.'));
		}
		return normalizeLocalUser(await response.json());
	}
	async setUserCourseAccess(userId: string, allowedCourseIds: string[] | null): Promise<string[] | null> {
		const response = await fetch(`/api/admin/users/${encodeURIComponent(userId)}/courses`, {
			method: 'PUT',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ allowed_course_ids: allowedCourseIds })
		});
		if (!response.ok) throw new Error(tr('Could not update course permissions.', 'Não foi possível atualizar as permissões de cursos.'));
		const data = await response.json();
		return Array.isArray(data?.allowed_course_ids)
			? data.allowed_course_ids.filter((id: unknown): id is string => typeof id === 'string')
			: null;
	}
	async deleteUser(userId: string): Promise<boolean> {
		const response = await fetch(`/api/admin/users/${encodeURIComponent(userId)}`, { method: 'DELETE' });
		if (!response.ok) throw new Error(tr('Could not remove user.', 'Não foi possível remover o usuário.'));
		const data = await response.json();
		return data?.deleted === true;
	}
	async listSources(): Promise<RemoteSource[]> {
		const response = await fetch('/api/admin/sources');
		if (!response.ok) throw new Error(response.status === 403 ? credentialsChangeMessage() : tr('Could not load remote sources.', 'Não foi possível carregar as fontes remotas.'));
		const data = await response.json();
		return (Array.isArray(data?.sources) ? data.sources : []).map(normalizeRemoteSource);
	}
	async createSource(input: { name: string; url: string; username?: string; password?: string }): Promise<RemoteSource> {
		const response = await fetch('/api/admin/sources', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify(input)
		});
		if (!response.ok) throw new Error(await sourceErrorMessage(response));
		return normalizeRemoteSource(await response.json());
	}
	async testSource(sourceId: string): Promise<SourceConnectionTest> {
		const response = await fetch(`/api/admin/sources/${encodeURIComponent(sourceId)}/test`, { method: 'POST' });
		if (!response.ok) throw new Error(response.status === 403 ? credentialsChangeMessage() : response.status === 404 ? tr('Source not found.', 'Fonte não encontrada.') : response.status === 503 ? tr('The server is busy; please try again in a moment.', 'O servidor está ocupado; tente de novo em instantes.') : tr('Could not test the source.', 'Não foi possível testar a fonte.'));
		return normalizeSourceConnectionTest(await response.json());
	}
	async downloadEncryptedBackup(passphrase: string): Promise<void> {
		const response = await fetch('/api/admin/backup/encrypted', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ passphrase }) });
		if (!response.ok) throw new Error(await backupErrorMessage(response));
		const name = /filename="([^"]+)"/.exec(response.headers.get('content-disposition') ?? '')?.[1] ?? 'learnvault-backup.lvbackup';
		const url = URL.createObjectURL(await response.blob());
		const link = document.createElement('a');
		link.href = url;
		link.download = name;
		link.click();
		setTimeout(() => URL.revokeObjectURL(url), 60_000);
	}
	async automaticBackup(): Promise<AutomaticBackup> {
		const response = await fetch('/api/admin/backup/automatic');
		if (!response.ok) throw new Error(tr('Could not load the automatic backup status.', 'Não foi possível carregar o estado do backup automático.'));
		const data = await response.json() as Record<string, unknown>;
		if (typeof data?.enabled !== 'boolean') throw invalidPayload('invalid backup status.', 'estado do backup inválido.');
		return {
			enabled: data.enabled,
			keep: Number(data.keep) || 0,
			lastBackupAt: typeof data.last_backup_at === 'number' ? data.last_backup_at : null,
			lastBackupName: typeof data.last_backup_name === 'string' ? data.last_backup_name : null,
			lastError: typeof data.last_error === 'string' ? data.last_error : null
		};
	}
	async restoreBackup(file: File, passphrase?: string): Promise<{ safetyCopy: string | null }> {
		// Percent-encoded so any Unicode password survives as an HTTP header value.
		const headers: Record<string, string> = passphrase ? { 'X-Backup-Passphrase': encodeURIComponent(passphrase) } : {};
		const response = await fetch('/api/admin/backup/restore', { method: 'POST', headers, body: file });
		if (!response.ok) throw new Error(await backupErrorMessage(response));
		const payload = await response.json() as { safety_copy?: unknown };
		return { safetyCopy: typeof payload.safety_copy === 'string' ? payload.safety_copy : null };
	}
	async deleteSource(sourceId: string): Promise<boolean> {
		const response = await fetch(`/api/admin/sources/${encodeURIComponent(sourceId)}`, { method: 'DELETE' });
		if (!response.ok) throw new Error(response.status === 409 ? scanRunningMessage() : tr('Could not remove the source.', 'Não foi possível remover a fonte.'));
		return removalFlag(response);
	}
	async browseSource(sourceId: string, path: string): Promise<SourceListing> {
		const response = await fetch(`/api/admin/sources/${encodeURIComponent(sourceId)}/browse?path=${encodeURIComponent(path)}`);
		if (!response.ok) throw new Error(await rootsErrorMessage(response, tr('Could not read the folder.', 'Não foi possível ler a pasta.')));
		return normalizeSourceListing(await response.json());
	}
	async listSourceRoots(sourceId: string): Promise<SourceRootEntry[]> {
		const response = await fetch(`/api/admin/sources/${encodeURIComponent(sourceId)}/roots`);
		if (!response.ok) throw new Error(await rootsErrorMessage(response, tr('Could not load the chosen courses.', 'Não foi possível carregar os cursos escolhidos.')));
		return normalizeSourceRoots(await response.json());
	}
	async chooseSourceRoots(sourceId: string, path: string, mode: 'course' | 'children'): Promise<SourceRootsResult> {
		const response = await fetch(`/api/admin/sources/${encodeURIComponent(sourceId)}/roots`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ path, mode })
		});
		if (!response.ok) throw new Error(await rootsErrorMessage(response, tr('Could not choose the course.', 'Não foi possível escolher o curso.')));
		return normalizeSourceRootsResult(await response.json());
	}
	async removeSourceRoot(sourceId: string, rootId: string): Promise<boolean> {
		const response = await fetch(`/api/admin/sources/${encodeURIComponent(sourceId)}/roots/${encodeURIComponent(rootId)}`, { method: 'DELETE' });
		if (!response.ok) throw new Error(await rootsErrorMessage(response, tr('Could not undo the choice.', 'Não foi possível desfazer a escolha.')));
		return removalFlag(response);
	}
	async scanSource(sourceId: string): Promise<SourceScanSummary> {
		const response = await fetch(`/api/admin/sources/${encodeURIComponent(sourceId)}/scan`, { method: 'POST' });
		if (!response.ok) throw new Error(await rootsErrorMessage(response, tr('Could not read the source.', 'Não foi possível ler a fonte.')));
		return normalizeSourceScan(await response.json());
	}
	async studyProgress(mediaId: string) { const response = await fetch(`/api/study/progress?media_id=${encodeURIComponent(mediaId)}`, timeoutSignal(5000)); if (!response.ok) throw new Error(response.status === 403 ? credentialsChangeMessage() : response.status === 404 ? tr('Media not found.', 'Mídia não encontrada.') : tr('Could not read progress.', 'Não foi possível ler o progresso.')); return normalizeStudyProgress(await response.json()); }
	async getPlaybackPreferences() {
		const response = await fetch('/api/player/preferences');
		if (!response.ok) throw new Error(response.status === 403 ? credentialsChangeMessage() : tr('Could not load playback preferences.', 'Não foi possível carregar as preferências de reprodução.'));
		return normalizePlaybackPreferences(await response.json());
	}
	async savePlaybackPreferences(preferences: PlaybackPreferences) {
		const response = await fetch('/api/player/preferences', {
			method: 'PUT',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({
				video_speed: Math.round(preferences.videoSpeed * 100),
				audio_speed: Math.round(preferences.audioSpeed * 100),
				subtitle_language: preferences.subtitleLanguage
			})
		});
		if (!response.ok) throw new Error(response.status === 403 ? credentialsChangeMessage() : tr('Could not save playback preferences.', 'Não foi possível salvar as preferências de reprodução.'));
		return normalizePlaybackPreferences(await response.json());
	}
	async recordPosition(mediaId: string, positionSeconds: number) { const response = await fetch('/api/study/position', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ media_id: mediaId, position_seconds: positionSeconds }) }); if (!response.ok) throw new Error(response.status === 403 ? credentialsChangeMessage() : response.status === 404 ? tr('Media not found.', 'Mídia não encontrada.') : response.status === 422 ? tr('Invalid position.', 'Posição inválida.') : tr('Could not save progress.', 'Não foi possível salvar o progresso.')); return normalizeStudyProgress(await response.json()); }
	async setCompleted(mediaId: string, completed: boolean, elsewhere = false) { const response = await fetch('/api/study/completed', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ media_id: mediaId, completed, ...(elsewhere && { elsewhere }) }) }); if (!response.ok) throw new Error(response.status === 403 ? credentialsChangeMessage() : response.status === 404 ? tr('Media not found.', 'Mídia não encontrada.') : tr('Could not update completion.', 'Não foi possível atualizar a conclusão.')); return normalizeStudyProgress(await response.json()); }
	async studyState(cursor?: string | null, limit?: number) {
		const query = new URLSearchParams();
		if (limit !== undefined) query.set('limit', String(limit));
		if (cursor) query.set('cursor', cursor);
		const response = await fetch(`/api/study/state${query.size ? `?${query}` : ''}`);
		if (!response.ok) throw response.status === 404 ? Object.assign(new Error(tr('Study not available on this server.', 'Estudo não disponível neste servidor.')), { code: STUDY_NOT_AVAILABLE }) : new Error(response.status === 403 ? credentialsChangeMessage() : tr('Could not load history.', 'Não foi possível carregar o histórico.'));
		return normalizeStudyState(await response.json());
	}
	async recentStudy(limit?: number) { const url = limit === undefined ? '/api/study/recent' : `/api/study/recent?limit=${limit}`; const response = await fetch(url); if (!response.ok) throw response.status === 404 ? Object.assign(new Error(tr('Study not available on this server.', 'Estudo não disponível neste servidor.')), { code: STUDY_NOT_AVAILABLE }) : new Error(response.status === 403 ? credentialsChangeMessage() : tr('Could not load history.', 'Não foi possível carregar o histórico.')); return normalizeRecentStudy(await response.json()); }
	async studySummary() { const response = await fetch('/api/study/summary'); if (!response.ok) throw new Error(response.status === 403 ? credentialsChangeMessage() : tr('Could not load your evolution.', 'Não foi possível carregar sua evolução.')); return normalizeStudySummary(await response.json()); }
	async listNotes(mediaId?: string) {
		const url = mediaId ? `/api/study/notes?media_id=${encodeURIComponent(mediaId)}` : '/api/study/notes';
		const response = await fetch(url);
		if (!response.ok) throw new Error(response.status === 403 ? credentialsChangeMessage() : tr('Could not load notes.', 'Não foi possível carregar as anotações.'));
		const data = await response.json();
		return (Array.isArray(data.items) ? data.items : []).map(normalizeStudyNote);
	}
	async search(query: string, limit?: number): Promise<SearchResults> {
		const params = new URLSearchParams({ q: query });
		if (limit !== undefined) params.set('limit', String(limit));
		const response = await fetch(`/api/search?${params.toString()}`);
		if (!response.ok) throw new Error(response.status === 403 ? credentialsChangeMessage() : tr('Could not search.', 'Não foi possível buscar.'));
		return normalizeSearchResults(await response.json());
	}
	async createNote(mediaId: string, positionSeconds: number, content: string) {
		const response = await fetch('/api/study/notes', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ media_id: mediaId, position_seconds: positionSeconds, content })
		});
		if (!response.ok) throw new Error(response.status === 403 ? credentialsChangeMessage() : response.status === 422 ? tr('Invalid note content.', 'Conteúdo da anotação inválido.') : response.status === 413 ? tooLargeMessage() : tr('Could not save note.', 'Não foi possível salvar a anotação.'));
		return normalizeStudyNote(await response.json());
	}
	async updateNote(noteId: string, content: string) {
		const response = await fetch(`/api/study/notes/${encodeURIComponent(noteId)}`, {
			method: 'PUT',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ content })
		});
		if (!response.ok) throw new Error(response.status === 403 ? credentialsChangeMessage() : tr('Could not update note.', 'Não foi possível atualizar a anotação.'));
		return normalizeStudyNote(await response.json());
	}
	async deleteNote(noteId: string, options?: DeleteOptions) {
		const response = await fetch(`/api/study/notes/${encodeURIComponent(noteId)}`, {
			method: 'DELETE',
			...(options?.keepalive ? { keepalive: true } : {})
		});
		if (!response.ok) throw new Error(response.status === 403 ? credentialsChangeMessage() : tr('Could not delete note.', 'Não foi possível excluir a anotação.'));
	}
	async listBookmarks(mediaId?: string): Promise<MediaBookmark[]> {
		const url = mediaId ? `/api/study/bookmarks?media_id=${encodeURIComponent(mediaId)}` : '/api/study/bookmarks';
		const response = await fetch(url);
		if (!response.ok) throw new Error(response.status === 403 ? credentialsChangeMessage() : tr('Could not load timestamps.', 'Não foi possível carregar os marcadores.'));
		const data = await response.json();
		return (Array.isArray(data.items) ? data.items : []).map(normalizeBookmark);
	}
	async createBookmark(mediaId: string, positionSeconds: number, label: string): Promise<MediaBookmark> {
		const response = await fetch('/api/study/bookmarks', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ media_id: mediaId, position_seconds: positionSeconds, label })
		});
		if (!response.ok) throw new Error(response.status === 403 ? credentialsChangeMessage() : response.status === 422 ? tr('Invalid timestamp label.', 'Rótulo do marcador inválido.') : response.status === 413 ? tooLargeMessage() : tr('Could not save timestamp.', 'Não foi possível salvar o marcador.'));
		return normalizeBookmark(await response.json());
	}
	async deleteBookmark(bookmarkId: string, options?: DeleteOptions): Promise<void> {
		const response = await fetch(`/api/study/bookmarks/${encodeURIComponent(bookmarkId)}`, { method: 'DELETE', ...(options?.keepalive ? { keepalive: true } : {}) });
		if (!response.ok) throw new Error(response.status === 403 ? credentialsChangeMessage() : tr('Could not delete timestamp.', 'Não foi possível excluir o marcador.'));
	}
	async listPdfAnnotations(mediaId?: string): Promise<PdfAnnotation[]> {
		const url = mediaId ? `/api/study/pdf-annotations?media_id=${encodeURIComponent(mediaId)}` : '/api/study/pdf-annotations';
		const response = await fetch(url);
		if (!response.ok) throw new Error(response.status === 403 ? credentialsChangeMessage() : tr('Could not load annotations.', 'Não foi possível carregar as anotações do PDF.'));
		const data = await response.json();
		return (Array.isArray(data.items) ? data.items : []).map(normalizePdfAnnotation);
	}
	async createPdfAnnotation(mediaId: string, input: NewPdfAnnotation): Promise<PdfAnnotation> {
		const response = await fetch('/api/study/pdf-annotations', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ media_id: mediaId, page: input.page, kind: input.kind, color: input.color, rects: input.rects, quote: input.quote ?? '', content: input.content ?? '' })
		});
		if (!response.ok) throw new Error(response.status === 403 ? credentialsChangeMessage() : response.status === 422 ? tr('Invalid annotation.', 'Anotação inválida.') : tr('Could not save annotation.', 'Não foi possível salvar a anotação.'));
		return normalizePdfAnnotation(await response.json());
	}
	async updatePdfAnnotation(annotationId: string, change: { color?: PdfAnnotationColor; content?: string }): Promise<PdfAnnotation> {
		const response = await fetch(`/api/study/pdf-annotations/${encodeURIComponent(annotationId)}`, {
			method: 'PUT',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify(change)
		});
		if (!response.ok) throw new Error(response.status === 403 ? credentialsChangeMessage() : response.status === 404 ? tr('Annotation not found.', 'Anotação não encontrada.') : response.status === 422 ? tr('Invalid annotation.', 'Anotação inválida.') : tr('Could not update annotation.', 'Não foi possível atualizar a anotação.'));
		return normalizePdfAnnotation(await response.json());
	}
	async deletePdfAnnotation(annotationId: string, options?: DeleteOptions): Promise<void> {
		const response = await fetch(`/api/study/pdf-annotations/${encodeURIComponent(annotationId)}`, { method: 'DELETE', ...(options?.keepalive ? { keepalive: true } : {}) });
		if (!response.ok) throw new Error(response.status === 403 ? credentialsChangeMessage() : tr('Could not delete annotation.', 'Não foi possível excluir a anotação.'));
	}
	async listFlashcards(mediaId?: string): Promise<Flashcard[]> {
		const response = await fetch(mediaId ? `/api/study/flashcards?media_id=${encodeURIComponent(mediaId)}` : '/api/study/flashcards');
		if (!response.ok) throw new Error(response.status === 403 ? credentialsChangeMessage() : tr('Could not load flashcards.', 'Não foi possível carregar os cartões.'));
		const data = await response.json();
		return (Array.isArray(data.items) ? data.items : []).map(normalizeFlashcard);
	}
	async createFlashcard(mediaId: string, front: string, back: string, positionSeconds?: number | null): Promise<Flashcard> {
		const response = await fetch('/api/study/flashcards', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ media_id: mediaId, front, back, position_seconds: positionSeconds ?? null })
		});
		if (!response.ok) throw new Error(response.status === 403 ? credentialsChangeMessage() : response.status === 422 ? tr('Invalid flashcard content.', 'Conteúdo do cartão inválido.') : response.status === 413 ? tooLargeMessage() : tr('Could not save flashcard.', 'Não foi possível salvar o cartão.'));
		return normalizeFlashcard(await response.json());
	}
	async updateFlashcard(cardId: string, front: string, back: string): Promise<Flashcard> {
		const response = await fetch(`/api/study/flashcards/${encodeURIComponent(cardId)}`, {
			method: 'PUT',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ front, back })
		});
		if (!response.ok) throw new Error(response.status === 403 ? credentialsChangeMessage() : response.status === 422 ? tr('Invalid flashcard content.', 'Conteúdo do cartão inválido.') : tr('Could not update flashcard.', 'Não foi possível atualizar o cartão.'));
		return normalizeFlashcard(await response.json());
	}
	async deleteFlashcard(cardId: string, options?: DeleteOptions): Promise<void> {
		const response = await fetch(`/api/study/flashcards/${encodeURIComponent(cardId)}`, {
			method: 'DELETE',
			...(options?.keepalive ? { keepalive: true } : {})
		});
		if (!response.ok) throw new Error(response.status === 403 ? credentialsChangeMessage() : tr('Could not delete flashcard.', 'Não foi possível excluir o cartão.'));
	}
	async reviewFlashcard(cardId: string, rating: ReviewRating): Promise<Flashcard> {
		const response = await fetch(`/api/study/flashcards/${encodeURIComponent(cardId)}/review`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ rating })
		});
		if (!response.ok) throw new Error(response.status === 403 ? credentialsChangeMessage() : response.status === 422 ? tr('Invalid review rating.', 'Avaliação inválida.') : tr('Could not record review.', 'Não foi possível registrar a revisão.'));
		return normalizeFlashcard(await response.json());
	}
	async suspendFlashcard(cardId: string, suspended: boolean): Promise<Flashcard> {
		const response = await fetch(`/api/study/flashcards/${encodeURIComponent(cardId)}/suspend`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ suspended })
		});
		if (!response.ok) throw new Error(response.status === 403 ? credentialsChangeMessage() : tr('Could not update card suspension.', 'Não foi possível atualizar a suspensão do cartão.'));
		return normalizeFlashcard(await response.json());
	}
	async resetFlashcard(cardId: string): Promise<Flashcard> {
		const response = await fetch(`/api/study/flashcards/${encodeURIComponent(cardId)}/reset`, { method: 'POST' });
		if (!response.ok) throw new Error(response.status === 403 ? credentialsChangeMessage() : tr('Could not reset card schedule.', 'Não foi possível reiniciar a agenda do cartão.'));
		return normalizeFlashcard(await response.json());
	}
	async undoFlashcardReview(cardId: string): Promise<Flashcard> {
		const response = await fetch(`/api/study/flashcards/${encodeURIComponent(cardId)}/undo`, { method: 'POST' });
		if (!response.ok) throw new Error(response.status === 403 ? credentialsChangeMessage() : response.status === 409 ? tr('No review to undo for this card.', 'Nenhuma revisão para desfazer neste cartão.') : tr('Could not undo review.', 'Não foi possível desfazer a revisão.'));
		return normalizeFlashcard(await response.json());
	}
	async listFlashcardReviews(cardId: string, limit?: number): Promise<FlashcardReviews> {
		const query = limit ? `?limit=${limit}` : '';
		const response = await fetch(`/api/study/flashcards/${encodeURIComponent(cardId)}/reviews${query}`);
		if (!response.ok) throw new Error(response.status === 403 ? credentialsChangeMessage() : tr('Could not load review history.', 'Não foi possível carregar o histórico de revisões.'));
		return normalizeFlashcardReviews(await response.json());
	}
	async dueFlashcardCount(): Promise<number> {
		const response = await fetch('/api/study/flashcards/due');
		if (!response.ok) throw new Error(response.status === 403 ? credentialsChangeMessage() : tr('Could not count due cards.', 'Não foi possível contar os cartões vencidos.'));
		const data = (await response.json()) as { due?: unknown };
		return Number(data?.due ?? 0);
	}
	async flashcardStats(): Promise<FlashcardReviewStats> {
		const response = await fetch('/api/study/flashcards/stats');
		if (!response.ok) throw new Error(response.status === 403 ? credentialsChangeMessage() : tr('Could not load review statistics.', 'Não foi possível carregar as estatísticas de revisão.'));
		return normalizeFlashcardReviewStats(await response.json());
	}
	async listFavorites(): Promise<StudyFavorites> {
		const response = await fetch('/api/study/favorites');
		if (!response.ok) throw new Error(response.status === 403 ? credentialsChangeMessage() : tr('Could not load favorites.', 'Não foi possível carregar os favoritos.'));
		return normalizeStudyFavorites(await response.json());
	}
	async setCourseFavorite(courseId: string, favorite: boolean): Promise<boolean> {
		const response = await fetch('/api/study/favorites/course', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ course_id: courseId, favorite })
		});
		if (!response.ok) throw new Error(response.status === 403 ? credentialsChangeMessage() : tr('Could not update favorite.', 'Não foi possível atualizar o favorito.'));
		const data = (await response.json()) as { favorite?: unknown };
		return Boolean(data?.favorite);
	}
	async setLessonFavorite(mediaId: string, favorite: boolean): Promise<boolean> {
		const response = await fetch('/api/study/favorites/lesson', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ media_id: mediaId, favorite })
		});
		if (!response.ok) throw new Error(response.status === 403 ? credentialsChangeMessage() : tr('Could not update favorite.', 'Não foi possível atualizar o favorito.'));
		const data = (await response.json()) as { favorite?: unknown };
		return Boolean(data?.favorite);
	}
	async recordFocusSession(session: FocusSessionInput) {
		const response = await fetch('/api/focus/sessions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: session.id, kind: session.kind, planned_seconds: session.plannedSeconds, actual_seconds: session.actualSeconds, completed: session.completed, started_at: session.startedAt, ended_at: session.endedAt }) });
		if (!response.ok) {
			if (response.status === 409) throw new FocusSessionConflict();
			if (response.status === 422) throw new InvalidFocusSession();
			throw new Error(response.status === 403 ? credentialsChangeMessage() : tr('Could not save focus session.', 'Não foi possível salvar a sessão de foco.'));
		}
		return normalizeFocusSession(await response.json());
	}
	async focusSummary() { const response = await fetch('/api/focus/summary'); if (!response.ok) throw new Error(response.status === 403 ? credentialsChangeMessage() : tr('Could not load focus statistics.', 'Não foi possível carregar as estatísticas de foco.')); return normalizeFocusSummary(await response.json()); }
	async listFocusSessions(limit = 100): Promise<FocusSessionRecord[]> {
		const response = await fetch(`/api/focus/sessions?limit=${limit}`);
		if (!response.ok) return [];
		const data = (await response.json()) as { items?: unknown };
		if (!data || !Array.isArray(data.items)) return [];
		return data.items.map((item: Record<string, unknown>) => ({
			id: String(item.id ?? ''),
			kind: item.kind === 'short' || item.kind === 'long' ? item.kind : 'focus',
			plannedSeconds: Number(item.planned_seconds ?? item.plannedSeconds ?? 0),
			actualSeconds: Number(item.actual_seconds ?? item.actualSeconds ?? 0),
			completed: Boolean(item.completed),
			startedAt: Number(item.started_at ?? item.startedAt ?? 0),
			endedAt: Number(item.ended_at ?? item.endedAt ?? 0)
		}));
	}
	userAvatarUrl(version?: number | null, userId?: string) {
		const params = new URLSearchParams();
		if (userId) params.set('u', userId);
		if (version) params.set('v', String(version));
		const query = params.toString();
		return query ? `/api/user/avatar?${query}` : '/api/user/avatar';
	}
	async uploadUserAvatar(file: File | Blob): Promise<{ version: number }> {
		if (!file) throw new Error(tr('Choose an image for the avatar.', 'Escolha uma imagem para o avatar.'));
		if (file.size > 2 * 1024 * 1024) throw new Error(tr('The image must be at most 2 MiB.', 'A imagem deve ter no máximo 2 MiB.'));
		const response = await fetch('/api/user/avatar', { method: 'PUT', body: file });
		if (!response.ok) {
			if (response.status === 413) throw new Error(tr('The image is larger than 2 MiB.', 'A imagem é maior que 2 MiB.'));
			if (response.status === 415 || response.status === 422) throw new Error(tr('Unsupported image format. Use PNG, JPEG or WebP.', 'Formato de imagem não suportado. Use PNG, JPEG ou WebP.'));
			throw new Error(tr('Could not save avatar.', 'Não foi possível salvar o avatar.'));
		}
		const data = (await response.json()) as { version?: unknown };
		return { version: Number(data.version ?? Date.now()) };
	}
	async deleteUserAvatar(): Promise<void> {
		const response = await fetch('/api/user/avatar', { method: 'DELETE' });
		if (!response.ok) throw new Error(tr('Could not remove avatar.', 'Não foi possível remover o avatar.'));
	}
	async rewardSummary() { const response = await fetch('/api/rewards/summary'); if (!response.ok) throw new Error(response.status === 403 ? credentialsChangeMessage() : tr('Could not load your rewards.', 'Não foi possível carregar suas recompensas.')); return normalizeRewardSummary(await response.json()); }
	async claimDailyMission(missionId: MissionId) { const response = await fetch(`/api/rewards/missions/${encodeURIComponent(missionId)}/claim`, { method: 'POST' }); if (!response.ok) throw new Error(response.status === 403 ? credentialsChangeMessage() : response.status === 409 ? tr('Complete the mission before claiming it.', 'Conclua a missão antes de resgatá-la.') : tr('Could not claim mission.', 'Não foi possível resgatar a missão.')); return normalizeClaim(await response.json()); }
	async setWeeklyGoal(goal: number) { if (!Number.isInteger(goal) || goal < 1 || goal > 7) throw new Error(tr('Weekly goal must be between 1 and 7 days.', 'A meta semanal precisa ser de 1 a 7 dias.')); const response = await fetch('/api/rewards/weekly-goal', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ weekly_goal: goal }) }); if (!response.ok) throw new Error(response.status === 403 ? credentialsChangeMessage() : response.status === 422 ? tr('Weekly goal must be between 1 and 7 days.', 'A meta semanal precisa ser de 1 a 7 dias.') : tr('Could not save weekly goal.', 'Não foi possível salvar a meta semanal.')); return normalizeWeeklyGoal(await response.json()); }
	async setDailyFocusGoal(minutes: number) { if (!Number.isInteger(minutes) || minutes < 5 || minutes > 600) throw new Error(tr('Daily focus goal must be between 5 and 600 minutes.', 'A meta diária de foco precisa ser de 5 a 600 minutos.')); const response = await fetch('/api/rewards/daily-focus-goal', { method: 'PUT', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ daily_focus_minutes: minutes }) }); if (!response.ok) throw new Error(response.status === 403 ? credentialsChangeMessage() : response.status === 422 ? tr('Daily focus goal must be between 5 and 600 minutes.', 'A meta diária de foco precisa ser de 5 a 600 minutos.') : tr('Could not save daily focus goal.', 'Não foi possível salvar a meta diária de foco.')); return normalizeDailyFocusGoal(await response.json()); }
	// The local server does the check over HTTPS and returns the state; the browser only displays it.
	// `force=1` (manual check) ignores the server's minimum cache interval.
	async checkUpdate(force = false) { const response = await fetch(force ? '/api/update?force=1' : '/api/update'); if (!response.ok) throw new Error(response.status === 403 ? credentialsChangeMessage() : tr('Could not check for updates.', 'Não foi possível verificar a atualização.')); return normalizeUpdateStatus(await response.json()); }
	async updateHistory(): Promise<UpdateHistoryEntry[]> {
		const response = await fetch('/api/update/history');
		if (!response.ok) throw new Error(response.status === 403 ? credentialsChangeMessage() : tr('Could not load update history.', 'Não foi possível carregar o histórico de atualizações.'));
		const data = (await response.json()) as { items?: unknown };
		if (!data || !Array.isArray(data.items)) return [];
		return data.items.map((item: Partial<Record<string, unknown>> | null) => ({
			timestamp: typeof item?.timestamp === 'string' ? item.timestamp : '',
			status: typeof item?.status === 'string' ? item.status : 'unknown',
			from: typeof item?.from === 'string' ? item.from : '',
			to: typeof item?.to === 'string' ? item.to : '',
			message: typeof item?.message === 'string' ? item.message : ''
		}));
	}
	async mediaCapabilities(): Promise<MediaCapabilities> {
		try {
			const response = await fetch('/api/media/capabilities');
			if (!response.ok) return { transcoding: false };
			const data = await response.json();
			return {
				transcoding: Boolean(data?.transcoding),
				supportedCodecs: Array.isArray(data?.supported_codecs) ? data.supported_codecs : []
			};
		} catch {
			return { transcoding: false };
		}
	}
	mediaUrl(file: FileEntry, courseId?: string) { return file.generatedUrl ?? `/api/media?course=${encodeURIComponent(courseId ?? '')}&path=${encodeURIComponent(file.path)}`; }
	async readMediaSlice(file: FileEntry, courseId?: string, maxBytes?: number) {
		const url = this.mediaUrl(file, courseId);
		const response = await fetch(url, maxBytes ? { headers: { Range: `bytes=0-${maxBytes - 1}` } } : undefined);
		if (!response.ok) throw new Error(tr('Could not load file.', 'Não foi possível carregar o arquivo.'));
		const bytes = new Uint8Array(await response.arrayBuffer());
		const range = response.headers.get('content-range');
		const parsedTotal = range ? Number(range.split('/')[1]) : NaN;
		return { bytes, total: Number.isFinite(parsedTotal) ? parsedTotal : bytes.length };
	}
	transcodeUrl(file: FileEntry, courseId?: string, startSeconds: number = 0, reencode: boolean = false) {
		const params = new URLSearchParams({
			course: courseId ?? '',
			path: file.path,
			start: String(Math.max(0, startSeconds))
		});
		if (reencode) {
			params.set('reencode', 'true');
		}
		return `/api/media/transcode?${params.toString()}`;
	}
	openInSystemPlayer(_file: FileEntry): Promise<boolean> {
		return Promise.resolve(false);
	}
	// The version (mtime in seconds) the catalog exposes goes in as `?v=` to invalidate the
	// browser's cached image when the cover is replaced. Without a cover, there is no manual URL.
	coverUrl(courseId: string, coverVersion?: number | null) {
		if (coverVersion === undefined || coverVersion === null) return null;
		return `/api/courses/${encodeURIComponent(courseId)}/cover?v=${coverVersion}`;
	}
	async importCourseCover(courseId: string, file?: File | null) {
		if (!file) throw new Error(tr('Choose an image for the cover.', 'Escolha uma imagem para a capa.'));
		// The limit is checked before sending: a file that is too large never occupies the network.
		if (file.size > MAX_COVER_BYTES) throw new Error(tr('The image is larger than 4 MiB.', 'A imagem é maior que 4 MiB.'));
		const response = await fetch(`/api/admin/courses/${encodeURIComponent(courseId)}/cover`, { method: 'PUT', body: file });
		if (!response.ok) throw new Error(coverUploadErrorMessage(response.status));
	}
	async removeCourseCover(courseId: string) {
		const response = await fetch(`/api/admin/courses/${encodeURIComponent(courseId)}/cover`, { method: 'DELETE' });
		if (!response.ok) throw new Error(response.status === 403 ? credentialsChangeMessage() : response.status === 404 ? tr('Course not found.', 'Curso não encontrado.') : tr('Could not remove course cover.', 'Não foi possível remover a capa do curso.'));
		return removalFlag(response);
	}
	async setCourseOrder(courseId: string, parent: string, children: string[]) {
		const response = await fetch(`/api/admin/courses/${encodeURIComponent(courseId)}/order`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ parent, children }) });
		if (!response.ok) throw new Error(orderErrorMessage(response.status));
	}
	async resetCourseOrder(courseId: string, parent?: string) {
		const query = parent === undefined ? '' : `?parent=${encodeURIComponent(parent)}`;
		const response = await fetch(`/api/admin/courses/${encodeURIComponent(courseId)}/order${query}`, { method: 'DELETE' });
		if (!response.ok) throw new Error(orderErrorMessage(response.status));
		return removalFlag(response);
	}
}

// Stable IPC error codes and the matching sanitized message. An unknown
// or missing code never passes on the received text: it falls to the call's fallback,
// so that no arbitrary message (potentially with paths) reaches the interface.
function desktopErrorMessage(code: string): string | null {
	switch (code) {
		case 'catalog_unavailable': return tr('Catalog unavailable.', 'catálogo indisponível');
		case 'database_unavailable': return tr('Local database unavailable.', 'banco de dados local indisponível');
		case 'course_path_invalid': return tr('The selected folder is not a valid course.', 'A pasta escolhida não é um curso válido.');
		case 'courses_config_unavailable': return tr('Could not save application configuration.', 'Não foi possível salvar a configuração do aplicativo.');
		case 'no_courses_registered': return tr('No courses have been imported yet.', 'Nenhum curso foi importado ainda.');
		case 'rescan_in_progress': return tr('Indexing already in progress.', 'Já existe uma indexação em andamento.');
		case 'rescan_unavailable': return tr('Could not index courses.', 'Não foi possível indexar os cursos.');
		case 'study_unavailable': return tr('Could not synchronize study progress.', 'Não foi possível sincronizar o progresso de estudo.');
		case 'media_not_found': return tr('Media not found.', 'Mídia não encontrada.');
		case 'system_player_unavailable': return tr('Opening media in the system player is unavailable in Flatpak.', 'Não é possível abrir a mídia no player do sistema no Flatpak.');
		case 'invalid_position': return tr('Invalid position.', 'Posição inválida.');
		case 'course_not_found': return tr('Course not found.', 'Curso não encontrado.');
		case 'invalid_cover': return tr('The cover must be PNG, JPEG or WebP up to 4 MiB.', 'A capa precisa ser PNG, JPEG ou WebP de até 4 MiB.');
		case 'cover_unavailable': return tr('Could not update course cover.', 'Não foi possível atualizar a capa do curso.');
		case 'invalid_order': return tr('The submitted order is not valid; reload the page.', 'A ordem enviada não é válida; recarregue a página.');
		case 'order_unavailable': return tr('Could not save course order.', 'Não foi possível salvar a ordem do curso.');
		case 'invalid_focus_session': return tr('Invalid focus session data.', 'Os dados da sessão de foco não são válidos.');
		case 'focus_session_conflict': return tr('This session was already recorded with different data.', 'Esta sessão já foi registrada com outros dados.');
		case 'mission_not_complete': return tr('Complete the mission before claiming it.', 'Conclua a missão antes de resgatá-la.');
		case 'invalid_weekly_goal': return tr('Weekly goal must be between 1 and 7 days.', 'A meta semanal precisa ser de 1 a 7 dias.');
		case 'update_check_failed': return tr('Could not connect to update server.', 'Não foi possível conectar ao servidor de atualizações.');
		case 'update_unavailable': return tr('Could not check or apply update.', 'Não foi possível verificar ou aplicar a atualização.');
		case 'note_not_found': return tr('Note not found.', 'Anotação não encontrada.');
		case 'invalid_note': return tr('Invalid note content.', 'Conteúdo da anotação inválido.');
		case 'pdf_annotation_not_found': return tr('Annotation not found.', 'Anotação não encontrada.');
		case 'invalid_pdf_annotation': return tr('Invalid annotation.', 'Anotação inválida.');
		case 'flashcard_not_found': return tr('Card not found.', 'Cartão não encontrado.');
		case 'invalid_flashcard': return tr('Invalid card content.', 'Conteúdo do cartão inválido.');
		case 'invalid_review_rating': return tr('Invalid review rating.', 'Avaliação inválida.');
		case 'bookmark_not_found': return tr('Timestamp not found.', 'Marcador não encontrado.');
		case 'invalid_bookmark_label': return tr('Invalid timestamp label.', 'Rótulo do marcador inválido.');
		case 'invalid_favorite_target': return tr('Invalid favorite target.', 'Alvo de favorito inválido.');
		case 'invalid_sync_server': return tr('Use the server address only, with no path or login.', 'Informe só o endereço do servidor, sem caminho ou login.');
		case 'sync_login_failed': return tr('Incorrect username or password.', 'Usuário ou senha incorretos.');
		case 'sync_unavailable': return tr('Could not reach the sync server.', 'Não foi possível alcançar o servidor de sincronização.');
		case 'invalid_course_title': return invalidCourseTitle();
		case 'sync_in_progress': return tr('A sync is running. Try again when it finishes.', 'Há uma sincronização em andamento. Tente novamente quando ela terminar.');
		case 'sync_refused_changed': return tr('The changes not sent are different now. Check them and try again.', 'As alterações não enviadas mudaram. Confira e tente novamente.');
		default: return null;
	}
}

// The command returns the error as a serialized `{ code, message }` object, not as an `Error`.
function desktopError(cause: unknown, fallback: string): Error {
	const payload = cause as { code?: unknown } | null;
	if (payload && typeof payload === 'object' && payload.code === 'focus_session_conflict') return new FocusSessionConflict();
	if (payload && typeof payload === 'object' && payload.code === 'invalid_focus_session') return new InvalidFocusSession();
	if (payload && typeof payload === 'object' && typeof payload.code === 'string') {
		const known = desktopErrorMessage(payload.code);
		if (known) return new Error(known);
	}
	return new Error(fallback);
}

export class DesktopTransport implements Transport {
	me() { return Promise.resolve(null); }
	login() { return Promise.reject(new Error(tr('Desktop transport not yet implemented.', 'Transporte desktop ainda não implementado.'))); }
	logout() { return Promise.resolve(); }
	async catalog() { try { return normalizeCatalog(await invoke<unknown>('desktop_catalog')); } catch (cause) { throw desktopError(cause, tr('Could not load catalog.', 'Não foi possível carregar o catálogo.')); } }
	// The webview only triggers the native picker in Rust; no path is sent or
	// returned. Cancelling preserves the previous list of courses.
	async importCourse() { try { await invoke<unknown>('desktop_import_course'); } catch (cause) { throw desktopError(cause, tr('Could not import course.', 'Não foi possível importar o curso.')); } }
	importCoursePath(_path: string) { return Promise.reject(new Error(tr('On desktop the folder is chosen by the native system picker.', 'No desktop a pasta é escolhida pelo seletor nativo do sistema.'))); }
	// The removal sends only the course's opaque identity, never a path.
	async removeCourse(courseId: string) { try { await invoke<unknown>('desktop_remove_course', { courseId }); } catch (cause) { throw desktopError(cause, tr('Could not remove course.', 'Não foi possível remover o curso.')); } }
	// The desktop rescan is always explicit: the webview only triggers it at the user's request. The
	// response is a sanitized summary that does not matter to the shell, which reloads the catalog.
	async rescan() { try { await invoke<unknown>('desktop_rescan'); } catch (cause) { throw desktopError(cause, tr('Could not index courses.', 'Não foi possível indexar os cursos.')); } }
	indexingStatus() { return Promise.resolve(IDLE_INDEXING); }
	cancelIndexing() { return Promise.resolve(false); }
	updateCredentials() { return Promise.reject(new Error(tr('Desktop transport not yet implemented.', 'Transporte desktop ainda não implementado.'))); }
	// Desktop study progress belongs to the fixed local owner, chosen in Rust: the webview
	// sends only the `mediaId`, the position, the completion and the limit, and never an `owner_id` nor
	// any path. The commands return the same snake_case contract as HTTP, so the
	// normalization is the same and no `fetch` enters the desktop bundle.
	async studyProgress(mediaId: string) { try { return normalizeStudyProgress(await invoke<unknown>('desktop_study_progress', { mediaId })); } catch (cause) { throw desktopError(cause, tr('Could not read progress.', 'Não foi possível ler o progresso.')); } }
	async recordPosition(mediaId: string, positionSeconds: number) { try { return normalizeStudyProgress(await invoke<unknown>('desktop_record_position', { mediaId, positionSeconds })); } catch (cause) { throw desktopError(cause, tr('Could not save progress.', 'Não foi possível salvar o progresso.')); } }
	async setCompleted(mediaId: string, completed: boolean, elsewhere = false) { try { return normalizeStudyProgress(await invoke<unknown>('desktop_set_completed', { mediaId, completed, ...(elsewhere && { elsewhere }) })); } catch (cause) { throw desktopError(cause, tr('Could not update completion status.', 'Não foi possível atualizar a conclusão.')); } }
	// Without a limit given, the command uses the contract's default; that is why the argument is
	// omitted instead of being sent as `undefined`.
	async studyState(cursor?: string | null, limit?: number) { try { return normalizeStudyState(await invoke<unknown>('desktop_study_state', { ...(limit === undefined ? {} : { limit }), ...(cursor ? { cursor } : {}) })); } catch (cause) { throw desktopError(cause, tr('Could not load study history.', 'Não foi possível carregar o histórico de estudo.')); } }
	async recentStudy(limit?: number) { try { return normalizeRecentStudy(await invoke<unknown>('desktop_recent_study', limit === undefined ? {} : { limit })); } catch (cause) { throw desktopError(cause, tr('Could not load study history.', 'Não foi possível carregar o histórico de estudo.')); } }
	async studySummary() { try { return normalizeStudySummary(await invoke<unknown>('desktop_study_summary')); } catch (cause) { throw desktopError(cause, tr('Could not load your progress summary.', 'Não foi possível carregar sua evolução.')); } }
	// Preferences live in the local database and enter the sync queue; the
	// webview's storage remains the immediate copy and the offline fallback.
	async getPlaybackPreferences() {
		try {
			return normalizePlaybackPreferences(await invoke<unknown>('desktop_playback_preferences'));
		} catch (cause) {
			throw desktopError(cause, tr('Could not load playback preferences.', 'Não foi possível carregar as preferências de reprodução.'));
		}
	}
	async savePlaybackPreferences(preferences: PlaybackPreferences) {
		try {
			const saved = await invoke<unknown>('desktop_save_playback_preferences', {
				videoSpeed: Math.round(preferences.videoSpeed * 100),
				audioSpeed: Math.round(preferences.audioSpeed * 100),
				subtitleLanguage: preferences.subtitleLanguage
			});
			return normalizePlaybackPreferences(saved);
		} catch (cause) {
			throw desktopError(cause, tr('Could not save playback preferences.', 'Não foi possível salvar as preferências de reprodução.'));
		}
	}
	async listNotes(mediaId?: string): Promise<StudyNote[]> {
		try {
			const res = await invoke<unknown>('desktop_list_notes', mediaId ? { mediaId } : {});
			return (Array.isArray(res) ? res : []).map(normalizeStudyNote);
		} catch (cause) {
			throw desktopError(cause, tr('Could not load notes.', 'Não foi possível carregar as anotações.'));
		}
	}
	// Without a limit given, the command uses the contract's default; that is why the argument is
	// omitted instead of being sent as `undefined`.
	async search(query: string, limit?: number): Promise<SearchResults> {
		try {
			const res = await invoke<unknown>('desktop_search', limit === undefined ? { query } : { query, limit });
			return normalizeSearchResults(res);
		} catch (cause) {
			throw desktopError(cause, tr('Search is unavailable right now.', 'A busca não está disponível agora.'));
		}
	}
	async createNote(mediaId: string, positionSeconds: number, content: string): Promise<StudyNote> {
		try {
			const res = await invoke<unknown>('desktop_create_note', { mediaId, positionSeconds, content });
			return normalizeStudyNote(res);
		} catch (cause) {
			throw desktopError(cause, tr('Could not save note.', 'Não foi possível salvar a anotação.'));
		}
	}
	async updateNote(noteId: string, content: string): Promise<StudyNote> {
		try {
			const res = await invoke<unknown>('desktop_update_note', { noteId, content });
			return normalizeStudyNote(res);
		} catch (cause) {
			throw desktopError(cause, tr('Could not update note.', 'Não foi possível atualizar a anotação.'));
		}
	}
	async deleteNote(noteId: string): Promise<void> {
		try {
			await invoke<unknown>('desktop_delete_note', { noteId });
		} catch (cause) {
			throw desktopError(cause, tr('Could not delete note.', 'Não foi possível excluir a anotação.'));
		}
	}
	async listBookmarks(mediaId?: string): Promise<MediaBookmark[]> {
		try {
			const res = await invoke<unknown>('desktop_list_bookmarks', mediaId ? { mediaId } : {});
			return (Array.isArray(res) ? res : []).map(normalizeBookmark);
		} catch (cause) {
			throw desktopError(cause, tr('Could not load timestamps.', 'Não foi possível carregar os marcadores.'));
		}
	}
	async createBookmark(mediaId: string, positionSeconds: number, label: string): Promise<MediaBookmark> {
		try {
			const res = await invoke<unknown>('desktop_create_bookmark', { mediaId, positionSeconds, label });
			return normalizeBookmark(res);
		} catch (cause) {
			throw desktopError(cause, tr('Could not save timestamp.', 'Não foi possível salvar o marcador.'));
		}
	}
	async deleteBookmark(bookmarkId: string): Promise<void> {
		try {
			await invoke<unknown>('desktop_delete_bookmark', { bookmarkId });
		} catch (cause) {
			throw desktopError(cause, tr('Could not delete timestamp.', 'Não foi possível excluir o marcador.'));
		}
	}
	async listPdfAnnotations(mediaId?: string): Promise<PdfAnnotation[]> {
		try {
			const res = await invoke<unknown>('desktop_list_pdf_annotations', mediaId ? { mediaId } : {});
			return (Array.isArray(res) ? res : []).map(normalizePdfAnnotation);
		} catch (cause) {
			throw desktopError(cause, tr('Could not load annotations.', 'Não foi possível carregar as anotações do PDF.'));
		}
	}
	async createPdfAnnotation(mediaId: string, input: NewPdfAnnotation): Promise<PdfAnnotation> {
		try {
			const res = await invoke<unknown>('desktop_create_pdf_annotation', { mediaId, input: { page: input.page, kind: input.kind, color: input.color, rects: input.rects, quote: input.quote ?? '', content: input.content ?? '' } });
			return normalizePdfAnnotation(res);
		} catch (cause) {
			throw desktopError(cause, tr('Could not save annotation.', 'Não foi possível salvar a anotação.'));
		}
	}
	async updatePdfAnnotation(annotationId: string, change: { color?: PdfAnnotationColor; content?: string }): Promise<PdfAnnotation> {
		try {
			const res = await invoke<unknown>('desktop_update_pdf_annotation', { annotationId, color: change.color ?? null, content: change.content ?? null });
			return normalizePdfAnnotation(res);
		} catch (cause) {
			throw desktopError(cause, tr('Could not update annotation.', 'Não foi possível atualizar a anotação.'));
		}
	}
	async deletePdfAnnotation(annotationId: string): Promise<void> {
		try {
			await invoke<unknown>('desktop_delete_pdf_annotation', { annotationId });
		} catch (cause) {
			throw desktopError(cause, tr('Could not delete annotation.', 'Não foi possível excluir a anotação.'));
		}
	}
	async listFlashcards(mediaId?: string): Promise<Flashcard[]> {
		try {
			const res = mediaId ? await invoke<unknown>('desktop_list_flashcards', { mediaId }) : await invoke<unknown>('desktop_list_all_flashcards');
			return (Array.isArray(res) ? res : []).map(normalizeFlashcard);
		} catch (cause) {
			throw desktopError(cause, tr('Could not load cards.', 'Não foi possível carregar os cartões.'));
		}
	}
	async createFlashcard(mediaId: string, front: string, back: string, positionSeconds?: number | null): Promise<Flashcard> {
		try {
			const res = await invoke<unknown>('desktop_create_flashcard', { mediaId, front, back, positionSeconds: positionSeconds ?? null });
			return normalizeFlashcard(res);
		} catch (cause) {
			throw desktopError(cause, tr('Could not save card.', 'Não foi possível salvar o cartão.'));
		}
	}
	async updateFlashcard(cardId: string, front: string, back: string): Promise<Flashcard> {
		try {
			const res = await invoke<unknown>('desktop_update_flashcard', { cardId, front, back });
			return normalizeFlashcard(res);
		} catch (cause) {
			throw desktopError(cause, tr('Could not update card.', 'Não foi possível atualizar o cartão.'));
		}
	}
	async deleteFlashcard(cardId: string): Promise<void> {
		try {
			await invoke<unknown>('desktop_delete_flashcard', { cardId });
		} catch (cause) {
			throw desktopError(cause, tr('Could not delete card.', 'Não foi possível excluir o cartão.'));
		}
	}
	async reviewFlashcard(cardId: string, rating: ReviewRating): Promise<Flashcard> {
		try {
			const res = await invoke<unknown>('desktop_review_flashcard', { cardId, rating });
			return normalizeFlashcard(res);
		} catch (cause) {
			throw desktopError(cause, tr('Could not record review.', 'Não foi possível registrar a revisão.'));
		}
	}
	async suspendFlashcard(cardId: string, suspended: boolean): Promise<Flashcard> {
		try {
			const res = await invoke<unknown>('desktop_suspend_flashcard', { cardId, suspended });
			return normalizeFlashcard(res);
		} catch (cause) {
			throw desktopError(cause, tr('Could not update card suspension.', 'Não foi possível atualizar a suspensão do cartão.'));
		}
	}
	async resetFlashcard(cardId: string): Promise<Flashcard> {
		try {
			const res = await invoke<unknown>('desktop_reset_flashcard', { cardId });
			return normalizeFlashcard(res);
		} catch (cause) {
			throw desktopError(cause, tr('Could not reset card schedule.', 'Não foi possível reiniciar a agenda do cartão.'));
		}
	}
	async undoFlashcardReview(cardId: string): Promise<Flashcard> {
		try {
			const res = await invoke<unknown>('desktop_undo_flashcard_review', { cardId });
			return normalizeFlashcard(res);
		} catch (cause) {
			throw desktopError(cause, tr('Could not undo review.', 'Não foi possível desfazer a revisão.'));
		}
	}
	async listFlashcardReviews(cardId: string, limit?: number): Promise<FlashcardReviews> {
		try {
			return normalizeFlashcardReviews(await invoke<unknown>('desktop_list_flashcard_reviews', { cardId, limit: limit ?? null }));
		} catch (cause) {
			throw desktopError(cause, tr('Could not load review history.', 'Não foi possível carregar o histórico de revisões.'));
		}
	}
	async dueFlashcardCount(): Promise<number> {
		try {
			return Number(await invoke<number>('desktop_due_flashcard_count'));
		} catch (cause) {
			throw desktopError(cause, tr('Could not count due cards.', 'Não foi possível contar os cartões vencidos.'));
		}
	}
	async flashcardStats(): Promise<FlashcardReviewStats> {
		try {
			return normalizeFlashcardReviewStats(await invoke<unknown>('desktop_flashcard_stats'));
		} catch (cause) {
			throw desktopError(cause, tr('Could not load review statistics.', 'Não foi possível carregar as estatísticas de revisão.'));
		}
	}
	async listFavorites(): Promise<StudyFavorites> {
		try {
			return normalizeStudyFavorites(await invoke<unknown>('desktop_list_favorites'));
		} catch (cause) {
			throw desktopError(cause, tr('Could not load favorites.', 'Não foi possível carregar os favoritos.'));
		}
	}
	async setCourseFavorite(courseId: string, favorite: boolean): Promise<boolean> {
		try {
			return Boolean(await invoke<boolean>('desktop_set_course_favorite', { courseId, favorite }));
		} catch (cause) {
			throw desktopError(cause, tr('Could not update favorite.', 'Não foi possível atualizar o favorito.'));
		}
	}
	async setLessonFavorite(mediaId: string, favorite: boolean): Promise<boolean> {
		try {
			return Boolean(await invoke<boolean>('desktop_set_lesson_favorite', { mediaId, favorite }));
		} catch (cause) {
			throw desktopError(cause, tr('Could not update favorite.', 'Não foi possível atualizar o favorito.'));
		}
	}
	async recordFocusSession(session: FocusSessionInput) { try { return normalizeFocusSession(await invoke<unknown>('desktop_record_focus_session', { session })); } catch (cause) { throw desktopError(cause, tr('Could not save focus session.', 'Não foi possível salvar a sessão de foco.')); } }
	async listFocusSessions(limit?: number): Promise<FocusSessionRecord[]> {
		try {
			const res = await invoke<unknown>('desktop_list_focus_sessions', limit === undefined ? {} : { limit });
			return (Array.isArray(res) ? res : []).map(normalizeFocusSession);
		} catch {
			return [];
		}
	}
	async focusSummary() { try { return normalizeFocusSummary(await invoke<unknown>('desktop_focus_summary')); } catch (cause) { throw desktopError(cause, tr('Could not load focus statistics.', 'Não foi possível carregar as estatísticas de foco.')); } }
	async rewardSummary() { try { return normalizeRewardSummary(await invoke<unknown>('desktop_reward_summary')); } catch (cause) { throw desktopError(cause, tr('Could not load your rewards.', 'Não foi possível carregar suas recompensas.')); } }
	async claimDailyMission(missionId: MissionId) { try { return await invoke<boolean>('desktop_claim_daily_mission', { missionId }); } catch (cause) { throw desktopError(cause, tr('Could not claim mission.', 'Não foi possível resgatar a missão.')); } }
	async setWeeklyGoal(goal: number) { try { if (!Number.isInteger(goal) || goal < 1 || goal > 7) throw new Error(); const saved = await invoke<unknown>('desktop_set_weekly_goal', { weeklyGoal: goal }); if (!Number.isInteger(saved) || (saved as number) < 1 || (saved as number) > 7) throw invalidPayload('invalid weekly goal.', 'meta semanal inválida.'); return saved as number; } catch (cause) { if (cause instanceof Error && cause.name === 'InvalidPayloadError') throw cause; throw desktopError(cause, tr('Could not save weekly goal.', 'Não foi possível salvar a meta semanal.')); } }
	async setDailyFocusGoal(minutes: number) { try { if (!Number.isInteger(minutes) || minutes < 5 || minutes > 600) throw new Error(); const saved = await invoke<unknown>('desktop_set_daily_focus_goal', { dailyFocusMinutes: minutes }); if (!Number.isInteger(saved) || (saved as number) < 5 || (saved as number) > 600) throw invalidPayload('invalid daily focus goal.', 'meta diária de foco inválida.'); return saved as number; } catch (cause) { if (cause instanceof Error && cause.name === 'InvalidPayloadError') throw cause; throw desktopError(cause, tr('Could not save daily focus goal.', 'Não foi possível salvar a meta diária de foco.')); } }
	// The password exists only in the login call: no state or secret returns to the webview.
	async syncState() { try { return normalizeSyncState(await invoke<unknown>('desktop_sync_state')); } catch (cause) { throw desktopError(cause, tr('Could not read sync state.', 'Não foi possível ler o estado da sincronização.')); } }
	async syncConfigure(serverUrl: string) { try { return normalizeSyncState(await invoke<unknown>('desktop_sync_configure', { serverUrl })); } catch (cause) { throw desktopError(cause, tr('Could not save the server address.', 'Não foi possível salvar o endereço do servidor.')); } }
	async syncSignIn(username: string, password: string) { try { return normalizeSyncState(await invoke<unknown>('desktop_sync_login', { username, password })); } catch (cause) { throw desktopError(cause, tr('Could not sign in to the sync server.', 'Não foi possível entrar no servidor de sincronização.')); } }
	async syncSignOut() { try { return normalizeSyncState(await invoke<unknown>('desktop_sync_logout')); } catch (cause) { throw desktopError(cause, tr('Could not sign out.', 'Não foi possível sair.')); } }
	async syncDiscardRefused(token: string) { try { return normalizeSyncState(await invoke<unknown>('desktop_sync_discard_refused', { token })); } catch (cause) { throw desktopError(cause, tr('Could not discard the refused changes.', 'Não foi possível descartar as alterações recusadas.')); } }
	async syncNow() { try { return normalizeSyncResult(await invoke<unknown>('desktop_sync_now')); } catch (cause) { throw desktopError(cause, tr('Could not sync.', 'Não foi possível sincronizar.')); } }
	userAvatarUrl(_version?: number | null, _userId?: string) { return ''; }
	uploadUserAvatar(_file: File | Blob): Promise<{ version: number }> { return Promise.resolve({ version: 1 }); }
	deleteUserAvatar(): Promise<void> { return Promise.resolve(); }
	// The desktop checks for official updates through Tauri 2's official plugin and native IPC.
	async checkUpdate(_force = false): Promise<UpdateStatus> {
		try {
			const info = await invoke<{
				available: boolean;
				currentVersion: string;
				version: string | null;
				body: string | null;
				date: string | null;
			}>('desktop_check_update');
			return {
				current: info.currentVersion,
				enabled: true,
				available: info.available,
				latest: info.version ?? null,
				releasedAt: info.date ?? null,
				url: info.version ? `https://github.com/AndersonTavares0/LearnVault/releases/tag/v${encodeURIComponent(info.version.replace(/^v/, ''))}` : null,
				changelog: info.body ?? null,
				checkedAt: new Date().toISOString(),
				error: null
			};
		} catch (cause) {
			const err = desktopError(cause, tr('Failed to check for updates.', 'Falha ao verificar atualização.'));
			return {
				current: '',
				enabled: true,
				available: false,
				latest: null,
				releasedAt: null,
				url: null,
				changelog: null,
				checkedAt: new Date().toISOString(),
				error: err.message
			};
		}
	}
	async downloadUpdate(): Promise<boolean> {
		try {
			return await invoke<boolean>('desktop_download_update');
		} catch (cause) {
			throw desktopError(cause, tr('Could not download the update.', 'Não foi possível baixar a atualização.'));
		}
	}
	// Restarts with the bytes already downloaded; an error here never includes a path or URL.
	async restartToUpdate(): Promise<boolean> {
		try {
			return await invoke<boolean>('desktop_restart_to_update');
		} catch (cause) {
			throw desktopError(cause, tr('Could not restart to update.', 'Não foi possível reiniciar para atualizar.'));
		}
	}
	updateHistory(): Promise<UpdateHistoryEntry[]> { return Promise.resolve([]); }
	async mediaCapabilities(): Promise<MediaCapabilities> {
		try {
			const res = await invoke<{ transcoding?: boolean; systemPlayer?: boolean }>('desktop_media_capabilities');
			return {
				transcoding: Boolean(res?.transcoding),
				systemPlayer: res?.systemPlayer === true
			};
		} catch {
			return { transcoding: false, systemPlayer: false };
		}
	}
	// Every media delivered to the player uses the authorized identity. The catalogued path is
	// deliberately ignored, including on the desktop, so that it never crosses the webview.
	mediaUrl(file: FileEntry, _courseId?: string) {
		if (!file.mediaId || !['media', 'subtitle', 'material'].includes(file.kind ?? '')) return null;
		return desktopMediaUrl(file.mediaId, navigator.userAgent);
	}
	async readMediaSlice(file: FileEntry, _courseId?: string, maxBytes: number = 512 * 1024) {
		if (!file.mediaId) throw new Error(tr('Media unavailable.', 'Mídia indisponível.'));
		try {
			const res = await invoke<{ bytes?: unknown; total?: unknown }>('desktop_read_media_slice', {
				mediaId: file.mediaId,
				start: 0,
				length: maxBytes
			});
			const list = Array.isArray(res?.bytes) ? res.bytes : [];
			const bytes = Uint8Array.from(list, (value) => Number(value) & 0xff);
			const total = typeof res?.total === 'number' ? res.total : bytes.length;
			return { bytes, total };
		} catch (cause) {
			throw desktopError(cause, tr('Could not load file.', 'Não foi possível carregar o arquivo.'));
		}
	}
	transcodeUrl(_file: FileEntry, _courseId?: string, _startSeconds: number = 0, _reencode: boolean = false) {
		return null;
	}
	async openInSystemPlayer(file: FileEntry): Promise<boolean> {
		if (!file.mediaId) return false;
		try {
			return await invoke<boolean>('desktop_open_in_system_player', { mediaId: file.mediaId });
		} catch (cause) {
			const payload = cause as { code?: unknown } | null;
			if (payload?.code === 'system_player_unavailable') {
				throw desktopError(cause, tr('Could not open the system player.', 'Não foi possível abrir o player do sistema.'));
			}
			return false;
		}
	}
	// The cover is addressed by the course's opaque identity in the `learnvault-cover://` protocol,
	// with the same per-platform prefix inversion as media.
	coverUrl(courseId: string, coverVersion?: number | null) {
		if (coverVersion === undefined || coverVersion === null) return null;
		return `${desktopCoverUrl(courseId, navigator.userAgent)}?v=${coverVersion}`;
	}
	// The native picker runs in Rust: the webview sends only the course's identity and no
	// file byte crosses the IPC. The parameter is kept for the transports' common contract.
	async importCourseCover(courseId: string, _file?: File | null) { try { await invoke<unknown>('desktop_import_course_cover', { courseId }); } catch (cause) { throw desktopError(cause, tr('Could not save course cover.', 'Não foi possível salvar a capa do curso.')); } }
	async removeCourseCover(courseId: string) { try { const result = await invoke<{ removed?: unknown } | null>('desktop_remove_course_cover', { courseId }); return result?.removed === true; } catch (cause) { throw desktopError(cause, tr('Could not remove course cover.', 'Não foi possível remover a capa do curso.')); } }
	// The order is addressed by the course's opaque identity and by already-catalogued
	// relative paths; no file-system path crosses the IPC.
	async setCourseOrder(courseId: string, parent: string, children: string[]) { try { await invoke<unknown>('desktop_set_course_order', { courseId, parent, children }); } catch (cause) { throw desktopError(cause, tr('Could not save order.', 'Não foi possível salvar a ordem.')); } }
	// Without `parent`, the command restores the whole course; the argument is omitted instead of
	// sent as `undefined`.
	async setCourseTitle(courseId: string, title: string | null) { try { await invoke('desktop_set_course_title', { courseId, title }); } catch (cause) { throw desktopError(cause, tr('Could not save the course title.', 'Não foi possível salvar o título do curso.')); } }
	async resetCourseOrder(courseId: string, parent?: string) { try { const result = await invoke<boolean | null>('desktop_reset_course_order', parent === undefined ? { courseId } : { courseId, parent }); return result === true; } catch (cause) { throw desktopError(cause, tr('Could not restore order.', 'Não foi possível restaurar a ordem.')); } }
}

export const transportKind: TransportKind = __LEARNVAULT_TRANSPORT__ === 'desktop' ? 'desktop' : 'http';
export const transport: Transport = transportKind === 'desktop' ? new DesktopTransport() : new HttpTransport();
