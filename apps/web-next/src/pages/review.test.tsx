import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLocale } from '@/lib/i18n';
import { transport, type Catalog, type Flashcard } from '@/lib/transport';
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
	setLocale('en');
	cleanup();
	vi.restoreAllMocks();
});

describe('review', () => {
	it('lists one deck per course with what is due, and opens a deck', async () => {
		vi.spyOn(transport, 'listFlashcards').mockResolvedValue([card('a', 'own', 1), card('b', 'own', 2), card('c', 'chan', future)]);
		vi.mocked(transport.dueFlashcardCount).mockResolvedValue(2);
		renderApp('/review', { catalog });
		expect(await screen.findByText('2 cards are due')).toBeTruthy();
		await screen.findByRole('link', { name: /^Rust/ });
		const links = screen.getAllByRole('link').filter((link) => link.getAttribute('href')?.startsWith('/review?course=') && !link.getAttribute('href')?.includes('__all'));
		// Most due first.
		expect(links.map((link) => link.textContent)).toEqual(['Rust2 cards2 due', 'Go1 cardNothing due']);
		expect(screen.getByRole('link', { name: 'Start review' }).getAttribute('href')).toBe('/review?course=__all&start=1');
		expect(transport.listFlashcards).toHaveBeenCalledWith();
		cleanup();
		setLocale('pt-BR');
		renderApp('/review', { catalog });
		expect(await screen.findByText('2 cartões vencem agora')).toBeTruthy();
		expect(screen.getByRole('link', { name: 'Começar revisão' })).toBeTruthy();
		expect(screen.getByText('Nada vence')).toBeTruthy();
		cleanup();
		setLocale('en');
		renderApp('/review?course=rust', { catalog });
		expect(await screen.findByRole('heading', { name: '2 cards are due' })).toBeTruthy();
	});

	it('runs one session through every due card across courses and names each origin', async () => {
		vi.spyOn(transport, 'listFlashcards').mockResolvedValue([card('a', 'own', 1), card('b', 'chan', 2), card('c', 'chan', future)]);
		vi.mocked(transport.dueFlashcardCount).mockResolvedValue(2);
		vi.spyOn(transport, 'reviewFlashcard').mockImplementation(async (id) => card(id, id === 'a' ? 'own' : 'chan', future));
		const { router } = renderApp('/review', { catalog });
		fireEvent.click(await screen.findByRole('link', { name: 'Start review' }));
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
		expect(await screen.findByRole('heading', { name: 'Session done' })).toBeTruthy();
		expect(screen.getByText('4 cards reviewed.')).toBeTruthy();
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
		const link = await screen.findByRole('link', { name: 'Open the lesson at 2:05' });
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
		expect(await screen.findByText('4 cards are due')).toBeTruthy();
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
		expect(await screen.findByText('3 reviews')).toBeTruthy();
		expect(screen.getByText('Again')).toBeTruthy();
		expect(screen.getByText('Good')).toBeTruthy();
		expect(screen.getByText('1 d before')).toBeTruthy();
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
		fireEvent.click(await screen.findByRole('tab', { name: 'Browse cards (2)' }));
		expect(screen.getByText('front a')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Due' }));
		expect(screen.queryByText('front c')).toBeNull();
		fireEvent.click(screen.getByRole('button', { name: 'Edit card: front a' }));
		fireEvent.change(screen.getByLabelText('Front'), { target: { value: 'front updated' } });
		fireEvent.change(screen.getByLabelText('Back'), { target: { value: 'back updated' } });
		fireEvent.click(screen.getByRole('button', { name: 'Save card' }));
		await waitFor(() => expect(update).toHaveBeenCalledWith('a', 'front updated', 'back updated'));
		expect(await screen.findByText('front updated')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Delete card: front updated' }));
		fireEvent.click(await screen.findByRole('button', { name: 'Delete card' }));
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
		fireEvent.change(screen.getByLabelText('Course for imported cards'), { target: { value: 'rust' } });
		expect(screen.getByLabelText('Import preview')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Import 2 cards' }));
		await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
		expect(await screen.findByText('2 cards imported.')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Done' }));
		expect(await screen.findByText('2 cards are due')).toBeTruthy();
	});

	it('detects duplicates in deck Browse import and supports Stage filters and Cloze badges', async () => {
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
		fireEvent.click(await screen.findByRole('tab', { name: 'Browse cards (2)' }));

		expect(screen.getByText('Cloze')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Mastered' }));
		expect(screen.queryByText('What is RAII?')).toBeNull();
		expect(screen.getByText('rules')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'New' }));
		expect(screen.getByText('What is RAII?')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'All' }));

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
		fireEvent.click(await screen.findByRole('switch', { name: 'Reverse cards (Back → Front)' }));
		fireEvent.click(screen.getByRole('button', { name: 'Start review' }));

		// Reversed: back appears as heading first.
		expect(screen.getByRole('heading', { name: 'back a' })).toBeTruthy();

		// Press Space while Close button is focused -> closes instead of revealing.
		const closeBtn = screen.getByRole('button', { name: 'Close' });
		closeBtn.focus();
		fireEvent.keyDown(closeBtn, { key: ' ' });
		fireEvent.click(closeBtn);
		expect(await screen.findByRole('button', { name: 'Start review' })).toBeTruthy();

		// Turn reverse off and test E quick-edit + ? legend + missed cards re-study.
		fireEvent.click(screen.getByRole('switch', { name: 'Reverse cards (Back → Front)' }));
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

		expect(await screen.findByRole('heading', { name: 'Session done' })).toBeTruthy();
		const restudy = screen.getByRole('button', { name: 'Re-study missed (1)' });
		fireEvent.click(restudy);
		expect(await screen.findByRole('heading', { name: 'front a fixed' })).toBeTruthy();
	});

	it('creates a card inline in Browse cards and splits multi-cloze Anki imports with preview', async () => {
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
		fireEvent.click(await screen.findByRole('tab', { name: 'Browse cards (1)' }));

		// Inline New card form in Browse cards.
		fireEvent.click(screen.getByRole('button', { name: 'New card' }));
		fireEvent.change(screen.getByLabelText('Front'), { target: { value: 'What is **Drop**?' } });
		fireEvent.change(screen.getByLabelText('Back'), { target: { value: 'Deterministic cleanup' } });
		expect(screen.getByText('Live preview')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Save card' }));
		await waitFor(() => expect(create).toHaveBeenCalledWith('own', 'What is **Drop**?', 'Deterministic cleanup', null));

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
});
