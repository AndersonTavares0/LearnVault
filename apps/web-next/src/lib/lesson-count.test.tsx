import { cleanup, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { playableLessons } from '@/lib/catalog';
import type { Catalog, CatalogNode, FileEntry } from '@/lib/transport';
import { renderApp } from '@/test/render-app';

const file = (name: string, kind = 'media', availability = 'available'): FileEntry => ({ name, path: `c/${name}`, size: 1, mediaId: kind === 'media' ? name : undefined, kind, availability });
const node = (title: string, role: CatalogNode['role'], files: FileEntry[] = [], children: CatalogNode[] = []): CatalogNode => ({ title, path: `c/${title}`, role, files, looseFiles: [], children });

// Four playable lessons: a folder with three videos (1), a parent lesson and its nested lesson (2) and a plain one (1).
// Missing media and a material-only folder are listed in the curriculum but never counted.
const course = node('Course', 'course', [], [
	node('Basics', 'module', [], [
		node('Multi', 'lesson', [file('a.mp4'), file('b.mp4'), file('c.mp4')]),
		node('Parent', 'lesson', [file('p.mp4')], [node('Nested', 'lesson', [file('n.mp4')])]),
		node('Gone', 'lesson', [file('gone.mp4', 'media', 'missing')]),
		node('Slides only', 'lesson', [file('s.pdf', 'material')])
	]),
	node('Last', 'lesson', [file('l.mp4')])
]);
course.courseId = 'c';
const catalog: Catalog = { complete: true, looseFiles: [], nodes: [course] };

afterEach(cleanup);

describe('one lesson count', () => {
	it('counts a folder once, includes nested lessons, and skips missing, material-only and empty courses', () => {
		expect(playableLessons(course).map((lesson) => lesson.title)).toEqual(['Multi', 'Parent', 'Nested', 'Last']);
		expect(playableLessons(node('Empty', 'course'))).toEqual([]);
	});

	it('shows the same total on Home, the course page and the player', async () => {
		const recent = [{ mediaId: 'p.mp4', positionSeconds: 5, completed: false, updatedAt: 1, recorded: true }];
		renderApp('/', { catalog, recent });
		expect(await screen.findByText('Lesson 2 of 4')).toBeTruthy();
		cleanup();
		renderApp('/course/c', { catalog, recent });
		const glance = (await screen.findByRole('group', { name: 'Course at a glance' })).textContent;
		expect(glance).toContain('4 lessons');
		expect(screen.getByText('0 of 4 lessons · 0%')).toBeTruthy();
		cleanup();
		renderApp(`/course/c/${encodeURIComponent('c/Nested')}`, { catalog, recent });
		expect(await screen.findByText('Lesson 3 of 4')).toBeTruthy();
		expect(screen.getByText(/0 of 4 video lessons done/)).toBeTruthy();
	});
});
