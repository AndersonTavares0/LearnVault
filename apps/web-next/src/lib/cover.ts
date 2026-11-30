/**
 * Generated course cover: a deterministic pick from the curated gradient pairs defined as
 * `--cover-gN-*` tokens in styles/app.css (one set per theme). The cover never uses a letter.
 */

/** Number of curated pairs in app.css (`.cover-g0` … `.cover-g9`). */
export const COVER_PALETTE_SIZE = 10;

/** 32-bit FNV-1a hash, stable across runs. */
export function hashTitle(value: string): number {
	let hash = 0x811c9dc5;
	for (let index = 0; index < value.length; index += 1) {
		hash ^= value.charCodeAt(index);
		hash = Math.imul(hash, 0x01000193);
	}
	return hash >>> 0;
}

/** Palette slot of a course: the id when known (stable on rename), else the accent-free title. */
export function coverIndex(courseId: string | undefined, title: string): number {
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
