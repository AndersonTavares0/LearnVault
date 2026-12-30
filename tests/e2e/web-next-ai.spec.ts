import { expect, type Page } from '@playwright/test';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { collectCspViolations, createTest, expectNoAxeViolations, openLesson, signIn, signInWithLessons } from './web-next-support';

// AI study help behind the real server, with a fake OpenAI-compatible API in place of the model.

const ANA = 'a long student passphrase';

/** Silent 8 kHz mono PCM: a lesson long enough to seek in, made without any media tool. */
function silence(seconds: number): Buffer {
	const samples = seconds * 8000;
	const wav = Buffer.alloc(44 + samples, 128);
	wav.write('RIFF', 0);
	wav.writeUInt32LE(36 + samples, 4);
	wav.write('WAVEfmt ', 8);
	wav.writeUInt32LE(16, 16);
	wav.writeUInt16LE(1, 20);
	wav.writeUInt16LE(1, 22);
	wav.writeUInt32LE(8000, 24);
	wav.writeUInt32LE(8000, 28);
	wav.writeUInt16LE(1, 32);
	wav.writeUInt16LE(8, 34);
	wav.write('data', 36);
	wav.writeUInt32LE(samples, 40);
	return wav;
}

const ANSWER = [
	'Ownership moves at [01:15]. The video does not reach [59:00].',
	'![pixel](https://tracker.invalid/p.png) <img src="https://tracker.invalid/x.png"> <script>document.title = "owned"</script>',
	'[Sign in again](https://phishing.invalid/login) [run](javascript:alert(1))'
].join('\n\n');
const CARDS = [{ front: 'Who owns a value?', back: 'One binding.' }, { front: 'What does a move do?', back: 'Hands the value over.' }];

const createLessons = createTest(async (course) => {
	const module = join(course, '01 Module');
	await mkdir(module, { recursive: true });
	for (const lesson of ['01 Ownership', '02 Borrowing']) {
		await writeFile(join(module, `${lesson}.wav`), silence(100));
		await writeFile(join(module, `${lesson}.vtt`), 'WEBVTT\n\n00:00:02.000 --> 00:00:05.000\nA value has one owner.\n\n00:01:15.000 --> 00:01:20.000\nA move hands it over.\n');
	}
});

/** `upstreamClosed` counts the answers the server gave up on: Stop has to reach the model. */
const test = createLessons.extend<{ upstream: { url: string; upstreamClosed: () => number } }>({
	upstream: async ({}, use) => {
		let closed = 0;
		const server = createServer((request, response) => {
			let raw = '';
			request.on('data', (chunk) => { raw += chunk; });
			request.on('end', () => {
				const { stream, messages } = JSON.parse(raw) as { stream: boolean; messages: { content: string }[] };
				if (!stream) {
					response.setHeader('Content-Type', 'application/json');
					response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(CARDS) } }] }));
					return;
				}
				response.setHeader('Content-Type', 'text/event-stream');
				const delta = (content: string, finish: string | null = null) => response.write(`data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: finish }] })}\n\n`);
				if (messages.at(-1)!.content.includes('Question: Keep talking')) {
					delta('The first words');
					response.on('close', () => { closed += 1; });
					return;
				}
				delta(ANSWER, 'stop');
				response.end('data: [DONE]\n\n');
			});
		});
		server.listen(0, '127.0.0.1');
		await once(server, 'listening');
		await use({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, upstreamClosed: () => closed });
		server.closeAllConnections();
		server.close();
	},
	serverEnv: async ({ upstream }, use) => { await use({ AI_BASE_URL: upstream.url, AI_MODEL: 'fake' }); }
});

const askField = (page: Page) => page.getByRole('textbox', { name: 'Ask about this lesson' });
const openAi = async (page: Page) => {
	await page.getByRole('tab', { name: 'AI', exact: true }).click();
	await expect(askField(page)).toBeVisible();
};

test('a student sees no AI tab until an administrator allows it', async ({ page, origin, browser }) => {
	const [lesson] = await signInWithLessons(page, origin, 2);
	await expect(await page.request.post(`${origin}/api/admin/users`, { headers: { Origin: origin }, data: { username: 'ana', password: ANA, allowed_course_ids: [lesson.courseId] } })).toBeOK();

	const context = await browser.newContext();
	const student = await context.newPage();
	await signIn(student, origin, 'ana', ANA);
	const status = student.waitForResponse((response) => new URL(response.url()).pathname === '/api/ai');
	await openLesson(student, lesson);
	expect(await (await status).json()).toEqual({ available: false, host: null, transcript: null });
	await expect(student.getByRole('tab', { name: /^Notes/ })).toBeVisible();
	await expect(student.getByRole('tab', { name: 'AI', exact: true })).toHaveCount(0);

	await page.goto(`${origin}/#/settings#users`);
	await page.getByRole('button', { name: 'Edit ana' }).click();
	await page.getByRole('checkbox', { name: 'Use AI' }).check();
	await expectNoAxeViolations(page, 'AI permission');
	await page.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(page.getByText('Account “ana” updated.')).toBeVisible();

	await student.reload();
	await openAi(student);
	await expect(student.getByText(/transcript are sent to 127\.0\.0\.1:\d+/)).toBeVisible();
	await context.close();
});

