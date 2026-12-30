import AxeBuilder from '@axe-core/playwright';
import { expect, test as base, type Page } from '@playwright/test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

// Runs the React app (apps/web-next, epic #347) behind the real Rust server and its CSP.
// The web-next build is the server web root after cutover (#340).
export const PASSWORD = 'uma senha local muito segura';

/** Home greets by time of day ("Good evening, admin", "Boa noite, admin"). */
export const HOME_GREETING = /^(Good (morning|afternoon|evening)|Bom dia|Boa tarde|Boa noite)/;

export async function signIn(page: Page, origin: string, username = 'admin', password = PASSWORD) {
	await page.goto(`${origin}/#/login`);
	await page.getByLabel('Username', { exact: true }).fill(username);
	await page.getByLabel('Password', { exact: true }).fill(password);
	await page.getByRole('button', { name: 'Sign in' }).click();
	await expect(page.getByRole('heading', { level: 1, name: HOME_GREETING })).toBeVisible();
}

/** The first index runs in the background, and a manual refresh is refused until it ends. */
export async function indexingFinished(page: Page, origin: string) {
	await expect.poll(async () => (await (await page.request.get(`${origin}/api/indexing`)).json()).status, { timeout: 15_000 }).toBe('done');
}

export type Lesson = { path: string; mediaId: string; courseId: string; url: string };

/** Signs in, waits until the first index has `count` lessons, and returns them in library order. */
export async function signInWithLessons(page: Page, origin: string, count: number): Promise<Lesson[]> {
	type Node = { role: string; path: string; course_id?: string; files: { media_id: string; kind: string }[]; children: Node[] };
	let lessons: Lesson[] = [];
	await signIn(page, origin);
	await expect.poll(async () => {
		const { nodes } = await (await page.request.get(`${origin}/api/catalog`)).json() as { nodes: Node[] };
		const collect = (node: Node, courseId: string): Lesson[] => [
			...(node.role === 'lesson' ? [{ path: node.path, courseId, mediaId: node.files.find((file) => file.kind === 'media')!.media_id, url: `${origin}/#/course/${courseId}/${encodeURIComponent(node.path)}` }] : []),
			...node.children.flatMap((child) => collect(child, courseId))
		];
		lessons = nodes.flatMap((course) => collect(course, course.course_id!));
		return lessons.length;
	}, { timeout: 15_000 }).toBe(count);
	await page.reload();
	return lessons;
}

/** Marks a lesson as completed without opening it: Progress shows its study sections after the first activity. */
export async function completeLesson(page: Page, origin: string, lesson: Lesson) {
	const response = await page.request.post(`${origin}/api/study/completed`, { headers: { Origin: origin }, data: { media_id: lesson.mediaId, completed: true } });
	expect(response.status()).toBe(200);
}

/** Opens a lesson and waits for its notes panel. */
export async function openLesson(page: Page, lesson: Lesson) {
	await page.goto(lesson.url);
	// Attached, not visible: on a phone the tools rest in a closed sheet.
	await expect(page.locator('#lesson-notes')).toBeAttached();
}

/** Sets the app theme regardless of the current or system theme. */
export async function setTheme(page: Page, theme: 'light' | 'dark') {
	// Reduced motion turns transitions off, so a following axe scan never measures a mid-fade colour.
	await page.emulateMedia({ reducedMotion: 'reduce' });
	const html = page.locator('html');
	if ((await html.getAttribute('data-theme')) !== theme) {
		await page.getByRole('button', { name: theme === 'dark' ? 'Switch to the dark theme' : 'Switch to the light theme' }).click();
	}
	await expect(html).toHaveAttribute('data-theme', theme);
}

/** Picks a section of Settings from the phone's list. */
export async function chooseSettingsSection(page: Page, section: string) {
	await page.getByRole('combobox', { name: /^(Settings section|Seção dos ajustes)$/ }).click();
	await page.getByRole('option', { name: section, exact: true }).click();
}

/** Fails on any WCAG 2.2 AA issue axe can detect on the current page. */
export async function expectNoAxeViolations(page: Page, context: string, disableRules: string[] = []) {
	const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).disableRules(disableRules).analyze();
	expect(results.violations.flatMap((violation) => violation.nodes.map((node) => `${context}: ${violation.id} ${node.target.join(' ')} ${node.failureSummary ?? ''}`))).toEqual([]);
}

export function collectCspViolations(page: Page): string[] {
	const violations: string[] = [];
	page.on('console', (message) => { if (message.type() === 'error' && /Content Security Policy/.test(message.text())) violations.push(message.text()); });
	return violations;
}
/** The course page keeps Expand all, Collapse all and Reorder in one menu. */
export async function chooseModuleAction(page: Page, name: string) {
	await page.getByRole('button', { name: 'Module actions' }).click();
	await page.getByRole('menuitem', { name }).click();
}

/** The default library: two lessons whose media is not playable (enough for navigation tests). */
export async function basicLibrary(library: string) {
	for (const lesson of ['01 Ownership', '02 Borrowing']) {
		await mkdir(join(library, 'Rust from zero', lesson), { recursive: true });
		await writeFile(join(library, 'Rust from zero', lesson, 'Lesson.mp4'), Buffer.from('video-fixture'));
	}
}

/** One server per test: the sign-in limiter counts attempts per address, so a shared server runs out of them. */
export const createTest = (prepare: (library: string, root: string) => Promise<void>, environment?: (root: string) => Record<string, string>) => base.extend<{ origin: string; libraryDir: string; serverEnv: Record<string, string> }>({
	/** Extra environment of this test's server; a spec overrides it to configure a feature. */
	serverEnv: async ({}, use) => { await use({}); },
	/** The library root of this test's server, so a test can add a folder after the server started. */
	libraryDir: async ({}, use) => {
		const root = await mkdtemp(join(tmpdir(), 'learnvault-web-next-'));
		await use(join(root, 'library'));
	},
	origin: async ({ libraryDir, serverEnv }, use) => {
		const library = libraryDir;
		const root = dirname(library);
		// Each top-level folder under the library root is registered as a course, so the
		// fixtures live inside one folder and their own folders become its modules.
		await prepare(join(library, 'Course'), root);
		const binary = process.env.LEARNVAULT_SERVER_BIN ?? resolve(process.platform === 'win32' ? 'target/debug/learnvault-server.exe' : 'target/debug/learnvault-server');
		const server = spawn(binary, ['--listen-addr', '127.0.0.1:0', '--database', join(root, 'db.sqlite'), '--library-root', library, '--web-root', resolve('crates/server/web/build'), '--insecure-http'], {
			env: { ...process.env, ADMIN_USERNAME: 'admin', ADMIN_PASSWORD: PASSWORD, ...environment?.(root), ...serverEnv },
			stdio: ['ignore', 'pipe', 'ignore']
		});
		const closed = once(server, 'close');
		let output = '';
		const address = await new Promise<string>((ok, fail) => {
			server.stdout!.on('data', (chunk) => {
				output += chunk;
				const line = output.split(/\r?\n/).find((entry) => entry.startsWith('LEARNVAULT_READY '));
				if (line) ok(line.slice('LEARNVAULT_READY '.length).trim());
			});
			server.once('close', () => fail(new Error(`server exited: ${output}`)));
		});
		try {
			await use(`http://${address}`);
		} finally {
			server.kill('SIGTERM');
			await closed;
			await rm(root, { recursive: true, force: true });
		}
	}
});
