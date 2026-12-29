import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { studyDrafts } from '@/components/player/study-drafts';
import { pomodoro } from '@/lib/pomodoro-store';
import { transport, type Catalog, type MediaBookmark, type PdfAnnotation, type StudyNote } from '@/lib/transport';
import { flushDeletes, setDeleteOwner } from '@/lib/undo';
import { renderApp } from '@/test/render-app';

const catalog: Catalog = {
	complete: true,
	looseFiles: [],
	nodes: [{ title: 'Rust', path: 'r', role: 'course', courseId: 'rust', files: [], looseFiles: [], children: [
		{ title: 'Ownership', path: 'r/own', role: 'lesson', files: [{ name: 'own.mp4', path: 'r/own.mp4', size: 1, mediaId: 'own', kind: 'media', availability: 'available' }], looseFiles: [], children: [] }
	] }]
};
const note = (noteId: string, content: string, mediaId = 'own'): StudyNote => ({ noteId, mediaId, positionSeconds: 75, content, createdAt: 1, updatedAt: 1_794_200_000 });

beforeEach(() => {
	vi.spyOn(transport, 'listNotes').mockResolvedValue([note('n1', 'Borrow checker rules'), note('n2', 'Ação de exemplo')]);
	vi.spyOn(transport, 'listPdfAnnotations').mockResolvedValue([]);
	vi.spyOn(transport, 'listBookmarks').mockResolvedValue([]);
});
afterEach(() => {
	setDeleteOwner(null);
	cleanup();
	studyDrafts.set({ owner: null, values: {} });
	vi.restoreAllMocks();
});

