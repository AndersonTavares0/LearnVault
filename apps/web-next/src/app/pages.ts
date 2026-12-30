import type { QueryClient } from '@tanstack/react-query';
import { lazyPage } from '@/lib/lazy-page';

/** One chunk per screen, keyed by the first path segment (`lesson` is the player under `course`). */
export const pages = {
	home: lazyPage(() => import('@/pages/home').then((module) => module.HomePage)),
	course: lazyPage(() => import('@/pages/course').then((module) => module.CourseRoute)),
	lesson: lazyPage(() => import('@/pages/lesson').then((module) => module.LessonPage)),
	review: lazyPage(() => import('@/pages/review').then((module) => module.ReviewPage)),
	notes: lazyPage(() => import('@/pages/notes').then((module) => module.NotesPage)),
	progress: lazyPage(() => import('@/pages/progress').then((module) => module.ProgressPage)),
	history: lazyPage(() => import('@/pages/history').then((module) => module.HistoryPage)),
	settings: lazyPage(() => import('@/pages/settings').then((module) => module.SettingsPage)),
	you: lazyPage(() => import('@/pages/you').then((module) => module.YouPage)),
	login: lazyPage(() => import('@/pages/login').then((module) => module.LoginPage)),
	/** Not a screen: the signed-in frame, split off so sign-in does not download it. */
	shell: lazyPage(() => import('./shell').then((module) => module.AppShell))
};

type Screen = { preload: () => Promise<unknown> };

const idle = () => new Promise<unknown>((resolve) => ('requestIdleCallback' in window ? requestIdleCallback(resolve) : setTimeout(resolve, 200)));

/**
 * Resolves after half a second with no query in flight: the first screen has its data and has painted it.
 * A query that never settles still ends the wait after `limit`, and the interval is always cleared.
 */
export const dataSettled = (client: QueryClient, limit = 5_000) => new Promise<void>((resolve) => {
	let quiet = 0;
	let done = false;
	const timer = setInterval(() => {
		quiet = client.isFetching() ? 0 : quiet + 1;
		if (quiet >= 2) finish();
	}, 250);
	const cap = setTimeout(() => finish(), limit);
	function finish() {
		if (done) return;
		done = true;
		clearInterval(timer);
		clearTimeout(cap);
		resolve();
	}
});

/**
 * Fetches the opening screen while the session is still loading, then the likely next ones when the browser
 * is idle, and the rest once `settled` resolves. When somebody is signed in, every screen is fetched in the
 * end: navigation does not wait for a chunk, and a tab left open survives a server upgrade. A signed-out
 * visitor keeps only what sign-in needs. `expected` says the last launch was signed in: the frame and the
 * opening screen then load alongside the session check instead of after it.
 */
export async function preloadPages(hash: string, settled: () => Promise<void>, signedIn: () => Promise<boolean>, expected = false): Promise<void> {
	const desktop = __LEARNVAULT_TRANSPORT__ === 'desktop';
	const [page, , lesson] = hash.replace(/^#\/?/, '').split('?')[0].split('/');
	// A bare address or the sign-in route may still land on sign-in, so its small chunk never waits for the session.
	const signIn: Screen[] = !desktop && (page === 'login' || (!page && !expected)) ? [pages.login] : [];
	const opening: Screen[] = [pages.shell];
	if (page && page !== 'login') opening.push(pages[page as keyof typeof pages] ?? pages.home);
	if (!page) opening.push(pages.home);
	if (page === 'course' && lesson) opening.push(pages.lesson);
	const likely: Screen[] = page === 'course' ? [pages.lesson] : page === '' || page === 'home' || page === 'library' ? [pages.course, pages.lesson] : [];
	const preloadAll = (screens: Screen[]) => Promise.allSettled(screens.map((screen) => screen.preload()));
	const onIdle = async (screens: Screen[]) => {
		for (const screen of screens) {
			if (signIn.includes(screen) || opening.includes(screen)) continue;
			await idle();
			await screen.preload().catch(() => undefined);
		}
	};
	try {
		// Server-provided app only: the sign-in chunk warms in parallel with the session check, and a signed-out
		// visitor starts an authenticated screen only when the last launch was signed in.
		const signInDone = preloadAll(signIn);
		if (expected && page !== 'login') void preloadAll(opening);
		const isSignedIn = await signedIn().catch(() => false);
		if (!isSignedIn) {
			await signInDone;
			if (!desktop && !signIn.includes(pages.login)) await pages.login.preload().catch(() => undefined);
			return;
		}
		// Each screen is independent: a refused chunk must not cancel the rest of the head start.
		await preloadAll(opening);
		if ((navigator as { connection?: { saveData?: boolean } }).connection?.saveData) return;
		await onIdle(likely);
		await settled();
		await onIdle(Object.values(pages).filter((screen) => !likely.includes(screen)));
	} catch {
		// Only a head start: a screen that still cannot load reports it when it is opened.
	}
}
