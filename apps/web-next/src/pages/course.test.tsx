import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { transport, type Catalog, type CatalogNode, type FileEntry } from '@/lib/transport';
import { keys } from '@/app/data';
import { renderApp } from '@/test/render-app';

const file = (name: string, kind: string, availability = 'available'): FileEntry => ({ name, path: `rust/${name}`, size: 1, mediaId: kind === 'media' ? name : undefined, kind, availability });
const lesson = (title: string, files: FileEntry[]): CatalogNode => ({ title, path: `rust/${title}`, role: 'lesson', files, looseFiles: [], children: [] });
const module = (title: string, children: CatalogNode[]): CatalogNode => ({ title, path: `rust/${title}`, role: 'module', files: [], looseFiles: [], children });
const catalog: Catalog = {
	complete: true,
	looseFiles: [],
	nodes: [{
		title: 'Rust from zero', path: 'rust', role: 'course', courseId: 'rust', files: [], looseFiles: [],
		children: [
			module('Basics', [lesson('Ownership', [file('own.mp4', 'media'), file('slides.pdf', 'material')]), lesson('Borrowing', [file('borrow.mp4', 'media')])]),
			module('Advanced', [lesson('Lifetimes', [file('life.mp4', 'media', 'missing')])])
		]
	}]
};

afterEach(cleanup);

