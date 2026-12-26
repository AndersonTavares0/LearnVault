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
	login: lazyPage(() => import('@/pages/login').then((module) => module.LoginPage))
};

const idle = () => new Promise<unknown>((resolve) => ('requestIdleCallback' in window ? requestIdleCallback(resolve) : setTimeout(resolve, 200)));

/**
 * Fetches the opening screen while the session is still loading, then the others one by one when the
 * browser is idle: navigation does not wait for a chunk, and a tab left open survives a server upgrade.
 */
export async function preloadPages(hash: string): Promise<void> {
	const [page, , lesson] = hash.replace(/^#\/?/, '').split('?')[0].split('/');
	const opening = [pages[page as keyof typeof pages] ?? pages.home, ...(page === 'course' && lesson ? [pages.lesson] : [])];
	try {
		await Promise.all(opening.map((screen) => screen.preload()));
		if ((navigator as { connection?: { saveData?: boolean } }).connection?.saveData) return;
		for (const screen of Object.values(pages)) {
			await idle();
			await screen.preload();
		}
	} catch {
		// Only a head start: a screen that still cannot load reports it when it is opened.
	}
}
