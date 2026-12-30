import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { keys } from '@/app/data';
import { Flashcards } from '@/components/player/flashcards';
import { studyDrafts } from '@/components/player/study-drafts';
import { Toaster } from '@/components/ui/toaster';
import { setLocale } from '@/lib/i18n';
import { transport, type Flashcard } from '@/lib/transport';
import { flushDeletes, setDeleteOwner } from '@/lib/undo';
import { admin } from '@/test/render-app';

const card = (cardId: string, overrides: Partial<Flashcard> = {}): Flashcard => ({
	cardId,
	mediaId: 'm1',
	positionSeconds: null,
	front: `front ${cardId}`,
	back: `back ${cardId}`,
	intervalDays: 0,
	nextDue: 1,
	createdAt: 1,
	updatedAt: 1,
	...overrides
});

function renderFlashcards(props: Partial<Parameters<typeof Flashcards>[0]> = {}) {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	client.setQueryData(keys.session, { user: admin, error: '' });
	const view = render(
		<QueryClientProvider client={client}>
			<MemoryRouter>
				<Flashcards mediaId="m1" courseId="c1" {...props} />
				<Toaster />
			</MemoryRouter>
		</QueryClientProvider>
	);
	return { ...view, client };
}

afterEach(() => {
	setDeleteOwner(null);
	setLocale('en');
	studyDrafts.set({ owner: null, values: {} });
	cleanup();
	vi.restoreAllMocks();
});

