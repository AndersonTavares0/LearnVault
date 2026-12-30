import { expect, type Page } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { TINY_WEBM_BASE64 } from './fixtures/tiny-webm';
import { createTest, openLesson, signIn, signInWithLessons } from './web-next-support';

// Bugs found in real use and fixed since. Each test states the wanted behaviour.

const video = Buffer.from(TINY_WEBM_BASE64, 'base64');
const subtitles = 'WEBVTT\n\n00:00.000 --> 00:02.000\nHello there\n';

const test = createTest(async (course) => {
	const module = join(course, '01 Module');
	await mkdir(module, { recursive: true });
	for (const lesson of ['01 Intro', '02 Next']) await writeFile(join(module, `${lesson}.webm`), video);
});

const playToEnd = (page: Page) => page.locator('video').evaluate((element: HTMLVideoElement) => { element.muted = true; return element.play(); });

test('a note being written survives an expired session', async ({ page, origin, context }) => {
	const [lesson] = await signInWithLessons(page, origin, 2);
	await openLesson(page, lesson);
	await page.getByRole('button', { name: 'New note', exact: true }).click();
	const editor = page.locator('#note-draft');
	await editor.fill('Ten minutes of thinking');
	await context.clearCookies();
	await editor.press('Control+Enter');
	await expect(page.getByText('Your session expired. Sign in again to continue.')).toBeVisible();
	await page.getByLabel('Username', { exact: true }).fill('admin');
	await page.getByLabel('Password', { exact: true }).fill('uma senha local muito segura');
	await page.getByRole('button', { name: 'Sign in' }).click();
	await expect(editor).toHaveValue('Ten minutes of thinking');
});

test('a note being written survives a visit to another lesson', async ({ page, origin }) => {
	const [first, second] = await signInWithLessons(page, origin, 2);
	await openLesson(page, first);
	await page.getByRole('button', { name: 'New note', exact: true }).click();
	await page.locator('#note-draft').fill('Half a thought');
	await openLesson(page, second);
	await expect(page.getByRole('heading', { level: 1, name: 'Next' })).toBeVisible();
	await openLesson(page, first);
	await expect(page.getByRole('heading', { level: 1, name: 'Intro' })).toBeVisible();
	await expect(page.locator('#note-draft')).toHaveValue('Half a thought');
});

test('autoplay does not leave the lesson while a note is being written', async ({ page, origin }) => {
	const [lesson] = await signInWithLessons(page, origin, 2);
	await openLesson(page, lesson);
	await page.getByRole('button', { name: 'Player settings' }).click();
	await page.getByRole('menuitemcheckbox', { name: 'Autoplay next' }).click();
	await page.keyboard.press('Escape');
	await page.getByRole('button', { name: 'New note', exact: true }).click();
	await page.locator('#note-draft').fill('Still typing');
	await playToEnd(page);
	await expect(page.getByRole('button', { name: 'Completed', exact: true })).toBeVisible();
	await page.waitForTimeout(6500); // the countdown is 5 s
	await expect(page.locator('#note-draft')).toHaveValue('Still typing', { timeout: 500 });
});

test('text typed while a note is being saved is kept', async ({ page, origin }) => {
	const [lesson] = await signInWithLessons(page, origin, 2);
	await openLesson(page, lesson);
	await page.route('**/api/study/notes', async (route) => {
		if (route.request().method() === 'POST') await new Promise((done) => setTimeout(done, 1000));
		await route.fallback();
	});
	await page.getByRole('button', { name: 'New note', exact: true }).click();
	const editor = page.locator('#note-draft');
	await editor.fill('First idea');
	await editor.press('Control+Enter');
	await editor.pressSequentially(' and the second');
	await expect(page.getByText('Note saved')).toBeVisible();
	await expect(editor).toHaveValue(/and the second/);
});

test('leaving an idle tab does not overwrite a newer position from another device', async ({ page, origin }) => {
	const [lesson] = await signInWithLessons(page, origin, 2);
	await openLesson(page, lesson);
	await page.locator('video').evaluate(async (element: HTMLVideoElement) => {
		element.muted = true;
		await element.play();
		await new Promise<void>((done) => element.addEventListener('timeupdate', () => { if (element.currentTime >= 1.1) done(); }));
		element.pause();
	});
	const position = async () => (await (await page.request.get(`${origin}/api/study/progress`, { params: { media_id: lesson.mediaId } })).json()).position_seconds;
	await expect.poll(position).toBe(1);
	await expect(await page.request.post(`${origin}/api/study/position`, { headers: { Origin: origin }, data: { media_id: lesson.mediaId, position_seconds: 900 } })).toBeOK();
	await page.goto(`${origin}/#/library`);
	await expect(page.getByRole('heading', { level: 1, name: 'Library' })).toBeVisible();
	await page.waitForTimeout(500); // a wrong save would arrive now
	expect(await position()).toBe(900);
});

