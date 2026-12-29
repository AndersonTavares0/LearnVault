import { expect, type APIRequestContext, type Page } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { TINY_WEBM_BASE64 } from './fixtures/tiny-webm';
import { createTest, expectNoAxeViolations, openLesson, PASSWORD, signIn, signInWithLessons } from './web-next-support';

// Two accounts in one browser: a tab keeps the account it opened with, whatever the shared cookie says.

const ANA = 'a long student passphrase';

const test = createTest(async (course) => {
	const module = join(course, '01 Module');
	await mkdir(module, { recursive: true });
	for (const lesson of ['01 Intro', '02 Next']) await writeFile(join(module, `${lesson}.webm`), Buffer.from(TINY_WEBM_BASE64, 'base64'));
});

const createAna = async (request: APIRequestContext, origin: string) => {
	await expect(await request.post(`${origin}/api/admin/users`, { headers: { Origin: origin }, data: { username: 'ana', password: ANA } })).toBeOK();
};

/** Replaces the cookie the tabs share and tells none of them, as when the browser blocks storage. */
const swapCookie = async (page: Page, origin: string, username: string, password: string) => {
	await expect(await page.request.post(`${origin}/api/login`, { headers: { Origin: origin }, data: { username, password } })).toBeOK();
};

const studyOf = async (page: Page, origin: string) => {
	const [notes, state, focus] = await Promise.all(['study/notes', 'study/state', 'focus/sessions'].map(async (path) => (await (await page.request.get(`${origin}/api/${path}`)).json()).items));
	return { notes, state, focus };
};
const NOTHING = { notes: [], state: [], focus: [] };

const greeting = (page: Page, name: string) => page.getByRole('heading', { level: 1, name: new RegExp(`, ${name}$`) });

test('a tab of the previous account writes nothing to the new one and keeps its text out of sight', async ({ page, origin }) => {
	const [lesson] = await signInWithLessons(page, origin, 2);
	await createAna(page.request, origin);
	await openLesson(page, lesson);
	await page.getByRole('button', { name: 'New note', exact: true }).click();
	await page.locator('#note-draft').fill('Private to admin');
	await swapCookie(page, origin, 'ana', ANA);
	const answered = page.waitForResponse((response) => response.request().method() === 'POST');
	await page.locator('#note-draft').press('Control+Enter');
	await answered;
	expect(await studyOf(page, origin)).toEqual(NOTHING);

	await expect(page.getByRole('heading', { name: 'Another account is signed in' })).toBeVisible();
	await expect(page.getByText('Private to admin')).toHaveCount(0);

	await expectNoAxeViolations(page, 'another account');

	// The owner comes back: the text is still there.
	await swapCookie(page, origin, 'admin', PASSWORD);
	await page.getByRole('button', { name: 'Check again' }).click();
	await expect(page.locator('#note-draft')).toHaveValue('Private to admin');

	await swapCookie(page, origin, 'ana', ANA);
	await page.locator('#note-draft').press('Control+Enter');
	await page.getByRole('button', { name: 'Discard the text and continue' }).click();
	await expect(greeting(page, 'ana')).toBeVisible();
	expect(await studyOf(page, origin)).toEqual(NOTHING);
});

test('completing a lesson in a stale tab changes nothing and opens the new account', async ({ page, origin }) => {
	const [lesson] = await signInWithLessons(page, origin, 2);
	await createAna(page.request, origin);
	await openLesson(page, lesson);
	await swapCookie(page, origin, 'ana', ANA);
	const answered = page.waitForResponse((response) => response.request().method() === 'POST');
	await page.getByRole('button', { name: 'Mark as completed' }).first().click();
	await answered;
	expect(await studyOf(page, origin)).toEqual(NOTHING);
	await expect(greeting(page, 'ana')).toBeVisible();
});

test('signing in as someone else moves the other tabs to that account without the old data', async ({ page, origin, context }) => {
	const [lesson] = await signInWithLessons(page, origin, 2);
	await createAna(page.request, origin);
	await expect(await page.request.post(`${origin}/api/study/notes`, { headers: { Origin: origin }, data: { media_id: lesson.mediaId, position_seconds: 0, content: 'Admin only' } })).toBeOK();
	await page.goto(`${origin}/#/notes`);
	await expect(page.getByText('Admin only')).toBeVisible();

	await context.clearCookies(); // the session ends while the tab sits idle
	const other = await context.newPage();
	await signIn(other, origin, 'ana', ANA);
	await expect(greeting(page, 'ana')).toBeVisible();
	await page.goto(`${origin}/#/notes`);
	await expect(page.getByRole('heading', { level: 1, name: 'Notes' })).toBeVisible();
	await expect(page.getByText('Admin only')).toHaveCount(0);
});

test('a note being edited on the Notes page waits for its owner too', async ({ page, origin, context }) => {
	const [lesson] = await signInWithLessons(page, origin, 2);
	await createAna(page.request, origin);
	await expect(await page.request.post(`${origin}/api/study/notes`, { headers: { Origin: origin }, data: { media_id: lesson.mediaId, position_seconds: 0, content: 'Admin only' } })).toBeOK();
	await page.goto(`${origin}/#/notes`);
	await page.getByRole('button', { name: /^Edit/ }).click();
	await page.getByRole('textbox', { name: /note/i }).fill('Admin only, longer');

	const other = await context.newPage();
	await other.goto(`${origin}/#/you`);
	await other.getByRole('button', { name: 'Sign out' }).last().click();
	// The expired tab is the one the next person signs in from.
	await page.getByLabel('Username', { exact: true }).fill('ana');
	await page.getByLabel('Password', { exact: true }).fill(ANA);
	await page.getByRole('button', { name: 'Sign in' }).click();
	await expect(page.getByRole('heading', { name: 'Another account is signed in' })).toBeVisible();

	await swapCookie(page, origin, 'admin', PASSWORD);
	await page.getByRole('button', { name: 'Check again' }).click();
	await page.goto(`${origin}/#/notes`);
	await expect(page.getByRole('textbox', { name: /note/i })).toHaveValue('Admin only, longer');
});