describe('lesson Flashcards', () => {
	it('excludes suspended cards from lesson review and labels them Suspended', async () => {
		vi.spyOn(transport, 'listFlashcards').mockResolvedValue([
			card('sus', { suspended: true }),
			card('ok')
		]);
		renderFlashcards();
		expect(await screen.findByText('Suspended')).toBeTruthy();
		expect(screen.getByRole('button', { name: 'Review 1 due' })).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Review 1 due' }));
		const review = screen.getByRole('region', { name: 'Review this lesson' });
		expect(within(review).getByText('front ok')).toBeTruthy();
		expect(within(review).queryByText('front sus')).toBeNull();
	});

	it('does not offer review when all due cards are suspended', async () => {
		vi.spyOn(transport, 'listFlashcards').mockResolvedValue([card('sus', { suspended: true })]);
		renderFlashcards();
		expect(await screen.findByText('Suspended')).toBeTruthy();
		expect(screen.queryByRole('button', { name: /Review .* due/ })).toBeNull();
	});

	it('updates and invalidates global flashcard queries when grading or creating a card', async () => {
		const future = Math.floor(Date.now() / 1000) + 86_400;
		vi.spyOn(transport, 'listFlashcards').mockResolvedValue([card('a')]);
		vi.spyOn(transport, 'reviewFlashcard').mockResolvedValue(card('a', { nextDue: future }));
		const { client } = renderFlashcards();
		client.setQueryData(['flashcards', 'all'], [card('a')]);
		fireEvent.click(await screen.findByRole('button', { name: 'Review 1 due' }));
		fireEvent.click(screen.getByRole('button', { name: 'Show answer' }));
		fireEvent.click(screen.getByRole('button', { name: /^Good/ }));
		await waitFor(() => {
			const all = client.getQueryData<Flashcard[]>(['flashcards', 'all']);
			expect(all?.[0]?.nextDue).toBe(future);
		});
	});

	it('offers a new card for review at once, even when it is newer than the last clock tick', async () => {
		const later = Math.floor(Date.now() / 1000) + 5;
		vi.spyOn(transport, 'listFlashcards').mockResolvedValue([]);
		vi.spyOn(transport, 'createFlashcard').mockResolvedValue(card('new', { createdAt: later, nextDue: later }));
		renderFlashcards();
		fireEvent.change(await screen.findByLabelText('Front: question or concept'), { target: { value: 'front new' } });
		fireEvent.change(screen.getByLabelText('Back: answer or explanation'), { target: { value: 'back new' } });
		fireEvent.click(screen.getByRole('button', { name: 'Create card' }));
		expect(await screen.findByRole('button', { name: 'Review 1 due' })).toBeTruthy();
	});

	it('does not make other cards due early because one card has a future creation time', async () => {
		const now = Math.floor(Date.now() / 1000);
		vi.spyOn(transport, 'listFlashcards').mockResolvedValue([
			card('future', { createdAt: now + 86_400, nextDue: now + 86_400 }),
			card('later', { createdAt: 1, nextDue: now + 3_600 })
		]);
		renderFlashcards();
		expect(await screen.findByRole('button', { name: 'Review 1 due' })).toBeTruthy();
		expect(screen.queryByRole('button', { name: 'Review 2 due' })).toBeNull();
	});

	it('moves focus into lesson review and returns it to the form when leaving', async () => {
		vi.spyOn(transport, 'listFlashcards').mockResolvedValue([card('a')]);
		renderFlashcards();
		const reviewButton = await screen.findByRole('button', { name: 'Review 1 due' });
		reviewButton.focus();
		fireEvent.click(reviewButton);
		const show = await screen.findByRole('button', { name: 'Show answer' });
		await waitFor(() => expect(document.activeElement).toBe(show));
		fireEvent.keyDown(show, { key: 'Enter' });
		const review = screen.getByRole('region', { name: 'Review this lesson' });
		const cardBox = within(review).getByText('front a').closest('[tabindex="-1"]');
		await waitFor(() => expect(document.activeElement).toBe(cardBox));
		fireEvent.click(screen.getByRole('button', { name: 'Back to the card form' }));
		const front = await screen.findByLabelText(/Front/);
		await waitFor(() => expect(document.activeElement).toBe(front));
	});

	it('returns focus to the form after grading the last due card with the keyboard', async () => {
		const future = Math.floor(Date.now() / 1000) + 86_400;
		vi.spyOn(transport, 'listFlashcards').mockResolvedValue([card('a')]);
		const grade = vi.spyOn(transport, 'reviewFlashcard').mockResolvedValue(card('a', { nextDue: future }));
		renderFlashcards();
		fireEvent.click(await screen.findByRole('button', { name: 'Review 1 due' }));
		const show = await screen.findByRole('button', { name: 'Show answer' });
		await waitFor(() => expect(document.activeElement).toBe(show));
		fireEvent.keyDown(show, { key: 'Enter' });
		const review = screen.getByRole('region', { name: 'Review this lesson' });
		const cardBox = within(review).getByText('front a').closest('[tabindex="-1"]');
		await waitFor(() => expect(document.activeElement).toBe(cardBox));
		fireEvent.keyDown(document.activeElement!, { key: '3' });
		await waitFor(() => expect(grade).toHaveBeenCalledWith('a', 'good'));
		const front = await screen.findByLabelText(/Front/);
		await waitFor(() => expect(document.activeElement).toBe(front));
	});

	it('moves between card types with arrow keys', async () => {
		vi.spyOn(transport, 'listFlashcards').mockResolvedValue([]);
		renderFlashcards();
		const frontType = await screen.findByRole('radio', { name: 'Front and back' });
		const cloze = screen.getByRole('radio', { name: 'Cloze' });
		expect(frontType.tabIndex).toBe(0);
		expect(cloze.tabIndex).toBe(-1);
		frontType.focus();
		fireEvent.keyDown(frontType, { key: 'ArrowRight' });
		expect(cloze.getAttribute('aria-checked')).toBe('true');
		expect(document.activeElement).toBe(cloze);
		expect(cloze.tabIndex).toBe(0);
		fireEvent.keyDown(cloze, { key: 'ArrowLeft' });
		expect(frontType.getAttribute('aria-checked')).toBe('true');
		expect(document.activeElement).toBe(frontType);
	});

	it('keeps cloze answers hidden in the lesson card list', async () => {
		vi.spyOn(transport, 'listFlashcards').mockResolvedValue([card('cloze', { front: 'The {{c1::mitochondria}} is the powerhouse' })]);
		renderFlashcards();
		const section = await screen.findByRole('region', { name: 'In this lesson' });
		await within(section).findByText(/is the powerhouse/);
		expect(section.textContent).toContain('[…]');
		expect(section.textContent).not.toContain('mitochondria');
	});

	it('focuses Front after creating a card and when cardSeed changes', async () => {
		vi.spyOn(transport, 'listFlashcards').mockResolvedValue([]);
		vi.spyOn(transport, 'createFlashcard').mockResolvedValue(card('n1'));
		const scrollIntoView = vi.fn();
		Element.prototype.scrollIntoView = scrollIntoView;
		const { rerender, client } = renderFlashcards();
		const front = await screen.findByLabelText(/Front/);
		const back = screen.getByLabelText(/Back/);
		fireEvent.change(front, { target: { value: 'Q1' } });
		fireEvent.change(back, { target: { value: 'A1' } });
		const submit = screen.getByRole('button', { name: 'Create card' });
		submit.focus();
		fireEvent.click(submit);
		await waitFor(() => expect(document.activeElement).toBe(front));

		// Make card updates cardSeed: Front gets focus and scrolls into view.
		(document.activeElement as HTMLElement)?.blur();
		rerender(
			<QueryClientProvider client={client}>
				<MemoryRouter>
					<Flashcards mediaId="m1" courseId="c1" cardSeed={{ key: 1, back: 'from note' }} />
					<Toaster />
				</MemoryRouter>
			</QueryClientProvider>
		);
		await waitFor(() => expect(document.activeElement).toBe(front));
		expect(scrollIntoView).toHaveBeenCalled();
	});

	it('deletes a lesson card with Undo toast and updates global cache', async () => {
		setDeleteOwner(admin.userId);
		vi.spyOn(transport, 'listFlashcards').mockResolvedValue([card('c1')]);
		const remove = vi.spyOn(transport, 'deleteFlashcard').mockResolvedValue(undefined);
		const { client } = renderFlashcards();
		client.setQueryData(['flashcards', 'all'], [card('c1')]);
		fireEvent.click(await screen.findByRole('button', { name: /Delete card/ }));
		expect(screen.queryByText('front c1')).toBeNull();
		expect(remove).not.toHaveBeenCalled();
		fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
		expect(await screen.findByText('front c1')).toBeTruthy();

		fireEvent.click(screen.getByRole('button', { name: /Delete card/ }));
		await flushDeletes();
		await waitFor(() => expect(remove).toHaveBeenCalledWith('c1'));
		expect(client.getQueryData<Flashcard[]>(['flashcards', 'all'])).toEqual([]);
	});
});
