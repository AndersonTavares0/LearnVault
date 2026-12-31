import { expect, type Page } from '@playwright/test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { TINY_VP9_WEBM_BASE64, TINY_WEBM_BASE64 } from './fixtures/tiny-webm';
import { makeHostilePdfs, makePdf } from './fixtures/make-pdf';
import { chooseSettingsSection, chooseModuleAction, collectCspViolations, createTest, expectNoAxeViolations, setTheme, signIn } from './web-next-support';

// The parts of the React app that need real media: the player's control bar, notes with formatting,
// the PDF editor and the dark theme. The library has one playable video lesson and one PDF lesson.
const test = createTest(async (library) => {
	await mkdir(join(library, '01 Video'), { recursive: true });
	// VP9 video-only WebM works both natively and through ffmpeg's `-c:v copy -f mp4` smart remux in Chromium.
	await writeFile(join(library, '01 Video', 'Lesson.webm'), Buffer.from(TINY_VP9_WEBM_BASE64, 'base64'));
	// Language-suffixed sidecar subtitles must reach the lesson as selectable caption and transcript tracks.
	await writeFile(join(library, '01 Video', 'Lesson.en.vtt'), 'WEBVTT\n\n00:00:00.000 --> 00:00:00.500\nHello\n\n00:00:00.625 --> 00:00:01.900\nOwnership guarantees memory safety\n');
	await writeFile(join(library, '01 Video', 'Lesson.pt-BR.vtt'), 'WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nOlá\n');
	// A lesson that holds two videos: switching between them changes the player's source.
	await mkdir(join(library, '03 Pair', 'Both'), { recursive: true });
	await writeFile(join(library, '03 Pair', 'Both', 'a.webm'), Buffer.from(TINY_WEBM_BASE64, 'base64'));
	await writeFile(join(library, '03 Pair', 'Both', 'b.webm'), Buffer.from(TINY_WEBM_BASE64, 'base64'));
	for (const [name, bytes] of Object.entries(makeHostilePdfs())) {
		await mkdir(join(library, '04 Hostile', name), { recursive: true });
		await writeFile(join(library, '04 Hostile', name, `${name}.pdf`), bytes);
	}
	await mkdir(join(library, '02 Reading', 'Guide'), { recursive: true });
	await writeFile(join(library, '02 Reading', 'Guide', 'Guide.pdf'), makePdf(['Exercise 1', 'Write a function longest that takes two slices']));
});

// A lesson video that has no subtitle file is normal in a course folder, so the captions rule is left out here.
const NO_CAPTIONS = ['video-caption'];

async function openCourse(page: Page, origin: string) {
	await signIn(page, origin);
	await page.goto(`${origin}/#/library`);
	// The fixture exists at startup. Wait for its card instead of racing startup indexing with a refresh.
	await page.getByRole('link', { name: 'Course', exact: true }).first().click();
}

/** The lesson view has no app header, so a theme is chosen on the course page before the lesson opens. */
async function openVideoLesson(page: Page, origin: string, theme?: 'light' | 'dark') {
	await openCourse(page, origin);
	if (theme) await setTheme(page, theme);
	await page.getByRole('link', { name: 'Start course' }).click();
	await expect(page.getByRole('slider', { name: 'Seek' })).toBeVisible();
}

