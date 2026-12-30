import { expect } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { TINY_WEBM_BASE64 } from './fixtures/tiny-webm';
import { createTest, openLesson, signIn, signInWithLessons } from './web-next-support';

const video = Buffer.from(TINY_WEBM_BASE64, 'base64');

const test = createTest(async (course) => {
	const module = join(course, '01 Module');
	await mkdir(module, { recursive: true });
	for (const lesson of ['01 Intro', '02 Next']) await writeFile(join(module, `${lesson}.webm`), video);
	const secret = join(dirname(course), 'Private course', '01 Module');
	await mkdir(secret, { recursive: true });
	await writeFile(join(secret, '01 Secret.webm'), video);
});

const hostile = ['What is 100% & #2 + 3', 'Café 日本語 😀', '&lt;b&gt;bold&lt;-b&gt;', 'الدرس الأول שלום', 'VeryLongUnbrokenLessonTitle'.repeat(4)];
const hostileTest = createTest(async (course) => {
	const module = join(course, '01 Sales; C# & F# + [draft] {x} 50% off');
	await mkdir(module, { recursive: true });
	for (const [index, lesson] of hostile.entries()) await writeFile(join(module, `0${index + 1} ${lesson}.webm`), video);
});

test('a note that cannot reach the server stays in the editor, says why, and saves on the next try', async ({ page, origin }) => {
	const [lesson] = await signInWithLessons(page, origin, 3);
	await openLesson(page, lesson);
	await page.getByRole('button', { name: 'New note', exact: true }).click();
	const editor = page.locator('#note-draft');
	await page.route('**/api/study/notes', (route) => route.request().method() === 'POST' ? route.abort('connectionrefused') : route.fallback());
	await editor.fill('Worth keeping');
	await editor.press('Control+Enter');
	await expect(page.getByRole('alert').filter({ hasText: 'Cannot reach the LearnVault server' })).toBeVisible();
	await page.getByRole('tab', { name: /^Cards/ }).click();
	await page.getByRole('tab', { name: /^Notes/ }).click();
	await expect(editor).toHaveValue('Worth keeping');

	await page.unroute('**/api/study/notes');
	await editor.press('Control+Enter');
	await expect(page.getByText('Note saved')).toBeVisible();
	await expect(editor).toHaveValue('');
	await expect(page.getByRole('listitem').filter({ hasText: 'Worth keeping' })).toBeVisible();
});

test('a position the server missed is kept in the browser and sent when the lesson opens again', async ({ page, origin }) => {
	const [lesson] = await signInWithLessons(page, origin, 3);
	await openLesson(page, lesson);
	await page.route('**/api/study/position', (route) => route.abort('connectionrefused'));
	await page.locator('video').evaluate(async (element: HTMLVideoElement) => {
		element.muted = true;
		await element.play();
		await new Promise<void>((done) => element.addEventListener('timeupdate', () => { if (element.currentTime >= 1.1) done(); }));
		element.pause();
	});
	const outbox = () => page.evaluate(() => Object.entries(localStorage).filter(([key]) => key.startsWith('learnvault-progress-outbox:')).flatMap(([, value]) => JSON.parse(value)));
	await expect.poll(async () => (await outbox()).length).toBe(1);

	// The browser is closed and opened again: only what is on disk survives.
	await page.goto('about:blank');
	await page.unroute('**/api/study/position');
	await openLesson(page, lesson);
	await expect.poll(async () => (await outbox()).length).toBe(0);
	const progress = await (await page.request.get(`${origin}/api/study/progress`, { params: { media_id: lesson.mediaId } })).json();
	expect(progress).toMatchObject({ position_seconds: 1, completed: false });
});

test('undo during a review puts each card back on its earlier schedule', async ({ page, origin }) => {
	const [lesson] = await signInWithLessons(page, origin, 3);
	for (const front of ['First', 'Second']) {
		await expect(await page.request.post(`${origin}/api/study/flashcards`, { headers: { Origin: origin }, data: { media_id: lesson.mediaId, front, back: 'Answer' } })).toBeOK();
	}
	const due = async () => (await (await page.request.get(`${origin}/api/study/flashcards/due`)).json()).due;
	await page.goto(`${origin}/#/review`);
	await page.getByRole('link', { name: 'Review all 2' }).click();
	for (const [rating, left] of [['4', 1], ['1', 0]] as const) {
		await expect(page.getByRole('button', { name: 'Show answer' })).toBeVisible();
		await page.keyboard.press('Space');
		await expect(page.getByRole('button', { name: /^Easy/ })).toBeVisible();
		await page.keyboard.press(rating);
		await expect.poll(due).toBe(left);
	}
	for (const left of [1, 2]) {
		await page.getByRole('button', { name: 'Undo' }).click();
		await expect.poll(due).toBe(left);
	}
});

