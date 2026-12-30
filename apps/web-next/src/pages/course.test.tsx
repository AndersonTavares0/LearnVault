import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { transport, type Catalog, type CatalogNode, type FileEntry } from '@/lib/transport';
import { keys } from '@/app/data';
import { createDefaultPlayerPreferences, lessonPreferenceKey, playerPreferencesScope, readPlayerPreferences, writePlayerPreferences } from '@/lib/player-preferences';
import { deleteWithUndo, flushDeletes, setDeleteOwner } from '@/lib/undo';
import { chooseOption } from '@/test/choose-option';
import { admin, renderApp } from '@/test/render-app';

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

async function chooseFromMenu(trigger: string, item: string) {
	fireEvent.click(screen.getByRole('button', { name: trigger }));
	fireEvent.click(await screen.findByRole('menuitem', { name: item }));
}

describe('course page', () => {
	it('says that the favorites did not load instead of showing none', async () => {
		vi.spyOn(transport, 'listFavorites').mockRejectedValue(new Error('offline'));
		const { client, router } = renderApp('/course/rust', { catalog });
		await act(() => client.resetQueries({ queryKey: keys.favorites }));
		expect(await screen.findByText('Could not load your favorites.')).toBeTruthy();
		expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Favorite course' }).disabled).toBe(true);
		await act(() => router.navigate('/library?filter=favorites'));
		expect(await screen.findByText('Could not load your favorites.')).toBeTruthy();
		expect(screen.queryByText('No favorite courses yet')).toBeNull();
	});

	it('shows progress, resumes the last lesson and lists modules with per-lesson state', async () => {
		renderApp('/course/rust', { catalog, recent: [{ mediaId: 'borrow.mp4', positionSeconds: 70, completed: false, updatedAt: 2, recorded: true }, { mediaId: 'own.mp4', positionSeconds: 0, completed: true, updatedAt: 1, recorded: true }] });
		expect(await screen.findByRole('heading', { level: 1, name: 'Rust from zero' })).toBeTruthy();
		const bar = screen.getByRole('progressbar', { name: '1 of 2 lessons done' });
		expect(bar.getAttribute('aria-valuenow')).toBe('1');
		// Ownership is done, so the resume point is Borrowing, the lesson with a saved position.
		expect(screen.getByRole('link', { name: /^Resume 1\.2 at 1:10/ }).getAttribute('href')).toBe('/course/rust/rust%2FBorrowing');
		expect(screen.getByText('You stopped at 1:10')).toBeTruthy();
		expect(screen.getByText('1 of 2 done')).toBeTruthy();
		expect(screen.getByRole('group', { name: 'Course at a glance' }).textContent).toContain('2 lessons');
		expect(screen.getByRole('button', { name: 'Mark “Ownership” as not completed' }).getAttribute('aria-pressed')).toBe('true');
		expect(screen.getByRole('link', { name: /^Borrowing/ }).hasAttribute('aria-current')).toBe(false);
		expect(screen.getByText('Missing media: the file is no longer in the folder')).toBeTruthy();
		expect(screen.getByRole('note').textContent).toContain('1 lesson without media.');
	});

	it('says beside the lesson when its completion or favorite was not saved', async () => {
		vi.spyOn(transport, 'setCompleted').mockRejectedValue(new Error('offline'));
		vi.spyOn(transport, 'setLessonFavorite').mockRejectedValue(new Error('offline'));
		for (const action of ['Mark “Ownership” as completed', 'Add “Ownership” to favorites']) {
			renderApp('/course/rust', { catalog });
			fireEvent.click(await screen.findByRole('button', { name: action }));
			expect((await screen.findByRole('alert')).textContent).toBe('Not saved. Try again.');
			cleanup();
		}
		vi.restoreAllMocks();
	});

	it('gives the course a compact header with a labeled progress that matches the single lesson total', async () => {
		const sourced: Catalog = { complete: true, looseFiles: [], nodes: [{ ...catalog.nodes[0], sourceFolder: '/library/rust' }] };
		renderApp('/course/rust', { catalog: sourced, recent: [{ mediaId: 'own.mp4', positionSeconds: 0, completed: true, updatedAt: 1, recorded: true }] });
		const heading = await screen.findByRole('heading', { level: 1, name: 'Rust from zero' });
		const hero = heading.closest('[data-course-hero]') as HTMLElement;
		// The hero is the cover: no second one inside it.
		expect(hero.querySelector('.cover-plate')).toBeTruthy();
		expect(hero.querySelector('span.book-cover')).toBeNull();
		expect(within(hero).getByText('1 of 2 lessons · 50%')).toBeTruthy();
		// The label and the module count come from the same single total.
		expect(within(hero).getByRole('progressbar', { name: '1 of 2 lessons done' })).toBeTruthy();
		// The next lesson has a name before it is opened.
		expect(within(hero).getByText('Next lesson').nextElementSibling?.textContent).toBe('Borrowing');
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
		expect(screen.getByRole('combobox', { name: 'Filter lessons' })).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Module actions' }));
		for (const name of ['Reorder', 'Expand all', 'Collapse all']) expect(await screen.findByRole('menuitem', { name })).toBeTruthy();
		expect(screen.getByRole('searchbox', { name: 'Find a lesson' })).toBeTruthy();
		expect(screen.getByText('0 of 2 done').nextElementSibling?.textContent).toBe('0/2');
	});

	it('marks the next lesson after the last one studied when nothing is in progress, never a done lesson', async () => {
		renderApp('/course/rust', { catalog, recent: [{ mediaId: 'own.mp4', positionSeconds: 0, completed: true, updatedAt: 1, recorded: true }] });
		expect((await screen.findByRole('progressbar', { name: '1 of 2 lessons done' })).getAttribute('aria-valuenow')).toBe('1');
		expect(screen.getByRole('link', { name: /^Continue with 1\.2/ }).getAttribute('href')).toBe('/course/rust/rust%2FBorrowing');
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

	it('describes the course in the overview and keeps the open tab in the address', async () => {
		const described: Catalog = { complete: true, looseFiles: [], nodes: [{ ...catalog.nodes[0], description: 'Learn Rust step by step.', sourceFolder: '02 - Linguagens' }] };
		const { router } = renderApp('/course/rust', { catalog: described });
		fireEvent.click(await screen.findByRole('tab', { name: 'Overview' }));
		const panel = screen.getByRole('tabpanel');
		expect(panel.textContent).toContain('Learn Rust step by step.');
		expect(within(panel).getByText('1 PDF')).toBeTruthy();
		expect(within(panel).getAllByText('02 - Linguagens')).toHaveLength(1);
		expect(panel.textContent).toContain('Read only.');
		expect(router.state.location.search).toBe('?tab=overview');
		cleanup();
		renderApp('/course/rust?tab=materials', { catalog });
		expect((await screen.findByRole('tab', { name: /Materials/ })).getAttribute('aria-selected')).toBe('true');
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
		// Their own category still has a place.
		fireEvent.click(screen.getByRole('button', { name: 'Course options' }));
		expect((await screen.findAllByRole('menuitem')).map((item) => item.textContent)).toEqual(['Set category']);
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

	it('marks the lessons before one as studied elsewhere after a confirmation, with undo', async () => {
		const setCompleted = vi.spyOn(transport, 'setCompleted').mockImplementation(async (mediaId, completed) => ({ mediaId, positionSeconds: 0, completed, updatedAt: 0, recorded: true }));
		try {
			renderApp('/course/rust', { catalog });
			await screen.findByRole('heading', { level: 1, name: 'Rust from zero' });
			await chooseFromMenu('Module actions', 'Expand all');
			// Nothing comes before the first lesson.
			expect(screen.queryByRole('button', { name: 'Actions for “Ownership”' })).toBeNull();
			await chooseFromMenu('Actions for “Borrowing”', 'Mark all previous as completed…');
			const dialog = within(await screen.findByRole('alertdialog'));
			expect(dialog.getByText(/^1 lesson before “Borrowing”/)).toBeTruthy();
			expect(setCompleted).not.toHaveBeenCalled();
			fireEvent.click(dialog.getByRole('button', { name: 'Mark as completed' }));
			await waitFor(() => expect(setCompleted.mock.calls).toEqual([['own.mp4', true, true]]));
			expect(await screen.findByText('1 lesson marked as completed')).toBeTruthy();
			fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
			await waitFor(() => expect(setCompleted).toHaveBeenLastCalledWith('own.mp4', false, true));
		} finally {
			setCompleted.mockRestore();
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
			await chooseOption('Filter lessons', /^Incomplete/);
			expect(screen.queryByRole('link', { name: /^Ownership/ })).toBeNull();
			expect(screen.getByRole('link', { name: /^Borrowing/ })).toBeTruthy();
			expect(screen.getByText('1 lesson found')).toBeTruthy();
			fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
			expect(screen.getByRole('link', { name: /^Ownership/ })).toBeTruthy();

			// Expand all and mark Basics module complete (only Borrowing changes; Ownership was already done)
			await chooseFromMenu('Module actions', 'Expand all');
			await chooseFromMenu('Actions for “Basics”', 'Mark module complete');
			await waitFor(() => expect(setCompleted).toHaveBeenCalledWith('borrow.mp4', true));
			expect(setCompleted).not.toHaveBeenCalledWith('own.mp4', true);
			expect(await screen.findByText('Module marked as completed')).toBeTruthy();
			fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
			await waitFor(() => expect(setCompleted).toHaveBeenCalledWith('borrow.mp4', false));
			expect(setCompleted).not.toHaveBeenCalledWith('own.mp4', false);

			// Reorder mode: move Basics down below Advanced
			await chooseFromMenu('Module actions', 'Reorder');
			fireEvent.click(screen.getByRole('button', { name: 'Move “Basics” down' }));
			await waitFor(() => expect(setOrder).toHaveBeenCalledWith('rust', '', ['rust/Advanced', 'rust/Basics']));
		} finally {
			setCompleted.mockRestore();
			setOrder.mockRestore();
		}
	});

	it('offers next-step and watch-again CTAs when every lesson in the course is completed', async () => {
		renderApp('/course/rust', {
			catalog,
			recent: [
				{ mediaId: 'borrow.mp4', positionSeconds: 0, completed: true, updatedAt: 2, recorded: true },
				{ mediaId: 'own.mp4', positionSeconds: 0, completed: true, updatedAt: 1, recorded: true }
			]
		});
		expect(await screen.findByText('Course complete')).toBeTruthy();
		expect(screen.queryByRole('link', { name: /^Continue/ })).toBeNull();
		expect(screen.getByRole('link', { name: 'Open the library' }).getAttribute('href')).toBe('/library');
		expect(screen.getByRole('link', { name: 'Watch again' }).getAttribute('href')).toBe('/course/rust/rust%2FOwnership');
	});

	it('wraps back to an earlier pending lesson when the final lesson was completed first', async () => {
		renderApp('/course/rust', {
			catalog,
			recent: [{ mediaId: 'borrow.mp4', positionSeconds: 0, completed: true, updatedAt: 2, recorded: true }]
		});
		expect((await screen.findByRole('link', { name: /^Continue with 1\.1/ })).getAttribute('href')).toBe('/course/rust/rust%2FOwnership');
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

	it('opens the modules a search matches and returns to the module that was open', async () => {
		renderApp('/course/rust', { catalog });
		const box = await screen.findByRole('searchbox', { name: 'Find a lesson' });
		expect(screen.getByRole('link', { name: 'Ownership' }).closest('details')?.open).toBe(true);
		fireEvent.change(box, { target: { value: 'lifetimes' } });
		expect(screen.getByText('Lifetimes').closest('details')?.open).toBe(true);
		// A match keeps the number it has in the course.
		expect(screen.getByText('2.1')).toBeTruthy();
		fireEvent.change(box, { target: { value: '' } });
		expect(screen.getByRole('link', { name: 'Ownership' }).closest('details')?.open).toBe(true);
		fireEvent.change(box, { target: { value: 'nothing like it' } });
		expect(screen.getByText('No lessons match that filter.')).toBeTruthy();
	});

	it('goes from the missing-media note to the lessons it talks about', async () => {
		renderApp('/course/rust', { catalog });
		fireEvent.click(await screen.findByRole('button', { name: 'Show them' }));
		expect(screen.getByText('Lifetimes')).toBeTruthy();
		expect(screen.queryByRole('link', { name: 'Ownership' })).toBeNull();
	});

	it('does not claim a course is new when the study history did not load', async () => {
		const recent = vi.spyOn(transport, 'studyState').mockRejectedValue(new Error('offline'));
		try {
			const { client } = renderApp('/course/rust', { catalog });
			await act(() => client.resetQueries({ queryKey: keys.recent }));
			expect((await screen.findByRole('alert')).textContent).toContain('Could not load your progress in this course.');
			expect(screen.queryByRole('link', { name: /^Start course/ })).toBeNull();
			expect(screen.getByRole('link', { name: /^Open 1\.1/ }).getAttribute('href')).toBe('/course/rust/rust%2FOwnership');
		} finally {
			recent.mockRestore();
		}
	});

	it('says the files are missing when no lesson can be opened', async () => {
		renderApp('/course/rust', { catalog: { complete: true, looseFiles: [], nodes: [{ ...catalog.nodes[0], children: [module('Advanced', [lesson('Lifetimes', [file('life.mp4', 'media', 'missing')])])] }] } });
		expect(await screen.findByText('The lesson files cannot be found right now.')).toBeTruthy();
		expect(screen.queryByText('No lessons available')).toBeNull();
	});

	it('keeps course tabs at least 44px tall', async () => {
		renderApp('/course/rust', { catalog });
		await screen.findByRole('tab', { name: 'Content' });
		for (const tab of screen.getAllByRole('tab')) expect(tab.className).toContain('h-11');
	});

	it('clears saved playback positions when resetting course progress', async () => {
		const setCompleted = vi.spyOn(transport, 'setCompleted').mockImplementation(async (mediaId, completed) => ({
			mediaId, positionSeconds: 0, completed, updatedAt: 10, recorded: true
		}));
		const recordPosition = vi.spyOn(transport, 'recordPosition').mockImplementation(async (mediaId, positionSeconds) => ({
			mediaId, positionSeconds, completed: false, updatedAt: 10, recorded: true
		}));
		try {
			renderApp('/course/rust', {
				catalog,
				recent: [
					{ mediaId: 'borrow.mp4', positionSeconds: 70, completed: false, updatedAt: 2, recorded: true },
					{ mediaId: 'own.mp4', positionSeconds: 15, completed: true, updatedAt: 1, recorded: true }
				]
			});
			await screen.findByRole('heading', { level: 1, name: 'Rust from zero' });
			await chooseFromMenu('Manage Rust from zero', 'Reset course progress');
			const dialog = await screen.findByRole('alertdialog');
			fireEvent.click(within(dialog).getByRole('button', { name: 'Reset progress' }));
			await waitFor(() => expect(setCompleted).toHaveBeenCalledWith('own.mp4', false));
			await waitFor(() => expect(recordPosition).toHaveBeenCalledWith('borrow.mp4', 0));
			expect(recordPosition).toHaveBeenCalledWith('own.mp4', 0);
		} finally {
			setCompleted.mockRestore();
			recordPosition.mockRestore();
		}
	});

	it('opens readable text lessons instead of saying "No lessons available"', async () => {
		const textCourse: Catalog = {
			complete: true,
			looseFiles: [],
			nodes: [{
				title: 'Notes Course', path: 'notes', role: 'course', courseId: 'notes', files: [], looseFiles: [],
				children: [
					module('Chapter 1', [
						lesson('Intro', [{ name: 'intro.md', path: 'notes/Chapter 1/intro.md', size: 120, mediaId: 't1', kind: 'material', availability: 'available' }]),
						lesson('Summary', [{ name: 'summary.txt', path: 'notes/Chapter 1/summary.txt', size: 80, mediaId: 't2', kind: 'material', availability: 'available' }])
					])
				]
			}]
		};
		renderApp('/course/notes', { catalog: textCourse });
		expect(await screen.findByRole('heading', { level: 1, name: 'Notes Course' })).toBeTruthy();
		expect(screen.queryByText('No lessons available')).toBeNull();
		expect(screen.getByRole('group', { name: 'Course at a glance' }).textContent).toContain('2 lessons');
		expect(screen.getByRole('link', { name: 'Start reading' }).getAttribute('href')).toBe('/course/notes/rust%2FIntro');
	});

	it('keeps unsaved course description and note edit across remounts (session expiry)', async () => {
		const listNotes = vi.spyOn(transport, 'listNotes').mockResolvedValue([
			{ noteId: 'n1', mediaId: 'own.mp4', positionSeconds: 10, content: 'Original note', createdAt: 1, updatedAt: 1 }
		]);
		try {
			renderApp('/course/rust?tab=notes', { catalog });
			fireEvent.click(await screen.findByRole('button', { name: 'Edit note in Ownership' }));
			const noteBox = await screen.findByLabelText('Note text');
			fireEvent.change(noteBox, { target: { value: 'Unsaved note draft' } });

			await chooseFromMenu('Manage Rust from zero', 'Category and description');
			const descBox = await screen.findByLabelText('Description');
			fireEvent.change(descBox, { target: { value: 'Unsaved description draft' } });

			// Simulate session expiry unmounting the route and signing back in as the same account.
			cleanup();
			renderApp('/course/rust?tab=notes', { catalog });
			expect((await screen.findByLabelText('Note text') as HTMLTextAreaElement).value).toBe('Unsaved note draft');
			fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

			await chooseFromMenu('Manage Rust from zero', 'Category and description');
			expect((await screen.findByLabelText('Description') as HTMLTextAreaElement).value).toBe('Unsaved description draft');
			fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
		} finally {
			listNotes.mockRestore();
		}
	});

	it('does not offer module completion while study history is loading or failed', async () => {
		const studyState = vi.spyOn(transport, 'studyState').mockReturnValue(new Promise(() => {}));
		try {
			const { client } = renderApp('/course/rust', { catalog });
			await screen.findByRole('heading', { level: 1, name: 'Rust from zero' });
			act(() => { void client.resetQueries({ queryKey: keys.recent }); });
			await screen.findByText('Loading your progress…');
			expect(screen.queryByRole('button', { name: 'Actions for “Basics”' })).toBeNull();

			studyState.mockRejectedValueOnce(new Error('offline'));
			await act(async () => { await client.resetQueries({ queryKey: keys.recent }); });
			expect(await screen.findByText('Could not load your progress in this course.')).toBeTruthy();
			expect(screen.queryByRole('button', { name: 'Actions for “Basics”' })).toBeNull();

			studyState.mockResolvedValue({ items: [], nextCursor: 'more' });
			await act(async () => { await client.resetQueries({ queryKey: keys.recent }); });
			expect(await screen.findByRole('link', { name: /^Start course/ })).toBeTruthy();
			expect(screen.queryByRole('button', { name: 'Actions for “Basics”' })).toBeNull();

			// Refetching a changed truncated history must keep the truncation guard active (N10).
			studyState.mockResolvedValue({ items: [{ mediaId: 'own.mp4', positionSeconds: 0, completed: true, updatedAt: 5, recorded: true }], nextCursor: 'more' });
			await act(async () => { await client.refetchQueries({ queryKey: keys.recent }); });
			expect(screen.queryByRole('button', { name: 'Actions for “Basics”' })).toBeNull();
		} finally {
			studyState.mockRestore();
		}
	});

	it('ignores uncompleted zero-position rows when deciding whether a course was started', async () => {
		renderApp('/course/rust', {
			catalog,
			recent: [{ mediaId: 'borrow.mp4', positionSeconds: 0, completed: false, updatedAt: 99, recorded: true }]
		});
		expect(await screen.findByRole('link', { name: /^Start course/ })).toBeTruthy();
		expect(screen.queryByRole('link', { name: /^Continue/ })).toBeNull();
	});

	it('hides pending-deleted notes and cards from course tabs and counts', async () => {
		setDeleteOwner(admin.userId);
		vi.spyOn(transport, 'listNotes').mockResolvedValue([{ noteId: 'n1', mediaId: 'own.mp4', positionSeconds: 10, content: 'Pending note', createdAt: 1, updatedAt: 1 }]);
		vi.spyOn(transport, 'listFlashcards').mockResolvedValue([{ cardId: 'c1', mediaId: 'own.mp4', positionSeconds: 10, front: 'Pending card', back: 'Answer', intervalDays: 0, nextDue: 1, createdAt: 1, updatedAt: 1 }]);
		try {
			renderApp('/course/rust', { catalog });
			const notesTab = await screen.findByRole('tab', { name: /^Notes/ });
			const cardsTab = await screen.findByRole('tab', { name: /^Cards/ });
			await waitFor(() => expect(notesTab.textContent).toContain('1'));
			await waitFor(() => expect(cardsTab.textContent).toContain('1'));
			act(() => {
				deleteWithUndo({ ids: ['n1', 'c1'], text: 'Deleted', failureText: 'Failed', commit: () => Promise.resolve() });
			});
			await waitFor(() => expect(notesTab.textContent).toContain('0'));
			await waitFor(() => expect(cardsTab.textContent).toContain('0'));
			await act(() => flushDeletes());
		} finally {
			setDeleteOwner(null);
			vi.restoreAllMocks();
		}
	});

	it('clears text reading positions, flushes pending deletes, and invalidates queries when reset fails partially', async () => {
		const scope = playerPreferencesScope('http', admin.userId)!;
		const prefs = createDefaultPlayerPreferences();
		prefs.lessons[lessonPreferenceKey('rust', 'rust/Ownership')] = { textPercent: 60, subtitleId: 'sub-1' };
		writePlayerPreferences(localStorage, scope, prefs);

		const setCompleted = vi.spyOn(transport, 'setCompleted').mockResolvedValue({ mediaId: 'own.mp4', positionSeconds: 0, completed: false, updatedAt: 10, recorded: true });
		const recordPosition = vi.spyOn(transport, 'recordPosition').mockRejectedValue(new Error('network blip'));
		const listNotes = vi.spyOn(transport, 'listNotes').mockResolvedValue([{ noteId: 'n1', mediaId: 'own.mp4', positionSeconds: 5, content: 'A note', createdAt: 1, updatedAt: 1 }]);
		const deleteNote = vi.spyOn(transport, 'deleteNote').mockResolvedValue(undefined);
		setDeleteOwner(admin.userId);
		try {
			const { client } = renderApp('/course/rust', {
				catalog,
				recent: [
					{ mediaId: 'borrow.mp4', positionSeconds: 70, completed: false, updatedAt: 2, recorded: true },
					{ mediaId: 'own.mp4', positionSeconds: 0, completed: true, updatedAt: 1, recorded: true }
				]
			});
			const invalidate = vi.spyOn(client, 'invalidateQueries');
			await screen.findByRole('heading', { level: 1, name: 'Rust from zero' });
			await chooseFromMenu('Manage Rust from zero', 'Reset course progress');
			const dialog = await screen.findByRole('alertdialog');
			fireEvent.click(within(dialog).getByRole('checkbox', { name: '1 note' }));
			fireEvent.click(within(dialog).getByRole('button', { name: 'Reset progress' }));
			expect(await within(dialog).findByRole('alert')).toBeTruthy();
			expect(invalidate).toHaveBeenCalledWith({ queryKey: keys.recent });
			expect(invalidate).toHaveBeenCalledWith({ queryKey: ['notes'] });

			// Now succeed without error so textPercent is cleared.
			recordPosition.mockResolvedValue({ mediaId: 'borrow.mp4', positionSeconds: 0, completed: false, updatedAt: 10, recorded: true });
			fireEvent.click(within(dialog).getByRole('button', { name: 'Reset progress' }));
			await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
			const after = readPlayerPreferences(localStorage, scope);
			expect(after.lessons[lessonPreferenceKey('rust', 'rust/Ownership')]).toEqual({ subtitleId: 'sub-1' });
			expect(deleteNote).toHaveBeenCalledWith('n1');
		} finally {
			localStorage.clear();
			setDeleteOwner(null);
			setCompleted.mockRestore();
			recordPosition.mockRestore();
			listNotes.mockRestore();
			deleteNote.mockRestore();
		}
	});
});