describe('notes', () => {
	it('regroups notes by date, newest first, keeping course to lesson context', async () => {
		const at = (id: string, updatedAt: number): StudyNote => ({ ...note(id, `note ${id}`), updatedAt });
		vi.mocked(transport.listNotes).mockResolvedValue([at('old', new Date(2026, 9, 1, 10).getTime() / 1000), at('new', new Date(2026, 10, 5, 10).getTime() / 1000)]);
		renderApp('/notes?course=rust', { catalog });
		fireEvent.click(await screen.findByRole('button', { name: 'By date' }));
		const days = await screen.findAllByRole('region', { name: /2026/ });
		expect(days).toHaveLength(2);
		expect(within(days[0]).getByText('note new')).toBeTruthy();
		expect(within(days[0]).getByRole('heading', { level: 3, name: 'Rust' })).toBeTruthy();
		expect(within(days[0]).getByRole('heading', { level: 4, name: 'Ownership' })).toBeTruthy();
		expect(within(days[0]).getByRole('link', { name: 'Ownership' }).getAttribute('href')).toBe('/course/rust/r%2Fown');
		expect(within(days[1]).getByText('note old')).toBeTruthy();
	});

	it('exports the notes on screen as a Markdown file and states whether it is filtered or all', async () => {
		const create = vi.fn(() => 'blob:notes');
		vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: create, revokeObjectURL: vi.fn() }));
		const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
		renderApp('/notes', { catalog });
		fireEvent.click(await screen.findByRole('button', { name: 'Export 2 notes as Markdown' }));
		expect(create).toHaveBeenCalledOnce();
		const blob = (create.mock.calls[0] as unknown as [Blob])[0];
		expect(await blob.text()).toContain('## Rust\n\n### Ownership\n\n**1:15**\n\nBorrow checker rules');
		expect(click).toHaveBeenCalled();
		fireEvent.change(screen.getByRole('searchbox', { name: 'Search notes' }), { target: { value: 'Borrow' } });
		expect(screen.getByRole('button', { name: 'Export 1 note as Markdown' })).toBeTruthy();
		expect(screen.getByText('1 of 2 notes')).toBeTruthy();
		vi.unstubAllGlobals();
	});

	it('groups notes by lesson, links to the moment and searches without accents', async () => {
		renderApp('/notes?course=rust', { catalog });
		const lesson = await screen.findByRole('region', { name: 'Ownership' });
		const jump = within(lesson).getAllByRole('link', { name: 'Open Ownership at 1:15' })[0];
		expect(jump.getAttribute('href')).toBe('/course/rust/r%2Fown?t=75');
		// The chip hugs the first text line; an invisible overlay keeps the touch target at 44px.
		expect(jump.className).toContain('after:-inset-y-3');
		expect(jump.className).toContain('focus-visible:ring-');
		expect(within(lesson).getByRole('link', { name: 'Ownership' }).getAttribute('href')).toBe('/course/rust/r%2Fown');
		fireEvent.change(screen.getByRole('searchbox', { name: 'Search notes' }), { target: { value: 'acao' } });
		const mark = document.querySelector('mark');
		expect(mark?.textContent).toBe('Ação');
		expect(mark?.className).toContain('bg-brand-tint');
		expect(screen.queryByText('Borrow checker rules')).toBeNull();
	});

	it('orders a lesson by its timeline and leaves other courses out', async () => {
		const at = (id: string, positionSeconds: number, updatedAt: number, mediaId = 'own'): StudyNote => ({ ...note(id, `note ${id}`, mediaId), positionSeconds, updatedAt });
		vi.mocked(transport.listNotes).mockResolvedValue([at('late', 300, 50), at('early', 10, 40), at('mid', 100, 30), at('oldest', 200, 5), at('lost', 1, 60, 'gone')]);
		renderApp('/notes?course=rust', { catalog });
		const lesson = await screen.findByRole('region', { name: 'Ownership' });
		expect(within(lesson).getAllByRole('listitem').map((item) => within(item).getByText(/^note \w+$/).textContent)).toEqual(['note early', 'note mid', 'note oldest', 'note late']);
		expect(screen.queryByText('note lost')).toBeNull();
	});

	it('starts from every note and filters them by course', async () => {
		const other: Catalog = { ...catalog, nodes: [...catalog.nodes, { title: 'Go', path: 'g', role: 'course', courseId: 'go', files: [], looseFiles: [], children: [
			{ title: 'Channels', path: 'g/ch', role: 'lesson', files: [{ name: 'ch.mp4', path: 'g/ch.mp4', size: 1, mediaId: 'ch', kind: 'media', availability: 'available' }], looseFiles: [], children: [] }
		] }] };
		vi.mocked(transport.listNotes).mockResolvedValue([note('n1', 'Borrow checker rules'), note('n3', 'Goroutines are cheap', 'ch')]);
		renderApp('/notes', { catalog: other });
		expect(await screen.findByRole('heading', { level: 1, name: 'Notes' })).toBeTruthy();
		expect(screen.getByText('Borrow checker rules')).toBeTruthy();
		expect(screen.getByText('Goroutines are cheap')).toBeTruthy();
		expect(screen.queryByText(/No pinned courses/)).toBeNull();
		expect(screen.getByText('2 notes in 2 courses')).toBeTruthy();
		fireEvent.keyDown(screen.getByRole('combobox', { name: 'Filter by course' }), { key: 'ArrowDown' });
		const option = await screen.findByRole('option', { name: 'Go (1)' });
		for (const event of ['pointerDown', 'mouseDown', 'pointerUp', 'mouseUp', 'click'] as const) fireEvent[event](option);
		expect(await screen.findByRole('heading', { level: 1, name: /Go notes/ })).toBeTruthy();
		expect(screen.queryByText('Borrow checker rules')).toBeNull();
	});

	it('edits a note in place', async () => {
		const update = vi.spyOn(transport, 'updateNote').mockImplementation(async (id, content) => ({ ...note(id, content) }));
		renderApp('/notes?course=rust', { catalog });
		fireEvent.click((await screen.findAllByRole('button', { name: 'Edit note' }))[0]);
		fireEvent.change(screen.getByLabelText('Note text'), { target: { value: 'Updated' } });
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		await waitFor(() => expect(update).toHaveBeenCalledWith(expect.any(String), 'Updated'));
	});

	it('keeps the text and says why when an edit is not saved', async () => {
		vi.spyOn(transport, 'updateNote').mockRejectedValue(new Error('Could not reach the server.'));
		renderApp('/notes', { catalog });
		fireEvent.click((await screen.findAllByRole('button', { name: 'Edit note' }))[0]);
		fireEvent.change(screen.getByLabelText('Note text'), { target: { value: 'Updated' } });
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		expect((await screen.findByRole('alert')).textContent).toBe('Could not reach the server.');
		expect((screen.getByLabelText('Note text') as HTMLTextAreaElement).value).toBe('Updated');
	});

	it('deletes a note with an Undo toast instead of a confirm dialog', async () => {
		const remove = vi.spyOn(transport, 'deleteNote').mockResolvedValue(undefined);
		renderApp('/notes?course=rust', { catalog });
		fireEvent.click((await screen.findAllByRole('button', { name: 'Delete note' }))[0]);
		expect(screen.queryByRole('alertdialog')).toBeNull();
		expect(screen.queryByText('Borrow checker rules')).toBeNull();
		expect(remove).not.toHaveBeenCalled();
		fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
		expect(await screen.findByText('Borrow checker rules')).toBeTruthy();
		expect(remove).not.toHaveBeenCalled();

		fireEvent.click(screen.getAllByRole('button', { name: 'Delete note' })[0]);
		expect(screen.queryByText('Borrow checker rules')).toBeNull();
		await flushDeletes();
		await waitFor(() => expect(remove).toHaveBeenCalledWith('n1'));
	});
	it('folds a course group and brings it back', async () => {
		renderApp('/notes', { catalog });
		const section = await screen.findByRole('region', { name: 'Rust' });
		const toggle = within(section).getByRole('button', { name: /Hide/ });
		expect(within(section).getByRole('region', { name: 'Ownership' })).toBeTruthy();
		fireEvent.click(toggle);
		expect(within(section).queryByRole('region', { name: 'Ownership' })).toBeNull();
		fireEvent.click(within(section).getByRole('button', { name: /Show/ }));
		expect(within(section).getByRole('region', { name: 'Ownership' })).toBeTruthy();
	});

	it('shows highlights and timestamps alongside notes, filters by type in the URL, and supports Make a card and Copy', async () => {
		const ann: PdfAnnotation = {
			annotationId: 'a1',
			mediaId: 'own',
			page: 12,
			kind: 'highlight',
			color: 'yellow',
			rects: [],
			quote: 'Lifetimes tie borrows to scopes',
			content: 'Key rule',
			createdAt: 10,
			updatedAt: 1_794_200_100
		};
		const bm: MediaBookmark = {
			bookmarkId: 'b1',
			mediaId: 'own',
			positionSeconds: 95,
			label: 'Stack vs heap diagram',
			createdAt: 1_794_200_200
		};
		vi.mocked(transport.listNotes).mockResolvedValue([note('n1', 'Borrow checker rules')]);
		vi.mocked(transport.listPdfAnnotations).mockResolvedValue([ann]);
		vi.mocked(transport.listBookmarks).mockResolvedValue([bm]);
		const createCard = vi.spyOn(transport, 'createFlashcard').mockResolvedValue({
			cardId: 'c1', mediaId: 'own', positionSeconds: 75, front: 'What enforces rules?', back: 'Borrow checker rules', intervalDays: 0, nextDue: 1, createdAt: 1, updatedAt: 1
		});

		const { router } = renderApp('/notes', { catalog });
		expect(await screen.findByText('1 note, 1 highlight and 1 timestamp in 1 course')).toBeTruthy();
		expect(screen.getByText('Lifetimes tie borrows to scopes')).toBeTruthy();
		expect(screen.getByText('Yellow:')).toBeTruthy();
		expect(screen.getByRole('link', { name: 'Ownership · Page 12' })).toBeTruthy();
		expect(screen.getByText('Stack vs heap diagram')).toBeTruthy();

		// Type filter updates URL and filters items.
		const typeGroup = screen.getByRole('group', { name: 'Item type' });
		fireEvent.click(within(typeGroup).getByRole('button', { name: 'Timestamps1' }));
		expect(router.state.location.search).toContain('type=timestamp');
		expect(screen.getByText('Stack vs heap diagram')).toBeTruthy();
		expect(screen.queryByText('Borrow checker rules')).toBeNull();
		// Timestamps have no Edit button.
		expect(screen.queryByRole('button', { name: /^Edit/ })).toBeNull();

		// Switch back to All, test Make a card (first item is highlight at position 12) and Copy text.
		fireEvent.click(within(typeGroup).getByRole('button', { name: 'All3' }));
		fireEvent.click(screen.getAllByRole('button', { name: 'Make a card' })[0]);
		const dialog = await screen.findByRole('dialog', { name: 'Make a card' });
		expect((within(dialog).getByLabelText('Back') as HTMLTextAreaElement).value).toBe('Lifetimes tie borrows to scopes\n\nKey rule');
		fireEvent.change(within(dialog).getByLabelText('Front'), { target: { value: 'What enforces rules?' } });
		fireEvent.click(within(dialog).getByRole('button', { name: 'Save card' }));
		await waitFor(() => expect(createCard).toHaveBeenCalledWith('own', 'What enforces rules?', 'Lifetimes tie borrows to scopes\n\nKey rule', null));

		fireEvent.click(screen.getAllByRole('button', { name: 'Copy text' })[0]);
		expect(await screen.findByText('Copied')).toBeTruthy();
	});

	it('keeps other sources visible when one fails and discloses the 100-row ceiling', async () => {
		vi.mocked(transport.listNotes).mockResolvedValue([note('n1', 'Still visible')]);
		vi.mocked(transport.listPdfAnnotations).mockRejectedValue(new Error('offline'));
		vi.mocked(transport.listBookmarks).mockResolvedValue(
			Array.from({ length: 100 }, (_, i) => ({
				bookmarkId: `b${i}`,
				mediaId: 'own',
				positionSeconds: i,
				label: `Mark ${i}`,
				createdAt: 1_794_200_000 + i
			}))
		);
		renderApp('/notes', { catalog });
		expect(await screen.findByText('Still visible')).toBeTruthy();
		expect(screen.getByText('Could not load your highlights.')).toBeTruthy();
		expect(screen.getByText(/Showing the 100 most recent timestamps/)).toBeTruthy();
	});
});

