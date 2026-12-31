import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CourseCard, progressLabel } from '@/components/course-card';
import { transport } from '@/lib/transport';
import type { CourseEntry } from '@/lib/library';

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

const entry = (patch: Partial<CourseEntry> = {}): CourseEntry => ({
	course: { title: 'Rust from Zero', path: 'rust', role: 'course', courseId: 'c1', files: [], looseFiles: [], children: [] },
	courseId: 'c1',
	status: 'in_progress',
	done: 1,
	total: 4,
	favorite: false,
	next: { path: 'rust/02', title: 'Ownership', started: true },
	lastStudiedAt: 1_700_000_000,
	...patch
});

function show(variant: 'grid' | 'list', patch?: Partial<CourseEntry>, canManage = false, active = false) {
	render(
		<QueryClientProvider client={new QueryClient()}>
			<MemoryRouter><ul><CourseCard entry={entry(patch)} profile="" variant={variant} canManage={canManage} active={active} /></ul></MemoryRouter>
		</QueryClientProvider>
	);
}

describe('CourseCard variants', () => {
	it.each(['grid', 'list'] as const)('%s links the title to the course', (variant) => {
		show(variant);
		expect(screen.getByRole('link', { name: 'Rust from Zero' }).getAttribute('href')).toContain('c1');
	});

	it('labels empty courses according to the last durable scan state', () => {
		expect(progressLabel(entry({ total: 0, done: 0, course: { ...entry().course, scanStatus: 'not_started' } }))).toBe('Indexing pending');
		expect(progressLabel(entry({ total: 0, done: 0, course: { ...entry().course, scanStatus: 'incomplete' } }))).toBe('Indexing incomplete');
		expect(progressLabel(entry({ total: 0, done: 0, course: { ...entry().course, scanStatus: 'complete' } }))).toBe('No lessons found');
	});

	it('grid shows progress, where it stopped, the favorite toggle and the way back in', () => {
		show('grid');
		expect(screen.getByRole('progressbar', { name: 'Progress in Rust from Zero' }).getAttribute('aria-valuenow')).toBe('25');
		expect(screen.getByText('4 lessons')).toBeTruthy();
		expect(screen.getAllByRole('link', { name: 'Rust from Zero' })).toHaveLength(1);
		expect(screen.getByText('25%')).toBeTruthy();
		expect(screen.getByRole('button', { name: 'Add Rust from Zero to favorites' })).toBeTruthy();
		expect(screen.getByRole('link', { name: 'Resume Rust from Zero: Ownership' }).getAttribute('href')).toContain('rust%2F02');
	});

	it('grid says "stopped at" only for a lesson with a saved position', () => {
		const lesson = (path: string) => ({ title: path, path, role: 'lesson', files: [], looseFiles: [], children: [] });
		const course = { ...entry().course, children: [lesson('rust/01'), lesson('rust/02')] };
		show('grid', { course });
		expect(screen.getByText('25% · stopped at 2')).toBeTruthy();
		cleanup();
		show('grid', { course, next: { path: 'rust/02', title: 'Ownership', started: false } });
		expect(screen.getByText('25% · next 2')).toBeTruthy();
	});

	it('grid offers Start on a new course and no action on a finished one', () => {
		show('grid', { done: 0, status: 'not_started' });
		expect(screen.getByRole('link', { name: 'Start Rust from Zero: Ownership' })).toBeTruthy();
		cleanup();
		show('grid', { done: 4, status: 'completed' });
		expect(screen.queryByRole('link', { name: /^(Start|Resume)/ })).toBeNull();
	});

	it('grid says Started or Not started when no lesson is finished', () => {
		show('grid', { done: 0, status: 'in_progress' });
		expect(screen.getByText('0%')).toBeTruthy();
		cleanup();
		show('grid', { done: 0, status: 'not_started' });
		expect(screen.getByText('Not started')).toBeTruthy();
	});

	it('list shows the next lesson and Resume, without the favorite toggle', () => {
		show('list');
		expect(screen.getByText('Next: Ownership')).toBeTruthy();
		expect(screen.getByText('Resume')).toBeTruthy();
		expect(screen.queryByRole('button', { name: /favorites/ })).toBeNull();
	});

	it.each(['grid', 'list'] as const)('%s names and opens the lesson or module a search matched', (variant) => {
		show(variant, { match: { kind: 'lesson', title: 'Borrowing', lessonPath: 'rust/03' } });
		expect(screen.getByText('Lesson:', { exact: false })).toBeTruthy();
		expect(screen.getByRole('link', { name: 'Borrowing' }).getAttribute('href')).toContain('rust%2F03');
		cleanup();
		show(variant, { match: { kind: 'module', title: 'Empty module', lessonPath: null } });
		expect(screen.getByText('Module: Empty module')).toBeTruthy();
		cleanup();
		show(variant, { match: { kind: 'course', title: 'Rust from Zero', lessonPath: null } });
		expect(screen.queryByText(/^(Lesson|Module):/)).toBeNull();
	});

	it('hides progress and labels zero-lesson courses distinctly', () => {
		show('grid', { total: 0, done: 0, status: 'not_started' });
		expect(screen.queryByRole('progressbar')).toBeNull();
		expect(screen.getByText('No lessons found')).toBeTruthy();
		cleanup();
		show('list', { total: 0, done: 0, status: 'not_started' });
		expect(screen.getByText('No lessons found')).toBeTruthy();
		expect(screen.queryByText('Not started')).toBeNull();
	});

	it('shows catalog lesson counts when a course only has readable lessons', () => {
		const readingCourse = {
			title: 'Docs Only',
			path: 'docs',
			role: 'course' as const,
			courseId: 'docs-only',
			files: [],
			looseFiles: [],
			children: [
				{ title: 'Summary', path: 'docs/01', role: 'lesson' as const, files: [{ name: 'summary.md', path: 'docs/01/summary.md', size: 120 }], looseFiles: [], children: [] },
				{ title: 'Notes', path: 'docs/02', role: 'lesson' as const, files: [{ name: 'notes.pdf', path: 'docs/02/notes.pdf', size: 240 }], looseFiles: [], children: [] }
			]
		};
		for (const variant of ['grid', 'list'] as const) {
			show(variant, { course: readingCourse, total: 0, done: 0, status: 'not_started' });
			expect(screen.getAllByText('2 lessons').length).toBeGreaterThan(0);
			expect(screen.queryByText('No lessons found')).toBeNull();
			expect(screen.queryByRole('progressbar')).toBeNull();
			cleanup();
		}
	});

	it('marks a favorite as pressed and offers removal', () => {
		show('grid', { favorite: true });
		expect(screen.getByRole('button', { name: 'Remove Rust from Zero from favorites' }).getAttribute('aria-pressed')).toBe('true');
	});

	it('announces a failed favorite change and lets the learner retry', async () => {
		const save = vi.spyOn(transport, 'setCourseFavorite')
			.mockRejectedValueOnce(new Error('Offline'))
			.mockResolvedValueOnce(true);
		show('grid');
		const favorite = screen.getByRole('button', { name: 'Add Rust from Zero to favorites' });
		fireEvent.click(favorite);
		expect((await screen.findByRole('alert')).textContent).toContain('Try again');
		expect(favorite.getAttribute('aria-pressed')).toBe('false');
		fireEvent.click(favorite);
		await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
		expect(save).toHaveBeenCalledTimes(2);
	});

	it('never offers local-only management for a course on a remote source', () => {
		show('grid', { course: { ...entry().course, remote: true } }, true);
		expect(screen.queryByRole('button', { name: 'Manage Rust from Zero' })).toBeNull();
		cleanup();
		show('list', { course: { ...entry().course, remote: true } }, true);
		expect(screen.queryByRole('button', { name: 'Manage Rust from Zero' })).toBeNull();
	});

	it('shows the management menu only when the account can manage', () => {
		show('grid');
		expect(screen.queryByRole('button', { name: 'Manage Rust from Zero' })).toBeNull();
		cleanup();
		show('grid', undefined, true);
		expect(screen.getByRole('button', { name: 'Manage Rust from Zero' })).toBeTruthy();
	});

	it('grid wears the blue ribbon only on the active course and says where it stands in a chip', () => {
		show('grid');
		expect(document.querySelector('[class*="clip-path"]')).toBeNull();
		expect(screen.getByText('25%')).toBeTruthy();
		cleanup();
		show('grid', undefined, false, true);
		expect(document.querySelector('[class*="clip-path"]')).toBeTruthy();
		cleanup();
		show('grid', { status: 'completed', done: 4 });
		expect(screen.getByText('Completed')).toBeTruthy();
	});

	it('keeps the course link first, then favorite and management beside it', () => {
		show('grid', undefined, true);
		const course = screen.getByRole('link', { name: 'Rust from Zero' });
		const favorite = screen.getByRole('button', { name: 'Add Rust from Zero to favorites' });
		const manage = screen.getByRole('button', { name: 'Manage Rust from Zero' });
		expect(course.compareDocumentPosition(favorite)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
		expect(favorite.compareDocumentPosition(manage)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
	});

	it.each(['grid', 'list'] as const)('%s card shows a focus-visible ring when a child link receives keyboard focus', (variant) => {
		show(variant);
		// The grid card has no ring on the <li>: the title link draws its own focus ring.
		const item = variant === 'grid' ? screen.getByRole('link', { name: 'Rust from Zero' }) : screen.getByRole('listitem');
		expect(item.className).toMatch(variant === 'grid' ? /focus-visible:ring-/ : /has-focus-visible:ring-/);
	});
});

describe('progressLabel', () => {
	it('covers in progress, not started and completed', () => {
		expect(progressLabel(entry())).toBe('25% complete · 3 lessons left');
		expect(progressLabel(entry({ status: 'not_started', done: 0 }))).toBe('4 lessons');
		expect(progressLabel(entry({ status: 'completed', done: 4 }))).toBe('Completed');
	});
});
