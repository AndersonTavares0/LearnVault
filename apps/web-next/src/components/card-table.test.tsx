import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLocale } from '@/lib/i18n';
import { studyDrafts } from '@/components/player/study-drafts';
import { transport, type Catalog, type Flashcard } from '@/lib/transport';
import { flushDeletes, setDeleteOwner } from '@/lib/undo';
import { chooseOption } from '@/test/choose-option';
import { renderApp } from '@/test/render-app';

const lesson = (id: string, title: string) => ({ title, path: `c/${id}`, role: 'lesson' as const, files: [{ name: `${id}.mp4`, path: `c/${id}.mp4`, size: 1, mediaId: id, kind: 'media', availability: 'available' }], looseFiles: [], children: [] });
const catalog: Catalog = { complete: true, looseFiles: [], nodes: [
	{ title: 'Rust', path: 'c', role: 'course', courseId: 'rust', files: [], looseFiles: [], children: [lesson('own', 'Ownership')] },
	{ title: 'Go', path: 'g', role: 'course', courseId: 'go', files: [], looseFiles: [], children: [lesson('chan', 'Channels')] }
] };
const card = (cardId: string, mediaId: string, front = `front ${cardId}`): Flashcard => ({ cardId, mediaId, positionSeconds: null, front, back: `back ${cardId}`, intervalDays: 0, nextDue: 1, createdAt: 1, updatedAt: 1 });

beforeEach(() => {
	vi.spyOn(transport, 'listFlashcardReviews').mockResolvedValue({ items: [], total: 0 });
	vi.spyOn(transport, 'dueFlashcardCount').mockResolvedValue(3);
	vi.spyOn(transport, 'listFlashcards').mockResolvedValue([card('a', 'own'), card('b', 'own', 'Closure {{c1::here}}'), card('c', 'chan')]);
});
afterEach(() => {
	setDeleteOwner(null);
	setLocale('en');
	studyDrafts.set({ owner: null, values: {} });
	cleanup();
	vi.restoreAllMocks();
});