/** Puts a 25 minute block that ends in three seconds in storage, as if it had been running. */
const almostDoneTimer = (page: Page) => page.evaluate(() => localStorage.setItem('learnvault-pomodoro-timer', JSON.stringify({
	mode: 'focus', status: 'running', remainingSeconds: 1500, totalSeconds: 1500, cycle: 0,
	startedAt: Math.floor(Date.now() / 1000) - 1497, endAt: Date.now() + 3000
})));
const focusSessions = async (page: Page, origin: string) => (await (await page.request.get(`${origin}/api/focus/sessions`)).json()).items;

// Every open tab follows the same stored timer; the block has one id, so the server keeps it once.
test('one focus block counts once with two tabs open', async ({ page, origin, context }) => {
	await signInWithLessons(page, origin, 2);
	const other = await context.newPage();
	await almostDoneTimer(page);
	await Promise.all([page.reload(), other.goto(`${origin}/#/progress`)]);
	for (const tab of [page, other]) await expect(tab.getByText('Round done. Short break.')).toBeVisible();
	await page.waitForTimeout(500); // the second record would arrive now
	expect(await focusSessions(page, origin)).toHaveLength(1);
});

// The stored timer carries its account, and signing out pauses it.
test('a running focus block is not credited to the next account', async ({ page, origin }) => {
	await signInWithLessons(page, origin, 2);
	await expect(await page.request.post(`${origin}/api/admin/users`, { headers: { Origin: origin }, data: { username: 'ana', password: 'a long student passphrase', allowed_course_ids: null } })).toBeOK();
	await almostDoneTimer(page);
	await page.reload();
	await page.getByRole('button', { name: 'Account: admin' }).click();
	await page.getByRole('menuitem', { name: 'Sign out' }).click();
	await expect(page.getByRole('heading', { level: 1, name: 'Sign in' })).toBeVisible();
	await signIn(page, origin, 'ana', 'a long student passphrase');
	await page.waitForTimeout(3500); // the block ends after three seconds
	expect(await focusSessions(page, origin)).toHaveLength(0);
});

// The cookie is HttpOnly, so only the server can end a session; a failed sign-out keeps the page open and offers a retry.
test('a sign-out the server never received is not shown as done', async ({ page, origin }) => {
	await signIn(page, origin);
	await page.route('**/api/logout', (route) => route.abort('connectionrefused'));
	await page.goto(`${origin}/#/you`);
	await page.getByRole('button', { name: 'Sign out' }).last().click();
	await page.waitForTimeout(500);
	const signInPage = page.getByRole('heading', { level: 1, name: 'Sign in' });
	const shownAsSignedOut = await signInPage.isVisible();
	await expect(page.getByRole('alertdialog', { name: 'You are still signed in' })).toBeVisible();
	await page.unroute('**/api/logout');
	await page.reload();
	await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
	expect(await signInPage.isVisible()).toBe(shownAsSignedOut);
});

// The lesson writes its new card straight into the cache; the shell's count has to follow.
test('the Review badge counts a card made in a lesson at once', async ({ page, origin }) => {
	const [lesson] = await signInWithLessons(page, origin, 2);
	await openLesson(page, lesson);
	await page.getByRole('tab', { name: /^Cards/ }).click();
	await page.locator('#card-front').fill('What is a badge?');
	await page.locator('#card-back').fill('A count');
	await page.getByRole('button', { name: /Save card|Create card|Add card/ }).click();
	await expect(page.getByText(/Card saved/)).toBeVisible();
	await page.goto(`${origin}/#/library`);
	await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Review 1' })).toBeVisible();
});

test('a completion the server refused is reported', async ({ page, origin }) => {
	const [lesson] = await signInWithLessons(page, origin, 2);
	await openLesson(page, lesson);
	await page.route('**/api/study/completed', (route) => route.abort('connectionrefused'));
	await page.getByRole('button', { name: 'Mark as completed' }).click();
	await expect(page.getByRole('alert')).toBeVisible();
});

