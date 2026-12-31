import type { CatalogNode } from './transport';

/**
 * Normalizes text for accent- and case-insensitive comparison.
 *
 * Decomposes accented characters (NFD), strips the combining marks, and
 * lowercases so "Programação" and "programacao" compare equal.
 */
export function normalizeForSearch(value: string): string {
	return value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
}

/** What made a course match a library search. */
export type CourseMatch = {
	kind: 'course' | 'module' | 'lesson';
	title: string;
	/** The lesson to open: the one that matched, or the first one of the module that did. */
	lessonPath: string | null;
};

const firstLesson = (node: CatalogNode): string | null => {
	if (node.role === 'lesson') return node.path;
	for (const child of node.children) {
		const path = firstLesson(child);
		if (path) return path;
	}
	return null;
};

/** The course title, or else the first module or lesson title that contains `needle` (already normalized). */
export function matchCourse(course: CatalogNode, needle: string): CourseMatch | null {
	if (normalizeForSearch(course.title).includes(needle)) return { kind: 'course', title: course.title, lessonPath: null };
	const find = (nodes: CatalogNode[]): CourseMatch | null => {
		for (const node of nodes) {
			if (normalizeForSearch(node.title).includes(needle)) return { kind: node.role === 'lesson' ? 'lesson' : 'module', title: node.title, lessonPath: firstLesson(node) };
			const inside = find(node.children);
			if (inside) return inside;
		}
		return null;
	};
	return find(course.children);
}