describe('all cards table', () => {
	it('searches, filters by deck and edits the selected card with the existing mutations', async () => {
		const update = vi.spyOn(transport, 'updateFlashcard').mockResolvedValue({ ...card('a', 'own'), front: 'front edited' });
		renderApp('/review', { catalog });
		const table = await screen.findByRole('table', { name: 'All cards' });
		expect(within(table).getAllByRole('row')).toHaveLength(4);
		expect(within(table).getByText('Cloze')).toBeTruthy();
		await chooseOption('Deck', 'Go');
		expect(within(table).getAllByRole('row')).toHaveLength(2);
		await chooseOption('Deck', 'All decks');
		fireEvent.change(screen.getByLabelText('Search cards'), { target: { value: 'back b' } });
		expect(within(table).getAllByRole('row')).toHaveLength(2);
		fireEvent.change(screen.getByLabelText('Search cards'), { target: { value: '' } });
		fireEvent.click(within(table).getByRole('button', { name: 'front a' }));
		const panel = await screen.findByRole('dialog', { name: 'Edit card' });
		fireEvent.change(within(panel).getByLabelText('Front'), { target: { value: 'front edited' } });
		fireEvent.click(within(panel).getByRole('button', { name: 'Save' }));
		await waitFor(() => expect(update).toHaveBeenCalledWith('a', 'front edited', 'back a'));
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
	});

	it('deletes the selected card with an Undo toast', async () => {
		const remove = vi.spyOn(transport, 'deleteFlashcard').mockResolvedValue(undefined);
		renderApp('/review', { catalog });
		await screen.findByRole('table', { name: 'All cards' });
		expect(screen.queryByRole('dialog')).toBeNull();
		fireEvent.click(screen.getByRole('button', { name: 'front a' }));
		fireEvent.click(within(await screen.findByRole('dialog', { name: 'Edit card' })).getByRole('button', { name: 'Delete' }));
		expect(screen.queryByRole('alertdialog')).toBeNull();
		expect(screen.queryByRole('button', { name: 'front a' })).toBeNull();
		expect(remove).not.toHaveBeenCalled();
		fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
		expect(await screen.findByRole('button', { name: 'front a' })).toBeTruthy();

		fireEvent.click(screen.getByRole('button', { name: 'front a' }));
		fireEvent.click(within(await screen.findByRole('dialog', { name: 'Edit card' })).getByRole('button', { name: 'Delete' }));
		await flushDeletes();
		await waitFor(() => expect(remove).toHaveBeenCalledWith('a'));
	});

	it('lists under Due every card a review would queue, new ones included, and hides empty states', async () => {
		vi.mocked(transport.listFlashcards).mockResolvedValue([card('a', 'own'), card('b', 'own'), { ...card('c', 'chan'), intervalDays: 25, nextDue: Math.floor(Date.now() / 1000) + 9e5 }, { ...card('d', 'chan'), suspended: true }]);
		renderApp('/review', { catalog });
		const table = await screen.findByRole('table', { name: 'All cards' });
		const group = screen.getByRole('group', { name: 'Card state' });
		const rows = () => within(table).getAllByRole('row').length - 1;
		for (const [name, count] of [['Due2', 2], ['New2', 2], ['Scheduled1', 1], ['Mastered1', 1], ['Suspended1', 1], ['All4', 4]] as const) {
			fireEvent.click(within(group).getByRole('button', { name }));
			expect(rows()).toBe(count);
		}
		expect(within(group).queryByRole('button', { name: /^Learning/ })).toBeNull();
	});

	it('shows blanks and Markdown as plain text', async () => {
		vi.mocked(transport.listFlashcards).mockResolvedValue([card('a', 'own', 'The {{c1::stack::hint}} is **fast**')]);
		renderApp('/review', { catalog });
		expect(await screen.findByRole('button', { name: 'The stack is fast' })).toBeTruthy();
	});

	it('does not file a new card graded Good once under Hard', async () => {
		const future = Math.floor(Date.now() / 1000) + 86_400;
		vi.mocked(transport.listFlashcards).mockResolvedValue([
			{ ...card('goodOnce', 'own'), intervalDays: 1, nextDue: future, lapses: 0 },
			{ ...card('hardOnce', 'own'), intervalDays: 0, nextDue: future, lapses: 0 },
			{ ...card('lapsed', 'own'), intervalDays: 2, nextDue: future, lapses: 1 }
		]);
		renderApp('/review', { catalog });
		const group = await screen.findByRole('group', { name: 'Card state' });
		expect(within(group).getByRole('button', { name: 'Hard2' })).toBeTruthy();
		fireEvent.click(within(group).getByRole('button', { name: 'Hard2' }));
		expect(screen.queryByRole('button', { name: 'front goodOnce' })).toBeNull();
		expect(screen.getByRole('button', { name: 'front hardOnce' })).toBeTruthy();
		expect(screen.getByRole('button', { name: 'front lapsed' })).toBeTruthy();
	});

	it('keeps unsaved card edits in card-edit:<id> and reopens the dialog after remount', async () => {
		renderApp('/review', { catalog });
		fireEvent.click(await screen.findByRole('button', { name: 'front a' }));
		const dialog = await screen.findByRole('dialog', { name: 'Edit card' });
		fireEvent.change(within(dialog).getByLabelText('Front'), { target: { value: 'unsaved front' } });
		expect(studyDrafts.get().values['card-edit:a']).toEqual({ front: 'unsaved front', back: 'back a' });

		// Simulate session expiry (unmount) and re-login (remount) as the same user.
		cleanup();
		renderApp('/review', { catalog });
		const reopened = await screen.findByRole('dialog', { name: 'Edit card' });
		expect((within(reopened).getByLabelText('Front') as HTMLTextAreaElement).value).toBe('unsaved front');
		// Reverting to original clears the draft.
		fireEvent.change(within(reopened).getByLabelText('Front'), { target: { value: 'front a' } });
		expect(studyDrafts.get().values['card-edit:a']).toBeUndefined();
	});

	it('sorts by State and Next with aria-sort', async () => {
		const now = Math.floor(Date.now() / 1000);
		vi.mocked(transport.listFlashcards).mockResolvedValue([
			{ ...card('mast', 'own'), intervalDays: 30, nextDue: now + 30 * 86_400 },
			{ ...card('due', 'own'), intervalDays: 2, nextDue: now - 10 },
			{ ...card('sus', 'own'), suspended: true, nextDue: now + 86_400 }
		]);
		renderApp('/review', { catalog });
		const table = await screen.findByRole('table', { name: 'All cards' });
		const stateBtn = within(table).getByRole('button', { name: 'State' });
		const stateTh = stateBtn.closest('th')!;
		expect(stateTh.getAttribute('aria-sort')).toBe('none');

		fireEvent.click(stateBtn);
		expect(stateTh.getAttribute('aria-sort')).toBe('ascending');
		const rowNames = () => within(table).getAllByRole('row').slice(1).map((r) => within(r).getByRole('button').textContent);
		expect(rowNames()).toEqual(['front due', 'front mast', 'front sus']);

		fireEvent.click(stateBtn);
		expect(stateTh.getAttribute('aria-sort')).toBe('descending');
		expect(rowNames()).toEqual(['front sus', 'front mast', 'front due']);

		const nextBtn = within(table).getByRole('button', { name: 'Next' });
		fireEvent.click(nextBtn);
		expect(nextBtn.closest('th')!.getAttribute('aria-sort')).toBe('ascending');
		expect(rowNames()).toEqual(['front due', 'front mast', 'front sus']);
	});

	it('supports bulk selection, Select all N, sequential suspend with failure kept selected, reset confirm, and bulk delete with Undo', async () => {
		const many = Array.from({ length: 22 }, (_, i) => card(`c${i + 1}`, 'own'));
		vi.mocked(transport.listFlashcards).mockResolvedValue(many);
		const suspend = vi.spyOn(transport, 'suspendFlashcard')
			.mockResolvedValueOnce({ ...many[0], suspended: true })
			.mockRejectedValueOnce(new Error('boom'));
		const reset = vi.spyOn(transport, 'resetFlashcard').mockResolvedValue(many[1]);
		const del = vi.spyOn(transport, 'deleteFlashcard').mockResolvedValue(undefined);

		renderApp('/review', { catalog });
		const table = await screen.findByRole('table', { name: 'All cards' });
		fireEvent.click(within(table).getByLabelText('Select page'));
		expect(screen.getByText('20 selected')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Select all 22' }));
		expect(screen.getByText('22 selected')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
		expect(screen.queryByRole('toolbar', { name: 'Selected cards' })).toBeNull();

		// Select 2 cards, suspend: first succeeds, second fails and stays selected.
		fireEvent.click(within(table).getByLabelText('Select front c1'));
		fireEvent.click(within(table).getByLabelText('Select front c2'));
		expect(screen.getByText('2 selected')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Suspend' }));
		await waitFor(() => expect(suspend).toHaveBeenCalledTimes(2));
		expect(await screen.findByRole('alert')).toBeTruthy();
		expect(screen.getByText('1 selected')).toBeTruthy();

		// Reset asks first via confirm dialog.
		fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
		const dialog = await screen.findByRole('alertdialog');
		fireEvent.click(within(dialog).getByRole('button', { name: 'Reset' }));
		await waitFor(() => expect(reset).toHaveBeenCalledWith('c2'));

		// Bulk delete uses Undo toast.
		fireEvent.click(within(table).getByLabelText('Select front c1'));
		fireEvent.click(within(table).getByLabelText('Select front c2'));
		fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
		expect(await screen.findByText('2 cards deleted')).toBeTruthy();
		await flushDeletes();
		await waitFor(() => expect(del).toHaveBeenCalledTimes(2));
	});

	it('sends all remaining bulk deletes immediately with keepalive on pagehide without duplicates', async () => {
		const many = Array.from({ length: 12 }, (_, i) => card(`k${i + 1}`, 'own'));
		vi.mocked(transport.listFlashcards).mockResolvedValue(many);
		const calls: string[] = [];
		const pending = new Map<string, () => void>();
		const del = vi.spyOn(transport, 'deleteFlashcard').mockImplementation((cardId) => new Promise<void>((resolve) => {
			calls.push(cardId);
			pending.set(cardId, resolve);
		}));

		// 1. pagehide while Undo toast is visible sends all 12 at once with keepalive.
		renderApp('/review', { catalog });
		const table = await screen.findByRole('table', { name: 'All cards' });
		fireEvent.click(within(table).getByLabelText('Select page'));
		fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
		expect(await screen.findByText('12 cards deleted')).toBeTruthy();
		window.dispatchEvent(new Event('pagehide'));
		await waitFor(() => expect(del).toHaveBeenCalledTimes(12));
		for (const id of calls) expect(del).toHaveBeenCalledWith(id, { keepalive: true });
		pending.forEach((resolve) => resolve());
		await flushDeletes();

		// 2. pagehide mid-commit sends only the unsent targets, once each.
		cleanup();
		calls.length = 0;
		pending.clear();
		del.mockClear();
		renderApp('/review', { catalog });
		const table2 = await screen.findByRole('table', { name: 'All cards' });
		fireEvent.click(within(table2).getByLabelText('Select page'));
		fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
		expect(await screen.findByText('12 cards deleted')).toBeTruthy();
		const flushed = flushDeletes();
		await waitFor(() => expect(del).toHaveBeenCalledTimes(8));
		window.dispatchEvent(new Event('pagehide'));
		await waitFor(() => expect(del).toHaveBeenCalledTimes(12));
		expect(new Set(calls).size).toBe(12);
		pending.forEach((resolve) => resolve());
		await flushed;
	});
});
