import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { transport, type Flashcard } from '@/lib/transport';
import { CardImportDialog } from './card-import';

const fixedCourse = { title: 'Rust', lessons: [{ mediaId: 'm1', title: 'Intro' }] };
const existing = { cardId: 'x', mediaId: 'm1', positionSeconds: null, front: 'Known', back: 'Answer', intervalDays: 0, nextDue: 1, createdAt: 1, updatedAt: 1 } as Flashcard;

function open(text: string, cards: Flashcard[] = []) {
	render(
		<QueryClientProvider client={new QueryClient()}>
			<CardImportDialog open onOpenChange={() => {}} fixedCourse={fixedCourse} existingCards={cards} />
		</QueryClientProvider>
	);
	fireEvent.click(screen.getByRole('button', { name: 'Paste from Anki' }));
	fireEvent.change(screen.getByLabelText('Paste Anki export or delimited lines'), { target: { value: text } });
	fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
}

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

describe('card import steps', () => {
	it('lets the reader swap the front and back columns before importing', async () => {
		const create = vi.spyOn(transport, 'createFlashcard').mockImplementation(async (mediaId, front, back) => ({ ...existing, cardId: front, mediaId, front, back }));
		open('Answer one\tQuestion one\nAnswer two\tQuestion two');
		expect(screen.getByLabelText('Column 1 becomes')).toHaveProperty('value', 'front');
		fireEvent.change(screen.getByLabelText('Column 1 becomes'), { target: { value: 'back' } });
		// Choosing back for column 1 leaves no front until column 2 takes it.
		expect(screen.getByRole('alert').textContent).toMatch(/front/);
		fireEvent.change(screen.getByLabelText('Column 2 becomes'), { target: { value: 'front' } });
		expect(screen.queryByRole('alert')).toBeNull();
		fireEvent.click(screen.getByRole('button', { name: 'Import 2 cards' }));
		await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
		expect(create).toHaveBeenCalledWith('m1', 'Question one', 'Answer one', null);
		expect(await screen.findByText('2 cards imported.')).toBeTruthy();
	});

	it('marks repeated and empty rows and lets a row be left out', async () => {
		const create = vi.spyOn(transport, 'createFlashcard').mockImplementation(async (mediaId, front, back) => ({ ...existing, cardId: front, mediaId, front, back }));
		open('#separator:tab\nKnown\tAnswer\nFresh\tOne\nOther\tTwo\n\tNo front', [existing]);
		const table = screen.getByLabelText('Import preview');
		expect(within(table).getByText('Already exists')).toBeTruthy();
		expect(within(table).getByText('Error: empty front')).toBeTruthy();
		expect(document.body.textContent).toContain('1 already exist');
		expect(document.body.textContent).toContain('1 with errors');
		fireEvent.click(within(table).getAllByLabelText('Include row')[1]);
		fireEvent.click(screen.getByRole('button', { name: 'Import 1 card' }));
		await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
		expect(create).toHaveBeenCalledWith('m1', 'Other', 'Two', null);
	});

	it('imports repeated rows when asked to', () => {
		open('#separator:tab\nKnown\tAnswer\nFresh\tOne', [existing]);
		expect(screen.getByRole('button', { name: 'Import 1 card' })).toBeTruthy();
		fireEvent.click(screen.getByLabelText('Import anyway'));
		expect(screen.getByRole('button', { name: 'Import 2 cards' })).toBeTruthy();
	});
});
