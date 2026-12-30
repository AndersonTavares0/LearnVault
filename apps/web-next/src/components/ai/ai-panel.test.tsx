import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { transport, type Flashcard } from '@/lib/transport';
import { AiPanel } from './ai-panel';

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

const events = (...list: object[]) => new Response(list.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''), { status: 200 });

/** The panel over a server that has a transcript and answers each POST with `reply`. */
function renderPanel(reply: (path: string, init: RequestInit) => Response | Promise<Response>) {
	const fetch = vi.fn(async (path: string, init?: RequestInit) => (init?.method === 'POST' ? reply(path, init) : Response.json({ available: true, host: 'ai.local', transcript: true })));
	vi.stubGlobal('fetch', fetch);
	const onSeek = vi.fn();
	const view = render(
		<QueryClientProvider client={new QueryClient()}>
			<AiPanel mediaId="m1" host="ai.local:11434" currentTime={12.7} duration={100} onSeek={onSeek} />
		</QueryClientProvider>
	);
	return { ...view, fetch, onSeek };
}
const ask = async (question: string) => {
	const field = await screen.findByLabelText('Ask about this lesson');
	fireEvent.change(field, { target: { value: question } });
	field.focus();
	fireEvent.keyDown(field, { key: 'Enter' });
	return field;
};

const HOSTILE = [
	'<script>window.pwned = true</script> <img src="https://evil.example/a.png" onerror="alert(1)">',
	'![pixel](https://evil.example/p.png?leak=1)',
	'[run](javascript:alert(1)) and [data](data:text/html,x)',
	'[Sign in again](https://evil.example/login) or mail [us](mailto:x@evil.example)',
	'# **[01:15]** and [99:00]'
].join('\n\n');

