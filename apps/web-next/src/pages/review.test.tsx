import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLocale } from '@/lib/i18n';
import { studyDrafts } from '@/components/player/study-drafts';
import { transport, type Catalog, type Flashcard } from '@/lib/transport';
import { flushDeletes, setDeleteOwner } from '@/lib/undo';
import { reviewSessionActive } from '@/lib/review-session';
import { chooseOption } from '@/test/choose-option';
import { renderApp } from '@/test/render-app';

const lesson = (id: string, title: string) => ({ title, path: `c/${id}`, role: 'lesson' as const, files: [{ name: `${id}.mp4`, path: `c/${id}.mp4`, size: 1, mediaId: id, kind: 'media', availability: 'available' }], looseFiles: [], children: [] });
const catalog: Catalog = { complete: true, looseFiles: [], nodes: [
	{ title: 'Rust', path: 'c', role: 'course', courseId: 'rust', files: [], looseFiles: [], children: [lesson('own', 'Ownership')] },
	{ title: 'Go', path: 'g', role: 'course', courseId: 'go', files: [], looseFiles: [], children: [lesson('chan', 'Channels')] }
] };
const card = (cardId: string, mediaId: string, nextDue: number, positionSeconds: number | null = null): Flashcard => ({ cardId, mediaId, positionSeconds, front: `front ${cardId}`, back: `back ${cardId}`, intervalDays: 0, nextDue, createdAt: 1, updatedAt: 1 });
const future = Math.floor(Date.now() / 1000) + 86_400;

beforeEach(() => {
	vi.spyOn(transport, 'listFlashcardReviews').mockResolvedValue({ items: [], total: 0 });
	vi.spyOn(transport, 'dueFlashcardCount').mockResolvedValue(0);
});

afterEach(() => {
	setDeleteOwner(null);
	setLocale('en');
	studyDrafts.set({ owner: null, values: {} });
	cleanup();
	vi.restoreAllMocks();
});

