import { expect } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { TINY_WEBM_BASE64 } from './fixtures/tiny-webm';
import { createTest, openLesson, PASSWORD, signIn, signInWithLessons } from './web-next-support';

// Verifies authentication boundaries, student privilege isolation, CSRF protection, security headers, and XSS safety.

const STUDENT_PASS = 'a long student passphrase';

const test = createTest(async (course) => {
	const module = join(course, '01 Module');
	await mkdir(module, { recursive: true });
	await writeFile(join(module, '01 Intro.webm'), Buffer.from(TINY_WEBM_BASE64, 'base64'));
});

test('unauthenticated API requests return 401', async ({ browser, origin }) => {
	const anon = await browser.newContext();
	try {
		for (const path of ['/api/catalog', '/api/search?q=intro', '/api/study/notes', '/api/admin/users', '/api/admin/backup']) {
			const res = await anon.request.get(`${origin}${path}`);
			expect(res.status(), path).toBe(401);
		}
	} finally {
		await anon.close();
	}
});

test('student account receives 403 on admin and backup routes', async ({ page, browser, origin }) => {
	const [lesson] = await signInWithLessons(page, origin, 1);
	const admin = { headers: { Origin: origin } };
	await expect(await page.request.post(`${origin}/api/admin/users`, {
		...admin,
		data: { username: 'ana', password: STUDENT_PASS, allowed_course_ids: [lesson.courseId] }
	})).toBeOK();

	const viewer = await browser.newContext();
	try {
		const student = await viewer.newPage();
		await signIn(student, origin, 'ana', STUDENT_PASS);
		const headers = { Origin: origin };

		expect((await student.request.get(`${origin}/api/admin/users`)).status()).toBe(403);
		expect((await student.request.get(`${origin}/api/admin/backup`)).status()).toBe(403);
		expect((await student.request.post(`${origin}/api/admin/backup/encrypted`, {
			headers,
			data: { password: 'a long backup passphrase' }
		})).status()).toBe(403);
		expect((await student.request.post(`${origin}/api/admin/backup/restore`, {
			headers,
			data: Buffer.from('not-a-backup')
		})).status()).toBe(403);
	} finally {
		await viewer.close();
	}
});

test('cross-origin state-changing requests are rejected with 403 csrf_failed', async ({ page, origin }) => {
	const [lesson] = await signInWithLessons(page, origin, 1);
	const evil = { headers: { Origin: 'https://evil.example' } };

	const noteRes = await page.request.post(`${origin}/api/study/notes`, {
		...evil,
		data: { media_id: lesson.mediaId, position_seconds: 5, content: 'CSRF attempt' }
	});
	expect(noteRes.status()).toBe(403);
	expect(await noteRes.json()).toMatchObject({ error: 'csrf_failed' });

	const backupRes = await page.request.post(`${origin}/api/admin/backup/encrypted`, {
		...evil,
		data: { password: 'a long backup passphrase' }
	});
	expect(backupRes.status()).toBe(403);
});

test('security headers and HttpOnly session cookie are enforced', async ({ browser, origin }) => {
	const context = await browser.newContext();
	try {
		const home = await context.request.get(`${origin}/`);
		expect(home.status()).toBe(200);
		expect(home.headers()['x-content-type-options']).toBe('nosniff');
		expect(home.headers()['x-frame-options']).toBe('DENY');
		expect(home.headers()['referrer-policy']).toBe('no-referrer');
		const csp = home.headers()['content-security-policy'] ?? '';
		expect(csp).toContain("default-src 'self'");
		expect(csp).toContain("script-src 'self'");
		expect(csp).toContain("frame-ancestors 'none'");

		const login = await context.request.post(`${origin}/api/login`, {
			headers: { Origin: origin },
			data: { username: 'admin', password: PASSWORD }
		});
		expect(login.status()).toBe(200);
		const setCookie = login.headers()['set-cookie'] ?? '';
		expect(setCookie).toContain('learnvault_session=');
		expect(setCookie.toLowerCase()).toContain('httponly');

		const catalog = await context.request.get(`${origin}/api/catalog`);
		expect(catalog.status()).toBe(200);
		expect(catalog.headers()['cache-control'] ?? '').toContain('private');

		const notes = await context.request.get(`${origin}/api/study/notes`);
		expect(notes.status()).toBe(200);
		expect(notes.headers()['cache-control'] ?? '').toContain('no-store');
	} finally {
		await context.close();
	}
});

test('stored XSS payloads in notes and flashcards do not execute', async ({ page, origin }) => {
	const [lesson] = await signInWithLessons(page, origin, 1);
	const headers = { Origin: origin };
	const payload = '<img src=x onerror="window.__xss=1"> <script>window.__xss=2</script> [trap](javascript:window.__xss=3)';

	await expect(await page.request.post(`${origin}/api/study/notes`, {
		headers,
		data: { media_id: lesson.mediaId, position_seconds: 1, content: payload }
	})).toBeOK();
	await expect(await page.request.post(`${origin}/api/study/flashcards`, {
		headers,
		data: { media_id: lesson.mediaId, front: payload, back: payload, position_seconds: 1 }
	})).toBeOK();

	await openLesson(page, lesson);
	await page.waitForTimeout(300);
	const executed = await page.evaluate(() => ({
		xss: (window as unknown as { __xss?: unknown }).__xss,
		injectedImgs: document.querySelectorAll('img[src="x"]').length,
		jsLinks: document.querySelectorAll('a[href^="javascript:"]').length
	}));
	expect(executed.xss).toBeUndefined();
	expect(executed.injectedImgs).toBe(0);
	expect(executed.jsLinks).toBe(0);
});