test('the player has one control bar that works, keeps cinema mode and passes axe in both themes', async ({ page, origin }) => {
	const violations = collectCspViolations(page);
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await openVideoLesson(page, origin, 'light');
	const video = page.locator('video');
	expect(await video.getAttribute('controls')).toBeNull();
	await page.getByRole('button', { name: 'Play', exact: true }).click();
	await expect.poll(() => video.evaluate((element: HTMLVideoElement) => !element.paused)).toBe(true);
	await page.getByRole('button', { name: 'Pause' }).click();
	await page.getByLabel('Speed').selectOption('1.5');
	expect(await video.evaluate((element: HTMLVideoElement) => element.playbackRate)).toBe(1.5);
	// The sidecar subtitle is offered, can be hidden, and hiding removes the track.
	// Subtitles are chosen in the player settings menu.
	const chooseSubtitle = async (name: string) => {
		await page.getByRole('button', { name: 'Player settings' }).click();
		await page.getByRole('menuitem', { name: 'Subtitles' }).click();
		await page.getByRole('menuitemradio', { name, exact: true }).click();
		// A radio choice leaves the menus open: the first Escape closes the Subtitles submenu, the second the settings menu.
		await page.keyboard.press('Escape');
		await page.keyboard.press('Escape');
		await expect(page.locator('[role="menu"][data-open]')).toHaveCount(0);
	};
	await expect(page.locator('video track')).toHaveCount(1);
	await chooseSubtitle('Off');
	await expect(page.locator('video track')).toHaveCount(0);
	await chooseSubtitle('Lesson.en.vtt');
	await expect(page.locator('video track')).toHaveCount(1);
	await expectNoAxeViolations(page, 'lesson light', NO_CAPTIONS);

	// Shortcuts act while the player has focus.
	await page.getByRole('group', { name: 'Media player' }).focus();
	await page.keyboard.press('k');
	await expect.poll(() => video.evaluate((element: HTMLVideoElement) => !element.paused)).toBe(true);
	await page.keyboard.press('k');

	await page.getByRole('button', { name: 'Cinema mode' }).click();
	await page.reload();
	await expect(page.getByRole('button', { name: 'Cinema mode' })).toHaveAttribute('aria-pressed', 'true');
	await page.getByRole('link', { name: 'Back to course' }).click();
	await setTheme(page, 'dark');
	await page.goBack();
	await expectNoAxeViolations(page, 'lesson dark', NO_CAPTIONS);
	// The server keeps the speed and subtitle language for the user, not the browser.
	await page.evaluate(() => localStorage.clear());
	await page.reload();
	await expect(page.getByLabel('Speed')).toHaveValue('1.5');
	await expect(page.locator('video track')).toHaveCount(1);
	expect(violations).toEqual([]);
});

test('opening a video lesson from the course does not shift the layout', async ({ page, origin }) => {
	await openCourse(page, origin);
	await page.addInitScript(() => {
		const state = window as typeof window & { __cls?: number };
		state.__cls = 0;
		new PerformanceObserver((list) => {
			for (const entry of list.getEntries()) {
				const shift = entry as PerformanceEntry & { value: number; hadRecentInput: boolean };
				if (!shift.hadRecentInput) state.__cls = (state.__cls ?? 0) + shift.value;
			}
		}).observe({ type: 'layout-shift' });
	});
	await page.reload();
	await page.getByRole('link', { name: 'Start course' }).waitFor();
	await page.evaluate(() => { (window as typeof window & { __cls?: number }).__cls = 0; });
	await page.getByRole('link', { name: 'Start course' }).click();
	await expect(page.getByRole('slider', { name: 'Seek' })).toBeVisible();
	await page.waitForTimeout(500);
	expect(await page.evaluate(() => (window as typeof window & { __cls?: number }).__cls ?? 0)).toBeLessThan(0.1);
});

test('the transcript switches subtitle language, keeps sidebar focus and gives cue timestamps a 44px phone target', async ({ page, origin }) => {
	await openVideoLesson(page, origin);
	const controls = page.getByRole('toolbar', { name: 'Player controls' });
	await controls.getByRole('button', { name: 'Transcript' }).click();
	const transcript = page.getByRole('complementary', { name: 'Transcript' });
	const list = transcript.getByRole('list', { name: 'Transcript' });
	await expect(list).toContainText('Hello');
	await expectNoAxeViolations(page, 'lesson transcript', NO_CAPTIONS);
	await transcript.getByRole('combobox', { name: 'Subtitle language' }).click();
	await page.getByRole('option', { name: /PT-BR/ }).click();
	await expect(list).toContainText('Olá');

	const back = transcript.getByRole('button', { name: 'Contents' });
	await back.focus();
	await back.press('Enter');
	const outline = page.getByRole('complementary', { name: 'Course outline' });
	await expect(outline).toBeVisible();
	await expect(outline.getByRole('button', { name: 'Transcript' })).toBeFocused();

	await page.setViewportSize({ width: 375, height: 812 });
	await page.getByRole('tab', { name: 'Transcript' }).click();
	const sheet = page.getByRole('tabpanel');
	const time = sheet.getByRole('button', { name: /Play from/ }).first();
	await expect(time).toBeVisible();
	const box = await time.boundingBox();
	expect(box).not.toBeNull();
	expect(box!.width).toBeGreaterThanOrEqual(44);
	expect(box!.height).toBeGreaterThanOrEqual(44);
});

