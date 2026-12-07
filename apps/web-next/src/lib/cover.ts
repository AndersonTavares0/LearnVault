import { createStore } from '@/lib/store';

/**
 * Generated course cover: a deterministic pick from the curated gradient pairs defined as
 * `--cover-gN-*` tokens in styles/app.css (one set per theme). The cover never uses a letter.
 */

/** Number of curated pairs in app.css (`.cover-g0` … `.cover-g9`). */
export const COVER_PALETTE_SIZE = 10;
export const COVER_COLORS_STORAGE_KEY = 'learnvault-cover-colors';

function readCoverColors(): Record<string, number> {
	try {
		const raw = typeof window !== 'undefined' ? window.localStorage.getItem(COVER_COLORS_STORAGE_KEY) : null;
		if (!raw) return {};
		const parsed = JSON.parse(raw) as Record<string, unknown>;
		const out: Record<string, number> = {};
		for (const [k, v] of Object.entries(parsed)) {
			if (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < COVER_PALETTE_SIZE) out[k] = v;
		}
		return out;
	} catch {
		return {};
	}
}

const colorStore = createStore<Record<string, number>>(readCoverColors());

export const coverColorsStore = {
	get: colorStore.get,
	subscribe: colorStore.subscribe
};

export function setCourseCoverColor(courseId: string, index: number | null): void {
	const next = { ...colorStore.get() };
	if (index === null) delete next[courseId];
	else next[courseId] = ((index % COVER_PALETTE_SIZE) + COVER_PALETTE_SIZE) % COVER_PALETTE_SIZE;
	colorStore.set(next);
	try {
		if (Object.keys(next).length === 0) window.localStorage.removeItem(COVER_COLORS_STORAGE_KEY);
		else window.localStorage.setItem(COVER_COLORS_STORAGE_KEY, JSON.stringify(next));
	} catch {
		// Storage is optional.
	}
}

/** 32-bit FNV-1a hash, stable across runs. */
export function hashTitle(value: string): number {
	let hash = 0x811c9dc5;
	for (let index = 0; index < value.length; index += 1) {
		hash ^= value.charCodeAt(index);
		hash = Math.imul(hash, 0x01000193);
	}
	return hash >>> 0;
}

/** Palette slot of a course: custom cloth choice when set, else hash of id/title. */
export function coverIndex(courseId: string | undefined, title: string): number {
	if (courseId) {
		const custom = colorStore.get()[courseId];
		if (custom !== undefined) return custom;
	}
	return hashTitle(courseId || title.normalize('NFD').replace(/\p{Diacritic}/gu, '').trim().toLowerCase()) % COVER_PALETTE_SIZE;
}

/** Effective source of the cover, in the order of precedence defined in ADR 0002. */
export type CourseCoverSource = 'manual' | 'thumbnail' | 'generated';

/**
 * Resolves the cover to show: a custom cover takes precedence, followed by the automatic
 * thumbnail and, as a fallback, the cover generated from the title. Empty values count as
 * absent, so the future upload source (issue #237) only needs to supply a URL.
 */
export function selectCourseCoverSource(input: {
	manualCoverUrl?: string | null;
	thumbnailUrl?: string | null;
}): CourseCoverSource {
	if (input.manualCoverUrl) return 'manual';
	if (input.thumbnailUrl) return 'thumbnail';
	return 'generated';
}
