import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { transport, type Catalog, type CatalogNode, type FileEntry, type StudyNote } from '@/lib/transport';
import { persistFocusOutbox, readFocusOutbox } from '@/lib/focus-outbox';
import { playerPreferencesScope } from '@/lib/player-preferences';
import { SESSION_EXPIRED_EVENT } from '@/lib/session-guard';
import { deleteWithUndo, flushDeletes, setDeleteOwner } from '@/lib/undo';
import { admin, renderApp } from '@/test/render-app';
import { keys } from './data';

const media = (id: string): FileEntry => ({ name: `${id}.mp4`, path: `${id}.mp4`, size: 1, mediaId: id, kind: 'media', availability: 'available' });
const lesson = (id: string, title: string): CatalogNode => ({ title, path: `m/${id}`, role: 'lesson', files: [media(id)], looseFiles: [], children: [] });
const course = (id: string, title: string, lessons: CatalogNode[]): CatalogNode => ({ title, path: id, role: 'course', courseId: id, files: [], looseFiles: [], children: lessons });
const catalog: Catalog = { complete: true, looseFiles: [], nodes: [course('rust', 'Rust from zero', [lesson('r1', 'Ownership'), lesson('r2', 'Borrowing')])] };
// The home heading is a greeting with the time of day. The shell's own <header> is the top bar; home also
// renders <header> elements, which testing-library reports as banners too, so the bar is selected by its attribute.
const homeHeading = { level: 1, name: /^Good (morning|afternoon|evening), admin$/ };
const bannerOf = () => document.querySelector<HTMLElement>('header[data-app-chrome]')!;

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

