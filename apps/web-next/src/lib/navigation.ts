import type { CatalogNode, FileEntry } from './transport';
import { displayLessonTitle, isLessonMissing, playableLessons } from './catalog';

export type LessonRef = { title: string; path: string };
export type LessonSection = { title: string | null; lessons: LessonRef[] };

type IndexedLesson = { ref: LessonRef; ancestors: CatalogNode[]; missing: boolean };

/**
 * Index of the lessons in the catalog's canonical order.
 *
 * The order is that of the tree itself (depth-first search), which is the order the Rust
 * catalog already delivers: category, course, module and lesson, with the modules before the
 * course's loose lessons. Walking the tree instead of the projected categories keeps a single
 * source of truth — the canonical tree — and avoids duplicating lessons when both
 * projections exist. Each lesson keeps its chain of ancestors so that the grouping
 * knows which course or module it belongs to without a second traversal.
 */
function indexLessons(nodes: CatalogNode[]): IndexedLesson[] {
	const indexed: IndexedLesson[] = [];
	function walk(list: CatalogNode[], ancestors: CatalogNode[]): void {
		if (!Array.isArray(list)) return;
		for (const node of list) {
			if (!node) continue;
			if (node.role === 'lesson') {
				const context = sectionContainer(ancestors);
				indexed.push({ ref: { title: displayLessonTitle(node.title, context?.role === 'course' ? null : context?.title), path: node.path }, ancestors, missing: isLessonMissing(node) });
			}
			if (Array.isArray(node.children) && node.children.length > 0) walk(node.children, [...ancestors, node]);
		}
	}
	walk(nodes, []);
	return indexed;
}

/** All the catalog's lessons, in canonical order, with none repeated. */
export function lessonSequence(nodes: CatalogNode[]): LessonRef[] {
	return indexLessons(nodes).map((entry) => entry.ref);
}

/**
 * Previous and next lesson in the catalog's canonical order.
 *
 * The limits return `null` instead of wrapping around, so that the interface hides the
 * control instead of promising a navigation that does not exist. A missing or
 * unknown path (for example, after a reindex that removed the lesson) also
 * returns both sides null: the player does not invent neighbours for a lesson that vanished.
 * Lessons whose media is missing are skipped, so Next and autoplay never stop at a file that cannot open.
 */
export function neighboringLessons(nodes: CatalogNode[], lessonPath: string | null): { previous: LessonRef | null; next: LessonRef | null } {
	if (lessonPath === null) return { previous: null, next: null };
	const sequence = indexLessons(nodes).filter(({ ref, missing }) => !missing || ref.path === lessonPath);
	const position = sequence.findIndex(({ ref }) => ref.path === lessonPath);
	if (position < 0) return { previous: null, next: null };
	return { previous: sequence[position - 1]?.ref ?? null, next: sequence[position + 1]?.ref ?? null };
}

/**
 * Section container: the nearest ancestor that groups lessons — module, course or
 * categoria.
 *
 * The section is the lesson's nearest visible grouping: `category/course/module/lesson`
 * sits under the module; without a module, under the course; without a course, under the category. A lesson with no
 * container (an atypical tree, without categories) falls into a section with no title, so the index
 * stays useful instead of empty.
 */
function sectionContainer(ancestors: CatalogNode[]): CatalogNode | null {
	return [...ancestors].reverse().find((node) => node.role === 'course' || node.role === 'module' || node.role === 'category') ?? null;
}

/**
 * Sections of the lesson index: all the catalog's lessons grouped by the nearest
 * container, in canonical order.
 *
 * Containers are identified by the tree node (full path): two courses with the
 * same title at different paths do not merge. The order of the sections is that of the first
 * lesson of each, so the index never falls out of the catalog's order.
 */
export function lessonSections(nodes: CatalogNode[]): LessonSection[] {
	const sections: LessonSection[] = [];
	const byContainer = new Map<CatalogNode | null, LessonSection>();
	for (const entry of indexLessons(nodes)) {
		const container = sectionContainer(entry.ancestors);
		let section = byContainer.get(container);
		if (!section) {
			section = { title: container?.title ?? null, lessons: [] };
			byContainer.set(container, section);
			sections.push(section);
		}
		section.lessons.push(entry.ref);
	}
	return sections;
}

