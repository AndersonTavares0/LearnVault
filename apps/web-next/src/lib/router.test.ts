import { describe, expect, it } from 'vitest';
import { destinationAfterLogin, cleanMediaTitle, findCourse, findLesson, findLessonLocation, findLessonLocations, href, locationFromHash, routeFromHash } from './router';
import type { Catalog, CatalogNode, FileEntry } from './transport';

function course(id: string, children: CatalogNode[] = []): CatalogNode {
	return { title: `Curso ${id}`, path: '', role: 'course', courseId: id, files: [], looseFiles: [], children };
}

function lessonNode(path: string, mediaId?: string): CatalogNode {
	return {
		title: 'Aula',
		path,
		role: 'lesson',
		files: mediaId ? [{ name: 'video.mp4', path: `${path}.mp4`, size: 10, mediaId, kind: 'media' }] : [],
		looseFiles: [],
		children: []
	};
}

function catalog(nodes: CatalogNode[], looseFiles: FileEntry[] = []): Catalog {
	return { complete: true, looseFiles, nodes };
}

function moduleNode(title: string, path: string, children: CatalogNode[]): CatalogNode {
	return { title, path, role: 'module', files: [], looseFiles: [], children };
}

function looseMedia(mediaId: string, name: string): FileEntry {
	return { name, path: name, size: 10, mediaId, kind: 'media' };
}