test('global search opens a subtitle cue at its timestamp without fetching media files', async ({ page, origin }) => {
	await openCourse(page, origin);
	const mediaRequests: string[] = [];
	const searchRequests: string[] = [];
	page.on('request', (request) => {
		const path = new URL(request.url()).pathname;
		if (path === '/api/media') mediaRequests.push(request.url());
		if (path === '/api/search') searchRequests.push(request.url());
	});
	const search = page.getByRole('combobox', { name: 'Search notes, courses and lessons' });
	await search.fill('guarantees');
	const option = page.getByRole('option', { name: /guarantees memory safety/i });
	await expect(option).toBeVisible();
	expect(mediaRequests).toEqual([]);
	expect(searchRequests.length).toBeGreaterThan(0);
	await option.click();
	await expect(page).toHaveURL(/\/course\/[^/]+\/[^?]+\?t=0\.625$/);
	await expect(page.getByRole('heading', { level: 1, name: 'Video' })).toBeVisible();
	await expect.poll(() => page.locator('video').evaluate((video) => video.currentTime)).toBeCloseTo(0.625, 2);
});

test('global search shows every scope filter on a phone', async ({ page, origin }) => {
	await page.setViewportSize({ width: 375, height: 812 });
	await signIn(page, origin);
	await page.getByRole('button', { name: 'Search', exact: true }).click();
	await page.getByRole('combobox', { name: 'Search notes, courses and lessons' }).fill('guarantees');
	const scopes = page.getByRole('tablist', { name: 'Search scope' });
	await expect(scopes.getByRole('tab')).toHaveCount(6);
	expect(await scopes.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);

	const transcripts = scopes.getByRole('tab', { name: /Transcripts/ });
	await expect(transcripts).toBeInViewport({ ratio: 1 });
	expect((await transcripts.boundingBox())?.height).toBeGreaterThanOrEqual(44);
	await transcripts.click();
	await expect(transcripts).toHaveAttribute('aria-selected', 'true');
	await expect(page.getByRole('option', { name: /guarantees memory safety/i })).toBeVisible();
});

test('the player settings menu opens inside the fullscreen player', async ({ page, origin }) => {
	await openVideoLesson(page, origin);
	await page.getByRole('button', { name: 'Fullscreen' }).click();
	await expect.poll(() => page.evaluate(() => Boolean(document.fullscreenElement))).toBe(true);
	await page.getByRole('button', { name: 'Player settings' }).click();
	const item = page.getByRole('menuitem', { name: 'Loop a section' });
	await expect(item).toBeVisible();
	// A menu mounted outside the fullscreen element would be open but invisible.
	expect(await item.evaluate((element) => Boolean(document.fullscreenElement?.contains(element)))).toBe(true);
});

test('the lesson tools stay on one row and the page never scrolls sideways', async ({ page, origin }) => {
	await openVideoLesson(page, origin, 'light');
	const tools = page.getByRole('tablist', { name: 'Lesson tools' });
	// Desktop keeps Contents and Transcript in the right column; phones add them to the tabs.
	await expect(tools.getByRole('tab')).toHaveText([/^Notes\s*\d+$/, /^Cards\s*\d+$/, 'Overview']);
	await page.setViewportSize({ width: 390, height: 844 });
	await expect(tools.getByRole('tab')).toHaveText(['Contents', /^Notes\s*\d+$/, /^Cards\s*\d+$/, 'Transcript']);
	await page.evaluate(() => document.fonts.ready.then(() => undefined));
	for (const theme of ['light', 'dark'] as const) {
		if (theme === 'dark') {
			await page.setViewportSize({ width: 1280, height: 720 });
			await page.getByRole('link', { name: 'Back to course' }).click();
			await setTheme(page, 'dark');
			await page.goBack();
			await expect(tools).toBeVisible();
		}
		for (const width of [320, 390, 768]) {
			await page.setViewportSize({ width, height: 844 });
			const context = `${width}px ${theme}`;
			expect(await tools.getByRole('tab').evaluateAll((tabs) => new Set(tabs.map((tab) => tab.getBoundingClientRect().top)).size), context).toBe(1);
			expect(await page.getByRole('main').evaluate((main) => main.scrollWidth - main.clientWidth), context).toBeLessThanOrEqual(1);
			for (const tab of await tools.getByRole('tab').all()) {
				expect(await tab.evaluate((el) => el.getBoundingClientRect().height), context).toBeGreaterThanOrEqual(44);
			}
		}
	}
});

