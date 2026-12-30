import type { PdfTheme, PdfView } from './pdf';
import { clampSpeed, type PlaybackSpeed } from './player';
import type { TransportKind } from './transport';

const STORAGE_KEY_PREFIX = 'learnvault.player-preferences.v1:';
const MAX_STORED_BYTES = 1_048_576;
const MAX_LESSONS = 5_000;
const MAX_ID_LENGTH = 256;
const MAX_LESSON_KEY_LENGTH = 8_192;
const MAX_SUBTITLE_LANGUAGE_LENGTH = 32;

/** Query key shared by the preferences hook and the test renderer. */
export const PLAYBACK_PREFERENCES_KEY = ['playback-preferences'] as const;

export interface PlayerPreferenceStorage {
	getItem(key: string): string | null;
	setItem(key: string, value: string): void;
}

/** Steps shared by the subtitle size and the text size of a text lesson. */
export const READING_SIZES = ['small', 'medium', 'large', 'xlarge'] as const;
export type ReadingSize = (typeof READING_SIZES)[number];

export type LessonPlayerPreference = {
	mediaId?: string;
	subtitleId?: string | null;
	/** How far a text lesson was read, 0 to 100. */
	textPercent?: number;
};

export type PlayerPreferences = {
	audioSpeed: PlaybackSpeed;
	videoSpeed: PlaybackSpeed;
	autoNext: boolean;
	/** Last chosen subtitle language; empty means no preference. */
	subtitleLanguage: string;
	/** How the PDF reader lays its pages out, remembered per user. */
	pdfView: PdfView;
	/** Reading surface of PDFs and text lessons, remembered per user. */
	pdfTheme: PdfTheme;
	/** 0 to 1, kept apart from `muted` so unmuting returns to it. */
	volume: number;
	muted: boolean;
	/** Shows subtitles when a lesson has them; `subtitleId: null` on a lesson still turns them off there. */
	captionsOn: boolean;
	/** Pause playback while typing a note, resuming on save or cancel if it was playing. */
	pauseWhileTypingNote: boolean;
	captionSize: ReadingSize;
	/** Text size of a text lesson. */
	textSize: ReadingSize;
	lessons: Record<string, LessonPlayerPreference>;
	/** Speed last chosen inside a course; wins over the global audio/video speed there. */
	courseSpeeds: Record<string, PlaybackSpeed>;
};

export function createDefaultPlayerPreferences(): PlayerPreferences {
	return { audioSpeed: 1, videoSpeed: 1, autoNext: false, subtitleLanguage: '', pdfView: 'continuous', pdfTheme: 'paper', volume: 1, muted: false, captionsOn: true, pauseWhileTypingNote: true, captionSize: 'medium', textSize: 'medium', lessons: {}, courseSpeeds: {} };
}

/** Web preferences are separated per user; the desktop has a fixed local profile. */
export function playerPreferencesScope(kind: TransportKind, userId: string | null | undefined): string | null {
	if (kind === 'desktop') return 'desktop-local';
	const normalizedUserId = userId?.trim();
	return normalizedUserId ? `http-user:${normalizedUserId}` : null;
}

export function playerPreferencesKey(scope: string): string {
	return `${STORAGE_KEY_PREFIX}${encodeURIComponent(scope)}`;
}

