import { describe, expect, it } from 'vitest';
import { buildLibrary, filterLibraryEntries, type LibraryFilter } from './library';
import type { Catalog, CatalogNode, FileEntry, StudyProgress } from './transport';

const media = (id: string): FileEntry => ({ name: `${id}.mp4`, path: `${id}.mp4`, size: 1, mediaId: id, kind: 'media', availability: 'available' });
const lesson = (id: string): CatalogNode => ({ title: `Lesson ${id}`, path: `lessons/${id}`, role: 'lesson', files: [media(id)], looseFiles: [], children: [] });
const course = (id: string, lessons: string[], sourceFolder?: string): CatalogNode => ({ title: `Course ${id}`, path: id, role: 'course', courseId: id, sourceFolder, files: [], looseFiles: [], children: lessons.map(lesson) });
const progress = (mediaId: string, completed: boolean, positionSeconds = 30): StudyProgress => ({ mediaId, completed, positionSeconds, updatedAt: 1, recorded: true });

const catalog: Catalog = { complete: true, looseFiles: [], nodes: [course('rust', ['r1', 'r2'], 'Dev'), course('go', ['g1'], 'Dev'), course('art', ['a1', 'a2'], 'Design')] };

describe('buildLibrary', () => {
	it('derives progress, status and the next lesson per course', () => {
		const library = buildLibrary({ catalog, recent: [progress('r1', true), progress('a1', false)], favoriteCourseIds: new Set(['go']) });
		const rust = library.entries.find((entry) => entry.courseId === 'rust')!;
		expect(rust).toMatchObject({ status: 'in_progress', done: 1, total: 2, next: { path: 'lessons/r2', started: false } });
		expect(library.entries.find((entry) => entry.courseId === 'art')!.next).toMatchObject({ path: 'lessons/a1', started: true });
		expect(library.entries.find((entry) => entry.courseId === 'go')!).toMatchObject({ status: 'not_started', favorite: true, next: { path: 'lessons/g1' } });
		expect(library.counts).toEqual({ all: 3, in_progress: 2, not_started: 1, completed: 0, favorites: 1 });
		expect(library.categories).toEqual(['Design', 'Dev']);
	});

	it('filters by status, favourites, category and accent-insensitive search', () => {
		const recent = [progress('g1', true)];
		const { entries } = buildLibrary({ catalog, recent, favoriteCourseIds: new Set(['art']) });
		const ids = (query = '', filter: LibraryFilter = 'all', category: string | null = null) =>
			filterLibraryEntries(entries, query, filter, category).map((entry) => entry.courseId);
		expect(ids('', 'completed')).toEqual(['go']);
		expect(ids('', 'favorites')).toEqual(['art']);
		expect(ids('', 'all', 'Dev')).toEqual(['rust', 'go']);
		expect(ids('cóurse ru')).toEqual(['rust']);
		expect(ids('course', 'completed', 'Dev')).toEqual(['go']);
		expect(ids('course', 'favorites', 'Dev')).toEqual([]);
		expect(ids(' ')).toEqual(['rust', 'go', 'art']);
		expect(filterLibraryEntries(entries, 'rust', 'all', null)[0].match).toMatchObject({ kind: 'course' });
	});

	it('lists one resume card per course, newest first, skipping completed lessons', () => {
		const library = buildLibrary({ catalog, recent: [progress('r2', false), progress('r1', false), progress('g1', true), progress('a2', false)], favoriteCourseIds: new Set() });
		expect(library.resume.map((entry) => [entry.location.courseId, entry.progress.mediaId])).toEqual([['rust', 'r2'], ['art', 'a2']]);
	});

	it('does not resume a lesson whose completion was undone before it was ever watched', () => {
		const library = buildLibrary({ catalog, recent: [progress('r2', false, 0), progress('r1', false)], favoriteCourseIds: new Set() });
		expect(library.resume.map((entry) => entry.progress.mediaId)).toEqual(['r1']);
	});

	it('records the newest study time per course', () => {
		const library = buildLibrary({
			catalog,
			recent: [
				{ ...progress('r1', false), updatedAt: 10 },
				{ ...progress('r2', false), updatedAt: 20 },
				{ ...progress('a1', true), updatedAt: 30 }
			],
			favoriteCourseIds: new Set()
		});
		expect(library.entries.find((entry) => entry.courseId === 'rust')!.lastStudiedAt).toBe(20);
		expect(library.entries.find((entry) => entry.courseId === 'art')!.lastStudiedAt).toBe(30);
		expect(library.entries.find((entry) => entry.courseId === 'go')!.lastStudiedAt).toBe(0);
	});

	it('uses each course’s own recent history when choosing its next lesson', () => {
		const nodes = Array.from({ length: 120 }, (_, index) => {
			const id = `course-${index}`;
			return course(id, [`${id}-1`, `${id}-2`]);
		});
		const recent = nodes.map((node, index) => ({
			...progress(`${node.courseId}-1`, true),
			updatedAt: index + 1
		}));
		const library = buildLibrary({ catalog: { ...catalog, nodes }, recent, favoriteCourseIds: new Set() });

		expect(library.entries).toHaveLength(120);
		expect(library.entries[37]).toMatchObject({
			courseId: 'course-37',
			status: 'in_progress',
			next: { path: 'lessons/course-37-2', started: false },
			lastStudiedAt: 38
		});
	});

	it('handles a missing catalog', () => {
		expect(buildLibrary({ catalog: null, recent: [], favoriteCourseIds: new Set() }).entries).toEqual([]);
	});
});