// The shell is one column: the bar first, then the region that scrolls (issue #607). While the
// document was the scroller, the bar scrolled away and the window scrollbar crossed it.
describe('app shell', () => {
	it('syncs the queued focus sessions again when the same account signs back in', async () => {
		const record = vi.spyOn(transport, 'recordFocusSession').mockRejectedValue(new Error('offline'));
		const session = { id: 'f1', kind: 'focus' as const, plannedSeconds: 1500, actualSeconds: 1500, completed: true, startedAt: 1_700_000_000, endedAt: 1_700_001_500 };
		const scope = playerPreferencesScope('http', admin.userId)!;
		persistFocusOutbox(localStorage, scope, [session]);
		renderApp('/');
		await waitFor(() => expect(record).toHaveBeenCalled());
		cleanup();
		record.mockClear();
		record.mockResolvedValue(undefined as never);

		renderApp('/');
		await waitFor(() => expect(record).toHaveBeenCalledWith(session));
		await waitFor(() => expect(readFocusOutbox(localStorage, scope)).toEqual([]));
	});

	it('moves focus from the navigation link to the new page heading and on Back', async () => {
		const { router } = renderApp('/');
		const nav = screen.getByRole('navigation', { name: 'Main' });
		const link = within(nav).getByRole('link', { name: 'Progress' });
		expect(document.activeElement).toBe(document.body);
		link.focus();
		fireEvent.click(link);
		const heading = await screen.findByRole('heading', { level: 1, name: 'Progress' });
		expect(document.activeElement).toBe(heading);
		expect(heading.tabIndex).toBe(-1);

		await act(() => router.navigate(-1));
		expect(document.activeElement).toBe(screen.getByRole('heading', homeHeading));
	});

	it('puts the library back where the learner stopped after a visit to a course', async () => {
		const { router } = renderApp('/library', { catalog });
		const main = await screen.findByRole('main');
		await screen.findByRole('heading', { level: 1, name: 'Library' });
		main.scrollTop = 480;
		fireEvent.scroll(main);
		await act(() => router.navigate('/course/rust'));
		expect(main.scrollTop).toBe(0);
		await act(() => router.navigate(-1));
		await waitFor(() => expect(main.scrollTop).toBe(480));
	});

	it('keeps the current focus on search and hash changes within a page', async () => {
		const { router } = renderApp('/settings');
		const search = screen.getByRole('combobox', { name: 'Search notes, courses and lessons' });
		search.focus();
		await act(() => router.navigate('/settings#focus'));
		expect(document.activeElement).toBe(search);
		await act(() => router.navigate('/settings?q=study#focus'));
		expect(document.activeElement).toBe(search);
	});

	it.each([false, true])('handles a delayed heading without stealing focus (user moved: %s)', async (userMoved) => {
		let resolveNotes!: (notes: StudyNote[]) => void;
		vi.spyOn(transport, 'listNotes').mockReturnValue(new Promise((resolve) => { resolveNotes = resolve; }));
		const { router } = renderApp('/');
		await act(() => router.navigate('/notes'));
		expect(screen.getByText('Loading notes…')).toBeTruthy();
		expect(document.activeElement).toBe(screen.getByRole('main'));

		const search = screen.getByRole('combobox', { name: 'Search notes, courses and lessons' });
		if (userMoved) search.focus();
		resolveNotes([]);
		const heading = await screen.findByRole('heading', { level: 1, name: 'Notes' });
		await waitFor(() => expect(document.activeElement).toBe(userMoved ? search : heading));
	});

	it('offers a retry instead of the sign-in form when the session cannot be read', async () => {
		vi.spyOn(transport, 'me').mockRejectedValueOnce(new Error('503')).mockResolvedValueOnce(admin);
		const { client, router } = renderApp('/library', { user: null });
		act(() => client.setQueryData(keys.session, { user: null, error: 'Could not connect to the service.' }));
		await act(() => router.navigate('/library'));
		fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
		await waitFor(() => expect(transport.me).toHaveBeenCalledOnce());
		fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
		expect(await screen.findByRole('heading', { level: 1, name: 'Library' })).toBeTruthy();
		expect(router.state.location.pathname).toBe('/library');
	});

	it('keeps the session when the check after a 401 fails', async () => {
		const me = vi.spyOn(transport, 'me').mockRejectedValue(new Error('503'));
		renderApp('/library');
		await screen.findByRole('heading', { level: 1, name: 'Library' });
		await act(async () => { window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT)); });
		await waitFor(() => expect(me).toHaveBeenCalled());
		expect(screen.getByRole('heading', { level: 1, name: 'Library' })).toBeTruthy();
	});

	it('deduplicates concurrent session expiry checks into one /api/me call', async () => {
		let resolveMe!: (user: null) => void;
		const me = vi.spyOn(transport, 'me').mockImplementation(() => new Promise((resolve) => { resolveMe = resolve; }));
		renderApp('/library');
		await screen.findByRole('heading', { level: 1, name: 'Library' });
		act(() => {
			window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT));
			window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT));
			window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT));
		});
		await waitFor(() => expect(me).toHaveBeenCalledTimes(1));
		await act(async () => { resolveMe(null); });
		expect(me).toHaveBeenCalledTimes(1);
	});

	it('scrolls the content region instead of the document', () => {
		renderApp('/');
		const bar = bannerOf();
		const main = screen.getByRole('main');
		const shell = bar.closest('.h-dvh')!;

		expect(shell.className).toContain('h-dvh');
		expect(shell.className).toContain('flex-col');
		expect(bar.className).toContain('shrink-0');
		expect(main.className).toContain('app-scroll');
		expect(main.className).toContain('overflow-y-auto');
		expect(main.className).toContain('min-h-0');

		// The bar and the content are siblings, never nested, so the bar cannot scroll away.
		expect(bar.contains(main)).toBe(false);
		expect(shell.contains(main)).toBe(true);
		expect(bar.compareDocumentPosition(main) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

		// The phone tab bar floats over the bottom edge, so the scroller keeps both padding and
		// scroll-padding clearance (including safe-area-inset-bottom) so focused controls stay visible.
		expect(main.className).toContain('scroll-pb-[calc(4.5rem+env(safe-area-inset-bottom))]');
		expect(main.firstElementChild?.className).toContain('pb-[calc(7rem+env(safe-area-inset-bottom))]');
	});

	it('turns the top bar into a left rail from lg with the destinations, search and account controls', () => {
		renderApp('/');
		const bar = bannerOf();
		expect(bar.className).toContain('lg:w-[232px]');
		expect(bar.className).toContain('lg:bg-sidebar');
		const rail = within(bar);
		const nav = rail.getByRole('navigation', { name: 'Main' });
		expect(within(nav).getByRole('link', { name: 'My learning' }).getAttribute('aria-current')).toBe('page');
		expect(within(nav).getByRole('link', { name: 'Progress' }).className).not.toContain('font-semibold');
		// Search, the focus timer, the theme toggle and the shortcut list live in the desktop top bar, not the rail.
		expect(rail.queryByRole('combobox')).toBeNull();
		const top = document.querySelector<HTMLElement>('[data-app-topbar]')!;
		const search = within(top).getByRole('combobox', { name: 'Search notes, courses and lessons' });
		expect(search.getAttribute('placeholder')).toBe('Search everything');
		expect(document.querySelector<HTMLElement>('[data-app-main-inner]')?.className).toContain('max-w-[var(--container-max,72.5rem)]');
		expect(top.querySelector('.ml-auto.flex.min-w-0.items-center')?.className).toContain('flex-[0_1_22rem]');
		expect(within(top).getByRole('button', { name: 'Keyboard shortcuts' })).toBeTruthy();
		expect(within(top).getByRole('button', { name: /theme/ })).toBeTruthy();
		expect(rail.getByRole('button', { name: 'Account: admin' })).toBeTruthy();
		expect(rail.getByRole('link', { name: 'Settings' })).toBeTruthy();
		expect(rail.getByRole('link', { name: 'LearnVault home' })).toBeTruthy();
	});

	it('lets the user collapse and expand the desktop left rail', () => {
		renderApp('/');
		const bar = bannerOf();
		const toggle = within(bar).getByRole('button', { name: 'Collapse sidebar' });
		expect(toggle.getAttribute('aria-expanded')).toBe('true');
		expect(bar.className).toContain('lg:w-[232px]');
		fireEvent.click(toggle);
		expect(bar.className).toContain('lg:w-[68px]');
		expect(within(bar).getByRole('button', { name: 'Expand sidebar' }).getAttribute('aria-expanded')).toBe('false');
		expect(localStorage.getItem('learnvault-sidebar-collapsed')).toBe('1');
		fireEvent.click(within(bar).getByRole('button', { name: 'Expand sidebar' }));
		expect(bar.className).toContain('lg:w-[232px]');
		expect(localStorage.getItem('learnvault-sidebar-collapsed')).toBe('0');
		localStorage.removeItem('learnvault-sidebar-collapsed');
	});

	it('shows the platform search shortcut in the rail', () => {
		renderApp('/');
		expect(screen.getByText('Ctrl K', { selector: 'kbd' })).toBeTruthy();
		cleanup();
		vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)');
		renderApp('/');
		expect(screen.getByText('⌘K', { selector: 'kbd' })).toBeTruthy();
	});

	it('lists courses in progress in the rail and hides the group when none is started', () => {
		renderApp('/', { catalog, recent: [{ mediaId: 'r1', positionSeconds: 95, completed: false, updatedAt: 2, recorded: true }] });
		const rail = within(bannerOf());
		expect(rail.getByRole('heading', { level: 2, name: 'In progress' })).toBeTruthy();
		expect(rail.getByRole('link', { name: 'Rust from zero' }).getAttribute('href')).toContain('rust');
	});

	it('hides the in-progress group when no course has been started', () => {
		renderApp('/', { catalog, recent: [] });
		expect(screen.queryByRole('heading', { name: 'In progress' })).toBeNull();
	});

	it('locks the document only while the shell is on screen', () => {
		expect(document.documentElement.dataset.appShell).toBeUndefined();
		renderApp('/');
		expect(document.documentElement.dataset.appShell).toBeDefined();
		cleanup();
		// The sign-in page and the route error page render without the shell: their document must scroll.
		expect(document.documentElement.dataset.appShell).toBeUndefined();
	});

	it('scopes the scroll lock in the stylesheet to the shell', () => {
		const css = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../styles/app.css'), 'utf8');
		expect(css).toMatch(/html\[data-app-shell\], html\[data-app-shell\] body \{ height: 100%; overflow: hidden; \}/);
		// No rule may lock every page: that made the sign-in button unreachable on a short viewport.
		expect(css).not.toMatch(/^html, body \{[^}]*overflow: hidden/m);
	});

	it('subtracts pending-deleted due cards from the Review badge immediately', async () => {
		vi.spyOn(transport, 'dueFlashcardCount').mockResolvedValue(2);
		const { client } = renderApp('/library', { catalog });
		client.setQueryData(['flashcards', 'all'], [
			{ cardId: 'c1', mediaId: 'r1', positionSeconds: null, front: 'Q1', back: 'A1', intervalDays: 0, nextDue: 1, createdAt: 1, updatedAt: 1 },
			{ cardId: 'c2', mediaId: 'r1', positionSeconds: null, front: 'Q2', back: 'A2', intervalDays: 0, nextDue: 1, createdAt: 1, updatedAt: 1 }
		]);
		const nav = screen.getByRole('navigation', { name: 'Main' });
		expect(await within(nav).findByRole('link', { name: /Review\s*2/ })).toBeTruthy();
		act(() => {
			deleteWithUndo({ ids: ['c1'], text: 'Card deleted', failureText: 'Failed', commit: () => Promise.resolve() });
		});
		expect(await within(nav).findByRole('link', { name: /Review\s*1/ })).toBeTruthy();
		await act(() => flushDeletes());
		setDeleteOwner(null);
	});
});
