import { expect, type Page } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { TINY_WEBM_BASE64 } from './fixtures/tiny-webm';
import { createTest, signIn, indexingFinished } from './web-next-support';

const LONG_COURSE_TITLE =
	'Complete Distributed Systems Architecture, Fault-Tolerant Consensus Protocols, Raft, Paxos, and Production Cloud Engineering Masterclass Edition';

const test = createTest(async (course) => {
	const longCourse = join(dirname(course), LONG_COURSE_TITLE);
	for (const lesson of ['01 Consensus', '02 Replication']) {
		await mkdir(join(longCourse, lesson), { recursive: true });
		await writeFile(join(longCourse, lesson, 'Lesson.webm'), Buffer.from(TINY_WEBM_BASE64, 'base64'));
	}
});

async function assertFocusedControlNotObscured(page: Page, expectedLabel: string) {
	const result = await page.evaluate(() => {
		const active = document.activeElement as HTMLElement | null;
		if (!active) return { ok: false, reason: 'no activeElement' };

		const rect = active.getBoundingClientRect();
		const cx = rect.left + rect.width / 2;
		const cy = rect.top + rect.height / 2;
		const hit = document.elementFromPoint(cx, cy) as HTMLElement | null;
		const nav = document.querySelector('nav[aria-label="Sections"]') as HTMLElement | null;
		const navRect = nav?.getBoundingClientRect() ?? null;

		const hitIsControl = Boolean(hit && (hit === active || active.contains(hit)));
		const hitIsNav = Boolean(hit && nav && (hit === nav || nav.contains(hit)));

		return {
			ok: hitIsControl && !hitIsNav && (navRect ? rect.bottom <= navRect.top : true),
			activeTag: active.tagName,
			activeText: (active.getAttribute('aria-label') || active.textContent || '').trim(),
			hitTag: hit?.tagName ?? null,
			hitText: (hit?.getAttribute('aria-label') || hit?.textContent || '').trim(),
			hitIsControl,
			hitIsNav,
			rectBottom: Math.round(rect.bottom),
			navTop: navRect ? Math.round(navRect.top) : null,
		};
	});

	expect(
		result.ok,
		`Focused control "${expectedLabel}" was obscured: ${JSON.stringify(result)}`,
	).toBe(true);
}

test('mobile bottom navigation does not obscure focused course controls (issue #642)', async ({
	page,
	origin,
}) => {
	await page.setViewportSize({ width: 390, height: 760 });
	await page.emulateMedia({ reducedMotion: 'reduce' });

	await signIn(page, origin);
	await page.goto(`${origin}/#/library`);
	await indexingFinished(page, origin);
	// On a phone refresh, import, sort and view live behind one menu.
	await page.getByRole('button', { name: 'Library options' }).click();
	await page.getByRole('menuitem', { name: 'Refresh courses' }).click();
	await expect(page.getByText('Catalog updated.', { exact: true })).toBeVisible();

	await page.getByRole('link', { name: new RegExp(LONG_COURSE_TITLE) }).first().click();
	await expect(page.getByRole('heading', { level: 1, name: LONG_COURSE_TITLE })).toBeVisible();
	await expect(page.getByRole('navigation', { name: 'Sections' })).toBeVisible();

	// Reload so sequential focus starts from the top of the document, then Tab -> Skip to content.
	await page.reload();
	await expect(page.getByRole('heading', { level: 1, name: LONG_COURSE_TITLE })).toBeVisible();
	await page.keyboard.press('Tab');
	await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused();
	await page.keyboard.press('Enter');
	await expect(page.locator('#main')).toBeFocused();

	const targets = ['Start course', 'Favorite course', `Manage ${LONG_COURSE_TITLE}`];
	const seen = new Set<string>();

	for (let step = 0; step < 15 && seen.size < targets.length; step++) {
		await page.keyboard.press('Tab');
		const label = await page.evaluate(() => {
			const el = document.activeElement as HTMLElement | null;
			return (el?.getAttribute('aria-label') || el?.textContent || '').trim();
		});
		const matched = targets.find((target) => label.includes(target));
		if (matched && !seen.has(matched)) {
			seen.add(matched);
			await assertFocusedControlNotObscured(page, matched);
		}
	}

	// The header now lists Favorite before Start course, so the order is not asserted, only that each is reached.
	expect([...seen].sort()).toEqual([...targets].sort());
});