// Playable media: a media file that the last scan did not mark as missing.
function playableMedia(file: FileEntry): boolean {
	return file.kind === 'media' && file.availability?.trim().toLowerCase() !== 'missing';
}

// Playable lesson: at least one playable media among the lesson's own files.
function playableLesson(node: CatalogNode): boolean {
	return [...node.files, ...node.looseFiles].some(playableMedia);
}

/**
 * First available lesson in canonical order.
 *
 * Lessons take precedence over loose media, because the lesson is what the side list highlights.
 * With no playable lesson, the first playable loose file will do too: a course
 * with only loose media still opens something instead of an empty screen.
 */
export function firstAvailableLessonPath(nodes: CatalogNode[]): string | null {
	function findLesson(list: CatalogNode[]): string | null {
		for (const node of list) {
			if (!node) continue;
			if (node.role === 'lesson' && playableLesson(node)) return node.path;
			const found = findLesson(node.children);
			if (found) return found;
		}
		return null;
	}
	function findLoose(list: CatalogNode[]): string | null {
		for (const node of list) {
			if (!node) continue;
			const loose = node.looseFiles.find(playableMedia);
			if (loose) return loose.path;
			const found = findLoose(node.children);
			if (found) return found;
		}
		return null;
	}
	return findLesson(nodes) ?? findLoose(nodes);
}

/**
 * Path that contains a `media_id` in the subtree: the lesson of a lesson media or the
 * loose file of a container.
 *
 * Only returns paths that `findLesson` can open and ignores media marked as
 * missing, so that the recent history never picks a lesson without a file.
 */
export function lessonPathForMedia(nodes: CatalogNode[], mediaId: string | null): string | null {
	return (mediaId && lessonPathsByMedia(nodes).get(mediaId)) || null;
}

// First match in tree order wins; one walk serves every media ID of a long history.
function lessonPathsByMedia(nodes: CatalogNode[]): Map<string, string> {
	const paths = new Map<string, string>();
	function visit(list: CatalogNode[]): void {
		for (const node of list) {
			if (!node) continue;
			for (const file of node.role === 'lesson' ? [...node.files, ...node.looseFiles] : node.looseFiles) {
				if (file.mediaId && !paths.has(file.mediaId) && playableMedia(file)) paths.set(file.mediaId, node.role === 'lesson' ? node.path : file.path);
			}
			visit(node.children);
		}
	}
	visit(nodes);
	return paths;
}

/**
 * Lesson to open for a course: where the newest study stopped. A finished lesson hands over to the next one
 * not finished, wrapping to the start; without any study it is the first available lesson.
 */
export function defaultLessonPath(nodes: CatalogNode[], mediaIds: string[], completed: ReadonlySet<string> = new Set()): string | null {
	const paths = mediaIds.length > 0 ? lessonPathsByMedia(nodes) : null;
	for (const mediaId of mediaIds) {
		const path = paths?.get(mediaId);
		if (!path) continue;
		if (!completed.has(mediaId)) return path;
		const lessons = nodes.flatMap(playableLessons);
		const at = lessons.findIndex((lesson) => lesson.path === path);
		const open = (lesson: CatalogNode) => ![...lesson.files, ...lesson.looseFiles].some((file) => file.mediaId && completed.has(file.mediaId));
		return (lessons.slice(at + 1).find(open) ?? lessons.find(open))?.path ?? path;
	}
	return firstAvailableLessonPath(nodes);
}

/**
 * Nearest visible container of a lesson or loose media: module or category.
 *
 * It serves to show the materials of the open lesson's module outside the playlist, without repeating
 * those materials on every row of the side list. A lesson directly under the course
 * has no container and returns `null`.
 */
export function lessonContainer(nodes: CatalogNode[], lessonPath: string | null): CatalogNode | null {
	if (!lessonPath) return null;
	function visit(list: CatalogNode[], container: CatalogNode | null): CatalogNode | null {
		for (const node of list) {
			if (!node) continue;
			const next = node.role === 'module' || node.role === 'category' ? node : container;
			if (node.path === lessonPath) return container;
			if ([...node.files, ...node.looseFiles].some((file) => file.path === lessonPath)) {
				return node.role === 'module' || node.role === 'category' ? node : container;
			}
			const found = visit(node.children, next);
			if (found) return found;
		}
		return null;
	}
	return visit(nodes, null);
}
