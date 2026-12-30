import { afterEach, expect, it, vi } from 'vitest';
import { pages, preloadPages } from './pages';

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
	expect(fetched).toEqual(['course', 'lesson']);
	settle();
	await done;
	// A tab left open survives a server upgrade only if nothing is left to fetch.
	expect([...fetched].sort()).toEqual(Object.keys(pages).sort());
});

it('fetches the likely screens first, and only the opening one when saving data', async () => {
	const fetched = spyOnScreens();
	await preloadPages('#/', async () => { expect(fetched).toEqual(['login', 'home', 'course', 'lesson']); }, async () => true);
	fetched.length = 0;
	vi.stubGlobal('navigator', { connection: { saveData: true } });
	await preloadPages('#/', async () => {}, async () => true);
	expect(fetched).toEqual(['login', 'home']);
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