test('notes take formatting, show it, and are found from the course card', async ({ page, origin }) => {
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await openVideoLesson(page, origin);
	await page.getByRole('tab', { name: /^Notes/ }).click();
	await page.getByRole('button', { name: 'New note', exact: true }).click();
	const field = page.getByLabel(/Note at/);
	await expect(field).toBeFocused();
	await page.keyboard.type('remember this');
	await field.press('Control+A');
	await page.getByRole('button', { name: 'Bold' }).click();
	await expect(field).toHaveValue('**remember this**');
	await page.getByRole('button', { name: 'Save note' }).click();
	await expect(page.locator('span.font-bold', { hasText: 'remember this' })).toBeVisible();
	await expect(page.getByRole('status').filter({ hasText: 'Note saved' })).toBeVisible();

	await page.goto(`${origin}/#/notes`);
	await expect(page.getByRole('heading', { name: 'Notes', level: 1 })).toBeVisible();
	await expect(page.locator('span.font-bold', { hasText: 'remember this' })).toBeVisible();
	await expectNoAxeViolations(page, 'notebook');
});

test('the PDF editor searches, marks, takes a note and exports the marks', async ({ page, origin }) => {
	const violations = collectCspViolations(page);
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await openCourse(page, origin);
	await setTheme(page, 'light');
	await chooseModuleAction(page, 'Expand all');
	await page.getByRole('link', { name: 'Guide' }).first().click();
	await expect(page.getByRole('toolbar', { name: 'PDF controls' })).toBeVisible();
	const text = page.locator('.pdf-text-layer span').first();
	await expect(text).toBeVisible();

	// Search sits in the reader toolbar; selecting text opens the mark toolbar.
	const find = page.getByRole('searchbox', { name: 'Search in the document' });
	await find.fill('LONGEST');
	await find.press('Enter');
	await expect(page.getByText('Found on 1 page: now on page 1.')).toBeVisible();

	await text.dblclick();
	await page.getByRole('button', { name: 'Highlight in yellow' }).click();
	await expect(page.getByRole('button', { name: /^All \(1\)/ })).toBeVisible();
	await text.dblclick();
	await page.getByRole('button', { name: 'Add note' }).click();
	await page.getByLabel('Note for page 1').fill('check this against the lecture');
	await page.getByRole('button', { name: 'Save note' }).click();
	await expect(page.getByRole('textbox', { name: 'Note for the mark on page 1' }).last()).toHaveValue('check this against the lecture');
	await expectNoAxeViolations(page, 'pdf light');

	const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export as Markdown' }).click()]);
	const exported = await readFile((await download.path())!, 'utf8');
	expect(exported).toContain('check this against the lecture');

	await page.getByRole('link', { name: 'Back to course' }).click();
	await setTheme(page, 'dark');
	await page.goBack();
	await expectNoAxeViolations(page, 'pdf dark');
	expect(violations).toEqual([]);
});

test('every main page passes axe on the dark theme', async ({ page, origin }) => {
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await signIn(page, origin);
	await setTheme(page, 'dark');
	for (const route of ['#/', '#/progress', '#/notes', '#/review', '#/history', '#/settings', '#/settings#users']) {
		await page.goto(`${origin}/${route}`);
		await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
		await expectNoAxeViolations(page, `dark ${route}`);
	}
	await page.reload();
	await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
});

