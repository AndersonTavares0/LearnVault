import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { transport, type SearchResults } from '@/lib/transport';
import { renderApp } from '@/test/render-app';
import { lessonModule } from './global-search';

const results: SearchResults = {
	notes: [{
		noteId: 'n1',
		mediaId: 'own',
		courseId: 'rust',
		courseTitle: 'Rust',
		lessonPath: 'r/own.mp4',
		lessonTitle: 'Ownership',
		positionSeconds: 75,
		updatedAt: 1_794_200_000,
		snippet: 'the <mark>borrow</mark> checker rules'
	}],
	courses: [{ courseId: 'rust', title: 'Rust' }],
	lessons: [{ courseId: 'rust', courseTitle: 'Rust', mediaId: 'own', path: 'r/own.mp4', title: 'Ownership' }]
};

const searchbox = () => screen.getByRole('combobox', { name: 'Search notes, courses and lessons' });

beforeEach(() => {
	vi.spyOn(transport, 'search').mockResolvedValue(results);
});
afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe('global search', () => {
	it('lists client-side actions for ">" and runs one', async () => {
		const { router } = renderApp('/', {});
		fireEvent.change(searchbox(), { target: { value: '> prog' } });
		expect(await screen.findByRole('group', { name: 'Actions' })).toBeTruthy();
		expect(screen.queryByRole('group', { name: 'Your notes' })).toBeNull();
		fireEvent.keyDown(searchbox(), { key: 'Enter' });
		await waitFor(() => expect(router.state.location.pathname).toBe('/progress'));
	});

	it('narrows the results to a tab and counts the notes', async () => {
		renderApp('/', {});
		fireEvent.change(searchbox(), { target: { value: 'borrow' } });
		await screen.findByRole('group', { name: 'Your notes' });
		const notesTab = screen.getByRole('tab', { name: /^Notes/ });
		expect(notesTab.textContent).toContain('1');
		fireEvent.click(notesTab);
		expect(screen.queryByRole('group', { name: 'Lessons' })).toBeNull();
		expect(screen.getByRole('group', { name: 'Your notes' })).toBeTruthy();
		fireEvent.click(screen.getByRole('tab', { name: /^Transcripts/ }));
		expect(screen.queryByRole('group', { name: 'Your notes' })).toBeNull();
		expect(await screen.findByText(/Nothing for/)).toBeTruthy();
		expect(screen.getByRole('button', { name: 'Search everywhere' })).toBeTruthy();
	});

	it('groups notes, courses and lessons and opens a note at its timestamp', async () => {
		const { router } = renderApp('/', {});
		fireEvent.change(searchbox(), { target: { value: 'borrow' } });

		expect(await screen.findByRole('group', { name: 'Your notes' })).toBeTruthy();
		expect(screen.getByRole('group', { name: 'Courses' })).toBeTruthy();
		expect(screen.getByRole('group', { name: 'Lessons' })).toBeTruthy();
		const highlighted = screen.getByText('borrow');
		expect(highlighted.tagName).toBe('MARK');
		expect(screen.getByText(/checker rules/)).toBeTruthy();

		// Lessons come first, then courses; the first row is already the active one.
		fireEvent.keyDown(searchbox(), { key: 'ArrowDown' });
		fireEvent.keyDown(searchbox(), { key: 'ArrowDown' });
		fireEvent.keyDown(searchbox(), { key: 'Enter' });

		await waitFor(() => expect(router.state.location.pathname).toBe('/course/rust/r%2Fown.mp4'));
		expect(router.state.location.search).toBe('?t=75');
	});

	it('walks the scope tabs with Tab and Shift+Tab while results show', async () => {
		renderApp('/', {});
		fireEvent.change(searchbox(), { target: { value: 'borrow' } });
		await screen.findByRole('group', { name: 'Your notes' });
		const selected = () => screen.getByRole('tab', { selected: true }).textContent;
		expect(selected()).toContain('All');
		fireEvent.keyDown(searchbox(), { key: 'Tab' });
		expect(selected()).toContain('Courses and lessons');
		fireEvent.keyDown(searchbox(), { key: 'Tab', shiftKey: true });
		fireEvent.keyDown(searchbox(), { key: 'Tab', shiftKey: true });
		expect(selected()).toContain('Transcripts');
		expect(document.activeElement).toBe(searchbox());
	});

	it('opens the active result in a new tab with Ctrl+Enter', async () => {
		const open = vi.spyOn(window, 'open').mockReturnValue(null);
		const { router } = renderApp('/', {});
		fireEvent.change(searchbox(), { target: { value: 'borrow' } });
		await screen.findByRole('group', { name: 'Lessons' });
		fireEvent.keyDown(searchbox(), { key: 'Enter', ctrlKey: true });
		expect(open).toHaveBeenCalledWith(expect.stringContaining('#/course/rust/r%2Fown.mp4'), '_blank', 'noopener');
		expect(router.state.location.pathname).toBe('/');
	});

	it('opens course and lesson results from their options', async () => {
		const { router } = renderApp('/', {});
		fireEvent.change(searchbox(), { target: { value: 'own' } });
		const options = await screen.findAllByRole('option');
		fireEvent.click(options.find((option) => option.textContent?.startsWith('RustCourse'))!);
		await waitFor(() => expect(router.state.location.pathname).toBe('/course/rust'));

		fireEvent.change(searchbox(), { target: { value: 'own' } });
		const lessons = await screen.findAllByRole('option');
		fireEvent.click(lessons.find((option) => option.textContent?.startsWith('OwnershipRust · r'))!);
		await waitFor(() => expect(router.state.location.pathname).toBe('/course/rust/r%2Fown.mp4'));
	});

	it('starts backward keyboard navigation at the last result and wraps forward', async () => {
		renderApp('/', {});
		fireEvent.change(searchbox(), { target: { value: 'borrow' } });
		const options = await screen.findAllByRole('option');

		fireEvent.keyDown(searchbox(), { key: 'ArrowUp' });
		expect(searchbox().getAttribute('aria-activedescendant')).toBe(options.at(-1)!.id);
		fireEvent.keyDown(searchbox(), { key: 'ArrowDown' });
		expect(searchbox().getAttribute('aria-activedescendant')).toBe(options[0].id);
	});

	it('lets Tab pass: focus alone does not open the palette, a click does', () => {
		renderApp('/', {});
		act(() => searchbox().focus());
		expect(screen.queryByRole('dialog', { name: 'Search library and study tools' })).toBeNull();
		fireEvent.click(searchbox());
		expect(screen.getByRole('dialog', { name: 'Search library and study tools' })).toBeTruthy();
	});

	it('focuses from / and Ctrl+K and closes on Escape', async () => {
		renderApp('/', {});
		const home = screen.getAllByRole('link', { name: 'My learning' })[0];
		home.focus();
		fireEvent.keyDown(window, { key: '/' });
		expect(document.activeElement).toBe(searchbox());
		fireEvent.keyDown(searchbox(), { key: 'Escape' });
		expect(document.activeElement).toBe(home);

		fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
		expect(document.activeElement).toBe(searchbox());
	});

	it('opens the same palette from the mobile tab bar tab', async () => {
		renderApp('/', {});
		const trigger = screen.getByRole('button', { name: 'Search' });
		fireEvent.click(trigger);
		expect(screen.getByRole('dialog', { name: 'Search library and study tools' })).toBeTruthy();
		expect(document.activeElement).toBe(searchbox());
		fireEvent.change(searchbox(), { target: { value: 'borrow' } });
		expect(await screen.findByRole('group', { name: 'Your notes' })).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: /Close search/ }));
		expect(document.activeElement).toBe(trigger);
		expect((searchbox() as HTMLInputElement).value).toBe('');
	});

	it('shows loading, empty and error states', async () => {
		vi.mocked(transport.search).mockReturnValue(new Promise(() => {}));
		renderApp('/', {});
		fireEvent.change(searchbox(), { target: { value: 'ru' } });
		expect(await screen.findByText('Searching…')).toBeTruthy();
		cleanup();
		vi.mocked(transport.search).mockResolvedValue({ notes: [], courses: [], lessons: [] });
		renderApp('/', {});
		fireEvent.change(searchbox(), { target: { value: 'zz' } });
		expect(await screen.findByText('Nothing for “zz”.')).toBeTruthy();
		expect(screen.getByText('Check the spelling or try one word.')).toBeTruthy();
		expect(screen.getByRole('button', { name: 'Open the library' })).toBeTruthy();

		cleanup();
		vi.mocked(transport.search).mockRejectedValue(new Error('offline'));
		renderApp('/', {});
		fireEvent.change(searchbox(), { target: { value: 'ru' } });
		expect(await screen.findByRole('alert')).toBeTruthy();
	});

	it('does not search before two characters', async () => {
		renderApp('/', {});
		fireEvent.change(searchbox(), { target: { value: 'r' } });
		await waitFor(() => expect(transport.search).not.toHaveBeenCalled());
	});

	it('opens the full-screen phone palette from / when the rail field is hidden', async () => {
		vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false })));
		renderApp('/', {});
		fireEvent.keyDown(window, { key: '/' });
		expect(document.activeElement).toBe(searchbox());
		expect(searchbox().getAttribute('placeholder')).toBe('Search courses, lessons and notes');
	});

	it('returns focus to the tab bar Search tab when the phone palette is dismissed from its close button', async () => {
		renderApp('/', {});
		const tab = screen.getByRole('button', { name: 'Search' });
		tab.focus();
		fireEvent.click(tab);
		expect(document.activeElement).toBe(searchbox());
		fireEvent.keyDown(screen.getByRole('button', { name: /Close search/ }), { key: 'Escape' });
		expect(document.activeElement).toBe(tab);
		expect(searchbox().getAttribute('placeholder')).toBe('Search everything');
	});

	it('keeps Tab inside the phone palette', async () => {
		renderApp('/', {});
		fireEvent.click(screen.getByRole('button', { name: 'Search' }));
		const close = screen.getByRole('button', { name: /Close search/ });
		close.focus();
		fireEvent.keyDown(close, { key: 'Tab' });
		expect(document.activeElement).toBe(searchbox());
		fireEvent.keyDown(searchbox(), { key: 'Tab', shiftKey: true });
		expect(document.activeElement).toBe(close);
	});

	it('renders flashcards and marks groups and scrolls active option into view on ArrowDown', async () => {
		vi.mocked(transport.search).mockResolvedValue({
			...results,
			flashcards: [{
				cardId: 'c1',
				mediaId: 'own',
				courseId: 'rust',
				courseTitle: 'Rust',
				lessonPath: 'r/own.mp4',
				lessonTitle: 'Ownership',
				positionSeconds: 42,
				snippet: 'Question <mark>borrow</mark>'
			}],
			bookmarks: [{
				bookmarkId: 'b1',
				kind: 'pdf',
				mediaId: 'pdf1',
				courseId: 'rust',
				courseTitle: 'Rust',
				lessonPath: 'r/book.pdf',
				lessonTitle: 'Handbook',
				positionSeconds: 7,
				snippet: '<mark>borrow</mark> rules p.7'
			}]
		});
		const scrollSpy = vi.fn();
		Element.prototype.scrollIntoView = scrollSpy;
		renderApp('/', {});
		fireEvent.change(searchbox(), { target: { value: 'borrow' } });
		expect(await screen.findByRole('group', { name: 'Flashcards' })).toBeTruthy();
		expect(screen.getByRole('group', { name: 'Marks' })).toBeTruthy();
		expect(screen.getByText('Handbook · Rust · Page 7')).toBeTruthy();
		fireEvent.keyDown(searchbox(), { key: 'ArrowDown' });
		expect(scrollSpy).toHaveBeenCalledWith({ block: 'nearest' });
	});

	it('matches readable documents by file name client-side and reports capped subtitle search', async () => {
		vi.mocked(transport.search).mockResolvedValue({ notes: [], courses: [], lessons: [] });
		vi.spyOn(transport, 'readMediaSlice').mockResolvedValue({ bytes: new Uint8Array(), total: 0 });
		const subLessons = Array.from({ length: 62 }, (_, index) => ({
			title: `Lesson ${index + 1}`,
			path: `rust/l-${index + 1}`,
			role: 'lesson' as const,
			files: [{ name: `l-${index + 1}.vtt`, path: `rust/l-${index + 1}.vtt`, size: 10, mediaId: `s-${index + 1}`, kind: 'subtitle', availability: 'available' }],
			looseFiles: [],
			children: []
		}));
		const catalog = {
			complete: true,
			looseFiles: [],
			nodes: [{
				title: 'Rust', path: 'rust', role: 'course' as const, courseId: 'rust', files: [],
				looseFiles: [{ name: 'Reading - Borrowing rules.pdf', path: 'rust/Reading - Borrowing rules.pdf', size: 100, mediaId: 'pdf-borrow', kind: 'material', availability: 'available' }],
				children: subLessons
			}]
		};
		const { router } = renderApp('/', { catalog });
		fireEvent.change(searchbox(), { target: { value: 'borrow' } });
		await waitFor(() => expect(screen.queryByText('Searching…')).toBeNull());
		await within(screen.getByRole('listbox')).findByRole('option', { name: /Reading.*Borrowing rules/i });
		expect(screen.getByText('Searched 60 of 62 subtitle files.')).toBeTruthy();

		fireEvent.change(searchbox(), { target: { value: 'unmatched' } });
		const empty = await screen.findByText('No matches for “unmatched” in the content searched.');
		expect(empty.closest('[role="status"]')?.textContent).toContain('Searched 60 of 62 subtitle files.');
		expect(screen.queryByText('Check the spelling or try one word.')).toBeNull();

		fireEvent.change(searchbox(), { target: { value: 'borrow' } });
		await within(screen.getByRole('listbox')).findByRole('option', { name: /Reading.*Borrowing rules/i });
		fireEvent.click(within(screen.getByRole('listbox')).getByRole('option', { name: /Reading.*Borrowing rules/i }));
		await waitFor(() => expect(router.state.location.pathname).toBe('/course/rust/rust%2FReading%20-%20Borrowing%20rules.pdf'));
	});

	it('shows Continue, Recent, Recent searches and Go to before typing and opens Playback settings', async () => {
		localStorage.clear();
		vi.spyOn(transport, 'dueFlashcardCount').mockResolvedValue(7);
		const catalog = {
			complete: true,
			looseFiles: [],
			nodes: [{
				title: 'Rust', path: 'rust', role: 'course' as const, courseId: 'rust', files: [], looseFiles: [],
				children: [
					{ title: 'Ownership', path: 'rust/own', role: 'lesson' as const, files: [{ name: 'own.mp4', path: 'rust/own.mp4', size: 1, mediaId: 'own', kind: 'media', availability: 'available' }], looseFiles: [], children: [] },
					{ title: 'Borrowing', path: 'rust/bor', role: 'lesson' as const, files: [{ name: 'bor.mp4', path: 'rust/bor.mp4', size: 1, mediaId: 'bor', kind: 'media', availability: 'available' }], looseFiles: [], children: [] }
				]
			}]
		};
		const { router } = renderApp('/', {
			catalog,
			recent: [
				{ mediaId: 'own', positionSeconds: 45, completed: false, updatedAt: 2, recorded: true },
				{ mediaId: 'bor', positionSeconds: 60, completed: true, updatedAt: 1, recorded: true }
			]
		});
		fireEvent.click(searchbox());
		expect(await screen.findByRole('group', { name: 'Continue' })).toBeTruthy();
		expect(screen.getByRole('group', { name: 'Recent' })).toBeTruthy();
		expect(screen.getByRole('group', { name: 'Go to' })).toBeTruthy();
		// A finished lesson opens from the beginning, so its row promises no position.
		expect(screen.getByRole('option', { name: /Borrowing/ }).textContent).not.toContain('1:00');
		expect(await screen.findByText('7 due')).toBeTruthy();

		// Enter immediately opens the first row (Continue).
		fireEvent.keyDown(searchbox(), { key: 'Enter' });
		await waitFor(() => expect(router.state.location.pathname).toBe('/course/rust/rust%2Fown'));
		// The lesson finds its own saved position; `?t=` would override a newer one from another device.
		expect(router.state.location.search).toBe('');

		// Opening a search result remembers the query in Recent searches, and Clear removes it.
		await act(async () => { await router.navigate('/'); });
		fireEvent.change(searchbox(), { target: { value: 'borrow' } });
		await waitFor(() => expect(screen.queryByText('Searching…')).toBeNull());
		const options = await within(screen.getByRole('listbox')).findAllByRole('option');
		fireEvent.click(options[0]);
		await act(async () => { await router.navigate('/'); });
		fireEvent.click(searchbox());
		expect(await screen.findByRole('group', { name: 'Recent searches' })).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
		expect(screen.queryByRole('group', { name: 'Recent searches' })).toBeNull();

		// Playback settings action navigates to /settings#playback.
		fireEvent.change(searchbox(), { target: { value: '> playback' } });
		expect(await screen.findByRole('option', { name: /Playback settings/ })).toBeTruthy();
		fireEvent.keyDown(searchbox(), { key: 'Enter' });
		await waitFor(() => expect(`${router.state.location.pathname}${router.state.location.hash}`).toBe('/settings#playback'));
	});

	it('does not open a stale search result on Enter before the debounce settles', async () => {
		const search = vi.spyOn(transport, 'search').mockResolvedValue({
			notes: [],
			courses: [{ courseId: 'rust', title: 'Rust' }],
			lessons: [],
			flashcards: [],
			bookmarks: []
		});
		const { router } = renderApp('/');
		fireEvent.change(searchbox(), { target: { value: 'rust' } });
		expect(await screen.findByRole('option', { name: /Rust/ })).toBeTruthy();
		// Type a new query: Enter must wait for the debounce instead of opening Rust.
		fireEvent.change(searchbox(), { target: { value: 'python' } });
		fireEvent.keyDown(searchbox(), { key: 'Enter' });
		expect(router.state.location.pathname).toBe('/');
		search.mockRestore();
	});

	it('opens the import dialog from the Import course command', async () => {
		vi.spyOn(transport, 'rescan').mockResolvedValue({ discovered: [] });
		const catalog = {
			complete: true,
			looseFiles: [],
			nodes: [{ title: 'Rust', path: 'rust', role: 'course' as const, courseId: 'rust', files: [], looseFiles: [], children: [] }]
		};
		renderApp('/', { catalog });
		fireEvent.change(searchbox(), { target: { value: '> import' } });
		expect(await screen.findByRole('option', { name: /Import course/ })).toBeTruthy();
		fireEvent.keyDown(searchbox(), { key: 'Enter' });
		expect(await screen.findByRole('dialog', { name: 'Import a course' })).toBeTruthy();
	});

	it('labels PDF documents, includes course title on transcript hits, and shows loading on Transcripts tab', async () => {
		vi.mocked(transport.search).mockResolvedValue({ notes: [], courses: [], lessons: [], flashcards: [], bookmarks: [] });
		let resolveSub!: (value: { bytes: Uint8Array; total: number }) => void;
		vi.spyOn(transport, 'readMediaSlice').mockReturnValueOnce(new Promise((resolve) => { resolveSub = resolve; }));
		const catalog = {
			complete: true,
			looseFiles: [],
			nodes: [{
				title: 'Rust Systems', path: 'rust', role: 'course' as const, courseId: 'rust', files: [],
				looseFiles: [{ name: 'Ownership Guide.pdf', path: 'rust/Ownership Guide.pdf', size: 100, mediaId: 'pdf-1', kind: 'material', availability: 'available' }],
				children: [{
					title: 'Intro', path: 'rust/intro', role: 'lesson' as const,
					files: [{ name: 'intro.vtt', path: 'rust/intro.vtt', size: 60, mediaId: 'sub-1', kind: 'subtitle', availability: 'available' }],
					looseFiles: [], children: []
				}]
			}]
		};
		renderApp('/', { catalog });
		fireEvent.change(searchbox(), { target: { value: 'ownership' } });
		await waitFor(() => expect(screen.queryByText('Searching…')).toBeNull());
		const pdfOption = await within(screen.getByRole('listbox')).findByRole('option', { name: /Ownership.*Guide/i });
		expect(pdfOption.textContent).toContain('PDF');
		expect(pdfOption.querySelector('.lucide-file-text')).toBeTruthy();

		// Switch to Transcripts while subtitle fetch is still pending: shows loading instead of empty state.
		fireEvent.click(screen.getByRole('tab', { name: /Transcripts/i }));
		expect(screen.getByText('Searching transcripts…')).toBeTruthy();
		expect(screen.queryByText(/Nothing for/)).toBeNull();

		// Resolve subtitle fetch: transcript hit includes both lesson title and course title.
		const vtt = new TextEncoder().encode('WEBVTT\n\n00:00:04.000 --> 00:00:08.000\nRust ownership guarantees memory safety.\n');
		await act(async () => { resolveSub({ bytes: vtt, total: vtt.length }); });
		const cueOption = await within(screen.getByRole('listbox')).findByRole('option', { name: /guarantees memory safety/i });
		expect(cueOption.textContent).toContain('Intro · Rust Systems');
	});

	it('searches all available subtitle tracks of a lesson, skips missing ones, and labels multi-track hits', async () => {
		vi.mocked(transport.search).mockResolvedValue({ notes: [], courses: [], lessons: [] });
		const enVtt = new TextEncoder().encode('WEBVTT\n\n00:00:05.000 --> 00:00:09.000\nRust lifetimes prevent dangling references.\n');
		const ptVtt = new TextEncoder().encode('WEBVTT\n\n00:00:05.000 --> 00:00:09.000\nEmpréstimo e tempo de vida em Rust.\n');
		const readSlice = vi.spyOn(transport, 'readMediaSlice').mockImplementation(async (file) => {
			if (file.path.endsWith('.pt-BR.vtt')) return { bytes: ptVtt, total: ptVtt.length };
			return { bytes: enVtt, total: enVtt.length };
		});
		const catalog = {
			complete: true,
			looseFiles: [],
			nodes: [{
				title: 'Rust Systems', path: 'rust', role: 'course' as const, courseId: 'rust', files: [], looseFiles: [],
				children: [{
					title: 'Lifetimes', path: 'rust/lifetimes', role: 'lesson' as const,
					files: [
						{ name: 'lifetimes.en.vtt', path: 'rust/lifetimes.en.vtt', size: 60, mediaId: 'sub-en', kind: 'subtitle', availability: 'available' },
						{ name: 'lifetimes.pt-BR.vtt', path: 'rust/lifetimes.pt-BR.vtt', size: 60, mediaId: 'sub-pt', kind: 'subtitle', availability: 'available' },
						{ name: 'lifetimes.es.vtt', path: 'rust/lifetimes.es.vtt', size: 60, mediaId: 'sub-es', kind: 'subtitle', availability: 'missing' }
					],
					looseFiles: [], children: []
				}]
			}]
		};
		renderApp('/', { catalog });
		fireEvent.change(searchbox(), { target: { value: 'empréstimo' } });
		const ptHit = await within(screen.getByRole('listbox')).findByRole('option', { name: /tempo de vida em Rust/i });
		expect(ptHit.textContent).toContain('Lifetimes · Rust Systems · pt-BR');
		// Missing subtitle track is never fetched.
		expect(readSlice).toHaveBeenCalledTimes(2);
		expect(readSlice.mock.calls.map(([file]) => file.path)).toEqual(['rust/lifetimes.en.vtt', 'rust/lifetimes.pt-BR.vtt']);

		// Query matching both tracks at the same timestamp renders both distinct rows with language labels.
		fireEvent.change(searchbox(), { target: { value: 'Rust' } });
		const enHit = await within(screen.getByRole('listbox')).findByRole('option', { name: /dangling references/i });
		expect(enHit.textContent).toContain('Lifetimes · Rust Systems · en');
		expect(within(screen.getByRole('listbox')).getByRole('option', { name: /tempo de vida/i }).textContent).toContain('Lifetimes · Rust Systems · pt-BR');
	});
});

describe('lessonModule', () => {
	it('names the folder a lesson sits in, but not the course folder itself', () => {
		expect(lessonModule('Go Course/15 - Containers/M15A01.mp4', 'Go Course')).toBe('15 - Containers');
		expect(lessonModule('Cat/Go.Course-CL/01 Intro.mp4', 'Go Course-CL')).toBe('');
		expect(lessonModule('Intro.mp4', 'Go Course')).toBe('');
	});
});
