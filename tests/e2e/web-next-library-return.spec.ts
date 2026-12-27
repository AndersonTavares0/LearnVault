import { expect } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { TINY_WEBM_BASE64 } from './fixtures/tiny-webm';
import { basicLibrary, createTest, signIn, signInWithLessons } from './web-next-support';

const test = createTest(async (course) => {
	const media = Buffer.from(TINY_WEBM_BASE64, 'base64');
	await Promise.all(Array.from({ length: 72 }, async (_, index) => {
		const title = `Workshop ${String(index + 1).padStart(2, '0')}`;
		const folder = join(dirname(course), title, '01 Introduction');
		await mkdir(folder, { recursive: true });
		await writeFile(join(folder, 'Intro.webm'), media);
	}));
});

for (const width of [375, 1440]) {
	test(`returning to a filtered library restores the expanded batch and the course focus at ${width}px`, async ({ page, origin }) => {
		await page.setViewportSize({ width, height: width === 375 ? 812 : 900 });
		await signIn(page, origin);
		await page.goto(`${origin}/#/library?q=Workshop`);
		const batch = page.getByRole('button', { name: 'Show more courses' });
		await batch.press('Enter');
		const last = page.getByRole('link', { name: 'Workshop 61', exact: true });
		await expect(last).toBeFocused();
		const main = page.getByRole('main');
		expect(await main.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
		await last.press('Enter');
		await expect(page.getByRole('heading', { name: 'Workshop 61' })).toBeVisible();
		const back = width === 375
			? page.getByRole('link', { name: 'Back to Library' })
			: page.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('link', { name: 'Library' });
		await back.press('Enter');
		await expect(page).toHaveURL(/library\?q=Workshop/);
		await expect(last).toBeInViewport();
		await expect(last).toBeFocused();
	});
}

// A small library: the lesson link needs its course indexed, and the first scan takes seconds for 72 of them.
createTest(basicLibrary)('returning to the library from a lesson focuses the course it belongs to', async ({ page, origin }) => {
	await signInWithLessons(page, origin, 2);
	await page.goto(`${origin}/#/library`);
	await page.getByRole('link', { name: /^Start Course/ }).press('Enter');
	await expect(page).toHaveURL(/#\/course\/[^/]+\/.+/);
	await expect(page.getByRole('heading', { level: 1, name: 'Ownership' })).toBeAttached();
	await page.goBack();
	await expect(page.getByRole('link', { name: 'Course', exact: true })).toBeFocused();
});
