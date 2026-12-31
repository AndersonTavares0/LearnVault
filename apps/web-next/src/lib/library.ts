import { courseProgress, getCourseProgressStatus } from './catalog';
import { resolveCourseCategory, type CourseCategoryMap } from './course-categories';
import { getLocale } from './i18n';
import { defaultLessonPath } from './navigation';
import { findLessonPdf } from './pdf';
import { findLesson, findLessonLocations, type LessonLocation } from './router';
import { matchCourse, normalizeForSearch, type CourseMatch } from './search';
import { courseIdOf, type Catalog, type CatalogNode, type StudyProgress } from './transport';

export type LibraryFilter = 'all' | 'in_progress' | 'not_started' | 'completed' | 'favorites';

export type CourseEntry = {
	course: CatalogNode;
	courseId: string;
	category?: string | null;
	status: 'completed' | 'in_progress' | 'not_started';
	done: number;
	total: number;
	favorite: boolean;
	/** Lesson to open from the card: the resume point, else the first available lesson. */
	next: { path: string; title: string; /** It has a saved position, so the learner stopped there. */ started: boolean } | null;
	/** Unix timestamp of the last progress update in this course, or 0. */
	lastStudiedAt: number;
	/** Why the course is in the search results. */
	match?: CourseMatch;
};

export type ResumeEntry = { progress: StudyProgress; location: LessonLocation; courseProgress: number };

export type Library = {
	entries: CourseEntry[];
	counts: Record<LibraryFilter, number>;
	categories: string[];
	resume: ResumeEntry[];
};

/** Library data derived from the catalog, the study history and favourites. */
export function buildLibrary(input: {
	catalog: Catalog | null | undefined;
	recent: StudyProgress[];
	favoriteCourseIds: ReadonlySet<string>;
	courseCategories?: CourseCategoryMap;
}): Library {
	const nodes = input.catalog?.nodes ?? [];
	const completed = new Set(input.recent.filter((item) => item.completed).map((item) => item.mediaId));
	const started = new Set(input.recent.filter((item) => !item.completed && item.positionSeconds > 0).map((item) => item.mediaId));
	const recentIds = input.recent.map((item) => item.mediaId);
	const recentByCourse = new Map<string, string[]>();
	const locations = findLessonLocations(input.catalog ?? null, recentIds);
	for (const progress of input.recent) {
		const courseId = locations.get(progress.mediaId)?.courseId;
		if (!courseId) continue;
		const ids = recentByCourse.get(courseId) ?? [];
		ids.push(progress.mediaId);
		recentByCourse.set(courseId, ids);
	}
	const lastStudied = new Map<string, number>();
	for (const progress of input.recent) {
		const location = locations.get(progress.mediaId);
		if (location) lastStudied.set(location.courseId, Math.max(lastStudied.get(location.courseId) ?? 0, progress.updatedAt ?? 0));
	}

	const categoriesMap = input.courseCategories ?? {};
	const entries = nodes.map((course): CourseEntry => {
		const courseId = courseIdOf(course);
		const { done, total } = courseProgress(course, completed);
		const nextPath = defaultLessonPath([course], recentByCourse.get(courseId) ?? [], completed);
		const courseCatalog = input.catalog && { ...input.catalog, nodes: [course] };
		const nextLesson = nextPath ? findLesson(courseCatalog ?? null, courseId, nextPath) : null;
		return {
			course,
			courseId,
			category: resolveCourseCategory(course, categoriesMap),
			status: getCourseProgressStatus(course, completed, started),
			done,
			total,
			favorite: input.favoriteCourseIds.has(courseId),
			next: nextPath && nextLesson ? { path: nextPath, title: nextLesson.title, started: started.has(nextLesson.media[0]?.mediaId ?? findLessonPdf(nextLesson)?.mediaId ?? '') } : null,
			lastStudiedAt: lastStudied.get(courseId) ?? 0
		};
	});

	const byId = new Map(entries.map((entry) => [entry.courseId, entry]));
	const counts: Record<LibraryFilter, number> = { all: entries.length, in_progress: 0, not_started: 0, completed: 0, favorites: 0 };
	for (const entry of entries) {
		counts[entry.status] += 1;
		if (entry.favorite) counts.favorites += 1;
	}

	const collator = new Intl.Collator(getLocale(), { sensitivity: 'base', numeric: true });
	const categories = [...new Set(entries.map((entry) => entry.category).filter((name): name is string => Boolean(name)))].sort((a, b) => collator.compare(a, b));

	// One resume card per course, most recent first, skipping lessons completed or never really started.
	const seen = new Set<string>();
	const resume: ResumeEntry[] = [];
	for (const progress of input.recent) {
		if (progress.completed || progress.positionSeconds === 0) continue;
		const location = locations.get(progress.mediaId);
		if (!location || seen.has(location.courseId)) continue;
		seen.add(location.courseId);
		const entry = byId.get(location.courseId);
		resume.push({ progress, location, courseProgress: entry && entry.total ? entry.done / entry.total : 0 });
		if (resume.length === 4) break;
	}

	return { entries, counts, categories, resume };
}

export function filterLibraryEntries(entries: CourseEntry[], query: string, filter: LibraryFilter, category: string | null): CourseEntry[] {
	const needle = normalizeForSearch(query.trim());
	if (!needle && filter === 'all' && !category) return entries;

	return entries.flatMap((entry) => {
		if (filter !== 'all' && !(filter === 'favorites' ? entry.favorite : entry.status === filter)) return [];
		if (category && entry.category !== category) return [];
		if (!needle) return [entry];
		const match = matchCourse(entry.course, needle);
		return match ? [{ ...entry, match }] : [];
	});
}