test('narrow library keeps sort and view in one menu and can reach the last filter', async ({ page, origin }) => {
	await page.setViewportSize({ width: 320, height: 700 });
	await signIn(page, origin);
	await page.goto(`${origin}/#/library`);
	const favoritesTab = page.getByRole('group', { name: 'Show' }).getByRole('button', { name: 'Favorites' });
	await expect(page.getByRole('combobox', { name: 'Sort' })).toBeHidden();
	const openMenu = () => page.getByRole('button', { name: 'Library options' }).click();
	// The tabs scroll sideways on a phone: the last one is reachable and no page-level overflow appears.
	await favoritesTab.click();
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
	await expect(page.getByText('No favorite courses yet')).toBeVisible();
	await page.getByRole('button', { name: 'Show all courses' }).click();
	await openMenu();
	await page.getByRole('menuitemradio', { name: 'Shelf' }).click();
	await expect(page.getByRole('link', { name: LONG_COURSE_TITLE, exact: true })).toBeVisible();
	await page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: 'You' }).click();
	await page.getByRole('main').getByRole('link', { name: 'Watch history' }).click();
	await expect(page.getByRole('heading', { level: 1, name: 'Watch history' })).toBeVisible();
});

test('phone search opens focused, keeps Tab inside, and returns focus on dismissal', async ({ page, origin }) => {
	await page.setViewportSize({ width: 390, height: 760 });
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await signIn(page, origin);

	const tab = page.getByRole('button', { name: 'Search', exact: true });
	const search = page.getByRole('combobox', { name: 'Search notes, courses and lessons' });
	const close = page.getByRole('button', { name: 'Close search' });

	await tab.click();
	await expect(search).toBeFocused();
	await expect(search).toBeVisible();

	await page.keyboard.press('Tab');
	await expect(close).toBeFocused();
	await page.keyboard.press('Tab');
	await expect(search).toBeFocused();
	await page.keyboard.press('Shift+Tab');
	await expect(close).toBeFocused();

	await page.keyboard.press('Escape');
	await expect(tab).toBeFocused();
	await expect(search).toBeHidden();

	// The shortcut also opens the full-screen palette on a phone, where the rail field is hidden.
	await page.keyboard.press('/');
	await expect(search).toBeFocused();
	await expect(search).toBeVisible();
	await close.click();
	await expect(tab).toBeFocused();

	await page.setViewportSize({ width: 1280, height: 800 });
	await expect(page.getByRole('button', { name: 'Keyboard shortcuts' })).toBeVisible();
	await page.keyboard.press('/');
	await expect(search).toBeFocused();
	await expect(search).toBeVisible();
});

const libraryTest = createTest(async (course) => {
	await Promise.all(Array.from({ length: 65 }, async (_, index) => {
		const folder = join(dirname(course), `Synthetic course ${index + 1}`);
		await mkdir(folder, { recursive: true });
		await writeFile(join(folder, 'Lesson.webm'), Buffer.from(TINY_WEBM_BASE64, 'base64'));
	}));
});

libraryTest('returning to a filtered library keeps its expanded list and scroll position', async ({ page, origin }) => {
	await page.setViewportSize({ width: 1440, height: 900 });
	await signIn(page, origin);
	await page.goto(`${origin}/#/library`);
	const search = page.getByRole('searchbox', { name: 'Search courses' });
	await search.fill('Synthetic');
	await expect(page.getByText('65 courses found')).toBeVisible();
	await page.getByRole('button', { name: 'Show more courses' }).click();
	const last = page.getByRole('link', { name: 'Synthetic course 65', exact: true });
	await last.scrollIntoViewIfNeeded();
	const main = page.getByRole('main');
	const before = await main.evaluate((element) => element.scrollTop);
	expect(before).toBeGreaterThan(1_000);
	await last.click();
	await expect(page.getByRole('heading', { level: 1, name: 'Synthetic course 65' })).toBeVisible();
	// The breadcrumb returns to the library with the filter the learner left.
	await page.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('link', { name: 'Library', exact: true }).click();
	await expect(search).toHaveValue('Synthetic');
	await expect(last).toBeInViewport();
	await expect.poll(() => main.evaluate((element) => element.scrollTop)).toBeGreaterThanOrEqual(before - 50);
});
