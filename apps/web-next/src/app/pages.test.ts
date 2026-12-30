import type { QueryClient } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';
import { dataSettled, pages, preloadPages } from './pages';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function spyOnScreens() {
	const fetched: string[] = [];
	for (const [name, screen] of Object.entries(pages)) vi.spyOn(screen, 'preload').mockImplementation(async () => { fetched.push(name); return { default: () => null }; });
	vi.stubGlobal('requestIdleCallback', (done: () => void) => done());
	return fetched;
}

it('fetches a lesson link at once and every other screen after the first has settled', async () => {
	const fetched = spyOnScreens();
	let settle = () => {};
	const done = preloadPages('#/course/c1/lesson%201', () => new Promise<void>((resolve) => { settle = resolve; }), async () => true);
	await new Promise((resolve) => setTimeout(resolve));
	expect(fetched).toEqual(['shell', 'course', 'lesson']);
	settle();
	await done;
	// A tab left open survives a server upgrade only if nothing is left to fetch.
	expect([...fetched].sort()).toEqual(Object.keys(pages).sort());
});

it('fetches the likely screens first, and only the opening one when saving data', async () => {
	const fetched = spyOnScreens();
	await preloadPages('#/', async () => { expect(fetched).toEqual(['login', 'shell', 'home', 'course', 'lesson']); }, async () => true);
	fetched.length = 0;
	vi.stubGlobal('navigator', { connection: { saveData: true } });
	await preloadPages('#/', async () => {}, async () => true);
	expect(fetched).toEqual(['login', 'shell', 'home']);
});

it('does not download the signed-in screens for a signed-out visitor', async () => {
	const fetched = spyOnScreens();
	await preloadPages('#/login', async () => {}, async () => false);
	expect(fetched).toEqual(['login']);
	fetched.length = 0;
	await preloadPages('#/', async () => {}, async () => false);
	expect(fetched).toEqual(['login']);
	fetched.length = 0;
	await preloadPages('#/course/c1/lesson', async () => {}, async () => false);
	expect(fetched).toEqual(['login']);
});

it('stops waiting for data at the limit and clears its timers', async () => {
	vi.useFakeTimers();
	try {
		const client = { isFetching: () => true } as unknown as QueryClient;
		let settled = false;
		const done = dataSettled(client, 1_000).then(() => { settled = true; });
		await vi.advanceTimersByTimeAsync(999);
		expect(settled).toBe(false);
		await vi.advanceTimersByTimeAsync(1);
		await done;
		expect(settled).toBe(true);
		expect(vi.getTimerCount()).toBe(0);
	} finally {
		vi.useRealTimers();
	}
});

it('keeps preloading other screens when one chunk fails', async () => {
	const fetched = spyOnScreens();
	vi.spyOn(pages.course, 'preload').mockRejectedValue(new Error('503'));
	await preloadPages('#/course/c1/lesson', async () => {}, async () => true);
	expect(fetched).toContain('lesson');
	expect(fetched).not.toContain('course');
	expect(fetched).toContain('home');
	expect(fetched).toContain('shell');
});

it('does not wait for the session when the last launch was signed in', async () => {
	const fetched = spyOnScreens();
	let answer = (_signedIn: boolean) => {};
	const done = preloadPages('#/', async () => {}, () => new Promise((resolve) => { answer = resolve; }), true);
	expect(fetched).toEqual(['shell', 'home']);
	answer(false);
	await done;
	expect(fetched).toEqual(['shell', 'home', 'login']);
});
