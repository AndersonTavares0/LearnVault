import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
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
		expect(await screen.findByText(/No results for/)).toBeTruthy();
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
		expect(await screen.findByText(/No results for/)).toBeTruthy();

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
});

describe('lessonModule', () => {
	it('names the folder a lesson sits in, but not the course folder itself', () => {
		expect(lessonModule('Go Course/15 - Containers/M15A01.mp4', 'Go Course')).toBe('15 - Containers');
		expect(lessonModule('Cat/Go.Course-CL/01 Intro.mp4', 'Go Course-CL')).toBe('');
		expect(lessonModule('Intro.mp4', 'Go Course')).toBe('');
	});
});