test('main pages keep their content inside narrow and desktop viewports', async ({ page, origin }, testInfo) => {
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await signIn(page, origin);
	await page.goto(`${origin}/#/library`);
	await page.getByRole('button', { name: 'Refresh courses' }).click();
	await expect(page.getByText('Catalog updated.')).toBeVisible();
	for (const width of [320, 390, 768, 1440]) {
		await page.setViewportSize({ width, height: 900 });
		for (const route of ['/', '/progress', '/notes', '/review', '/history', '/settings', '/settings#users']) {
			await page.goto(`${origin}/#${route}`);
			await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
			// Measured before switching section: Appearance is the first one, and the one that overflowed.
			// The content region scrolls now, so a control wider than its card widens it without widening the document.
			expect(await page.locator('#main').evaluate((element) => element.scrollWidth - element.clientWidth), `${width}px ${route}: content region scrolls sideways`).toBeLessThanOrEqual(1);
			if (route === '/settings' && width < 1024) {
				await chooseSettingsSection(page, 'Users');
				await expect(page.getByRole('heading', { name: 'Accounts and course access' })).toBeVisible();
			}
			expect(await page.locator('main section, main form').evaluateAll((elements) =>
				elements.filter((element) => {
					const box = element.getBoundingClientRect();
					return box.width > 0 && (box.left < -1 || box.right > innerWidth + 1);
				}).map((element) => element.getAttribute('aria-labelledby') || element.id || element.tagName)
			), `${width}px ${route}: clipped content`).toEqual([]);
			await page.screenshot({ path: testInfo.outputPath(`${width}-${route.replaceAll('/', '').replaceAll('#', '-') || 'home'}.png`), fullPage: true });
			expect(await page.evaluate(() => document.documentElement.scrollWidth), `${width}px ${route}`).toBeLessThanOrEqual(width);
		}
	}
});

test('the Portuguese library keeps its active navigation in both Lamplight themes', async ({ page, origin }, testInfo) => {
	await signIn(page, origin);
	await page.goto(`${origin}/#/library`);
	await page.getByRole('button', { name: 'Refresh courses' }).click();
	await expect(page.getByText('Catalog updated.')).toBeVisible();
	await page.goto(`${origin}/#/settings`);
	await page.getByRole('combobox', { name: 'Language' }).click();
	await page.getByRole('option', { name: 'Português (Brasil)' }).click();
	await page.goto(`${origin}/#/library`);
	for (const theme of ['dark', 'light']) {
		await page.emulateMedia({ colorScheme: theme === 'dark' ? 'dark' : 'light' });
		await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
		for (const width of [390, 1440]) {
			await page.setViewportSize({ width, height: 900 });
			const nav = page.getByRole('navigation', { name: width === 390 ? 'Seções' : 'Principal', exact: true });
			await expect(nav.locator('a[aria-current="page"]')).toHaveText(/Biblioteca/);
			await page.getByRole('group', { name: 'Mostrar', exact: true }).getByRole('button', { name: 'Favoritos' }).click();
			await expect(page.getByRole('heading', { name: 'Nenhum curso favorito ainda' })).toBeVisible();
			await page.getByRole('button', { name: 'Mostrar todos os cursos' }).click();
			await expectNoAxeViolations(page, `library pt-BR ${theme} ${width}`);
			await page.screenshot({ path: testInfo.outputPath(`library-pt-${theme}-${width}.png`) });
		}
	}
});

test('mobile settings stay usable in Portuguese and the dark theme', async ({ page, origin }, testInfo) => {
	await signIn(page, origin);
	await setTheme(page, 'dark');
	await page.goto(`${origin}/#/settings`);
	await page.getByRole('combobox', { name: 'Language' }).click();
	await page.getByRole('option', { name: 'Português (Brasil)' }).click();
	for (const width of [320, 390]) {
		await page.setViewportSize({ width, height: 900 });
		await chooseSettingsSection(page, 'Usuários');
		await expect(page.getByRole('heading', { name: 'Contas e acesso a cursos' })).toBeVisible();
		await expect(page.getByRole('navigation', { name: 'Seções', exact: true }).getByRole('link', { name: 'Início' })).toContainText('Início');
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
		await page.screenshot({ path: testInfo.outputPath(`${width}-settings-pt-dark.png`), fullPage: true });
		await expectNoAxeViolations(page, `mobile settings pt-BR dark ${width}`);
	}
});