describe('hash router', () => {
	it('defaults unknown hashes to login and supports the core routes', () => {
		expect(routeFromHash('')).toBe('login');
		expect(routeFromHash('#/home')).toBe('home');
		expect(routeFromHash('#/course/course-1')).toBe('course');
		expect(routeFromHash('#/player/course-1/aula')).toBe('player');
		expect(locationFromHash('#/course/course%20one')).toEqual({ route: 'course', courseId: 'course one', lessonPath: null });
		expect(locationFromHash('#/course/course-1/modules/aula%20one')).toEqual({ route: 'course', courseId: 'course-1', lessonPath: 'modules/aula one' });
		// A trailing slash does not invent a lesson with an empty path.
		expect(locationFromHash('#/course/course-1/')).toEqual({ route: 'course', courseId: 'course-1', lessonPath: null });
		expect(locationFromHash('#/player/course-1/modules/aula%20one')).toEqual({ route: 'player', courseId: 'course-1', lessonPath: 'modules/aula one' });
		expect(locationFromHash('#/player/%E0%A4%A/aula')).toEqual({ route: 'player', courseId: null, lessonPath: 'aula' });

		// Global notes route
		expect(routeFromHash('#/notes')).toBe('notes');
		expect(locationFromHash('#/notes')).toEqual({ route: 'notes', courseId: null, lessonPath: null });
		expect(destinationAfterLogin('#/notes')).toBe('#/notes');

		// History of watched lessons
		expect(routeFromHash('#/history')).toBe('history');
		expect(locationFromHash('#/history')).toEqual({ route: 'history', courseId: null, lessonPath: null });
		expect(destinationAfterLogin('#/history')).toBe('#/history');
		expect(href('history')).toBe('#/history');

		// Navigation with a timestamp in the query string ?t=
		expect(locationFromHash('#/course/c1/aula?t=45')).toEqual({ route: 'course', courseId: 'c1', lessonPath: 'aula', positionSeconds: 45 });
		expect(href('course', 'c1', 'aula', 45)).toBe('#/course/c1/aula?t=45');
		expect(locationFromHash(href('course', 'c1', 'aula', 45.625)).positionSeconds).toBe(45.625);
		expect(href('notes')).toBe('#/notes');
	});

	it('defaults unknown and login hashes to the fallback route of the build', () => {
		// The desktop has no session: sign-in and unknown addresses fall to the home screen.
		expect(routeFromHash('', 'home')).toBe('home');
		expect(routeFromHash('#/login', 'home')).toBe('home');
		expect(routeFromHash('#/desconhecido', 'home')).toBe('home');
		expect(locationFromHash('#/login', 'home')).toEqual({ route: 'home', courseId: null, lessonPath: null });
		// Named routes keep applying regardless of the build's default.
		expect(routeFromHash('#/settings', 'home')).toBe('settings');
	});

	it('supports settings as an authenticated destination', () => {
		expect(locationFromHash('#/settings')).toEqual({ route: 'settings', courseId: null, lessonPath: null });
		expect(destinationAfterLogin('#/settings')).toBe('#/settings');
	});

	it('supports statistics as an authenticated destination', () => {
		expect(locationFromHash('#/statistics')).toEqual({ route: 'statistics', courseId: null, lessonPath: null });
		expect(routeFromHash('#/statistics', 'home')).toBe('statistics');
		expect(destinationAfterLogin('#/statistics')).toBe('#/statistics');
		expect(href('statistics')).toBe('#/statistics');
	});

	it('redirects the legacy focus route to statistics', () => {
		expect(locationFromHash('#/focus')).toEqual({ route: 'statistics', courseId: null, lessonPath: null });
		expect(routeFromHash('#/focus', 'home')).toBe('statistics');
		expect(destinationAfterLogin('#/focus')).toBe('#/statistics');
	});
	it('creates server-independent links with the course identity', () => {
		expect(href('home')).toBe('#/home');
		expect(href('course', 'course one')).toBe('#/course/course%20one');
		expect(href('course', 'course one', 'modules/aula one')).toBe('#/course/course%20one/modules%2Faula%20one');
		expect(href('course', 'course one', '')).toBe('#/course/course%20one');
		expect(href('player', 'course-1', 'modules/aula one')).toBe('#/player/course-1/modules%2Faula%20one');
	});

	it('preserves a deep-link after login', () => {
		expect(destinationAfterLogin('#/course/course-1')).toBe('#/course/course-1');
		expect(destinationAfterLogin('#/course/course-1/aula')).toBe('#/course/course-1/aula');
		expect(destinationAfterLogin('#/player/course-1/aula')).toBe('#/player/course-1/aula');
	});

	it('drops an unknown hash to home after login', () => expect(destinationAfterLogin('#/desconhecido')).toBe('#/home'));
	it('drops a malformed percent-encoding to home after login', () => expect(destinationAfterLogin('#/player/%E0%A4%A/aula')).toBe('#/home'));

	it('resolves a deep-linked lesson inside the right course', () => {
		const data = catalog([course('course-1', [lessonNode('aula')]), course('course-2', [lessonNode('aula')])]);

		expect(findLesson(data, 'course-2', 'aula')?.path).toBe('aula');
		// The relative path is the same in both courses: the identity breaks the tie.
		expect(findLesson(data, 'course-2', 'missing')).toBeNull();
		expect(findLesson(data, 'unknown', 'aula')).toBeNull();
	});

	it('clears a player lookup when a rescan removes the lesson', () => {
		const current = catalog([course('course-1')]);

		expect(findLesson(current, 'course-1', 'aula')).toBeNull();
	});

	it('finds the course node by identity, falling back to the legacy path', () => {
		const legacy: CatalogNode = { title: 'Curso legado', path: 'programming/go', role: 'category', files: [], looseFiles: [], children: [] };
		const data = catalog([course('course-1'), legacy]);

		expect(findCourse(data, 'course-1')).toBe(data.nodes[0]);
		expect(findCourse(data, 'programming/go')).toBe(legacy);
		expect(findCourse(data, 'missing')).toBeNull();
		expect(findCourse(null, 'course-1')).toBeNull();
	});

	it('resolves a lesson location from a media id across courses', () => {
		const data = catalog([
			course('course-1', [lessonNode('aula', 'm1')]),
			course('course-2', [lessonNode('aula', 'm2')])
		]);

		expect(findLessonLocation(data, 'm2')).toMatchObject({ courseId: 'course-2', lesson: { path: 'aula' } });
		expect(findLessonLocation(data, 'missing')).toBeNull();
		expect(findLessonLocation(null, 'm1')).toBeNull();
		expect(findLessonLocation(data, null)).toBeNull();
	});
	it('opens standalone root media in the player', () => {
		const root: FileEntry = { name: 'Áudio inicial.mp3', path: 'Áudio inicial.mp3', size: 10, kind: 'media', mediaId: 'root' };
		const data = catalog([], [root]);
		expect(locationFromHash(href('player', root.path)).lessonPath).toBe(root.path);
		expect(findLesson(data, null, root.path)).toMatchObject({ title: root.name, path: root.path, media: [root] });
	});
	it('does not resolve materials, missing files or removed paths as playable standalone media', () => {
		const data = catalog([], [
			{ name: 'aviso.pdf', path: 'aviso.pdf', size: 10, kind: 'material', mediaId: 'pdf' },
			{ name: 'ausente.mp4', path: 'ausente.mp4', size: 10, kind: 'media', mediaId: 'missing', availability: 'missing' }
		]);
		expect(findLesson(data, null, 'aviso.pdf')).toBeNull();
		expect(findLesson(data, null, 'ausente.mp4')).toBeNull();
		expect(findLesson(data, null, 'removido.mp4')).toBeNull();
	});

	// Ported from PR 121 (recursive canonical nodes): the router is the only entry door to
	// a lesson, so an unknown `kind` cannot become unreachable. The structure has
	// nested levels (module inside the course) as in the canonical tree.
	it('keeps an unknown-kind file reachable through open/deep-link and media id', () => {
		const files: FileEntry[] = [
			{ name: 'video.mp4', path: 'curso/mod/aula.mp4', size: 10, mediaId: 'm1', kind: 'media' },
			{ name: 'extra.bin', path: 'curso/mod/extra.bin', size: 2, mediaId: 'bonus-1', kind: 'bonus' }
		];
		const module: CatalogNode = { title: 'Módulo', path: 'curso/mod', role: 'module', files: [], looseFiles: [], children: [{ title: 'Aula', path: 'curso/mod/aula', role: 'lesson', files, looseFiles: [], children: [] }] };
		const data = catalog([course('course-1', [module])]);

		const location = locationFromHash(href('player', 'course-1', 'curso/mod/aula'));
		const opened = findLesson(data, location.courseId, location.lessonPath);
		expect(location).toEqual({ route: 'player', courseId: 'course-1', lessonPath: 'curso/mod/aula' });
		expect(opened?.media.map((file) => file.path)).toEqual(['curso/mod/aula.mp4']);
		expect(opened?.materials.map((file) => file.path)).toEqual(['curso/mod/extra.bin']);
		expect(findLessonLocation(data, 'bonus-1')).toMatchObject({ courseId: 'course-1', lesson: { path: 'curso/mod/aula' } });
	});

	it('opens a nested loose media in the player and restores it by id without a course', () => {
		const nested: FileEntry = { name: 'extra.mp4', path: 'curso/extra.mp4', size: 10, kind: 'media', mediaId: 'nested' };
		const data = catalog([{ title: 'Curso course-1', path: '', role: 'course', courseId: 'course-1', files: [], looseFiles: [nested], children: [] }]);

		expect(locationFromHash(href('player', nested.path)).lessonPath).toBe(nested.path);
		expect(findLesson(data, null, nested.path)).toMatchObject({ title: nested.name, path: nested.path, media: [nested] });
		expect(findLessonLocation(data, 'nested')).toMatchObject({ courseId: 'course-1', lesson: { path: nested.path } });
	});

	it('strips ordering prefixes and extensions from a loose media label', () => {
		expect(cleanMediaTitle('01 - Hierarquia visual.mp4')).toBe('Hierarquia visual');
		expect(cleanMediaTitle('02_Introdução.mkv')).toBe('Introdução');
		expect(cleanMediaTitle('aula.mp4')).toBe('aula');
		expect(cleanMediaTitle('100 Days.pdf')).toBe('100 Days');
		expect(cleanMediaTitle('2024 - ENEM.pdf')).toBe('2024 - ENEM');
		// A name that would become empty after cleanup falls back to the name itself, never an empty label.
		expect(cleanMediaTitle('01 - .mp4')).toBe('01 - .mp4');
	});

	it('cleans the raw file name of loose course-root media in the recent label', () => {
		const loose = looseMedia('root-media', '01 - Hierarquia visual.mp4');
		const data = catalog([{ title: 'Curso Curto de Interface', path: '', role: 'course', courseId: 'cc', files: [], looseFiles: [loose], children: [] }]);

		const location = findLessonLocation(data, 'root-media');

		expect(location).toMatchObject({
			courseId: 'cc',
			courseTitle: 'Curso Curto de Interface',
			moduleTitle: null,
			lesson: { title: 'Hierarquia visual' }
		});
		expect(location?.lesson.title).not.toContain('.mp4');
		expect(location?.lesson.title).not.toMatch(/^\d/);
	});

	it('resolves the module context for a lesson inside a module', () => {
		const data = catalog([course('course-1', [moduleNode('Módulo 1', 'mod', [lessonNode('mod/aula', 'm1')])])]);

		expect(findLessonLocation(data, 'm1')).toMatchObject({
			courseId: 'course-1',
			courseTitle: 'Curso course-1',
			moduleTitle: 'Módulo 1',
			lesson: { path: 'mod/aula' }
		});
	});

	it('uses the nearest grouping as the module context and none directly under the course', () => {
		// The first level under the course is served with the `category` role; it is still the visible module.
		const category: CatalogNode = { title: 'Modulo 1', path: 'Modulo 1', role: 'category', files: [], looseFiles: [], children: [lessonNode('Modulo 1/aula', 'm1')] };
		const data = catalog([course('course-1', [category]), course('course-2', [lessonNode('aula', 'm2')])]);

		expect(findLessonLocation(data, 'm1')).toMatchObject({ courseId: 'course-1', moduleTitle: 'Modulo 1' });
		expect(findLessonLocation(data, 'm2')).toMatchObject({ courseId: 'course-2', moduleTitle: null });
	});

	it('bulk-resolves in the same preorder as individual lookups, including loose and missing files', () => {
		const duplicate = lessonNode('first/aula', 'same');
		duplicate.files[0].availability = 'missing';
		const first = course('first', [moduleNode('Outer', 'outer', [duplicate])]);
		first.looseFiles = [looseMedia('root', '01 - Root.mp4'), looseMedia('same', 'late-root.mp4')];
		const second = course('second', [lessonNode('second/aula', 'same')]);
		const data = catalog([first, second]);
		const locations = findLessonLocations(data, ['same', 'root', 'absent']);

		expect([...locations.keys()]).toEqual(['same', 'root']);
		expect(locations.get('same')).toEqual(findLessonLocation(data, 'same'));
		expect(locations.get('same')).toMatchObject({ courseId: 'first', moduleTitle: 'Outer', lesson: { path: 'first/aula' } });
		expect(locations.get('root')).toEqual(findLessonLocation(data, 'root'));
		expect(locations.get('root')?.lesson.title).toBe('Root');
	});

	it('gives a PDF outside any lesson to its course, as the reader opens it there', () => {
		const pdf = (id: string, availability = 'available'): FileEntry => ({ name: `08 ${id}.pdf`, path: `mod/08 ${id}.pdf`, size: 1, mediaId: id, kind: 'material', availability });
		const module = { ...moduleNode('Módulo 1', 'mod', [lessonNode('mod/aula', 'm1')]), looseFiles: [pdf('Handout'), pdf('Gone', 'missing')] };
		const data = catalog([course('course-1', [module])]);

		const location = findLessonLocation(data, 'Handout');
		expect(location).toMatchObject({ courseId: 'course-1', moduleTitle: 'Módulo 1', lesson: { title: 'Handout', media: [], materials: [{ mediaId: 'Handout' }] } });
		expect(findLesson(data, 'course-1', location!.lesson.path)).toEqual(location!.lesson);
		expect(findLessonLocation(data, 'Gone')).toBeNull();
	});

	it('gives a Markdown or text file outside any lesson to its course, as the reader opens it there', () => {
		const textFile = (id: string, ext: string, availability = 'available'): FileEntry => ({ name: `09 ${id}.${ext}`, path: `mod/09 ${id}.${ext}`, size: 1, mediaId: id, kind: 'material', availability });
		const module = { ...moduleNode('Módulo 1', 'mod', [lessonNode('mod/aula', 'm1')]), looseFiles: [textFile('Notes', 'md'), textFile('Summary', 'txt'), textFile('Gone', 'md', 'missing')] };
		const data = catalog([course('course-1', [module])]);

		for (const id of ['Notes', 'Summary']) {
			const location = findLessonLocation(data, id);
			expect(location).toMatchObject({ courseId: 'course-1', moduleTitle: 'Módulo 1', lesson: { title: id, media: [], materials: [{ mediaId: id }] } });
			expect(findLesson(data, 'course-1', location!.lesson.path)).toEqual(location!.lesson);
		}
		expect(findLessonLocation(data, 'Gone')).toBeNull();
		expect(findLesson(data, 'course-1', 'mod/09 Gone.md')).toBeNull();
	});

	it('keeps an unknown media id in the not-found state', () => {
		const data = catalog([course('course-1', [moduleNode('Módulo 1', 'mod', [lessonNode('mod/aula', 'm1')])])]);

		expect(findLessonLocation(data, 'ausente')).toBeNull();
	});
});