describe('course page', () => {
	it('shows progress, resumes the last lesson and lists modules with per-lesson state', async () => {
		renderApp('/course/rust', { catalog, recent: [{ mediaId: 'borrow.mp4', positionSeconds: 70, completed: false, updatedAt: 2, recorded: true }, { mediaId: 'own.mp4', positionSeconds: 0, completed: true, updatedAt: 1, recorded: true }] });
		expect(await screen.findByRole('heading', { level: 1, name: 'Rust from zero' })).toBeTruthy();
		const bar = screen.getByRole('progressbar', { name: '1 of 2 lessons done' });
		expect(bar.getAttribute('aria-valuenow')).toBe('1');
		// Ownership is done, so the resume point is Borrowing, the lesson with a saved position.
		expect(screen.getByRole('link', { name: /^Resume 1\.2 at 1:10/ }).getAttribute('href')).toBe('/course/rust/rust%2FBorrowing?t=70');
		expect(screen.getByText('You stopped at 1:10')).toBeTruthy();
		expect(screen.getByText('1 of 2 done')).toBeTruthy();
		expect(screen.getByRole('group', { name: 'Course at a glance' }).textContent).toContain('2 lessons');
		expect(screen.getByRole('button', { name: 'Mark “Ownership” as not completed' }).getAttribute('aria-pressed')).toBe('true');
		expect(screen.getByRole('link', { name: /^Borrowing/ }).hasAttribute('aria-current')).toBe(false);
		expect(screen.getByText('Missing media: the file is no longer in the folder')).toBeTruthy();
		expect(screen.getByRole('note').textContent).toContain('1 lesson without media.');
	});

	it('gives the course a compact header with a labeled progress that matches the single lesson total', async () => {
		const sourced: Catalog = { complete: true, looseFiles: [], nodes: [{ ...catalog.nodes[0], sourceFolder: '/library/rust' }] };
		renderApp('/course/rust', { catalog: sourced, recent: [{ mediaId: 'own.mp4', positionSeconds: 0, completed: true, updatedAt: 1, recorded: true }] });
		const heading = await screen.findByRole('heading', { level: 1, name: 'Rust from zero' });
		const hero = heading.closest('[data-course-hero]') as HTMLElement;
		expect(hero.querySelector('span.book-cover')).toBeTruthy();
		expect(within(hero).getByText('1 of 2 lessons · 50%')).toBeTruthy();
		// The label and the module count come from the same single total.
		expect(within(hero).getByRole('progressbar', { name: '1 of 2 lessons done' })).toBeTruthy();
		expect(within(hero).getByText(/Last activity:/)).toBeTruthy();
		expect(hero.querySelector('[data-source-chip]')?.textContent).toContain('Read only');
		// No data for total duration or study time: nothing is invented.
		const glance = within(hero).getByRole('group', { name: 'Course at a glance' }).textContent!;
		expect(glance).not.toMatch(/—|duration|studied/i);
		expect(hero.textContent).not.toContain('—');
	});

	it('counts notes and cards on their tabs and lists the course cards', async () => {
		vi.spyOn(transport, 'listFlashcards').mockResolvedValue([{ cardId: 'c1', mediaId: 'own.mp4', positionSeconds: 12, front: 'What is **ownership**?', back: 'Rules', intervalDays: 0, nextDue: 0, createdAt: 1, updatedAt: 1 }]);
		renderApp('/course/rust', { catalog });
		const tab = await screen.findByRole('tab', { name: /^Cards/ });
		await waitFor(() => expect(tab.textContent).toContain('1'));
		fireEvent.click(tab);
		expect(await screen.findByRole('link', { name: /What is ownership\?/ })).toBeTruthy();
	});

	it('shows the first lesson and opens its module before any study activity', async () => {
		renderApp('/course/rust', { catalog });
		const start = await screen.findByRole('link', { name: /^Start course/ });
		expect(start.closest('[data-course-hero]')).toBeTruthy();
		expect(screen.getByRole('link', { name: 'Ownership' }).closest('details')?.open).toBe(true);
		expect(screen.queryByText('Up next')).toBeNull();
	});

	it('keeps every curriculum control and a mini progress bar on each module', async () => {
		renderApp('/course/rust', { catalog });
		await screen.findByRole('heading', { level: 1, name: 'Rust from zero' });
		expect(screen.getByRole('button', { name: /^Incomplete/ })).toBeTruthy();
		for (const name of ['Reorder', 'Expand all', 'Collapse all']) expect(screen.getByRole('button', { name })).toBeTruthy();
		expect(screen.getByRole('searchbox', { name: 'Find a lesson' })).toBeTruthy();
		expect(screen.getByText('0 of 2 done').nextElementSibling?.textContent).toBe('0/2');
	});

	it('marks the next lesson after the last one studied when nothing is in progress, never a done lesson', async () => {
		renderApp('/course/rust', { catalog, recent: [{ mediaId: 'own.mp4', positionSeconds: 0, completed: true, updatedAt: 1, recorded: true }] });
		expect((await screen.findByRole('progressbar', { name: '1 of 2 lessons done' })).getAttribute('aria-valuenow')).toBe('1');
		expect(screen.getByRole('link', { name: /^Continue studying/ }).getAttribute('href')).toBe('/course/rust/rust%2FBorrowing');
		expect(screen.queryByText(/^You stopped at/)).toBeNull();
	});

	it('returns to the library with the filter and search the learner left', async () => {
		localStorage.setItem('learnvault-library-return', 'filter=in_progress&q=rust');
		renderApp('/course/rust', { catalog });
		expect((await within(await screen.findByRole('navigation', { name: 'Breadcrumb' })).findByRole('link', { name: 'Library' })).getAttribute('href')).toBe('/library?filter=in_progress&q=rust');
		localStorage.removeItem('learnvault-library-return');
	});

	it('lists course materials with a download link', async () => {
		renderApp('/course/rust', { catalog });
		fireEvent.click(await screen.findByRole('tab', { name: /Materials/ }));
		const panel = screen.getByRole('tabpanel');
		expect(within(panel).getByText('slides')).toBeTruthy();
		expect(within(panel).getByRole('link', { name: 'Download slides.pdf' })).toBeTruthy();
	});

	it('summarizes materials by type in the overview and opens the Materials tab from it', async () => {
		renderApp('/course/rust', { catalog });
		const aside = await screen.findByRole('complementary', { name: 'About this course' });
		expect(within(aside).getByText('1 PDF')).toBeTruthy();
		fireEvent.click(within(aside).getByRole('button', { name: 'Open' }));
		expect(screen.getByRole('tab', { name: /Materials/ }).getAttribute('aria-selected')).toBe('true');
	});

	it('links the PDFs that no lesson holds, including inside modules', async () => {
		const pdf = (path: string): FileEntry => ({ name: path.split('/').pop()!, path, size: 1, mediaId: `id-${path}`, kind: 'material', availability: 'available' });
		const reading: Catalog = { complete: true, looseFiles: [], nodes: [{
			title: 'Reading', path: 'reading', role: 'course', courseId: 'reading', files: [], looseFiles: [pdf('reading/Ownership notes.pdf')],
			children: [{ title: 'Guides', path: 'reading/Guides', role: 'category', files: [], looseFiles: [pdf('reading/Guides/Borrowing.pdf')], children: [] }]
		}] };
		renderApp('/course/reading', { catalog: reading });
		expect((await screen.findByRole('link', { name: 'Ownership notes.pdf' })).getAttribute('href')).toBe('/course/reading/reading%2FOwnership%20notes.pdf');
		expect(screen.getByRole('link', { name: 'Borrowing.pdf' }).getAttribute('href')).toBe('/course/reading/reading%2FGuides%2FBorrowing.pdf');
		// A course made only of documents reads as a list, not as a broken course.
		expect(screen.getByRole('heading', { name: /Reading list/ })).toBeTruthy();
		expect(screen.queryByText('The structure of this course was hard to read.')).toBeNull();
		expect(screen.queryByText('No lessons available')).toBeNull();
		expect(screen.getByRole('link', { name: 'Start reading' }).getAttribute('href')).toBe('/course/reading/reading%2FOwnership%20notes.pdf');
	});

	it('offers course management to admins only', async () => {
		renderApp('/course/rust', { catalog, user: { userId: 'u2', username: 'ana', role: 'user', isAdmin: false, mustChangeCredentials: false } });
		await screen.findByRole('heading', { level: 1, name: 'Rust from zero' });
		expect(screen.queryByRole('button', { name: /^Manage / })).toBeNull();
		cleanup();
		renderApp('/course/rust', { catalog });
		expect(await screen.findByRole('button', { name: /^Manage / })).toBeTruthy();
	});

	it('does not offer local-only management for a course that lives on a remote source', async () => {
		const remote: Catalog = { complete: true, looseFiles: [], nodes: [{ ...catalog.nodes[0], courseId: 'remote-1', title: 'Redes', remote: true }] };
		renderApp('/course/remote-1', { catalog: remote });
		await screen.findByRole('heading', { level: 1, name: 'Redes' });
		expect(screen.queryByRole('button', { name: /^Manage / })).toBeNull();
	});

	it('explains a course that is gone', async () => {
		renderApp('/course/unknown', { catalog });
		expect(await screen.findByRole('heading', { name: 'Course not found' })).toBeTruthy();
		expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
	});

	it('keeps a cached course visible when its catalog refresh fails', async () => {
		const loadCatalog = vi.spyOn(transport, 'catalog').mockRejectedValue(new Error('offline'));
		const { client } = renderApp('/course/rust', { catalog });
		try {
			await client.refetchQueries({ queryKey: keys.catalog });
			expect(await screen.findByRole('heading', { level: 1, name: 'Rust from zero' })).toBeTruthy();
			expect((await screen.findByRole('alert')).textContent).toContain('Could not refresh the course.');
			expect(screen.queryByRole('heading', { name: 'Course not found' })).toBeNull();
		} finally {
			loadCatalog.mockRestore();
		}
	});

	it('treats a failed refresh of a cached catalog without the course as unavailable', async () => {
		const loadCatalog = vi.spyOn(transport, 'catalog').mockRejectedValue(new Error('offline'));
		const { client } = renderApp('/course/unknown', { catalog: { complete: true, looseFiles: [], nodes: [] } });
		try {
			await client.refetchQueries({ queryKey: keys.catalog });
			expect((await screen.findByRole('alert')).textContent).toContain('Could not load the course.');
			expect(screen.queryByRole('heading', { name: 'Course not found' })).toBeNull();
		} finally {
			loadCatalog.mockRestore();
		}
	});

	it('retries an unavailable catalog and opens the requested course after it loads', async () => {
		const loadCatalog = vi.spyOn(transport, 'catalog')
			.mockRejectedValueOnce(new Error('offline'))
			.mockResolvedValueOnce(catalog);
		renderApp('/course/rust', { catalog: null });

		try {
			expect((await screen.findByRole('alert')).textContent).toContain('Could not load the course.');
			expect(loadCatalog).toHaveBeenCalledTimes(1);
			fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
			expect(await screen.findByRole('heading', { level: 1, name: 'Rust from zero' })).toBeTruthy();
			expect(loadCatalog).toHaveBeenCalledTimes(2);
		} finally {
			loadCatalog.mockRestore();
		}
	});

	it.each([true, false])('shows detailed cover art, but keeps the title card for a flat image (detail: %s)', async (detail) => {
		const withCover: Catalog = { complete: true, looseFiles: [], nodes: [{ ...catalog.nodes[0], coverVersion: 3 }] };
		renderApp('/course/rust', { catalog: withCover });
		const heading = await screen.findByRole('heading', { level: 1, name: 'Rust from zero' });
		expect(heading).toBeTruthy();
		const hero = document.querySelector('[data-course-hero]')!;
		const covers = hero.querySelectorAll<HTMLImageElement>('img[src*="/cover"]');
		expect(covers).toHaveLength(1);
		const data = new Uint8ClampedArray(8 * 8 * 4);
		if (detail) data[4] = 255;
		const read = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
			drawImage: vi.fn(),
			getImageData: () => ({ data })
		} as unknown as CanvasRenderingContext2D);
		try {
			fireEvent.load(covers[0]);
			expect(covers[0].hasAttribute('data-ready')).toBe(detail);
		} finally {
			read.mockRestore();
		}
	});

	it('filters lessons, marks a module complete, reorders siblings, and resets progress', async () => {
		const setCompleted = vi.spyOn(transport, 'setCompleted').mockImplementation(async (mediaId, completed) => ({
			mediaId,
			positionSeconds: 0,
			completed,
			updatedAt: 10,
			recorded: true
		}));
		const setOrder = vi.spyOn(transport, 'setCourseOrder').mockResolvedValue(undefined);
		try {
			renderApp('/course/rust', { catalog, recent: [{ mediaId: 'own.mp4', positionSeconds: 0, completed: true, updatedAt: 1, recorded: true }] });
			await screen.findByRole('heading', { level: 1, name: 'Rust from zero' });

			// Filter incomplete lessons
			fireEvent.click(screen.getByRole('button', { name: /^Incomplete/ }));
			expect(screen.queryByRole('link', { name: /^Ownership/ })).toBeNull();
			expect(screen.getByRole('link', { name: /^Borrowing/ })).toBeTruthy();
			fireEvent.click(screen.getByRole('button', { name: /^Incomplete/ }));

			// Expand all and mark Basics module complete (Ownership + Borrowing)
			fireEvent.click(screen.getByRole('button', { name: 'Expand all' }));
			fireEvent.click(screen.getByRole('button', { name: 'Mark module complete' }));
			await waitFor(() => expect(setCompleted).toHaveBeenCalledWith('own.mp4', true));
			expect(setCompleted).toHaveBeenCalledWith('borrow.mp4', true);

			// Reorder mode: move Basics down below Advanced
			fireEvent.click(screen.getByRole('button', { name: 'Reorder' }));
			fireEvent.click(screen.getByRole('button', { name: 'Move “Basics” down' }));
			await waitFor(() => expect(setOrder).toHaveBeenCalledWith('rust', '', ['rust/Advanced', 'rust/Basics']));
		} finally {
			setCompleted.mockRestore();
			setOrder.mockRestore();
		}
	});

	it('offers a review-from-start CTA when every lesson in the course is completed', async () => {
		renderApp('/course/rust', {
			catalog,
			recent: [
				{ mediaId: 'borrow.mp4', positionSeconds: 0, completed: true, updatedAt: 2, recorded: true },
				{ mediaId: 'own.mp4', positionSeconds: 0, completed: true, updatedAt: 1, recorded: true }
			]
		});
		expect(await screen.findByText('Course complete. Well done.')).toBeTruthy();
		expect(screen.queryByRole('link', { name: /^Continue studying/ })).toBeNull();
		expect(screen.getByRole('link', { name: 'Review course from start' }).getAttribute('href')).toBe('/course/rust/rust%2FOwnership');
	});

	it('wraps back to an earlier pending lesson when the final lesson was completed first', async () => {
		renderApp('/course/rust', {
			catalog,
			recent: [{ mediaId: 'borrow.mp4', positionSeconds: 0, completed: true, updatedAt: 2, recorded: true }]
		});
		expect((await screen.findByRole('link', { name: /^Continue studying/ })).getAttribute('href')).toBe('/course/rust/rust%2FOwnership');
	});

	it('allows long resume CTA titles to wrap on narrow screens', async () => {
		const longTitle = 'Understanding lifetimes across asynchronous Rust closures and trait objects';
		const longCatalog: Catalog = {
			complete: true,
			looseFiles: [],
			nodes: [{
				title: 'Rust', path: 'rust', role: 'course', courseId: 'rust', files: [], looseFiles: [],
				children: [lesson(longTitle, [file('long.mp4', 'media')])]
			}]
		};
		renderApp('/course/rust', {
			catalog: longCatalog,
			recent: [{ mediaId: 'long.mp4', positionSeconds: 95, completed: false, updatedAt: 1, recorded: true }]
		});
		const cta = await screen.findByRole('link', { name: /^Resume 1 at 1:35/ });
		expect(cta.className).not.toContain('whitespace-nowrap');
	});

	it('shows one source chip and hides a category equal to the source folder', async () => {
		const same: Catalog = { complete: true, looseFiles: [], nodes: [{ ...catalog.nodes[0], sourceFolder: '02 - Linguagens' }] };
		renderApp('/course/rust', { catalog: same });
		const heading = await screen.findByRole('heading', { level: 1, name: 'Rust from zero' });
		const hero = heading.closest('[data-course-hero]') as HTMLElement;
		expect(within(hero).getAllByText(/02 - Linguagens/)).toHaveLength(1);
		expect(hero.querySelector('[data-source-chip]')?.textContent).toContain('Read only');
	});

	it('keeps course tabs and the category chip at least 44px tall (min-h-11)', async () => {
		renderApp('/course/rust', { catalog });
		const chip = await screen.findByRole('button', { name: 'Add category' });
		expect(chip.className).toContain('min-h-11');
		expect(chip.className).not.toContain('sm:min-h-9');
		for (const tab of screen.getAllByRole('tab')) {
			expect(tab.className).toContain('h-11');
		}
	});
});