describe('Pomodoro menu', () => {
	it('opens from the topbar and starts and pauses the timer', async () => {
		renderApp('/', { catalog });
		fireEvent.click(await screen.findByRole('button', { name: /^Pomodoro:/ }));
		const dialog = await screen.findByRole('dialog', { name: 'Pomodoro' });
		expect(within(dialog).getByRole('group', { name: 'Timer mode' })).toBeTruthy();
		fireEvent.click(within(dialog).getByRole('button', { name: 'Start' }));
		expect(pomodoro.get().status).toBe('running');
		fireEvent.click(within(dialog).getByRole('button', { name: 'Pause' }));
		expect(pomodoro.get().status).toBe('paused');
	});

	it('offers to resume the latest lesson when there are no notes, and the library otherwise', async () => {
		vi.mocked(transport.listNotes).mockResolvedValue([]);
		renderApp('/notes', { catalog, recent: [{ mediaId: 'own', positionSeconds: 30, completed: false, updatedAt: 5, recorded: true }] });
		expect((await screen.findByRole('link', { name: 'Resume Rust' })).getAttribute('href')).not.toContain('?t=');
		cleanup();
		renderApp('/notes', { catalog, recent: [{ mediaId: 'own', positionSeconds: 0, completed: false, updatedAt: 5, recorded: true }] });
		expect((await screen.findByRole('link', { name: 'Browse your library' })).getAttribute('href')).toBe('/library');
		expect(screen.queryByRole('link', { name: /^Resume/ })).toBeNull();
		cleanup();
		renderApp('/notes', { catalog });
		expect((await screen.findByRole('link', { name: 'Browse your library' })).getAttribute('href')).toBe('/library');
		expect(screen.queryByRole('link', { name: /^Resume/ })).toBeNull();
	});

	it('holds the empty state while another source is pending or failed', async () => {
		let resolveNotes!: (items: StudyNote[]) => void;
		vi.mocked(transport.listNotes).mockReturnValueOnce(new Promise((resolve) => { resolveNotes = resolve; }));
		vi.mocked(transport.listBookmarks).mockResolvedValueOnce([]);
		vi.mocked(transport.listPdfAnnotations).mockResolvedValueOnce([]);
		renderApp('/notes', { catalog });
		expect(await screen.findByText('Loading notes…')).toBeTruthy();
		expect(screen.queryByText('No notes yet')).toBeNull();
		resolveNotes([]);
		expect(await screen.findByText('No notes yet')).toBeTruthy();

		cleanup();
		vi.mocked(transport.listNotes).mockRejectedValueOnce(new Error('offline'));
		vi.mocked(transport.listBookmarks).mockResolvedValueOnce([]);
		vi.mocked(transport.listPdfAnnotations).mockResolvedValueOnce([]);
		renderApp('/notes', { catalog });
		expect(await screen.findByText('Could not load your notes.')).toBeTruthy();
		expect(screen.queryByText('No notes yet')).toBeNull();
	});

	it('keeps typed search text in local state when typing rapidly', async () => {
		const { router } = renderApp('/notes', { catalog });
		const box = (await screen.findByRole('searchbox', { name: 'Search notes' })) as HTMLInputElement;
		fireEvent.change(box, { target: { value: 'a' } });
		fireEvent.change(box, { target: { value: 'ac' } });
		fireEvent.change(box, { target: { value: 'acao' } });
		expect(box.value).toBe('acao');
		expect(router.state.location.search).toContain('q=acao');
		expect(screen.queryByText('Borrow checker rules')).toBeNull();
	});

	it('returns focus to the Item actions trigger on phones and keeps inline actions visible on touch', async () => {
		const originalMatchMedia = window.matchMedia;
		window.matchMedia = vi.fn().mockImplementation((query: string) => ({
			matches: false,
			media: query,
			onchange: null,
			addListener: vi.fn(),
			removeListener: vi.fn(),
			addEventListener: vi.fn(),
			removeEventListener: vi.fn(),
			dispatchEvent: vi.fn()
		}));
		try {
			renderApp('/notes?course=rust', { catalog });
			const edit = (await screen.findAllByRole('button', { name: 'Edit note' }))[0];
			expect(edit.parentElement?.className).toContain('touch:opacity-100');
			fireEvent.click(edit);
			fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
			const actions = screen.getAllByRole('button', { name: 'Item actions' })[0];
			expect(document.activeElement).toBe(actions);
		} finally {
			window.matchMedia = originalMatchMedia;
		}
	});
});