test('a student loses a course on revocation and recovers saved notes on regrant', async ({ page, browser, origin }) => {
	const [lesson] = await signInWithLessons(page, origin, 2);
	const admin = { headers: { Origin: origin } };
	const created = await page.request.post(origin + '/api/admin/users', { ...admin, data: { username: 'ana', password: ANA, allowed_course_ids: [lesson.courseId] } });
	await expect(created).toBeOK();
	const { user_id: studentId } = await created.json();
	const setGrants = (ids: string[]) => page.request.put(origin + '/api/admin/users/' + studentId + '/courses', { ...admin, data: { allowed_course_ids: ids } });
	const viewer = await browser.newContext();
	try {
		const student = await viewer.newPage();
		await signIn(student, origin, 'ana', ANA);
		await openLesson(student, lesson);
		await student.getByRole('button', { name: 'New note', exact: true }).click();
		const field = student.locator('#note-draft');
		const noteResponse = (content: string) => student.waitForResponse((response) => {
			const request = response.request();
			return request.method() === 'POST' && new URL(request.url()).pathname === '/api/study/notes' &&
				request.postDataJSON()?.content === content;
		});
		await field.fill('Student saved note');
		const saved = noteResponse('Student saved note');
		await field.press('Control+Enter');
		expect((await saved).status()).toBe(201);
		const savedNotes = student.getByRole('tabpanel', { name: /^Notes/ }).locator('ol');
		await expect(savedNotes.getByText('Student saved note')).toBeVisible();
		expect((await studyOf(page, origin)).notes).toEqual([]);
		await field.fill('Student pending note');
		const revoked = await setGrants([]);
		await expect(revoked).toBeOK();
		expect((await revoked.json()).allowed_course_ids).toEqual([]);
		await expect(student.getByRole('button', { name: 'Save note', exact: true })).toBeEnabled();
		const rejected = noteResponse('Student pending note');
		await field.press('Control+Enter');
		expect((await rejected).status()).toBe(404);
		expect((await studyOf(student, origin)).notes).toEqual([]);
		await expect(await setGrants([lesson.courseId])).toBeOK();
		await student.reload();
		await expect(savedNotes.getByText('Student saved note')).toBeVisible();
		await expect(savedNotes.getByText('Student pending note')).toHaveCount(0);
	} finally {
		await viewer.close();
	}
});

test('global search isolates notes across accounts and hides revoked courses until regrant', async ({ page, browser, origin }) => {
	const [lesson] = await signInWithLessons(page, origin, 2);
	const admin = { headers: { Origin: origin } };
	await expect(await page.request.post(`${origin}/api/study/notes`, {
		...admin,
		data: { media_id: lesson.mediaId, position_seconds: 12, content: 'Admin secret intro note' }
	})).toBeOK();

	const created = await page.request.post(`${origin}/api/admin/users`, {
		...admin,
		data: { username: 'ana', password: ANA, allowed_course_ids: [lesson.courseId] }
	});
	await expect(created).toBeOK();
	const { user_id: studentId } = await created.json();
	const setGrants = (ids: string[]) => page.request.put(`${origin}/api/admin/users/${studentId}/courses`, { ...admin, data: { allowed_course_ids: ids } });

	const viewer = await browser.newContext();
	try {
		const student = await viewer.newPage();
		await signIn(student, origin, 'ana', ANA);
		await expect(await student.request.post(`${origin}/api/study/notes`, {
			headers: { Origin: origin },
			data: { media_id: lesson.mediaId, position_seconds: 24, content: 'Student private intro note' }
		})).toBeOK();

		type SearchBody = {
			notes: { snippet: string }[];
			courses: { title: string }[];
			lessons: { title: string }[];
			flashcards?: { snippet: string }[];
			bookmarks?: { snippet: string }[];
		};
		const searchAsStudent = async (query: string) => {
			const res = await student.request.get(`${origin}/api/search?q=${encodeURIComponent(query)}`);
			await expect(res).toBeOK();
			return await res.json() as SearchBody;
		};

		// With access: student sees own note and lesson, never admin's private note.
		const granted = await searchAsStudent('intro');
		expect(granted.notes.some((n) => n.snippet.includes('Student private'))).toBe(true);
		expect(granted.notes.some((n) => n.snippet.includes('Admin secret'))).toBe(false);
		expect(granted.lessons.length).toBeGreaterThan(0);

		// Revoked: search returns zero results across notes, courses, lessons, flashcards, and bookmarks.
		await expect(await setGrants([])).toBeOK();
		const revoked = await searchAsStudent('intro');
		expect(revoked.notes).toEqual([]);
		expect(revoked.courses).toEqual([]);
		expect(revoked.lessons).toEqual([]);
		expect(revoked.flashcards ?? []).toEqual([]);
		expect(revoked.bookmarks ?? []).toEqual([]);

		// Re-granted: student's own note and lesson return, admin's note stays isolated.
		await expect(await setGrants([lesson.courseId])).toBeOK();
		const restored = await searchAsStudent('intro');
		expect(restored.notes.some((n) => n.snippet.includes('Student private'))).toBe(true);
		expect(restored.notes.some((n) => n.snippet.includes('Admin secret'))).toBe(false);
		expect(restored.lessons.length).toBeGreaterThan(0);
	} finally {
		await viewer.close();
	}
});