/** The JSON tuple avoids collisions between IDs/paths that contain separators. */
export function lessonPreferenceKey(courseId: string, lessonPath: string): string {
	return JSON.stringify([courseId, lessonPath]);
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validIdentifier(value: unknown): value is string {
	return typeof value === 'string' && value.length > 0 && value.length <= MAX_ID_LENGTH;
}

/** A stored language tag is ASCII letters/digits with `-` or `_`; anything else is dropped. */
export function normalizeSubtitleLanguage(value: unknown): string {
	return typeof value === 'string' &&
		value.length <= MAX_SUBTITLE_LANGUAGE_LENGTH &&
		/^[A-Za-z0-9_-]*$/.test(value)
		? value
		: '';
}

function validLessonKey(value: string): boolean {
	if (value.length > MAX_LESSON_KEY_LENGTH) return false;
	try {
		const parsed: unknown = JSON.parse(value);
		return Array.isArray(parsed) && parsed.length === 2 &&
			typeof parsed[0] === 'string' && parsed[0].length > 0 && parsed[0].length <= MAX_ID_LENGTH &&
			typeof parsed[1] === 'string' && parsed[1].length > 0 && parsed[1].length <= MAX_LESSON_KEY_LENGTH;
	} catch {
		return false;
	}
}

const within = (value: unknown, max: number): value is number => typeof value === 'number' && value >= 0 && value <= max;
const readingSize = (value: unknown): ReadingSize => READING_SIZES.find((size) => size === value) ?? 'medium';

function normalizeLessonPreference(value: unknown): LessonPlayerPreference | null {
	if (!isRecord(value)) return null;
	const normalized: LessonPlayerPreference = {};
	if (validIdentifier(value.mediaId)) normalized.mediaId = value.mediaId;
	if (value.subtitleId === null || validIdentifier(value.subtitleId)) normalized.subtitleId = value.subtitleId;
	if (within(value.textPercent, 100)) normalized.textPercent = value.textPercent;
	return Object.keys(normalized).length ? normalized : null;
}

function normalizePreferences(value: unknown): PlayerPreferences {
	const defaults = createDefaultPlayerPreferences();
	if (!isRecord(value)) return defaults;
	const lessons: Record<string, LessonPlayerPreference> = {};
	if (isRecord(value.lessons)) {
		for (const [key, lesson] of Object.entries(value.lessons).slice(0, MAX_LESSONS)) {
			if (!validLessonKey(key)) continue;
			const normalized = normalizeLessonPreference(lesson);
			if (normalized) lessons[key] = normalized;
		}
	}
	const courseSpeeds: Record<string, PlaybackSpeed> = {};
	if (isRecord(value.courseSpeeds)) {
		for (const [id, speed] of Object.entries(value.courseSpeeds).slice(0, MAX_LESSONS)) {
			if (validIdentifier(id) && typeof speed === 'number') courseSpeeds[id] = clampSpeed(speed);
		}
	}
	return {
		audioSpeed: clampSpeed(typeof value.audioSpeed === 'number' ? value.audioSpeed : 1),
		videoSpeed: clampSpeed(typeof value.videoSpeed === 'number' ? value.videoSpeed : 1),
		autoNext: typeof value.autoNext === 'boolean' ? value.autoNext : false,
		subtitleLanguage: normalizeSubtitleLanguage(value.subtitleLanguage),
		pdfView: value.pdfView === 'single' ? 'single' : 'continuous',
		pdfTheme: value.pdfTheme === 'sepia' || value.pdfTheme === 'night' ? value.pdfTheme : 'paper',
		volume: within(value.volume, 1) ? value.volume : 1,
		muted: value.muted === true,
		captionsOn: value.captionsOn !== false,
		pauseWhileTypingNote: value.pauseWhileTypingNote !== false,
		captionSize: readingSize(value.captionSize),
		textSize: readingSize(value.textSize),
		lessons,
		courseSpeeds
	};
}

/** Storage may be blocked or corrupted; preferences never prevent playback. */
export function readPlayerPreferences(storage: PlayerPreferenceStorage | null, scope: string | null): PlayerPreferences {
	if (!storage || !scope) return createDefaultPlayerPreferences();
	try {
		const raw = storage.getItem(playerPreferencesKey(scope));
		if (!raw || raw.length > MAX_STORED_BYTES) return createDefaultPlayerPreferences();
		return normalizePreferences(JSON.parse(raw) as unknown);
	} catch {
		return createDefaultPlayerPreferences();
	}
}

export function writePlayerPreferences(
	storage: PlayerPreferenceStorage | null,
	scope: string | null,
	preferences: PlayerPreferences
): boolean {
	if (!storage || !scope) return false;
	try {
		const serialized = JSON.stringify(normalizePreferences(preferences));
		if (serialized.length > MAX_STORED_BYTES) return false;
		storage.setItem(playerPreferencesKey(scope), serialized);
		return true;
	} catch {
		return false;
	}
}

export function updateLessonPreference(
	preferences: PlayerPreferences,
	courseId: string,
	lessonPath: string,
	patch: LessonPlayerPreference
): PlayerPreferences {
	const key = lessonPreferenceKey(courseId, lessonPath);
	const current = preferences.lessons[key] ?? {};
	const next = normalizeLessonPreference({ ...current, ...patch });
	const lessons = { ...preferences.lessons };
	if (next) lessons[key] = next;
	else delete lessons[key];
	return { ...preferences, lessons };
}