test('lesson card review keeps keyboard focus and hides cloze answers in the card list', async ({ page, origin }) => {
	const [lesson] = await signInWithLessons(page, origin, 3);
	const created = await page.request.post(`${origin}/api/study/flashcards`, {
		headers: { Origin: origin },
		data: { media_id: lesson.mediaId, front: 'The {{c1::mitochondria}} is the powerhouse', back: 'Answer' }
	});
	await expect(created).toBeOK();
	await openLesson(page, lesson);
	await page.getByRole('tab', { name: /^Cards/ }).click();
	const list = page.getByRole('region', { name: 'In this lesson' });
	await expect(list).toContainText('The');
	await expect(list).toContainText('[…]');
	await expect(list).not.toContainText('mitochondria');

	const frontAndBack = page.getByRole('radio', { name: 'Front and back' });
	const cloze = page.getByRole('radio', { name: 'Cloze' });
	await frontAndBack.focus();
	await page.keyboard.press('ArrowRight');
	await expect(cloze).toBeChecked();
	await expect(cloze).toBeFocused();
	await page.keyboard.press('ArrowLeft');
	await expect(frontAndBack).toBeChecked();

	await page.getByRole('button', { name: 'Review 1 due' }).press('Enter');
	const show = page.getByRole('button', { name: 'Show answer' });
	await expect(show).toBeFocused();
	await show.press('Enter');
	const reviewCard = page.getByRole('region', { name: 'Review this lesson' }).locator('[tabindex="-1"]');
	await expect(reviewCard).toBeFocused();
	await page.keyboard.press('3');
	await expect(page.getByLabel(/Front/)).toBeFocused();
});

test('a student sees only the granted course and is signed out when the account is disabled', async ({ page, origin, browser }) => {
	const lessons = await signInWithLessons(page, origin, 3);
	const secret = lessons.find((lesson) => lesson.path.includes('Secret'))!;
	const granted = lessons.find((lesson) => lesson.path.includes('Intro'))!;
	const created = await page.request.post(`${origin}/api/admin/users`, { headers: { Origin: origin }, data: { username: 'ana', password: 'a long student passphrase', allowed_course_ids: [granted.courseId] } });
	await expect(created).toBeOK();
	const { user_id: ana } = await created.json();

	const context = await browser.newContext();
	const student = await context.newPage();
	await signIn(student, origin, 'ana', 'a long student passphrase');
	await student.goto(`${origin}/#/library`);
	await expect(student.getByText('1 course · 2 lessons')).toBeVisible();
	await student.goto(secret.url);
	await expect(student.getByRole('heading', { name: 'Course not found' })).toBeVisible();
	const forbidden = await student.request.post(`${origin}/api/study/position`, { headers: { Origin: origin }, data: { media_id: secret.mediaId, position_seconds: 1 } });
	expect(forbidden.status()).toBe(404);

	await expect(await page.request.patch(`${origin}/api/admin/users/${ana}`, { headers: { Origin: origin }, data: { disabled: true } })).toBeOK();
	await student.goto(`${origin}/#/notes`);
	await expect(student.getByRole('heading', { name: 'Sign in' })).toBeVisible();
	await context.close();
});

test('signing out in one tab sends the other tab to the sign-in page', async ({ page, origin, context }) => {
	await signInWithLessons(page, origin, 3);
	const other = await context.newPage();
	await other.goto(`${origin}/#/you`);
	await other.getByRole('button', { name: 'Sign out' }).last().click();
	await expect(other.getByRole('heading', { name: 'Sign in' })).toBeVisible();
	await expect(page.getByText('Your session expired. Sign in again to continue.')).toBeVisible();
});

for (const width of [375, 1440]) {
	hostileTest(`lessons with symbols, emoji, right-to-left and very long names open and fit at ${width} px`, async ({ page, origin }) => {
		await page.setViewportSize({ width, height: 812 });
		const lessons = await signInWithLessons(page, origin, hostile.length);
		const expectFit = () => expect.poll(() => page.evaluate(() => {
			const main = document.querySelector('main')!;
			return Math.max(document.documentElement.scrollWidth - innerWidth, main.scrollWidth - main.clientWidth);
		})).toBeLessThanOrEqual(0);
		await page.goto(`${origin}/#/course/${lessons[0].courseId}`);
		await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
		await expectFit();
		for (const [index, lesson] of lessons.entries()) {
			await openLesson(page, lesson);
			await expect(page.getByRole('heading', { level: 1, name: hostile[index], exact: true })).toBeVisible();
			await expect.poll(() => page.locator('video').evaluate((element: HTMLVideoElement) => element.readyState)).toBeGreaterThan(0);
			await expectFit();
		}
	});
}