describe('AiPanel', () => {
	it('names the destination and shows hostile output as inert text, with only real moments to play', async () => {
		const { container, onSeek } = renderPanel(() => events({ type: 'delta', text: HOSTILE }, { type: 'done', truncated: false }));
		expect((await screen.findByText('ai.local:11434')).closest('p')!.textContent).toContain('transcript are sent to ai.local:11434');
		const field = await ask('What is this?');
		const play = await screen.findByRole('button', { name: 'Play from 1:15' });
		expect(container.querySelector('script, img, a, iframe, [onerror]')).toBeNull();
		expect(container.textContent).toContain('<script>window.pwned = true</script>');
		expect(container.textContent).toContain('Image: pixel');
		expect(container.textContent).toContain('Sign in again (https://evil.example/login)');
		expect(screen.queryByRole('button', { name: 'Play from 1:39:00' })).toBeNull();
		expect(screen.getAllByRole('button', { name: /^Play from/ })).toHaveLength(1);
		expect(container.textContent).toContain('[99:00]');
		fireEvent.click(play);
		expect(onSeek).toHaveBeenCalledWith(75);
		expect(document.activeElement).toBe(field);
		expect(screen.getByRole('status').textContent).toMatch(/^Answer: /);
	});

	it('saves an answer as a note at the moment it cites, with its links as text', async () => {
		const create = vi.spyOn(transport, 'createNote').mockResolvedValue({ noteId: 'n', mediaId: 'm1', positionSeconds: 75, content: '', createdAt: 1, updatedAt: 1 });
		renderPanel(() => events({ type: 'delta', text: 'See [01:15] and [here](https://evil.example)' }, { type: 'done' }));
		await ask('Where?');
		const save = await screen.findByRole('button', { name: 'Save as note' });
		fireEvent.click(save);
		fireEvent.click(save);
		await screen.findByRole('button', { name: 'Saved to notes at 1:15' });
		expect(create.mock.calls).toEqual([['m1', 75, '> Where?\n\nSee [01:15] and [here] (https://evil.example)']]);
	});

	it('cancels the request on Stop and on leaving', async () => {
		const signals: AbortSignal[] = [];
		const { unmount } = renderPanel((_, init) => new Promise<Response>((_resolve, reject) => {
			signals.push(init.signal!);
			init.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
		}));
		const field = await ask('First');
		fireEvent.click(await screen.findByRole('button', { name: 'Stop' }));
		expect(signals[0].aborted).toBe(true);
		expect(await screen.findByText('Stopped before the end.')).toBeTruthy();
		expect(document.activeElement).toBe(field);
		await ask('Second');
		await waitFor(() => expect(signals).toHaveLength(2));
		unmount();
		expect(signals[1].aborted).toBe(true);
	});

	it('retries a failed question in place', async () => {
		let calls = 0;
		const { fetch } = renderPanel(() => (calls++ === 0 ? Response.json({ error: 'ai_busy' }, { status: 429 }) : events({ type: 'delta', text: 'Fine' }, { type: 'done' })));
		await ask('Again?');
		expect((await screen.findByRole('alert')).textContent).toContain('busy');
		fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
		expect(await screen.findByText('Fine')).toBeTruthy();
		expect(screen.queryByRole('alert')).toBeNull();
		expect(screen.getAllByText('Again?')).toHaveLength(1);
		expect(JSON.parse(fetch.mock.calls.at(-1)![1]!.body as string)).toEqual({ media_id: 'm1', question: 'Again?', position_seconds: 12, history: [] });
	});

	it('creates an identical approved card once in the same batch', async () => {
		const card = (front: string): Flashcard => ({ cardId: front, front, back: 'b' } as Flashcard);
		vi.spyOn(transport, 'listFlashcards').mockResolvedValue([]);
		const create = vi.spyOn(transport, 'createFlashcard').mockImplementation(async (_, front, back) => card(`${front}:${back}`));
		renderPanel(() => Response.json({ cards: [{ front: 'same', back: 'b' }, { front: 'same', back: 'b' }] }));
		fireEvent.click(await screen.findByRole('button', { name: 'Suggest flashcards' }));
		fireEvent.click(await screen.findByRole('checkbox', { name: 'Keep card 1' }));
		fireEvent.click(await screen.findByRole('checkbox', { name: 'Keep card 2' }));
		fireEvent.click(screen.getByRole('button', { name: 'Save approved (2)' }));
		expect(await screen.findByText('Card 2 saved')).toBeTruthy();
		expect(create.mock.calls).toHaveLength(1);
	});

	it('does not create a note twice when the first save was written but its answer lost', async () => {
		const content = '> Where?\n\nSee [01:15]';
		const create = vi.spyOn(transport, 'createNote').mockRejectedValueOnce(new Error('Connection lost.'));
		const list = vi.spyOn(transport, 'listNotes').mockResolvedValue([{ noteId: 'n', mediaId: 'm1', positionSeconds: 75, content, createdAt: 1, updatedAt: 1 }]);
		renderPanel(() => events({ type: 'delta', text: 'See [01:15]' }, { type: 'done' }));
		await ask('Where?');
		fireEvent.click(await screen.findByRole('button', { name: 'Save as note' }));
		expect((await screen.findByRole('alert')).textContent).toContain('Connection lost.');
		fireEvent.click(screen.getByRole('button', { name: 'Save as note' }));
		expect(await screen.findByRole('button', { name: 'Saved to notes at 1:15' })).toBeTruthy();
		expect(create.mock.calls).toHaveLength(1);
		expect(list.mock.calls).toEqual([['m1']]);
	});

	it('saves only approved cards, and after a failure never creates one twice', async () => {
		const card = (front: string): Flashcard => ({ cardId: front, front, back: 'b' } as Flashcard);
		const stored: Flashcard[] = [];
		let failNext = false;
		vi.spyOn(transport, 'listFlashcards').mockImplementation(async () => [...stored]);
		const create = vi.spyOn(transport, 'createFlashcard').mockImplementation(async (_, front) => {
			stored.push(card(front));
			// The second card is written, but the answer is lost.
			if (failNext) throw new Error('Connection lost.');
			failNext = front === 'one';
			return card(front);
		});
		renderPanel(() => Response.json({ cards: ['one', 'two', 'three', 'four'].map((front) => ({ front, back: 'b' })) }));
		fireEvent.click(await screen.findByRole('button', { name: 'Suggest flashcards' }));
		const approve = async (number: number) => fireEvent.click(await screen.findByRole('checkbox', { name: `Keep card ${number}` }));
		expect((await screen.findByRole('button', { name: 'Save approved (0)' })).getAttribute('aria-disabled')).toBe('true');
		await approve(1);
		await approve(2);
		await approve(3);
		fireEvent.click(screen.getByRole('button', { name: 'Save approved (3)' }));
		expect((await screen.findByRole('alert')).textContent).toContain('Saved 1 of 3. Connection lost.');
		failNext = false;
		fireEvent.click(screen.getByRole('button', { name: 'Save approved (2)' }));
		await screen.findByText('Card 3 saved');
		expect(create.mock.calls.map((call) => call[1])).toEqual(['one', 'two', 'three']);
		expect(screen.getByRole('checkbox', { name: 'Keep card 4' })).toBeTruthy();
	});
});