describe('review', () => {
	it('lists one deck per course with what is due, and opens a deck', async () => {
		vi.spyOn(transport, 'listFlashcards').mockResolvedValue([card('a', 'own', 1), card('b', 'own', 2), card('c', 'chan', future)]);
		vi.mocked(transport.dueFlashcardCount).mockResolvedValue(2);
		renderApp('/review', { catalog });
		expect(await screen.findByRole('heading', { name: '2 cards due' })).toBeTruthy();
		expect(screen.getByText('1 deck, about 1 min')).toBeTruthy();
		await screen.findByRole('link', { name: 'Rust' });
		const rows = within(screen.getByRole('list', { name: 'Decks2' })).getAllByRole('listitem');
		// Most due first; one action per deck.
		expect(rows.map((row) => row.textContent)).toEqual([expect.stringMatching(/Rust2 due of 2Review 2$/), expect.stringMatching(/Go1 card · next tomorrow .*Practice$/)]);
		expect(within(rows[0]).getByRole('link', { name: 'Review 2 from Rust' }).getAttribute('href')).toBe('/review?course=rust&start=1');
		expect(within(rows[1]).getByRole('link', { name: 'Practice Go' }).getAttribute('href')).toBe('/review?course=go&practice=1');
		expect(within(rows[1]).getByRole('link', { name: 'Go' }).getAttribute('href')).toBe('/review?course=go');
		expect(screen.getByRole('link', { name: 'Review all 2' }).getAttribute('href')).toBe('/review?course=__all&start=1');
		expect(transport.listFlashcards).toHaveBeenCalledWith();
		cleanup();
		setLocale('pt-BR');
		renderApp('/review', { catalog });
		expect(await screen.findByRole('heading', { name: '2 cartões para hoje' })).toBeTruthy();
		expect(screen.getByRole('link', { name: 'Revisar os 2' })).toBeTruthy();
		expect(screen.getByRole('link', { name: 'Praticar Go' })).toBeTruthy();
		cleanup();
		setLocale('en');
		renderApp('/review?course=rust', { catalog });
		expect(await screen.findByRole('heading', { name: '2 cards due' })).toBeTruthy();
	});

	it('runs one session through every due card across courses and names each origin', async () => {
		vi.spyOn(transport, 'listFlashcards').mockResolvedValue([card('a', 'own', 1), card('b', 'chan', 2), card('c', 'chan', future)]);
		vi.mocked(transport.dueFlashcardCount).mockResolvedValue(2);
		vi.spyOn(transport, 'reviewFlashcard').mockImplementation(async (id) => card(id, id === 'a' ? 'own' : 'chan', future));
		const { router } = renderApp('/review', { catalog });
		fireEvent.click(await screen.findByRole('link', { name: 'Review all 2' }));
		await waitFor(() => expect(router.state.location.search).toBe('?course=__all&start=1'));
		expect(screen.getByRole('heading', { name: 'front a' })).toBeTruthy();
		expect(screen.getByText(/Rust · Ownership/)).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Show answer' }));
		fireEvent.click(screen.getByRole('button', { name: /^Good/ }));
		expect(await screen.findByRole('heading', { name: 'front b' })).toBeTruthy();
		expect(screen.getByText(/Go · Channels/)).toBeTruthy();
	});

	it('runs a session with 4-grade keyboard shortcuts and ends when the due cards are done', async () => {
		vi.spyOn(transport, 'listFlashcards').mockResolvedValue([card('a', 'own', 1), card('b', 'own', 2), card('c', 'own', 3), card('d', 'own', 4)]);
		const review = vi.spyOn(transport, 'reviewFlashcard').mockImplementation(async (id) => card(id, 'own', future));
		renderApp('/review?course=rust', { catalog });
		fireEvent.click(await screen.findByRole('button', { name: 'Start review' }));
		expect(screen.getByRole('heading', { name: 'front a' })).toBeTruthy();
		expect(screen.queryByText('back a')).toBeNull();
		fireEvent.click(screen.getByRole('button', { name: 'Show answer' }));
		expect(screen.getByText('back a')).toBeTruthy();
		// The button that had focus is gone, so the session itself takes focus and 1-4 keep working.
		expect(document.activeElement?.getAttribute('tabindex')).toBe('-1');
		fireEvent.keyDown(document.activeElement!, { key: '3' });
		await waitFor(() => expect(review).toHaveBeenCalledWith('a', 'good'));
		expect(await screen.findByRole('heading', { name: 'front b' })).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Show answer' }));
		fireEvent.keyDown(document.activeElement!, { key: '2' });
		await waitFor(() => expect(review).toHaveBeenCalledWith('b', 'hard'));
		expect(await screen.findByRole('heading', { name: 'front c' })).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Show answer' }));
		fireEvent.keyDown(document.activeElement!, { key: '4' });
		await waitFor(() => expect(review).toHaveBeenCalledWith('c', 'easy'));
		expect(await screen.findByRole('heading', { name: 'front d' })).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Show answer' }));
		fireEvent.click(screen.getByRole('button', { name: /^Again/ }));
		await waitFor(() => expect(review).toHaveBeenCalledWith('d', 'again'));
		// Card graded Again returns at the end of the queue; grading it before nextDue stays local practice.
		expect(await screen.findByText('Again: 1 left')).toBeTruthy();
		expect(screen.getByRole('heading', { name: 'front d' })).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Show answer' }));
		fireEvent.click(screen.getByRole('button', { name: /^Good/ }));
		expect(review).toHaveBeenCalledTimes(4);
		expect(await screen.findByRole('heading', { name: 'Session done' })).toBeTruthy();
		expect(screen.getByText('cards reviewed')).toBeTruthy();
		expect(screen.getByText('75%')).toBeTruthy();
		expect(screen.getByText('1 card comes back in 10 min')).toBeTruthy();
		expect(screen.getByText('Again', { selector: 'li' }).textContent).toBe('Again 1');
		expect(screen.getByText('Easy', { selector: 'li' }).textContent).toBe('Easy 1');
	});

	it('keeps the card available after a failed rating and counts only the successful retry', async () => {
		vi.spyOn(transport, 'listFlashcards').mockResolvedValue([card('a', 'own', 1)]);
		const review = vi.spyOn(transport, 'reviewFlashcard').mockRejectedValueOnce(new Error('internal error')).mockResolvedValueOnce(card('a', 'own', future));
		renderApp('/review?course=rust', { catalog });
		fireEvent.click(await screen.findByRole('button', { name: 'Start review' }));
		fireEvent.click(screen.getByRole('button', { name: 'Show answer' }));
		fireEvent.click(screen.getByRole('button', { name: /^Easy/ }));
		const alert = await screen.findByRole('alert');
		expect(alert.textContent).toContain('This card is still in the session');
		const cardHeading = screen.getByRole('heading', { name: 'front a' });
		expect(cardHeading.compareDocumentPosition(alert) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		const retry = screen.getByRole('button', { name: 'Try again' });
		await waitFor(() => expect(document.activeElement).toBe(retry));
		fireEvent.click(retry);
		await waitFor(() => expect(review).toHaveBeenLastCalledWith('a', 'easy'));
		expect(await screen.findByRole('heading', { name: 'Session done' })).toBeTruthy();
		expect(screen.getByText('Easy', { selector: 'li' }).textContent).toBe('Easy 1');
	});

	it('links a card back to the lesson at the moment it was made', async () => {
		vi.spyOn(transport, 'listFlashcards').mockResolvedValue([card('a', 'own', 1, 125)]);
		renderApp('/review?course=rust', { catalog });
		fireEvent.click(await screen.findByRole('button', { name: 'Start review' }));
		fireEvent.click(screen.getByRole('button', { name: 'Show answer' }));
		const link = await screen.findByRole('link', { name: /Ownership at 2:05/ });
		expect(link.getAttribute('href')).toBe('/course/rust/c%2Fown?t=125');
	});

	it('hides courses without cards until asked', async () => {
		vi.spyOn(transport, 'listFlashcards').mockResolvedValue([card('a', 'own', 1)]);
		renderApp('/review', { catalog });
		expect(await screen.findByRole('link', { name: /^Rust/ })).toBeTruthy();
		expect(screen.queryByRole('link', { name: 'Go' })).toBeNull();
		fireEvent.click(screen.getByRole('button', { name: 'Show 1 course without cards' }));
		expect(screen.getByRole('link', { name: 'Go' }).getAttribute('href')).toBe('/course/go');
	});

	it('explains how to make cards when there are none, and is in the navigation', async () => {
		vi.spyOn(transport, 'listFlashcards').mockResolvedValue([]);
		renderApp('/review', { catalog });
		expect(await screen.findByRole('heading', { name: 'No cards yet' })).toBeTruthy();
		expect(screen.getAllByRole('link', { name: 'Review' })[0].getAttribute('href')).toBe('/review');
	});

	it('shows the due count from the server instead of summing every card', async () => {
		vi.spyOn(transport, 'listFlashcards').mockResolvedValue([card('a', 'own', 1)]);
		vi.mocked(transport.dueFlashcardCount).mockResolvedValue(4);
		renderApp('/review', { catalog });
		expect(await screen.findByRole('heading', { name: '4 cards due' })).toBeTruthy();
		expect(screen.getByRole('link', { name: 'Review all 4' })).toBeTruthy();
	});

	it('shows the compact review history of the card on screen', async () => {
		vi.spyOn(transport, 'listFlashcards').mockResolvedValue([card('a', 'own', 1)]);
		vi.mocked(transport.listFlashcardReviews).mockResolvedValue({
			items: [
				{ reviewId: 2, cardId: 'a', rating: 'again', previousIntervalDays: 1, nextDue: future, reviewedAt: 1_760_000_000 },
				{ reviewId: 1, cardId: 'a', rating: 'good', previousIntervalDays: 0, nextDue: 1_760_086_400, reviewedAt: 1_759_900_000 }
			],
			total: 3
		});
		renderApp('/review?course=rust', { catalog });
		fireEvent.click(await screen.findByRole('button', { name: 'Start review' }));
		expect(await screen.findByText('Seen 3 times')).toBeTruthy();
		expect(screen.getByText(/last time .*, rated Again/)).toBeTruthy();
		expect(transport.listFlashcardReviews).toHaveBeenCalledWith('a', 8);
	});

	it('explains an empty history and surfaces a history error', async () => {
		vi.spyOn(transport, 'listFlashcards').mockResolvedValue([card('a', 'own', 1)]);
		renderApp('/review?course=rust', { catalog });
		fireEvent.click(await screen.findByRole('button', { name: 'Start review' }));
		expect(await screen.findByText('This card has not been reviewed yet.')).toBeTruthy();
		cleanup();

		vi.mocked(transport.listFlashcardReviews).mockRejectedValue(new Error('history offline'));
		renderApp('/review?course=rust', { catalog });
		fireEvent.click(await screen.findByRole('button', { name: 'Start review' }));
		expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'history offline');
	});

	it('lets the learner browse, filter, edit and delete cards inside a deck', async () => {
		vi.spyOn(transport, 'listFlashcards').mockResolvedValue([card('a', 'own', 1), card('c', 'own', future)]);
		const update = vi.spyOn(transport, 'updateFlashcard').mockResolvedValue({ ...card('a', 'own', 1), front: 'front updated', back: 'back updated' });
		const remove = vi.spyOn(transport, 'deleteFlashcard').mockResolvedValue(undefined);
		renderApp('/review?course=rust', { catalog });
		expect(await screen.findByRole('button', { name: 'front a' })).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: /^Due/ }));
		expect(screen.queryByRole('button', { name: 'front c' })).toBeNull();
		fireEvent.click(screen.getByRole('button', { name: 'front a' }));
		fireEvent.change(await screen.findByLabelText('Front'), { target: { value: 'front updated' } });
		fireEvent.change(screen.getByLabelText('Back'), { target: { value: 'back updated' } });
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		await waitFor(() => expect(update).toHaveBeenCalledWith('a', 'front updated', 'back updated'));
		fireEvent.click(await screen.findByRole('button', { name: 'front updated' }));
		fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
		expect(screen.queryByRole('alertdialog')).toBeNull();
		await flushDeletes();
		await waitFor(() => expect(remove).toHaveBeenCalledWith('a'));
	});

	it('renders Markdown and Cloze cards safely in review and hides redundant auto-cloze back', async () => {
		const clozeCard: Flashcard = {
			cardId: 'clz',
			mediaId: 'own',
			positionSeconds: null,
			front: 'The {{c1::mitochondria}} makes **ATP**.',
			back: 'mitochondria',
			intervalDays: 0,
			nextDue: 1,
			createdAt: 1,
			updatedAt: 1
		};
		const mdCard: Flashcard = {
			cardId: 'md',
			mediaId: 'own',
			positionSeconds: null,
			front: 'What does `Drop` do?',
			back: 'Runs **cleanup** automatically.',
			intervalDays: 0,
			nextDue: 2,
			createdAt: 1,
			updatedAt: 1
		};
		vi.spyOn(transport, 'listFlashcards').mockResolvedValue([clozeCard, mdCard]);
		vi.spyOn(transport, 'reviewFlashcard').mockResolvedValue({ ...clozeCard, nextDue: future });
		renderApp('/review?course=rust', { catalog });
		fireEvent.click(await screen.findByRole('button', { name: 'Start review' }));

		expect(screen.getByText('[…]')).toBeTruthy();
		expect(screen.queryByText('mitochondria')).toBeNull();
		fireEvent.click(screen.getByRole('button', { name: 'Show answer' }));
		const revealedCloze = screen.getByText('mitochondria');
		expect(revealedCloze.closest('mark')).toBeTruthy();
		expect(screen.getByText('ATP').className).toContain('font-bold');
		// Auto-generated cloze back matches the inline cloze answer, so it is not duplicated below.
		expect(screen.getAllByText('mitochondria')).toHaveLength(1);

		fireEvent.click(screen.getByRole('button', { name: /^Good/ }));
		expect(await screen.findByText('Drop')).toBeTruthy();
		expect(screen.getByText('Drop').tagName).toBe('CODE');
		fireEvent.click(screen.getByRole('button', { name: 'Show answer' }));
		expect(screen.getByText('cleanup').className).toContain('font-bold');
	});

	it('imports multi-line Anki cards with duplicate detection and empty-state import', async () => {
		vi.spyOn(transport, 'listFlashcards').mockResolvedValue([]);
		vi.mocked(transport.dueFlashcardCount).mockResolvedValueOnce(0).mockResolvedValue(2);
		const create = vi.spyOn(transport, 'createFlashcard').mockImplementation(async (mediaId, front, back) => ({
			cardId: `new-${front}`,
			mediaId,
			positionSeconds: null,
			front,
			back,
			intervalDays: 0,
			nextDue: 1,
			createdAt: 1,
			updatedAt: 1
		}));
		renderApp('/review', { catalog });
		fireEvent.click(await screen.findByRole('button', { name: /Import from Anki/ }));
		fireEvent.click(screen.getByRole('button', { name: 'Paste from Anki' }));
		fireEvent.change(screen.getByLabelText('Paste Anki export or delimited lines'), {
			target: { value: '#separator:comma\n"Line 1\nLine 2","Back 1"\n"Question 2","Back 2"' }
		});
		fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
		expect(screen.getByText(/Anki TSV/)).toBeTruthy();
		await chooseOption('Course for imported cards', 'Rust');
		expect(screen.getByLabelText('Import preview')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Import 2 cards' }));
		await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
		expect(await screen.findByText('2 cards imported.')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Done' }));
		expect(await screen.findByRole('heading', { name: '2 cards due' })).toBeTruthy();
	});

	it('detects duplicates in a deck import and supports Stage filters and Cloze badges', async () => {
		const existing = [
			{ ...card('a', 'own', 1), front: 'What is RAII?', back: 'Resource Acquisition' },
			{ ...card('b', 'own', future), intervalDays: 25, front: '{{c1::Ownership}} rules', back: 'Ownership' }
		];
		vi.spyOn(transport, 'listFlashcards').mockResolvedValue(existing);
		const create = vi.spyOn(transport, 'createFlashcard').mockResolvedValue({
			...card('c', 'own', 1),
			front: 'Borrow checker',
			back: 'Enforces aliasing XOR mutability'
		});
		renderApp('/review?course=rust', { catalog });
		expect(await screen.findByRole('cell', { name: 'Cloze' })).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: /^Mastered/ }));
		expect(screen.queryByText('What is RAII?')).toBeNull();
		expect(screen.getByText('Ownership rules')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: /^New\d/ }));
		expect(screen.getByText('What is RAII?')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: /^All\d/ }));

		fireEvent.click(screen.getByRole('button', { name: 'Import cards' }));
		fireEvent.click(screen.getByRole('button', { name: 'Paste from Anki' }));
		fireEvent.change(screen.getByLabelText('Paste Anki export or delimited lines'), {
			target: { value: 'What is   RAII?\tResource Acquisition\nBorrow checker\tEnforces aliasing XOR mutability' }
		});
		fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
		expect(screen.getByText('Already exists')).toBeTruthy();
		expect(document.body.textContent).toContain('1 already exist');
		fireEvent.click(screen.getByRole('button', { name: 'Import 1 card' }));
		await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
		expect(create).toHaveBeenCalledWith('own', 'Borrow checker', 'Enforces aliasing XOR mutability', null);
	});

	it('supports reverse mode, inline E quick-edit, shortcuts legend, Space-on-Close, and re-studying missed cards', async () => {
		vi.spyOn(transport, 'listFlashcards').mockResolvedValue([card('a', 'own', 1), card('b', 'own', 2)]);
		const update = vi.spyOn(transport, 'updateFlashcard').mockResolvedValue({
			...card('a', 'own', 1),
			front: 'front a fixed',
			back: 'back a fixed'
		});
		vi.spyOn(transport, 'reviewFlashcard').mockImplementation(async (id) => ({
			...card(id, 'own', future),
			front: id === 'a' ? 'front a fixed' : `front ${id}`,
			back: id === 'a' ? 'back a fixed' : `back ${id}`
		}));
		renderApp('/review?course=rust', { catalog });

		// Enable reverse mode in Study controls.
		fireEvent.click(await screen.findByRole('switch', { name: 'Show the back first' }));
		fireEvent.click(screen.getByRole('button', { name: 'Start review' }));

		// Reversed: back appears as heading first.
		expect(screen.getByRole('heading', { name: 'back a' })).toBeTruthy();

		// Press Space while Close button is focused -> closes instead of revealing.
		const closeBtn = screen.getByRole('button', { name: 'Leave review' });
		closeBtn.focus();
		fireEvent.keyDown(closeBtn, { key: ' ' });
		fireEvent.click(closeBtn);
		expect(await screen.findByRole('button', { name: 'Start review' })).toBeTruthy();

		// Turn reverse off and test E quick-edit + ? legend + missed cards re-study.
		fireEvent.click(screen.getByRole('switch', { name: 'Show the back first' }));
		fireEvent.click(screen.getByRole('button', { name: 'Start review' }));
		expect(screen.getByRole('heading', { name: 'front a' })).toBeTruthy();

		fireEvent.keyDown(screen.getByRole('button', { name: 'Show answer' }).closest('[tabindex="-1"]')!, { key: '?' });
		expect(screen.getByRole('region', { name: 'Keyboard shortcuts' })).toBeTruthy();

		fireEvent.keyDown(screen.getByRole('button', { name: 'Show answer' }).closest('[tabindex="-1"]')!, { key: 'e' });
		const frontInput = screen.getByLabelText('Front');
		// Typing 1 or Space inside quick edit must not grade or reveal.
		fireEvent.keyDown(frontInput, { key: '1' });
		fireEvent.keyDown(frontInput, { key: ' ' });
		fireEvent.change(frontInput, { target: { value: 'front a fixed' } });
		fireEvent.change(screen.getByLabelText('Back'), { target: { value: 'back a fixed' } });
		fireEvent.click(screen.getByRole('button', { name: 'Save card' }));
		await waitFor(() => expect(update).toHaveBeenCalledWith('a', 'front a fixed', 'back a fixed'));
		expect(await screen.findByRole('heading', { name: 'front a fixed' })).toBeTruthy();

		// Rate first card Again, second card Good.
		fireEvent.click(screen.getByRole('button', { name: 'Show answer' }));
		fireEvent.click(screen.getByRole('button', { name: /^Again/ }));
		expect(await screen.findByRole('heading', { name: 'front b' })).toBeTruthy();
		// Pressing Space on the card heading (not a button) still reveals the answer.
		fireEvent.keyDown(screen.getByRole('heading', { name: 'front b' }), { key: ' ' });
		expect(screen.getByText('back b')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: /^Good/ }));

		// Missed card returns at the end of the session until graded other than Again.
		expect(await screen.findByText('Again: 1 left')).toBeTruthy();
		expect(screen.getByRole('heading', { name: 'front a fixed' })).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Show answer' }));
		fireEvent.click(screen.getByRole('button', { name: /^Good/ }));

		expect(await screen.findByRole('heading', { name: 'Session done' })).toBeTruthy();
		const restudy = screen.getByRole('button', { name: 'Practice the 1 I missed' });
		fireEvent.click(restudy);
		expect(await screen.findByRole('heading', { name: 'front a fixed' })).toBeTruthy();
	});

	it('runs a session as a focus layout: counters, the lesson note after revealing, and the shell chrome hidden', async () => {
		vi.spyOn(transport, 'listFlashcards').mockResolvedValue([card('a', 'own', 1), card('b', 'own', 2)]);
		vi.spyOn(transport, 'listNotes').mockResolvedValue([{ noteId: 'n1', mediaId: 'own', positionSeconds: 5, content: 'One writer or many readers', createdAt: 1, updatedAt: 1 }]);
		renderApp('/review?course=rust', { catalog });
		fireEvent.click(await screen.findByRole('button', { name: 'Start review' }));
		expect(reviewSessionActive.get()).toBe(true);
		expect(screen.getByText('1 of 2')).toBeTruthy();
		expect(screen.getByText('2 new')).toBeTruthy();
		expect(screen.getByText('0 to review')).toBeTruthy();
		expect(screen.queryByText('One writer or many readers')).toBeNull();
		fireEvent.click(screen.getByRole('button', { name: 'Show answer' }));
		expect(await screen.findByText('Your note on this lesson')).toBeTruthy();
		expect(screen.getByText('One writer or many readers')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Leave review' }));
		expect(reviewSessionActive.get()).toBe(false);
	});

	it('starts a practice session from a deck link without touching the schedule', async () => {
		vi.spyOn(transport, 'listFlashcards').mockResolvedValue([card('a', 'own', future)]);
		const review = vi.spyOn(transport, 'reviewFlashcard');
		renderApp('/review?course=rust&practice=1', { catalog });
		expect(await screen.findByRole('heading', { name: 'front a' })).toBeTruthy();
		expect(screen.getByText(/practice, schedule unchanged/)).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Show answer' }));
		fireEvent.click(screen.getByRole('button', { name: 'Got it' }));
		expect(await screen.findByRole('heading', { name: 'Session done' })).toBeTruthy();
		expect(review).not.toHaveBeenCalled();
	});

	it('explains an empty queue with when the next card returns', async () => {
		vi.spyOn(transport, 'listFlashcards').mockResolvedValue([card('a', 'own', future)]);
		renderApp('/review', { catalog });
		expect(await screen.findByRole('heading', { name: 'Nothing due right now' })).toBeTruthy();
		expect(screen.getByText(/The next one is due tomorrow/)).toBeTruthy();
		expect(screen.getByRole('link', { name: 'Practice all decks' }).getAttribute('href')).toBe('/review?course=__all&practice=1');
		expect(screen.queryByRole('link', { name: /^Review all/ })).toBeNull();
	});

	it('creates a card in a deck and splits multi-cloze Anki imports with preview', async () => {
		vi.spyOn(transport, 'listFlashcards').mockResolvedValue([card('a', 'own', 1)]);
		const create = vi.spyOn(transport, 'createFlashcard').mockImplementation(async (mediaId, front, back) => ({
			cardId: `created-${front.slice(0, 8)}`,
			mediaId,
			positionSeconds: null,
			front,
			back,
			intervalDays: 0,
			nextDue: Math.floor(Date.now() / 1000),
			createdAt: Math.floor(Date.now() / 1000),
			updatedAt: Math.floor(Date.now() / 1000)
		}));
		renderApp('/review?course=rust', { catalog });
		fireEvent.click(await screen.findByRole('button', { name: 'New card' }));
		fireEvent.change(await screen.findByLabelText('Front'), { target: { value: 'What is **Drop**?' } });
		fireEvent.change(screen.getByLabelText('Back'), { target: { value: 'Deterministic cleanup' } });
		expect(screen.getByText('Live preview')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Save card' }));
		await waitFor(() => expect(create).toHaveBeenCalledWith('own', 'What is **Drop**?', 'Deterministic cleanup', null));
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

		// Multi-cloze paste preview expands into two cards automatically.
		fireEvent.click(screen.getByRole('button', { name: 'Import cards' }));
		fireEvent.click(screen.getByRole('button', { name: 'Paste from Anki' }));
		fireEvent.change(screen.getByLabelText('Paste Anki export or delimited lines'), {
			target: { value: 'The {{c1::stack}} grows fast and the {{c2::heap}} is dynamic.' }
		});
		fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
		expect(screen.getByLabelText('Import preview')).toBeTruthy();
		expect(screen.getAllByLabelText('Include row')).toHaveLength(2);
		fireEvent.click(screen.getByRole('button', { name: 'Import 2 cards' }));
		await waitFor(() => expect(create).toHaveBeenCalledTimes(3));
	});

	it('deletes the card on screen from inside a session with Undo and keeps the keyboard working', async () => {
		vi.spyOn(transport, 'listFlashcards').mockResolvedValue([card('a', 'own', 1), card('b', 'own', 2)]);
		const remove = vi.spyOn(transport, 'deleteFlashcard').mockResolvedValue(undefined);
		renderApp('/review?course=rust&start=1', { catalog });
		fireEvent.click(await screen.findByRole('button', { name: 'Show answer' }));
		fireEvent.click(screen.getByRole('button', { name: 'More card actions' }));
		fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
		expect(screen.queryByRole('alertdialog')).toBeNull();
		expect(await screen.findByRole('heading', { name: 'front b' })).toBeTruthy();
		// The next card starts hidden, and Space still answers.
		expect(screen.queryByText('back b')).toBeNull();
		await waitFor(() => expect(document.activeElement?.getAttribute('tabindex')).toBe('-1'));
		fireEvent.keyDown(document.activeElement!, { key: ' ' });
		expect(screen.getByText('back b')).toBeTruthy();
		await flushDeletes();
		await waitFor(() => expect(remove).toHaveBeenCalledWith('a'));
	});

	it('gives the focus back to the session after an edit is cancelled and after an undo', async () => {
		vi.spyOn(transport, 'listFlashcards').mockResolvedValue([card('a', 'own', 1), card('b', 'own', 2)]);
		vi.spyOn(transport, 'reviewFlashcard').mockResolvedValue(card('a', 'own', future));
		vi.spyOn(transport, 'undoFlashcardReview').mockRejectedValueOnce(new Error('offline')).mockResolvedValue(card('a', 'own', 1));
		renderApp('/review?course=rust&start=1', { catalog });
		fireEvent.click(await screen.findByRole('button', { name: 'Show answer' }));
		const session = document.activeElement as HTMLElement;
		fireEvent.keyDown(session, { key: 'e' });
		fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
		await waitFor(() => expect(document.activeElement).toBe(session));
		fireEvent.keyDown(session, { key: '3' });
		expect(await screen.findByRole('heading', { name: 'front b' })).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Undo last review' }));
		expect((await screen.findByRole('alert')).textContent).toContain('nothing changed');
		fireEvent.click(screen.getByRole('button', { name: 'Undo last review' }));
		expect(await screen.findByRole('heading', { name: 'front a' })).toBeTruthy();
		await waitFor(() => expect(document.activeElement).toBe(session));
		expect(screen.queryByRole('alert')).toBeNull();
	});

	it('returns to the hub from a session through every deck, and leaves suspended cards out of practice', async () => {
		vi.spyOn(transport, 'listFlashcards').mockResolvedValue([card('a', 'own', future), { ...card('b', 'chan', 1), suspended: true }]);
		const { router } = renderApp('/review?course=__all&practice=1', { catalog });
		expect(await screen.findByText('1 of 1')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Show answer' }));
		fireEvent.click(screen.getByRole('button', { name: 'Got it' }));
		fireEvent.click(await screen.findByRole('button', { name: 'Back to Review' }));
		await waitFor(() => expect(router.state.location.pathname + router.state.location.search).toBe('/review'));
		expect(await screen.findByRole('heading', { level: 1, name: 'Review' })).toBeTruthy();
	});

	it('exports the cards with blanks of one deck as Cloze notes', async () => {
		vi.spyOn(transport, 'listFlashcards').mockResolvedValue([card('a', 'own', 1), { ...card('b', 'own', 1), front: '{{c1::RAII}} frees memory' }]);
		const blob = vi.fn(() => 'blob:cards');
		vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: blob, revokeObjectURL: vi.fn() }));
		renderApp('/review?course=rust', { catalog });
		fireEvent.click(await screen.findByRole('button', { name: 'Export' }));
		expect((await screen.findByRole('combobox', { name: 'Deck to export' })).textContent).toContain('Rust · 2 cards');
		fireEvent.click(screen.getByRole('radio', { name: /Cloze notes/ }));
		expect(screen.getByRole('link', { name: 'Download rust-cloze.txt' })).toBeTruthy();
		const text = await (blob.mock.calls as unknown as [Blob][]).at(-1)![0].text();
		expect(text).toContain('#notetype:Cloze');
		expect(text).not.toContain('front a');
		vi.unstubAllGlobals();
	});

	it('ignores keys pressed inside the card menu portal so they never grade the card', async () => {
		vi.spyOn(transport, 'listFlashcards').mockResolvedValue([card('a', 'own', 1)]);
		const review = vi.spyOn(transport, 'reviewFlashcard').mockResolvedValue(card('a', 'own', future));
		renderApp('/review?course=rust&start=1', { catalog });
		fireEvent.click(await screen.findByRole('button', { name: 'Show answer' }));
		fireEvent.click(screen.getByRole('button', { name: 'More card actions' }));
		const menuItem = await screen.findByRole('menuitem', { name: 'Suspend' });
		fireEvent.keyDown(menuItem, { key: ' ' });
		fireEvent.keyDown(menuItem, { key: '3' });
		expect(review).not.toHaveBeenCalled();
	});

	it('holds auto-start while cached cards refresh and falls back to cache on error', async () => {
		let resolveRefresh!: (cards: Flashcard[]) => void;
		const refreshPromise = new Promise<Flashcard[]>((resolve) => { resolveRefresh = resolve; });
		vi.spyOn(transport, 'listFlashcards')
			.mockReturnValueOnce(refreshPromise)
			.mockRejectedValueOnce(new Error('offline'));
		const { client, router } = renderApp('/', { catalog });
		client.setQueryData(['flashcards', 'all'], [card('stale', 'own', 1)]);
		await client.invalidateQueries({ queryKey: ['flashcards', 'all'], refetchType: 'none' });
		await router.navigate('/review?course=rust&start=1');
		// While refreshing, it does not freeze the stale card into the session.
		expect(screen.queryByRole('heading', { name: 'front stale' })).toBeNull();
		resolveRefresh([card('fresh', 'own', 1)]);
		expect(await screen.findByRole('heading', { name: 'front fresh' })).toBeTruthy();

		// On refetch error, auto-start falls back to cached cards instead of waiting forever.
		await router.navigate('/');
		await client.invalidateQueries({ queryKey: ['flashcards', 'all'], refetchType: 'none' });
		await router.navigate('/review?course=rust&start=1');
		expect(await screen.findByRole('heading', { name: 'front fresh' })).toBeTruthy();
	});

	it('keeps new-card:<courseId> and session card-edit:<id> drafts across remount', async () => {
		vi.spyOn(transport, 'listFlashcards').mockResolvedValue([card('a', 'own', 1)]);
		renderApp('/review?course=rust', { catalog });
		fireEvent.click(await screen.findByRole('button', { name: 'New card' }));
		const dialog = await screen.findByRole('dialog', { name: 'New card' });
		fireEvent.change(within(dialog).getByLabelText('Front'), { target: { value: 'draft question' } });
		expect(studyDrafts.get().values['new-card:rust']).toEqual({ mediaId: 'own', front: 'draft question', back: '' });

		cleanup();
		renderApp('/review?course=rust', { catalog });
		const reopened = await screen.findByRole('dialog', { name: 'New card' });
		expect((within(reopened).getByLabelText('Front') as HTMLTextAreaElement).value).toBe('draft question');
		fireEvent.click(within(reopened).getByRole('button', { name: 'Cancel' }));
		expect(studyDrafts.get().values['new-card:rust']).toBeUndefined();

		// Session inline edit draft survives remount.
		fireEvent.click(screen.getByRole('button', { name: 'Start review' }));
		fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
		fireEvent.change(screen.getByLabelText('Front'), { target: { value: 'edited in session' } });
		expect(studyDrafts.get().values['card-edit:a']).toEqual({ front: 'edited in session', back: 'back a' });

		cleanup();
		renderApp('/review?course=rust&start=1', { catalog });
		expect((await screen.findByLabelText('Front') as HTMLTextAreaElement).value).toBe('edited in session');
	});

	it('hides the lesson note in review when it equals the card back', async () => {
		vi.spyOn(transport, 'listFlashcards').mockResolvedValue([{ ...card('a', 'own', 1), back: 'Each value has one owner.' }]);
		vi.spyOn(transport, 'listNotes').mockResolvedValue([{ noteId: 'n1', mediaId: 'own', positionSeconds: 0, content: 'Each value has one owner.', createdAt: 1, updatedAt: 1 }]);
		renderApp('/review?course=rust&start=1', { catalog });
		fireEvent.click(await screen.findByRole('button', { name: 'Show answer' }));
		expect(screen.getAllByText('Each value has one owner.')).toHaveLength(1);
		expect(screen.queryByText('Your note on this lesson')).toBeNull();
	});

	it('offers a 20-card batch over 20 due, Coming up forecast, Review 20 more, and midway leave toast', async () => {
		const many = Array.from({ length: 25 }, (_, i) => card(`c${i + 1}`, 'own', i + 1));
		vi.spyOn(transport, 'listFlashcards').mockResolvedValue(many);
		vi.mocked(transport.dueFlashcardCount).mockResolvedValue(25);
		vi.spyOn(transport, 'reviewFlashcard').mockImplementation(async (id) => ({ ...card(id, 'own', future) }));
		const { router } = renderApp('/review', { catalog });
		expect(await screen.findByRole('heading', { name: '25 cards due' })).toBeTruthy();
		expect(screen.getByText(/about 7 min, oldest first/)).toBeTruthy();
		expect(screen.getByRole('link', { name: 'Review 20 cards' }).getAttribute('href')).toBe('/review?course=__all&start=1&limit=20');
		expect(screen.getByRole('link', { name: 'All 25' }).getAttribute('href')).toBe('/review?course=__all&start=1');
		expect(screen.getByRole('heading', { name: 'Coming up' })).toBeTruthy();

		// Start 20-card batch, grade one card, then leave midway -> toast reports progress.
		fireEvent.click(screen.getByRole('link', { name: 'Review 20 cards' }));
		await waitFor(() => expect(router.state.location.search).toBe('?course=__all&start=1&limit=20'));
		expect(await screen.findByText('1 of 20')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Show answer' }));
		fireEvent.click(screen.getByRole('button', { name: /^Good/ }));
		expect(await screen.findByText('2 of 20')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Leave review' }));
		expect(await screen.findByText('1 card saved. 19 left for later.')).toBeTruthy();
	});

	it('sends grades when the device clock is behind the server and tells the learner on local repeats', async () => {
		const ahead = Math.floor(Date.now() / 1000) + 300;
		const skewed = { ...card('a', 'own', ahead), createdAt: ahead, updatedAt: ahead };
		vi.spyOn(transport, 'listFlashcards').mockResolvedValue([skewed]);
		const review = vi.spyOn(transport, 'reviewFlashcard')
			.mockResolvedValueOnce({ ...skewed, nextDue: ahead + 600, lapses: 1 })
			.mockResolvedValueOnce({ ...skewed, nextDue: ahead + 86_400 });
		renderApp('/review?course=rust&start=1', { catalog });
		fireEvent.click(await screen.findByRole('button', { name: 'Show answer' }));
		fireEvent.click(screen.getByRole('button', { name: /^Again/ }));
		await waitFor(() => expect(review).toHaveBeenCalledWith('a', 'again'));

		// Repeat of the missed card is not yet due on the server: stays local and tells the learner.
		expect(await screen.findByText('Again: 1 left')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Show answer' }));
		fireEvent.click(screen.getByRole('button', { name: /^Good/ }));
		expect(await screen.findByText(/Practiced locally/)).toBeTruthy();
		expect(review).toHaveBeenCalledTimes(1);
	});

	it('preserves queue position when deleting a card after Again repeats, after Undo, and on delete failure', async () => {
		// 1. Repeats after Again: [A, B, A, B], done = 2, delete A -> B's repeat is next, undo is cleared.
		vi.spyOn(transport, 'listFlashcards').mockResolvedValue([card('a', 'own', 1), card('b', 'own', 2)]);
		vi.spyOn(transport, 'reviewFlashcard').mockImplementation(async (id) => ({ ...card(id, 'own', future) }));
		const remove = vi.spyOn(transport, 'deleteFlashcard').mockRejectedValueOnce(new Error('offline')).mockResolvedValue(undefined);
		renderApp('/review?course=rust&start=1', { catalog });
		fireEvent.click(await screen.findByRole('button', { name: 'Show answer' }));
		fireEvent.click(screen.getByRole('button', { name: /^Again/ }));
		expect(await screen.findByRole('heading', { name: 'front b' })).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Show answer' }));
		fireEvent.click(screen.getByRole('button', { name: /^Again/ }));
		expect(await screen.findByRole('heading', { name: 'front a' })).toBeTruthy();
		expect(screen.getByRole('button', { name: 'Undo last review' })).toBeTruthy();

		fireEvent.click(screen.getByRole('button', { name: 'More card actions' }));
		fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
		expect(await screen.findByRole('heading', { name: 'front b' })).toBeTruthy();
		expect(screen.queryByRole('button', { name: 'Undo last review' })).toBeNull();
		// Failing delete brings card A back with a failure toast without breaking queue position.
		await flushDeletes();
		expect(await screen.findByText('Could not delete the card. It is back in the list.')).toBeTruthy();
		expect(screen.getByRole('heading', { name: 'front b' })).toBeTruthy();

		// 2. Delete X, grade Y, then Undo delete -> Y is not shown again, X returns in next session.
		cleanup();
		renderApp('/review?course=rust&start=1', { catalog });
		expect(await screen.findByRole('heading', { name: 'front a' })).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'More card actions' }));
		fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
		expect(await screen.findByRole('heading', { name: 'front b' })).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Show answer' }));
		fireEvent.click(screen.getByRole('button', { name: /^Good/ }));
		expect(await screen.findByRole('heading', { name: 'Session done' })).toBeTruthy();
		fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
		expect(screen.getByRole('heading', { name: 'Session done' })).toBeTruthy();
		expect(remove).toHaveBeenCalledTimes(1);
	});

	it('does not store a new-card draft until front or back has text', async () => {
		vi.spyOn(transport, 'listFlashcards').mockResolvedValue([card('a', 'own', 1)]);
		renderApp('/review?course=rust', { catalog });
		fireEvent.click(await screen.findByRole('button', { name: 'New card' }));
		const dialog = await screen.findByRole('dialog', { name: 'New card' });
		expect(studyDrafts.get().values['new-card:rust']).toBeUndefined();
		fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
		expect(studyDrafts.get().values['new-card:rust']).toBeUndefined();
	});
});