test('asks, plays a cited moment, saves the answer and only the approved card', async ({ page, origin }) => {
	const csp = collectCspViolations(page);
	const foreign: string[] = [];
	page.on('request', (request) => { if (new URL(request.url()).origin !== origin && !request.url().startsWith('blob:')) foreign.push(request.url()); });
	const [lesson] = await signInWithLessons(page, origin, 2);
	await openLesson(page, lesson);
	await openAi(page);

	await askField(page).fill('Who owns it?');
	await askField(page).press('Enter');
	const answer = page.getByRole('list', { name: 'Conversation, newest first' });
	await expect(answer.getByText('Sign in again (https://phishing.invalid/login)')).toBeVisible();
	await expect(askField(page)).toBeFocused();
	await expect(answer.locator('a, img, script, iframe')).toHaveCount(0);
	await expect(page).not.toHaveTitle('owned');
	await expect(answer.getByRole('button', { name: /^Play from/ })).toHaveCount(1);
	await expectNoAxeViolations(page, 'AI answer');

	await answer.getByRole('button', { name: 'Play from 1:15' }).click();
	await expect.poll(() => page.locator('audio').evaluate((audio: HTMLAudioElement) => audio.currentTime)).toBeGreaterThanOrEqual(75);
	await page.locator('audio').evaluate((audio: HTMLAudioElement) => audio.pause());

	await answer.getByRole('button', { name: 'Save as note' }).click();
	await expect(answer.getByRole('button', { name: 'Saved to notes at 1:15' })).toBeVisible();
	const notes = (await (await page.request.get(`${origin}/api/study/notes?media_id=${lesson.mediaId}`)).json()).items;
	expect(notes).toEqual([expect.objectContaining({ position_seconds: 75, content: expect.stringContaining('[Sign in again] (https://phishing.invalid/login)') })]);

	await page.getByRole('button', { name: 'Suggest flashcards' }).click();
	await page.getByRole('checkbox', { name: 'Keep card 2' }).check();
	await expectNoAxeViolations(page, 'AI suggested cards');
	await page.getByRole('textbox', { name: 'Back of card 2' }).fill('Gives the value away.');
	await page.getByRole('button', { name: 'Save approved (1)' }).click();
	await expect(page.getByText('Card 2 saved')).toBeVisible();
	const cards = (await (await page.request.get(`${origin}/api/study/flashcards?media_id=${lesson.mediaId}`)).json()).items;
	expect(cards.map((card: { front: string; back: string }) => [card.front, card.back])).toEqual([['What does a move do?', 'Gives the value away.']]);

	// Switching tabs keeps the conversation; leaving the lesson drops it.
	await page.getByRole('tab', { name: /^Notes/ }).click();
	await openAi(page);
	await expect(answer).toBeVisible();
	await page.goto(`${origin}/#/library`);
	await openLesson(page, lesson);
	await openAi(page);
	await expect(answer).toHaveCount(0);

	expect(foreign).toEqual([]);
	expect(csp).toEqual([]);
});

test('Stop and changing lesson cancel the answer at the model', async ({ page, origin, upstream }) => {
	const [lesson] = await signInWithLessons(page, origin, 2);
	await openLesson(page, lesson);
	await openAi(page);

	await askField(page).fill('Keep talking');
	await askField(page).press('Enter');
	await expect(page.getByText('The first words')).toBeVisible();
	await page.getByRole('button', { name: 'Stop', exact: true }).click();
	await expect(page.getByText('Stopped before the end.')).toBeVisible();
	await expect(askField(page)).toBeFocused();
	await expect.poll(upstream.upstreamClosed).toBe(1);

	await askField(page).fill('Keep talking');
	await askField(page).press('Enter');
	await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
	await expect(page.getByText('The first words')).toHaveCount(2);
	await page.getByRole('button', { name: /^Next/ }).click();
	await expect(page.getByRole('heading', { level: 1, name: 'Borrowing' })).toBeVisible();
	await expect.poll(upstream.upstreamClosed).toBe(2);
	// The tab is still the one in use, with nothing of the lesson left behind.
	await expect(askField(page)).toBeVisible();
	await expect(page.getByText('The first words')).toHaveCount(0);
});
