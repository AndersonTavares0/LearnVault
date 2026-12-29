import { expect } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { TINY_VP9_WEBM_BASE64 } from './fixtures/tiny-webm';
import { createTest, expectNoAxeViolations, openLesson, setTheme, signIn, signInWithLessons } from './web-next-support';

// Verifies keyboard-only study ergonomics, theme/language persistence, and mobile responsiveness + WCAG 2.2 AA.

const test = createTest(async (course) => {
	const module = join(course, '01 Module');
	await mkdir(module, { recursive: true });
	await writeFile(join(module, '01 Ownership.webm'), Buffer.from(TINY_VP9_WEBM_BASE64, 'base64'));
	await writeFile(
		join(module, '01 Ownership.en.vtt'),
		'WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nOwnership ensures memory safety.\n'
	);
});

test('keyboard-only study journey works end-to-end from search to player shortcuts and note saving', async ({ page, origin }) => {
	await page.setViewportSize({ width: 1440, height: 900 });
	await signInWithLessons(page, origin, 1);

	// Wait for the topbar search input to mount, then open global search with Ctrl+K.
	const search = page.getByRole('combobox', { name: 'Search notes, courses and lessons' });
	await expect(search).toBeVisible();
	await page.keyboard.press('Control+k');
	await expect(search).toBeFocused();
	await search.fill('Ownership');
	await expect(page.getByRole('option', { name: /Ownership/i }).first()).toBeVisible();
	await page.keyboard.press('Enter');

	const player = page.getByRole('group', { name: 'Media player' });
	await expect(player).toBeVisible();
	await player.focus();

	// Toggle subtitles with C.
	const subsBtn = page.getByRole('button', { name: 'Subtitles' });
	const beforeSubs = await subsBtn.getAttribute('aria-pressed');
	await page.keyboard.press('c');
	await expect(subsBtn).toHaveAttribute('aria-pressed', beforeSubs === 'true' ? 'false' : 'true');

	// Drop a timestamp bookmark with B.
	const bookmarkSaved = page.waitForResponse((res) =>
		res.request().method() === 'POST' && new URL(res.url()).pathname === '/api/study/bookmarks' && res.status() === 201
	);
	await page.keyboard.press('b');
	await bookmarkSaved;

	// Open Shortcuts dialog with ? and dismiss cleanly with Escape.
	await page.keyboard.press('Shift+?');
	const dialog = page.getByRole('dialog');
	await expect(dialog).toBeVisible();
	await expect(dialog).toContainText('Bookmark');
	await expect(dialog).toContainText('Subtitles');
	await page.keyboard.press('Escape');
	await expect(dialog).toBeHidden();

	// Open note composer with N and save with Ctrl+Enter.
	await player.focus();
	await page.keyboard.press('n');
	const draft = page.locator('#note-draft');
	await expect(draft).toBeFocused();
	await draft.fill('Keyboard-only saved note');
	const noteSaved = page.waitForResponse((res) =>
		res.request().method() === 'POST' && new URL(res.url()).pathname === '/api/study/notes' && res.status() === 201
	);
	await draft.press('Control+Enter');
	await noteSaved;
	await expect(page.getByRole('tabpanel', { name: /^Notes/ }).getByText('Keyboard-only saved note')).toBeVisible();
});

test('language (en <-> pt-BR) and theme (light <-> dark) persist across reload with zero axe violations', async ({ page, origin }) => {
	await page.setViewportSize({ width: 1440, height: 900 });
	await signIn(page, origin);
	await page.goto(`${origin}/#/settings`);

	// Switch theme to dark and language to Portuguese.
	await setTheme(page, 'dark');
	await page.getByRole('combobox', { name: 'Language' }).click();
	await page.getByRole('option', { name: 'Português (Brasil)' }).click();
	await expect(page.locator('html')).toHaveAttribute('lang', 'pt-BR');
	await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

	await page.reload();
	await expect(page.locator('html')).toHaveAttribute('lang', 'pt-BR');
	await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
	await expectNoAxeViolations(page, 'settings-pt-dark');

	// Switch back to English and light theme and verify persistence.
	await page.getByRole('combobox', { name: 'Idioma' }).click();
	await page.getByRole('option', { name: 'English' }).click();
	await expect(page.locator('html')).toHaveAttribute('lang', 'en');
	await setTheme(page, 'light');

	await page.reload();
	await expect(page.locator('html')).toHaveAttribute('lang', 'en');
	await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
	await expectNoAxeViolations(page, 'settings-en-light');
});

test('mobile 375x812 has zero horizontal overflow, reachable study sheet, and passes axe-core', async ({ page, origin }) => {
	await page.setViewportSize({ width: 375, height: 812 });
	const [lesson] = await signInWithLessons(page, origin, 1);

	for (const hash of ['#/', '#/library', '#/review', '#/progress', '#/notes', '#/settings']) {
		await page.goto(`${origin}/${hash}`);
		await page.waitForTimeout(150);
		const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
		expect(overflow, `${hash} horizontal overflow`).toBeLessThanOrEqual(1);
	}

	await openLesson(page, lesson);
	await expect(page.locator('#lesson-notes')).toBeAttached();
	const openSheet = page.getByRole('button', { name: 'Open study panel' });
	await expect(openSheet).toBeVisible();
	await openSheet.click();
	await expect(page.locator('#lesson-notes')).toBeVisible();

	const closeSheet = page.getByRole('button', { name: 'Close study panel' });
	await closeSheet.click();
	await expect(openSheet).toBeVisible();

	const lessonOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
	expect(lessonOverflow).toBeLessThanOrEqual(1);
	await expectNoAxeViolations(page, 'lesson-mobile-375', ['video-caption']);
});