test('theme previews leave room for the label at the largest text size', async ({ page, origin }) => {
	await page.setViewportSize({ width: 1200, height: 800 });
	await signIn(page, origin);
	await page.goto(`${origin}/#/settings`);
	await page.getByRole('group', { name: 'Text size', exact: true }).getByRole('button', { name: 'Extra large', exact: true }).click();
	const group = page.getByRole('group', { name: 'Theme', exact: true });
	const label = await group.getByText('Theme', { exact: true }).evaluate((element) => {
		const text = document.createRange();
		text.selectNodeContents(element);
		const { right, bottom } = text.getBoundingClientRect();
		return { right, bottom };
	});
	const first = await group.getByRole('button', { name: 'Light', exact: true }).boundingBox();
	expect(first).not.toBeNull();
	expect(label.bottom <= first!.y || label.right <= first!.x).toBe(true);
	await group.getByRole('button', { name: 'Dark', exact: true }).press('Enter');
	await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
});

// Module rows are native disclosures: they open to show their lessons and close again.
test('a module row opens to show its lessons and closes again', async ({ page, origin }) => {
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await openCourse(page, origin);
	const lesson = page.getByRole('link', { name: /^Open lesson.*Video/ });
	const main = page.getByRole('main');
	const actions = main.getByRole('button', { name: 'Module actions' });
	const press = async (name: string) => {
		await actions.press('Enter');
		await page.getByRole('menuitem', { name }).press('Enter');
	};
	for (const theme of ['light', 'dark'] as const) {
		await setTheme(page, theme);
		for (const width of [375, 1440]) {
			await page.setViewportSize({ width, height: 900 });
			expect(await main.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
			await press('Expand all');
			await expect(lesson).toBeVisible();
			await press('Collapse all');
			await expect(lesson).toBeHidden();
			await expect(actions).toBeFocused();
		}
	}
	await chooseModuleAction(page, 'Expand all');
	await chooseModuleAction(page, 'Collapse all');
	await expect(lesson).toBeHidden();
	await page.locator('summary', { hasText: 'Video' }).click();
	await expect(lesson).toBeVisible();
	await page.locator('summary', { hasText: 'Video' }).click();
	await expect(lesson).toBeHidden();
});

test('the chosen theme and palette are applied before the app starts, from a script the CSP allows', async ({ page, origin }) => {
	const violations = collectCspViolations(page);
	const script = await page.request.get(`${origin}/theme-init.js`);
	expect(script.status()).toBe(200);
	expect(script.headers()['content-type']).toMatch(/javascript/);
	await page.addInitScript(() => localStorage.setItem('learnvault-appearance', JSON.stringify({ theme: 'dark', surface: 'warm' })));
	// With the app's own script blocked, only theme-init.js can have set the theme.
	await page.route('**/_app/**', (route) => route.abort());
	await page.goto(`${origin}/#/login`);
	await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
	await expect(page.locator('html')).toHaveAttribute('data-surface', 'sepia');
	// React must migrate the old surface to the same palette as the first paint.
	await page.unroute('**/_app/**');
	await page.reload();
	await expect(page.getByLabel('Username', { exact: true })).toBeVisible();
	await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
	await expect(page.locator('html')).toHaveAttribute('data-surface', 'sepia');
	expect(violations).toEqual([]);
});

/** The bar's Play/Pause button must always say what the video is doing. */
async function expectBarMatchesVideo(page: Page) {
	await expect.poll(async () => {
		const paused = await page.locator('video').evaluate((element: HTMLVideoElement) => element.paused);
		const shows = (await page.getByRole('button', { name: 'Pause', exact: true }).count()) > 0 ? 'Pause' : 'Play';
		return `${paused ? 'paused' : 'playing'}/${shows}`;
	}).toMatch(/^(paused\/Play|playing\/Pause)$/);
}

async function openPair(page: Page, origin: string) {
	await openCourse(page, origin);
	await chooseModuleAction(page, 'Expand all');
	await page.getByRole('link', { name: /^Both/ }).first().click();
	await expect(page.getByRole('slider', { name: 'Seek' })).toBeVisible();
}

test('switching to another video of the lesson keeps the bar in step and clears the loop', async ({ page, origin }) => {
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await openPair(page, origin);
	const video = page.locator('video');
	await page.getByRole('button', { name: 'Play', exact: true }).click();
	await expect.poll(() => video.evaluate((element: HTMLVideoElement) => !element.paused)).toBe(true);
	await page.getByRole('button', { name: 'Player settings' }).click();
	await page.getByRole('menuitem', { name: 'Loop a section' }).click();
	const loopChip = page.getByRole('button', { name: /^Loop from|^Looping/ });
	await expect(loopChip).toHaveAttribute('aria-pressed', 'true');

	await page.getByRole('combobox', { name: 'Version' }).click();
	await page.getByRole('listbox').getByRole('option').nth(1).click();
	await expect(page.getByRole('slider', { name: 'Seek' })).toBeVisible();
	await expectBarMatchesVideo(page);
	await expect(loopChip).toHaveCount(0);
	// The new video plays from the bar.
	await page.getByRole('button', { name: 'Play', exact: true }).click();
	await expect.poll(() => video.evaluate((element: HTMLVideoElement) => !element.paused)).toBe(true);
	await expectBarMatchesVideo(page);
});

test('turning transcoding on and seeking keeps the bar in step with the video', async ({ page, origin }) => {
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await openVideoLesson(page, origin);
	const capabilities = await page.request.get(`${origin}/api/media/capabilities`);
	expect(capabilities.ok()).toBe(true);
	const { transcoding } = (await capabilities.json()) as { transcoding?: boolean };
	if (process.env.CI) {
		expect(transcoding, 'CI e2e-server must have ffmpeg installed so transcoding is tested').toBe(true);
	}
	test.skip(!transcoding, 'the server has no ffmpeg, so transcoding is not offered');
	const video = page.locator('video');
	await page.getByRole('button', { name: 'Play', exact: true }).click();
	await expect.poll(() => video.evaluate((element: HTMLVideoElement) => !element.paused)).toBe(true);
	await page.getByRole('button', { name: 'Player settings' }).click();
	const transcode = page.getByRole('menuitem', { name: 'Play with transcoding' });
	await expect(transcode).toBeVisible();
	await transcode.click();
	await expect(video).toHaveAttribute('src', /^\/api\/media\/transcode\?/);
	await expect.poll(() => video.evaluate((element: HTMLVideoElement) => !element.paused)).toBe(true);
	await expectBarMatchesVideo(page);
	await page.getByRole('slider', { name: 'Seek' }).focus();
	await page.keyboard.press('ArrowRight');
	await expect.poll(() => video.evaluate((element: HTMLVideoElement) => !element.paused)).toBe(true);
	await expectBarMatchesVideo(page);
	await page.getByRole('button', { name: 'Player settings' }).click();
	await page.getByRole('menuitem', { name: 'Stop transcoding' }).click();
	await expect(video).not.toHaveAttribute('src', /^\/api\/media\/transcode\?/);
	await expect.poll(() => video.evaluate((element: HTMLVideoElement) => !element.paused)).toBe(true);
	await expect(page.getByRole('slider', { name: 'Seek' })).toBeVisible();
});

// Security regression: note text is data, never markup. A hostile note must render as plain text.
test('a note with HTML, a script and a javascript link renders as text and runs nothing', async ({ page, origin }) => {
	await page.emulateMedia({ reducedMotion: 'reduce' });
	const violations = collectCspViolations(page);
	const dialogs: string[] = [];
	page.on('dialog', (dialog) => { dialogs.push(dialog.message()); void dialog.dismiss(); });
	await openVideoLesson(page, origin);
	await page.getByRole('tab', { name: /^Notes/ }).click();
	const hostile = '<img src=x onerror="window.pwned=1"> <script>window.pwned=2</script> [click](javascript:window.pwned=3) **bold** and snake__case__name';
	await page.getByRole('button', { name: 'New note', exact: true }).click();
	await page.getByLabel(/Note at/).fill(hostile);
	await page.getByRole('button', { name: 'Save note' }).click();
	await expect(page.locator('span.font-bold', { hasText: 'bold' })).toBeVisible();
	const result = await page.evaluate(() => ({
		pwned: (window as unknown as { pwned?: number }).pwned ?? null,
		injected: document.querySelectorAll('main img[src="x"], main script, main a[href^="javascript:"]').length
	}));
	expect(result).toEqual({ pwned: null, injected: 0 });
	// Every character of the payload is on the page as text, including the double underscores inside a name like snake__case__name.
	await expect(page.locator('main')).toContainText('<img src=x onerror="window.pwned=1"> <script>window.pwned=2</script> [click](javascript:window.pwned=3) bold and snake__case__name');
	expect(dialogs).toEqual([]);
	expect(violations).toEqual([]);
});

// Security regression: a PDF is a file from the course folder, so the reader treats it as untrusted.
for (const name of ['script', 'cycle', 'truncated']) {
	test(`a hostile PDF (${name}) shows as text or an error and runs nothing`, async ({ page, origin }) => {
		await page.emulateMedia({ reducedMotion: 'reduce' });
		const violations = collectCspViolations(page);
		const dialogs: string[] = [];
		page.on('dialog', (dialog) => { dialogs.push(dialog.message()); void dialog.dismiss(); });
		const popups: string[] = [];
		page.on('popup', (popup) => popups.push(popup.url()));
		await openCourse(page, origin);
		await chooseModuleAction(page, 'Expand all');
		await page.getByRole('link', { name: new RegExp(`^${name}`) }).first().click();
		// The reader either draws the file or says it cannot open it; both are fine, a hang is not.
		await expect(page.getByRole('toolbar', { name: 'PDF controls' }).or(page.getByRole('alert')).first()).toBeVisible({ timeout: 15_000 });
		await page.getByRole('toolbar', { name: 'PDF controls' }).click({ position: { x: 5, y: 5 }, timeout: 2000 }).catch(() => undefined);
		// Click where the hostile link sits and let the page settle.
		await page.locator('.pdf-text-layer').click({ position: { x: 20, y: 20 }, timeout: 2000, force: true }).catch(() => undefined);
		await page.waitForTimeout(500);
		const state = await page.evaluate(() => ({ pwned: (window as unknown as { pdfpwned?: number }).pdfpwned ?? null, responsive: 1 + 1 }));
		expect(state).toEqual({ pwned: null, responsive: 2 });
		expect(dialogs).toEqual([]);
		expect(popups).toEqual([]);
		expect(violations).toEqual([]);
	});
}

test('the player shortcuts mute, change the volume and the speed, and play and pause', async ({ page, origin }) => {
	await openVideoLesson(page, origin);
	const video = page.locator('video');
	const state = () => video.evaluate((element: HTMLVideoElement) => ({ paused: element.paused, muted: element.muted, volume: Math.round(element.volume * 100) / 100, rate: element.playbackRate }));
	await page.getByRole('group', { name: 'Media player' }).focus();

	await page.keyboard.press('m');
	await expect.poll(async () => (await state()).muted).toBe(true);
	await page.keyboard.press('m');
	await expect.poll(async () => (await state()).muted).toBe(false);

	await page.keyboard.press('ArrowDown');
	await expect.poll(async () => (await state()).volume).toBe(0.9);
	await page.keyboard.press('ArrowUp');
	await expect.poll(async () => (await state()).volume).toBe(1);

	await page.keyboard.press(']');
	await expect.poll(async () => (await state()).rate).toBe(1.25);
	await page.keyboard.press('[');
	await expect.poll(async () => (await state()).rate).toBe(1);

	await page.keyboard.press('Space');
	await expect.poll(async () => (await state()).paused).toBe(false);
	await page.keyboard.press('Space');
	await expect.poll(async () => (await state()).paused).toBe(true);

	// A shortcut typed into a field is text, not a command.
	await page.getByRole('tab', { name: /^Notes/ }).click();
	await page.getByRole('button', { name: 'New note', exact: true }).click();
	await page.getByLabel(/Note at/).fill('m] k');
	expect((await state()).muted).toBe(false);
	expect((await state()).rate).toBe(1);
});
