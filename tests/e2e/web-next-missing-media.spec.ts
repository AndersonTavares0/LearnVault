import { expect, type Page } from '@playwright/test';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { TINY_WEBM_BASE64 } from './fixtures/tiny-webm';
import { createTest, expectNoAxeViolations, indexingFinished, openLesson, setTheme, signInWithLessons } from './web-next-support';

const videoBytes = Buffer.from(TINY_WEBM_BASE64, 'base64');
const lessonFile = '01 Lesson/Lesson.webm';
const note = 'Remember this lesson after a library refresh.';

const test = createTest(async (course) => {
	for (const folder of ['01 Lesson', '02 Next lesson']) {
		await mkdir(join(course, folder), { recursive: true });
		await writeFile(join(course, folder, 'Lesson.webm'), videoBytes);
	}
});

async function refreshCourses(page: Page, origin: string) {
	await page.goto(`${origin}/#/library`);
	await indexingFinished(page, origin);
	await page.getByRole('button', { name: 'Refresh courses' }).click();
	await expect(page.getByText('Catalog updated.', { exact: true })).toBeVisible();
}

async function openLessonWithStudyData(page: Page, origin: string) {
	await signInWithLessons(page, origin, 2);
	await page.goto(`${origin}/#/library`);
	await page.getByRole('link', { name: 'Course', exact: true }).click();
	await page.getByRole('link', { name: 'Start course' }).click();
	await expect(page.getByRole('slider', { name: 'Seek' })).toBeVisible();
	const completion = page.waitForResponse((response) =>
		new URL(response.url()).pathname === '/api/study/completed' && response.request().method() === 'POST'
	);
	await page.getByRole('button', { name: 'Mark as completed' }).click();
	const saved = await completion;
	expect(saved.ok()).toBe(true);
	await expect(page.getByRole('button', { name: 'Completed', exact: true, pressed: true })).toBeVisible();
	await page.getByRole('tab', { name: /^Notes/ }).click();
	await page.getByRole('button', { name: 'New note', exact: true }).click();
	await page.getByLabel(/Note at/).fill(note);
	await page.getByRole('button', { name: 'Save note' }).click();
	await expect(page.getByRole('tabpanel', { name: /^Notes/ }).getByText(note, { exact: true })).toBeVisible();
}

test('the end of a lesson keeps its next step readable on a dark phone', async ({ page, origin }) => {
	const [first] = await signInWithLessons(page, origin, 2);
	await setTheme(page, 'dark');
	await page.setViewportSize({ width: 375, height: 812 });
	await openLesson(page, first);
	await page.getByRole('button', { name: 'Play', exact: true }).click();
	await expect(page.getByRole('button', { name: 'Next lesson' })).toBeVisible();
	// The button fades in; axe reads the settled colours.
	await page.waitForTimeout(300);
	await expectNoAxeViolations(page, 'end of lesson, dark phone', ['video-caption']);
});

async function refreshFromLesson(page: Page, origin: string) {
	// The lesson view has no app navigation (focus mode), so go home by address.
	await page.goto(`${origin}/#/`);
	await refreshCourses(page, origin);
}

test('a missing video leaves saved progress and notes visible on the lesson', async ({ page, origin, libraryDir }) => {
	await openLessonWithStudyData(page, origin);
	const lessonUrl = page.url();

	await unlink(join(libraryDir, 'Course', lessonFile));
	await refreshFromLesson(page, origin);
	await page.goto(lessonUrl);
	await expect(page.getByText('The file for “Lesson” is not in the folder', { exact: true })).toBeVisible();
	// On a phone the panel grows with its text instead of cutting off the recovery action.
	const desktop = page.viewportSize()!;
	await page.setViewportSize({ width: 375, height: 812 });
	const panel = page.getByRole('status').filter({ hasText: 'is not in the folder' });
	const [box, action] = [(await panel.boundingBox())!, (await panel.getByRole('button', { name: 'Search again' }).boundingBox())!];
	expect(action.y + action.height).toBeLessThanOrEqual(box.y + box.height);
	await page.setViewportSize(desktop);
	await expect(page.locator('video')).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'Play', exact: true })).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'Completed', exact: true, pressed: true })).toBeVisible();
	const notesTab = page.getByRole('tab', { name: /^Notes/ });
	await expect(notesTab).toBeVisible();
	await notesTab.click();
	await expect(page.getByRole('tabpanel', { name: /^Notes/ }).getByText(note, { exact: true })).toBeVisible();
});
