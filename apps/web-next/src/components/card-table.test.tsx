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
});