test('an unreachable server is not reported as an unsupported format', async ({ page, origin }) => {
	const [lesson] = await signInWithLessons(page, origin, 2);
	await page.route('**/api/media?*', (route) => route.abort('connectionrefused'));
	await openLesson(page, lesson);
	await expect(page.getByRole('link', { name: 'Go to My learning' }).or(page.getByRole('button', { name: /Try again|Go to My learning/ })).first()).toBeVisible();
	await expect(page.getByText('This media format or codec is not supported here.')).toHaveCount(0);
});

const namesTest = createTest(async (course) => {
	const module = join(course, '01 C# basics');
	await mkdir(module, { recursive: true });
	for (const lesson of ['01 Intro', '02 3D view', '03 30 days of code']) {
		await writeFile(join(module, `${lesson}.webm`), video);
		await writeFile(join(module, `${lesson}.vtt`), subtitles);
	}
	await writeFile(join(module, '04 F# song.mp3'), video);
});

namesTest('subtitles load when a folder has # in its name', async ({ page, origin }) => {
	const [lesson] = await signInWithLessons(page, origin, 4);
	await openLesson(page, lesson);
	await expect(page.locator('track')).toHaveCount(1);
});

namesTest('the player opens the visible transcript with the keyboard on a tablet', async ({ page, origin }) => {
	await page.setViewportSize({ width: 768, height: 900 });
	const [lesson] = await signInWithLessons(page, origin, 4);
	await openLesson(page, lesson);
	const button = page.getByRole('button', { name: 'Transcript', exact: true });
	await button.press('Enter');
	await expect(button).toHaveAttribute('aria-pressed', 'true');
	await expect(page.getByRole('tab', { name: 'Transcript' })).toBeFocused();
	await expect(page.getByRole('searchbox', { name: 'Search the transcript' })).toBeVisible();
	await page.getByRole('button', { name: 'Play from 0:00' }).press('Enter');
	await button.press('Enter');
	await expect(button).toHaveAttribute('aria-pressed', 'false');
	await expect(page.getByRole('searchbox', { name: 'Search the transcript' })).toBeHidden();
	await button.press('Enter');
	await page.setViewportSize({ width: 1440, height: 900 });
	await expect(page.getByRole('tab', { name: 'Overview' })).toHaveAttribute('aria-selected', 'true');
	await expect(page.getByRole('searchbox', { name: 'Find a lesson' })).toBeVisible();
});

namesTest('the player keeps curriculum numbers when searching for lessons', async ({ page, origin }) => {
	await page.setViewportSize({ width: 1440, height: 900 });
	const [lesson] = await signInWithLessons(page, origin, 4);
	await openLesson(page, lesson);
	const search = page.getByRole('searchbox', { name: 'Find a lesson' });
	await search.fill('3D');
	await expect(page.getByRole('link', { name: 'Open lesson 1.2 3D view' })).toBeVisible();
	await page.locator('summary').filter({ hasText: 'C# basics' }).click();
	await search.fill('30');
	await expect(page.getByRole('link', { name: 'Open lesson 1.3 30 days of code' })).toBeVisible();
});

namesTest('an audio file with # in its name uses the audio player', async ({ page, origin }) => {
	const lessons = await signInWithLessons(page, origin, 4);
	await openLesson(page, lessons[3]);
	await expect(page.locator('audio')).toHaveCount(1);
	const speeds = page.getByRole('radiogroup', { name: 'Speed' });
	await speeds.getByRole('radio', { name: '1×' }).focus();
	await page.keyboard.press('ArrowRight');
	await expect(speeds.getByRole('radio', { name: '1.25×' })).toBeChecked();
	await expect(speeds.getByRole('radio', { name: '1.25×' })).toBeFocused();
});

// Only an order number is a prefix; "3D" and "30 days" keep theirs.
namesTest('a number that belongs to the title is kept', async ({ page, origin }) => {
	const lessons = await signInWithLessons(page, origin, 4);
	await openLesson(page, lessons[1]);
	await expect(page.getByRole('heading', { level: 1 })).toHaveText('3D view');
	await openLesson(page, lessons[2]);
	await expect(page.getByRole('heading', { level: 1 })).toHaveText('30 days of code');
});

// The server once served a single page shell at a time and answered 503 to everybody else.
test('several people can open the app at the same moment', async ({ page, origin }) => {
	for (let round = 0; round < 5; round++) {
		const statuses = await Promise.all(Array.from({ length: 8 }, async () => (await page.request.get(`${origin}/`)).status()));
		expect(statuses).toEqual(Array(8).fill(200));
	}
});
