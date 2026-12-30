import { expect, type Page } from '@playwright/test';
import { mkdir, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { TINY_WEBM_BASE64 } from './fixtures/tiny-webm';
import { createTest, signIn } from './web-next-support';

const videoBytes = Buffer.from(TINY_WEBM_BASE64, 'base64');
const lessonFile = '01 Lesson/Lesson.webm';
const note = 'Remember this lesson after a library refresh.';

const test = createTest(async (course) => {
	for (const folder of ['01 Lesson', '02 Next lesson']) {
		await mkdir(join(course, folder), { recursive: true });
		await writeFile(join(course, folder, 'Lesson.webm'), videoBytes);
	}
});

for (const [route, dependency, message, recovered] of [
	['library', '**/api/catalog', 'Could not load your library.', 'Library'],
	['history', '**/api/study/**', 'Could not load your history.', 'Progress'],
	['notes', '**/api/catalog', 'Could not load your notebook.', 'Notes'],
	['review', '**/api/catalog', 'Could not load your review cards.', 'Review']
] as const) {
	test(`${route || 'library'} distinguishes a failed request from an empty collection and retries`, async ({ page, origin }) => {
		await signIn(page, origin);
		await page.route(dependency, (request) => request.fulfill({ status: 503, body: '' }));
		await page.goto(`${origin}/#/${route}`);
		await page.reload();
		await expect(page.getByRole('alert').filter({ hasText: message })).toBeVisible();
		await page.unroute(dependency);
		// Progress has other sections that failed too, each with its own retry.
		const failed = route === 'history' ? page.getByRole('region', { name: 'Watch history' }) : page;
		await failed.getByRole('button', { name: 'Try again' }).click();
		await expect(page.getByRole('heading', { level: 1, name: recovered })).toBeVisible();
		await expect(page.getByRole('alert').filter({ hasText: message })).toHaveCount(0);
	});
}

async function manifest(root: string) {
	const paths = (await readdir(root, { recursive: true, withFileTypes: true }))
		.filter((entry) => !entry.isDirectory())
		.map((entry) => relative(root, join(entry.parentPath, entry.name)))
		.sort();
	return Promise.all(paths.map(async (path) => {
		const { size, mtimeMs } = await stat(join(root, path));
		return { path, size, mtimeMs };
	}));
}

async function refreshCourses(page: Page, origin: string) {
	await page.goto(`${origin}/#/library`);
	let response: import('@playwright/test').Response | undefined;
	for (let attempt = 0; attempt < 6; attempt++) {
		const scan = page.waitForResponse((candidate) =>
			new URL(candidate.url()).pathname === '/api/admin/catalog/rescan' && candidate.request().method() === 'POST'
		);
		await page.getByRole('button', { name: 'Refresh courses' }).click();
		response = await scan;
		if (response.status() !== 409) break;
		await expect(page.getByText('A rescan is already in progress.', { exact: true })).toBeVisible();
		await expect.poll(async () => {
			const status = await page.request.get(`${origin}/api/indexing`);
			if (!status.ok()) return false;
			const payload = await status.json() as { status?: string };
			return payload.status !== 'running';
		}, { timeout: 10_000 }).toBe(true);
	}
	expect(response?.status(), 'manual rescan should succeed; only a 409 lock conflict is retried').toBe(202);
	await expect(page.getByText('Catalog updated.', { exact: true })).toBeVisible();
}

async function waitForInitialIndexing(page: Page, origin: string) {
	await expect.poll(async () => {
		const response = await page.request.get(`${origin}/api/indexing`);
		if (!response.ok()) return false;
		const status = await response.json() as { status?: string; started_at?: number | null; finished_at?: number | null };
		return Boolean(status.started_at && status.finished_at && status.status !== 'running');
	}, { timeout: 30_000 }).toBe(true);
}

async function openLessonWithStudyData(page: Page, origin: string) {
	await signIn(page, origin);
	await waitForInitialIndexing(page, origin);
	await refreshCourses(page, origin);
	await page.getByRole('link', { name: 'Course', exact: true }).click();
	await page.getByRole('link', { name: 'Start course' }).click();
	await expect(page.getByRole('slider', { name: 'Seek' })).toBeVisible();
	const completion = page.waitForResponse((response) =>
		new URL(response.url()).pathname === '/api/study/completed' && response.request().method() === 'POST'
	);
	await page.getByRole('button', { name: 'Mark as completed' }).click();
	const saved = await completion;
	expect(saved.ok()).toBe(true);
	const { media_id: mediaId } = await saved.json() as { media_id: string };
	await expect(page.getByRole('button', { name: 'Completed', exact: true, pressed: true })).toBeVisible();
	await page.getByRole('tab', { name: /^Notes/ }).click();
	await page.getByRole('button', { name: 'New note', exact: true }).click();
	await page.getByLabel(/Note at/).fill(note);
	await page.getByRole('button', { name: 'Save note' }).click();
	await expect(page.getByRole('tabpanel', { name: /^Notes/ }).getByText(note, { exact: true })).toBeVisible();
	return mediaId;
}

async function refreshFromLesson(page: Page, origin: string) {
	// The lesson view has no app navigation (focus mode), so go home by address.
	await page.goto(`${origin}/#/`);
	await refreshCourses(page, origin);
}

async function expectSavedNoteInNotebook(page: Page, origin: string) {
	await page.goto(`${origin}/#/notes`);
	await expect(page.getByRole('heading', { name: 'Notes', level: 1 })).toBeVisible();
	await expect(page.getByText(note, { exact: true })).toBeVisible();
}

test('a deleted lesson video shows recovery and plays again with saved study data after restoration', async ({ page, origin, libraryDir }) => {
	const before = await manifest(libraryDir);
	const videoPath = join(libraryDir, 'Course', lessonFile);
	const mediaId = await openLessonWithStudyData(page, origin);
	const lessonUrl = page.url();
	expect(await manifest(libraryDir)).toEqual(before);

	await unlink(videoPath);
	await refreshFromLesson(page, origin);
	await page.goto(lessonUrl);
	await expect(page.getByText('The file for “Lesson” is not in the folder', { exact: true })).toBeVisible();
	await expect(page.locator('video')).toHaveCount(0);
	const progress = await page.request.get(`${origin}/api/study/progress`, { params: { media_id: mediaId } });
	await expect(progress).toBeOK();
	expect(await progress.json()).toMatchObject({ recorded: true, completed: true });
	await expectSavedNoteInNotebook(page, origin);
	expect(await manifest(libraryDir)).toEqual(before.filter(({ path }) => path !== join('Course', lessonFile)));

	await writeFile(videoPath, videoBytes);
	const restored = await manifest(libraryDir);
	await refreshFromLesson(page, origin);
	await page.goto(lessonUrl);
	await expect(page.getByRole('button', { name: 'Completed', exact: true, pressed: true })).toBeVisible();
	await page.getByRole('tab', { name: /^Notes/ }).click();
	await expect(page.getByRole('tabpanel', { name: /^Notes/ }).getByText(note, { exact: true })).toBeVisible();
	await page.getByRole('button', { name: 'Play', exact: true }).click();
	await expect.poll(() => page.locator('video').evaluate((video: HTMLVideoElement) => video.currentTime)).toBeGreaterThan(0);
	expect(await manifest(libraryDir)).toEqual(restored);
});

async function renameCourseAndRefresh(page: Page, origin: string, libraryDir: string) {
	await rename(join(libraryDir, 'Course'), join(libraryDir, 'Moved course'));
	await refreshFromLesson(page, origin);
}

test('renaming a course folder preserves access to notes and leaves the renamed files untouched', async ({ page, origin, libraryDir }) => {
	const before = await manifest(libraryDir);
	await openLessonWithStudyData(page, origin);
	await renameCourseAndRefresh(page, origin, libraryDir);
	await expect(page.getByRole('link', { name: 'Course', exact: true })).toBeVisible();
	await expectSavedNoteInNotebook(page, origin);
	expect(await manifest(libraryDir)).toEqual(before.map((file) => ({
		...file,
		path: join('Moved course', file.path.slice('Course'.length + 1))
	})));
});
