import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLocale } from '@/lib/i18n';
import { transport, type Catalog, type Flashcard } from '@/lib/transport';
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
	setLocale('en');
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
		fireEvent.change(screen.getByLabelText('Deck'), { target: { value: 'go' } });
		expect(within(table).getAllByRole('row')).toHaveLength(2);
		fireEvent.change(screen.getByLabelText('Deck'), { target: { value: '' } });
		fireEvent.change(screen.getByLabelText('Search cards'), { target: { value: 'back b' } });
		expect(within(table).getAllByRole('row')).toHaveLength(2);
		fireEvent.change(screen.getByLabelText('Search cards'), { target: { value: '' } });
		fireEvent.click(within(table).getByRole('button', { name: 'front a' }));
		const panel = screen.getByRole('complementary', { name: 'Selected card' });
		fireEvent.change(within(panel).getByLabelText('Front'), { target: { value: 'front edited' } });
		fireEvent.click(within(panel).getByRole('button', { name: 'Save' }));
		await waitFor(() => expect(update).toHaveBeenCalledWith('a', 'front edited', 'back a'));
	});

	it('deletes the selected card after confirming', async () => {
		const remove = vi.spyOn(transport, 'deleteFlashcard').mockResolvedValue(undefined);
		renderApp('/review', { catalog });
		await screen.findByRole('table', { name: 'All cards' });
		fireEvent.click(within(screen.getByRole('complementary', { name: 'Selected card' })).getByRole('button', { name: 'Delete' }));
		fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Delete card' }));
		await waitFor(() => expect(remove).toHaveBeenCalledWith('a'));
	});
});
