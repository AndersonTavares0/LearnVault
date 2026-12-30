import { afterEach, describe, expect, it, vi } from 'vitest';
import { AiError, aiErrorMessage, aiTranscript, askAi, citedSecond, clip, defang, historyFor } from './ai';

afterEach(() => vi.unstubAllGlobals());

/** A server-sent-events answer cut into the given network chunks. */
const stream = (...chunks: string[]) => {
	const encoder = new TextEncoder();
	return new Response(new ReadableStream({ start: (controller) => { chunks.forEach((chunk) => controller.enqueue(encoder.encode(chunk))); controller.close(); } }), { status: 200 });
};
const ask = (response: Response) => {
	vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));
	let text = '';
	const done = askAi({ mediaId: 'm', question: 'Q', position: 3, history: [] }, (chunk) => { text += chunk; }, new AbortController().signal);
	return done.then((result) => ({ ...result, text }), (error: AiError) => ({ error: error.code, text }));
};
const delta = (text: string) => `data: ${JSON.stringify({ type: 'delta', text })}\n\n`;

describe('askAi', () => {
	it('joins events split across chunks and ignores keep-alives', async () => {
		const whole = `: keep-alive\n\n${delta('Olá, ')}${delta('mundo')}data: {"type":"done","truncated":true}\n\n`;
		const cut = whole.indexOf('Ol') + 2;
		expect(await ask(stream(whole.slice(0, cut), whole.slice(cut)))).toEqual({ truncated: true, text: 'Olá, mundo' });
	});

	it('keeps the text that arrived before a failure or a cut', async () => {
		expect(await ask(stream(delta('half'), 'data: {"type":"error","error":"ai_upstream_timeout"}\n\n'))).toEqual({ error: 'ai_upstream_timeout', text: 'half' });
		expect(await ask(stream(delta('half')))).toEqual({ error: 'ai_stream_cut', text: 'half' });
	});

	it('carries the stable code of a refusal', async () => {
		expect(await ask(Response.json({ error: 'ai_busy' }, { status: 429 }))).toEqual({ error: 'ai_busy', text: '' });
		expect(await ask(new Response('', { status: 503 }))).toEqual({ error: 'http_503', text: '' });
	});
});

it('says something different for each way a request can fail', () => {
	const messages = ['ai_busy', 'ai_request_in_progress', 'no_transcript', 'ai_forbidden', 'ai_upstream_timeout', 'ai_upstream_failed', 'ai_stream_cut'].map((code) => aiErrorMessage(new AiError(code)));
	expect(new Set(messages).size).toBe(messages.length);
	expect(messages.join(' ')).not.toMatch(/ai_/);
});

it('cites only moments the lesson has', () => {
	expect(citedSecond('At [99:00], then [01:15] and [00:10].', 100)).toBe(75);
	expect(citedSecond('At [75:09].', 5000)).toBe(4509);
	expect(citedSecond('At [00:10].', 0)).toBeNull();
	expect(citedSecond('At 00:10 or [0:99].', 100)).toBeNull();
});

it('turns links, images, HTML and references of model output into text', () => {
	expect(defang('[a](https://x) ![b](https://y)')).toBe('[a] (https://x) ![b] (https://y)');
	expect(defang('<img src=x> <https://x> [a][b] [c]: https://y')).toBe('< img src=x> < https://x> [a] [b] [c] : https://y');
});

it('sends the newest turns that fit the server budget', () => {
	const long = { question: 'q', answer: 'x'.repeat(9000) };
	expect(historyFor([{ question: 'old', answer: 'a' }, long]).map((turn) => turn.content.length)).toEqual([3, 1, 1, 4000]);
	expect(historyFor([long, long, long])).toHaveLength(2);
	expect(historyFor(Array.from({ length: 9 }, (_, index) => ({ question: `${index}`, answer: 'a' })))).toHaveLength(12);
});

it('never cuts a character in half', () => {
	expect(clip('ab😀', 3)).toBe('ab');
	expect(clip('ab😀', 4)).toBe('ab😀');
});

it('does not take a withdrawn permission for a lesson without a transcript', async () => {
	vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ available: false, host: null, transcript: null })));
	await expect(aiTranscript('m')).rejects.toThrow('not allowed');
});
