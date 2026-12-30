import { ChevronLeft, ChevronsUpDown, createLucideIcon, History, Keyboard, KeyRound, LogOut, Moon, Palette, PanelLeftClose, PanelLeftOpen, Search, Settings, Sun, UserRound, type LucideIcon } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Link, Navigate, NavLink, Outlet, useLocation, useNavigate } from 'react-router';
import { routerPath } from '@/components/course-card';
import { DesktopTitlebar } from '@/components/desktop-titlebar';
import { GlobalSearch } from '@/components/global-search';
import { UserAvatar, userDisplayLabel } from '@/components/user-avatar';
import { IndexingIndicator } from '@/components/indexing-indicator';
import { OfflineBanner } from '@/components/offline-banner';
import { UpdateNotice } from '@/components/update-notice';
import { FocusMenu } from '@/components/focus-menu';
import { Button } from '@/components/ui/button';
import { Toaster } from '@/components/ui/toaster';
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { useLocale } from '@/hooks/use-locale';
import { useWide } from '@/hooks/use-wide';
import { SHORTCUTS_EVENT, ShortcutsDialog } from '@/components/player/shortcuts-dialog';
import { useStore } from '@/hooks/use-store';
import { appearanceStore, resolveTheme, updateAppearance } from '@/lib/appearance';
import { tr } from '@/lib/i18n';
import { buildLibrary } from '@/lib/library';
import { coverIndex } from '@/lib/cover';
import { findCourse, href } from '@/lib/router';
import { focusSaved, setFocusOutboxScope } from '@/lib/pomodoro-store';
import { playerPreferencesScope } from '@/lib/player-preferences';
import { reviewSessionActive } from '@/lib/review-session';
import { setProgressOutboxScope } from '@/lib/progress-outbox';
import { subscribeToSyncPulled } from '@/lib/sync-events';
import type { SessionBootstrap } from '@/lib/session';
import { SESSION_EXPIRED_EVENT } from '@/lib/session-guard';
import { pageAccount, transportKind, type User } from '@/lib/transport';
import { setDeleteOwner } from '@/lib/undo';
import { cn } from '@/lib/utils';
import { QueryFailure } from '@/components/query-failure';
import { AccountChanged } from './account-changed';
import { invalidateSyncedQueries, keys, useCatalog, useDueFlashcardCount, useRecent, useSession, SESSION_CHANGED_KEY } from './data';
import { safeStorage } from './preferences';
import { useSignOutFlow } from './sign-out';

/** The board's glyphs (Rail and Mobile boards), drawn on lucide's 24px grid so they match the rest of the icons. */
const glyph = (name: string, d: string) => createLucideIcon(name, [['path', { d, key: name }]]);
const HomeGlyph = glyph('board-home', 'M4 10.5 12 4l8 6.5V20a1 1 0 0 1-1 1h-5v-6h-4v6H5a1 1 0 0 1-1-1z');
const LibraryGlyph = glyph('board-library', 'M4 4h4v16H4zM10 4h4v16h-4zM16 5l4 1-3 14-4-1z');
const ReviewGlyph = glyph('board-review', 'M7 4h10a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM9 9h6M9 13h4');
const CardGlyph = glyph('board-cards', 'M3 5h18v14H3zM3 10h18');
const NotesGlyph = glyph('board-notes', 'M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z');
const ProgressGlyph = glyph('board-progress', 'M4 20V10M10 20V4M16 20v-7M22 20H2');
const YouGlyph = glyph('board-you', 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0');

/** Rail order follows the Rail board: Início, Biblioteca, Revisão, Notas, Progresso, Histórico. */
const navItems = () => [
	{ to: '/', label: tr('My learning', 'Início'), icon: HomeGlyph, end: true },
	{ to: '/library', label: tr('Library', 'Biblioteca'), icon: LibraryGlyph, end: true },
	{ to: '/review', label: tr('Review', 'Revisão'), icon: ReviewGlyph },
	{ to: '/notes', label: tr('Notes', 'Notas'), icon: NotesGlyph },
	{ to: '/progress', label: tr('Progress', 'Progresso'), icon: ProgressGlyph },
	{ to: '/history', label: tr('Watch history', 'Histórico de aulas'), icon: History, end: true }
];

/** Cards due now, for the Review badge; the same query the Review page uses. */
function useDueCount(enabled: boolean): number {
	const client = useQueryClient();
	const due = useDueFlashcardCount(enabled);
	// Every card a screen creates, grades or deletes is written into a cached list; the count follows all of them.
	useEffect(() => client.getQueryCache().subscribe((event) => {
		const [scope, list] = event.query.queryKey;
		if (scope === 'flashcards' && list !== 'due' && event.type === 'updated' && event.action.type === 'success' && event.action.manual) void client.invalidateQueries({ queryKey: ['flashcards', 'due'] });
	}), [client]);
	return due.data ?? 0;
}

const NAV_ITEM = 'relative flex h-9 items-center rounded-lg text-sm whitespace-nowrap touch:h-11 transition-colors duration-150 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none';
const NAV_ON = 'bg-sidebar-accent font-semibold text-foreground shadow-[0_0_0_1px_var(--border)]';
const NAV_OFF = 'text-secondary-foreground hover:bg-foreground/[0.04] hover:text-foreground';
const ICON_ON = 'text-foreground';
const ICON_OFF = 'text-muted-foreground';

const SIDEBAR_COLLAPSED_KEY = 'learnvault-sidebar-collapsed';

function readSidebarCollapsed(): boolean {
	try {
		return safeStorage()?.getItem(SIDEBAR_COLLAPSED_KEY) === '1';
	} catch {
		return false;
	}
}

/** The shortcut GlobalSearch listens for, labelled for the platform. */
const searchShortcut = () => (/Mac|iPhone|iPad|iPod/.test(navigator.userAgent) ? '⌘K' : 'Ctrl K');

/**
 * App frame (docs/design/redesign.md, "Navigation"): on phones and tablets a top bar with search
 * and account menu, plus a bottom tab bar. From lg the same header becomes a left rail with the
 * destinations, search, courses in progress and the account controls at its foot.
 * Server builds require a session; the desktop build has a local identity.
 */
/**
 * Stops the document from scrolling while the shell is on screen (see app.css): the content region
 * scrolls instead. The sign-in page and the route error page sit outside the shell, so they keep
 * a scrollable document, which a short or zoomed viewport needs to reach their controls.
 */
function DocumentLock() {
	useLayoutEffect(() => {
		const root = document.documentElement;
		root.dataset.appShell = '';
		return () => {
			delete root.dataset.appShell;
		};
	}, []);
	return null;
}

/** The shelves (home and the library) remember where the learner stopped. */
const restoresScroll = (pathname: string) => pathname === '/' || pathname === '/library';

function MainContent({ pathname, search, bare = false }: { pathname: string; search: string; bare?: boolean }) {
	const main = useRef<HTMLElement>(null);
	const previousPath = useRef(pathname);
	const libraryPositions = useRef(new Map<string, number>());
	const [libraryBatchSizes] = useState(() => new Map<string, number>());
	useLayoutEffect(() => {
		const from = previousPath.current;
		if (from === pathname) return;
		previousPath.current = pathname;
		const content = main.current;
		if (!content) return;
		const savedPosition = restoresScroll(pathname) ? (libraryPositions.current.get(pathname + search) ?? 0) : 0;
		const focusHeading = () => {
			const heading = content.querySelector('h1');
			if (!heading) return false;
			// The card the learner left through, whether it opened the course or a lesson in it.
			const left = pathname === '/library' ? /^\/course\/[^/]+/.exec(from)?.[0] : undefined;
			const card = left && Array.from(content.querySelectorAll<HTMLAnchorElement>('h3 a[href]')).find((link) => link.getAttribute('href')!.endsWith(left));
			if (card) {
				content.scrollTop = savedPosition;
				card.focus();
				return true;
			}
			if (savedPosition > 0) {
				content.scrollTop = savedPosition;
				return true;
			}
			heading.tabIndex = -1;
			heading.focus();
			return true;
		};
		content.scrollTop = 0;
		if (savedPosition > 0) content.focus({ preventScroll: true });
		if (focusHeading()) return;

		// Give loading and error-only pages a focus target. Promote it to the heading
		// when it arrives, but only if the learner has not moved focus elsewhere.
		content.focus();
		const observer = new MutationObserver(() => {
			if (document.activeElement !== content || focusHeading()) observer.disconnect();
		});
		observer.observe(content, { childList: true, subtree: true });
		return () => observer.disconnect();
	}, [pathname, search]);

	return (
		<main ref={main} id="main" tabIndex={-1} onScroll={restoresScroll(pathname) ? (event) => {
			const positions = libraryPositions.current;
			const key = pathname + search;
			positions.delete(key);
			positions.set(key, event.currentTarget.scrollTop);
			if (positions.size > 20) positions.delete(positions.keys().next().value!);
		} : undefined} className="app-scroll relative min-h-0 flex-1 overflow-y-auto scroll-pb-[calc(4.5rem+env(safe-area-inset-bottom))] focus-visible:-outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring lg:scroll-pb-4 print:overflow-visible [&_h1:focus]:outline-none">
			{/* The phone tab bar floats over the bottom edge, hence the extra clearance. */}
			<div data-app-main-inner className={bare ? 'h-full' : cn('mx-auto w-full px-5 pt-2 pb-[calc(7rem+env(safe-area-inset-bottom))] sm:px-10 sm:pt-4 lg:pt-8 sm:pb-[calc(8rem+env(safe-area-inset-bottom))] lg:pb-10', 'max-w-[var(--container-max,72.5rem)]')}>
				<Outlet context={libraryBatchSizes} />
			</div>
		</main>
	);
}

export function AppShell() {
	useLocale();
	const session = useSession();
	const location = useLocation();
	const client = useQueryClient();
	const user = session.data?.user;
	const userId = user?.userId ?? null;
	const [sessionExpired, setSessionExpired] = useState(false);
	// A 401, a refused account or a change in another tab re-reads the session; the lines below act on the answer.
	useEffect(() => {
		const onExpired = () => {
			if (!userId || !client.getQueryData<SessionBootstrap>(keys.session)?.user) return;
			setSessionExpired(true);
			void client.invalidateQueries({ queryKey: keys.session }, { cancelRefetch: false }).then(() => {
				if (client.getQueryData<SessionBootstrap>(keys.session)?.user) setSessionExpired(false);
			});
		};
		const onStorage = (event: StorageEvent) => { if (event.key === SESSION_CHANGED_KEY) onExpired(); };
		window.addEventListener(SESSION_EXPIRED_EVENT, onExpired);
		window.addEventListener('storage', onStorage);
		return () => {
			window.removeEventListener(SESSION_EXPIRED_EVENT, onExpired);
			window.removeEventListener('storage', onStorage);
		};
	}, [client, userId]);

	if (session.isPending) return <p role="status" className="p-8 text-muted-foreground">{tr('Loading…', 'Carregando…')}</p>;
	if (!user && session.data?.error) return <main id="main" className="grid min-h-dvh place-items-center p-8 text-center"><QueryFailure message={session.data.error} retry={() => void session.refetch()} /></main>;
	if (!user) return <Navigate to="/login" replace state={{ from: `${location.pathname}${location.search}${location.hash}`, sessionExpired }} />;
	const account = pageAccount();
	if (account && account !== user.userId) return <AccountChanged username={user.username} retry={() => void session.refetch()} />;
	return <AppFrame user={user} />;
}

function AppFrame({ user }: { user: User }) {
	useLocale();
	const location = useLocation();
	const client = useQueryClient();
	const [collapsed, setCollapsed] = useState(readSidebarCollapsed);
	const due = useDueCount(!(transportKind === 'http' && user.mustChangeCredentials));
	const sessionOn = useSyncExternalStore(reviewSessionActive.subscribe, reviewSessionActive.get);
	const wide = useWide();
	const toggleCollapsed = () => setCollapsed((current) => {
		const next = !current;
		try {
			safeStorage()?.setItem(SIDEBAR_COLLAPSED_KEY, next ? '1' : '0');
		} catch {
			// Ignore unavailable storage.
		}
		return next;
	});
	const { userId } = user;
	// Focus sessions and unsaved positions queue per user, so a shared browser never mixes accounts.
	useEffect(() => {
		const scope = playerPreferencesScope(transportKind, userId);
		setFocusOutboxScope(scope);
		setProgressOutboxScope(scope);
		// Released on the way to sign-in, so signing back in reads the queue again and syncs it. The position
		// queue stays: a closing lesson still saves into it after this cleanup.
		return () => setFocusOutboxScope(null);
	}, [userId]);
	useEffect(() => {
		setDeleteOwner(userId);
		return () => setDeleteOwner(null);
	}, [userId]);
	useEffect(() => focusSaved.subscribe(() => {
		void client.invalidateQueries({ queryKey: ['focus-summary'] });
		void client.invalidateQueries({ queryKey: keys.rewards });
	}), [client]);
	// Background syncs pull server writes into the local database without a user action.
	useEffect(() => {
		let active = true;
		let stop: (() => void) | undefined;
		void subscribeToSyncPulled(() => { void invalidateSyncedQueries(client); }).then((unlisten) => {
			if (active) stop = unlisten;
			else unlisten();
		});
		return () => {
			active = false;
			stop?.();
		};
	}, [client]);

	// A temporary password only unlocks the account page: every other route would answer 403.
	const locked = transportKind === 'http' && user.mustChangeCredentials;
	// A lesson is a workspace of its own: its header replaces the rail and the top bar from lg.
	// A review session is a full-screen focus layout with its own bar (Review board).
	const focusSession = sessionOn && !locked;
	const lessonRoute = !locked && /^\/course\/[^/]+\/.+/.test(location.pathname);
	// The lesson layout is wider than every other page. Set it in the shell that loads with the
	// route so the lazy lesson chunk does not shift the page after its first paint.
	useLayoutEffect(() => {
		const root = document.documentElement;
		if (lessonRoute) root.dataset.lesson = '';
		else delete root.dataset.lesson;
		return () => {
			delete root.dataset.lesson;
		};
	}, [lessonRoute]);
	if (locked && location.pathname !== '/settings') return <Navigate to="/settings#profile" replace />;
	return (
		// The bar and the banners stay put and the content region owns the scroll, so the page
		// scrollbar starts below the top bar instead of crossing it (issue #607).
		<div className="flex h-dvh flex-col print:block print:h-auto">
			<DocumentLock />
			<SkipLink />
			<DesktopTitlebar />
			<div className="flex min-h-0 flex-1 flex-col lg:flex-row print:block">
				<header
					data-app-chrome
					data-sidebar-collapsed={collapsed ? 'true' : undefined}
					className={cn(
						'shrink-0 bg-background lg:border-r lg:border-[var(--study-rule)] lg:bg-sidebar lg:transition-[width] lg:duration-200 lg:ease-[var(--ease-out)] print:hidden',
							focusSession && 'hidden',
						lessonRoute && 'max-sm:hidden lg:hidden',
						collapsed ? 'lg:w-[68px]' : 'lg:w-[232px]'
					)}
				>
					{/* Phones: where you are, or the way back, then search and the focus timer. The rest is in the tab bar and "Você". */}
					<div className={cn('mx-auto flex h-12 max-w-[var(--container-max,88rem)] items-center gap-x-1 px-3 sm:px-8 lg:h-full lg:max-w-none lg:flex-col lg:gap-0.5 lg:pt-3.5 lg:pb-3', collapsed ? 'lg:items-center lg:px-2' : 'lg:items-stretch lg:px-2.5')}>
						<div className={cn('hidden items-center lg:mb-3 lg:flex lg:h-10', collapsed ? 'lg:mb-2 lg:h-auto lg:flex-col lg:gap-1' : 'lg:justify-between lg:gap-1 lg:pr-1 lg:pl-2.5')}>
							<Link
								to="/"
								title="LearnVault"
								aria-label={tr('LearnVault home', 'Início do LearnVault')}
								className={cn(
									'inline-flex min-h-10 items-center gap-2 rounded-lg font-reading text-[1.1875rem] font-semibold tracking-tight transition-colors hover:text-primary focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none',
									collapsed && 'lg:sr-only'
								)}
							>
								<span className={cn(collapsed && 'lg:sr-only')}>LearnVault</span>
							</Link>
							<Button
								type="button"
								variant="ghost"
								size="icon"
								aria-expanded={!collapsed}
								aria-controls="app-sidebar-nav"
								aria-label={collapsed ? tr('Expand sidebar', 'Expandir barra lateral') : tr('Collapse sidebar', 'Compactar barra lateral')}
								title={collapsed ? tr('Expand sidebar', 'Expandir barra lateral') : tr('Collapse sidebar', 'Compactar barra lateral')}
								onClick={toggleCollapsed}
								className="hidden size-8 shrink-0 text-muted-foreground hover:text-foreground aria-expanded:bg-transparent aria-expanded:hover:bg-muted touch:size-11 lg:inline-flex"
							>
								{collapsed ? <PanelLeftOpen /> : <PanelLeftClose />}
							</Button>
						</div>
						{!wide && <PhoneBarStart />}
						{!locked && !wide && <GlobalSearch collapsed={collapsed} shortcut={searchShortcut()} />}
						{!locked && (
							<nav id="app-sidebar-nav" aria-label={tr('Main', 'Principal')} className={cn('hidden flex-col gap-0.5 lg:flex', collapsed && 'lg:w-full lg:items-center')}>
								{navItems().map((item) => {
									const badge = item.to === '/review' && due > 0 ? due : 0;
									return (
										<NavLink
											key={item.to}
											to={item.to}
											end={item.end}
											title={collapsed ? item.label : undefined}
											className={({ isActive }) => cn(NAV_ITEM, collapsed ? 'lg:size-9 lg:justify-center lg:px-0 touch:lg:size-11' : 'gap-2.5 px-2.5', isActive ? NAV_ON : NAV_OFF)}
										>
											{({ isActive }) => (
												<>
													<item.icon className={cn('size-4.5 shrink-0', isActive ? ICON_ON : ICON_OFF)} strokeWidth={1.75} aria-hidden="true" />
													<span className={cn(collapsed && 'lg:sr-only')}>{item.label}</span>
													{badge > 0 && !collapsed && <span className="ml-auto rounded-md bg-due-soft px-1.5 py-px text-xs font-medium text-due-text tabular-nums">{badge}</span>}
												</>
											)}
										</NavLink>
									);
								})}
							</nav>
						)}
						{!locked && !collapsed && <InProgress />}
						<div className={cn('ml-auto flex items-center gap-1 lg:mt-auto lg:ml-0 lg:w-full lg:flex-col lg:border-t lg:border-[var(--study-rule)] lg:pt-2.5', collapsed ? 'lg:items-center lg:gap-1' : 'lg:items-stretch lg:gap-0.5')}>
							{!locked && <MobileSearchButton />}
							{!locked && !wide && <FocusMenu collapsed={collapsed} />}
							{!locked && (
								<NavLink to="/settings" title={collapsed ? tr('Settings', 'Configurações') : undefined} className={({ isActive }) => cn(NAV_ITEM, 'hidden lg:flex', collapsed ? 'lg:size-9 lg:justify-center lg:px-0 touch:lg:size-11' : 'gap-2.5 px-2.5', isActive ? NAV_ON : NAV_OFF)}>
									{({ isActive }) => (
										<>
											<Settings className={cn('size-4.5 shrink-0', isActive ? ICON_ON : ICON_OFF)} strokeWidth={1.75} aria-hidden="true" />
											<span className={cn(collapsed && 'lg:sr-only')}>{tr('Settings', 'Configurações')}</span>
										</>
									)}
								</NavLink>
							)}
							<AccountMenu user={user} collapsed={collapsed} />
						</div>
					</div>
				</header>
				<div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
					{wide && !lessonRoute && !focusSession && <TopBar locked={locked} />}
					{locked ? <CredentialsBanner /> : (
						<>
							<UpdateNotice isAdmin={Boolean(user.isAdmin)} />
							<IndexingIndicator isAdmin={Boolean(user.isAdmin)} />
							<OfflineBanner />
						</>
					)}
					<MainContent key={user.userId} pathname={location.pathname} search={location.search} bare={focusSession} />
					{/* Clears what holds the bottom edge: the grades of a review, the study sheet of a lesson, the tab bar. */}
					<Toaster className={focusSession ? 'bottom-[calc(9rem+env(safe-area-inset-bottom))]' : cn('bottom-[calc(4.5rem+env(safe-area-inset-bottom))] lg:bottom-6', lessonRoute && 'max-sm:bottom-[calc(5.5rem+env(safe-area-inset-bottom))]')} />
				</div>
				{!locked && !focusSession && <MobileTabs due={due} hidden={lessonRoute} />}
			</div>
		</div>
	);
}

/** Desktop top bar (56px): search with its shortcut hint, the focus timer, the theme toggle and the shortcut list. */
function TopBar({ locked }: { locked: boolean }) {
	useLocale();
	return (
		<div data-app-topbar className="flex h-14 shrink-0 items-center gap-2.5 border-b border-border bg-background px-6 print:hidden">
			<Crumb enabled={!locked} />
			<div className="ml-auto flex min-w-0 flex-[0_1_22rem] items-center">
				{!locked && <GlobalSearch shortcut={searchShortcut()} />}
			</div>
			{!locked && <FocusMenu />}
			<ThemeToggle />
			<ShortcutsButton />
		</div>
	);
}

/** "Biblioteca / Curso" above a course page; the library link returns to the filter the learner left. */
function Crumb({ enabled }: { enabled: boolean }) {
	const { pathname } = useLocation();
	const catalog = useCatalog(enabled);
	const match = /^\/course\/([^/]+)/.exec(pathname);
	if (!match) return null;
	let courseId = match[1];
	try { courseId = decodeURIComponent(match[1]); } catch { /* malformed percent-encoding falls back to raw segment */ }
	const course = findCourse(catalog.data ?? null, courseId);
	return (
		<nav aria-label={tr('Breadcrumb', 'Trilha')} className="flex min-w-0 items-center gap-1.5 text-sm text-muted-foreground">
			<Link to={libraryPath()} className="rounded-md hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none">{tr('Library', 'Biblioteca')}</Link>
			{course && <><span aria-hidden="true">/</span><span className="truncate" aria-current="page">{course.title}</span></>}
		</nav>
	);
}

function ShortcutsButton() {
	// The review session has its own "?" sheet, so the global one stays out of its way.
	const review = useLocation().pathname.startsWith('/review');
	return <>
		<Button variant="ghost" size="icon" className="text-muted-foreground hover:text-foreground" aria-haspopup="dialog" aria-label={tr('Keyboard shortcuts', 'Atalhos de teclado')} onClick={() => window.dispatchEvent(new Event(SHORTCUTS_EVENT))}><Keyboard /></Button>
		<ShortcutsDialog keys={!review} />
	</>;
}

/** Explains why the library is closed until the temporary password has been replaced. */
function CredentialsBanner() {
	useLocale();
	return (
		<div role="alert" className="shrink-0 border-b border-warning/40 bg-warning-tint print:hidden">
			<div className="mx-auto flex max-w-[var(--container-max,88rem)] items-start gap-3 px-4 py-3 text-sm sm:px-10">
				<KeyRound className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
				<p className="text-pretty"><strong className="font-semibold">{tr('Change your temporary password first.', 'Troque primeiro a senha temporária.')}</strong> {tr('This account still uses the temporary sign-in. Choose a new username and password below to open your library.', 'Esta conta ainda usa o acesso temporário. Escolha abaixo um novo usuário e uma nova senha para abrir sua biblioteca.')}</p>
			</div>
		</div>
	);
}

/** One press switches between the light and the dark page; "follow the system" is in Settings. */
function ThemeToggle() {
	const look = useStore(appearanceStore);
	const dark = resolveTheme(look.theme) === 'dark';
	return (
		<Button variant="ghost" size="icon" className="text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground dark:hover:bg-foreground/[0.08]" aria-label={dark ? tr('Switch to the light theme', 'Usar o tema claro') : tr('Switch to the dark theme', 'Usar o tema escuro')} onClick={() => updateAppearance({ theme: dark ? 'light' : 'dark' }, safeStorage())}>
			{dark ? <Sun /> : <Moon />}
		</Button>
	);
}

function SkipLink() {
	return (
		<a href="#main" onClick={(event) => { event.preventDefault(); document.getElementById('main')?.focus(); }} className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-background focus:px-4 focus:py-3 focus:ring-3 focus:ring-ring">
			{tr('Skip to content', 'Pular para o conteúdo')}
		</a>
	);
}

/** Account row at the foot of the rail (Rail board): avatar, name, role and the up/down chevrons. On phones the account lives in "Você". */
function AccountMenu({ user, collapsed = false }: { user: Pick<User, 'userId' | 'username' | 'displayName' | 'isAdmin' | 'avatarVersion'>; collapsed?: boolean }) {
	useLocale();
	const navigate = useNavigate();
	const { requestSignOut, dialog } = useSignOutFlow(user.userId);
	const display = userDisplayLabel(user);
	const isAdmin = Boolean(user.isAdmin);

	return (
		<>
			<DropdownMenu>
				<DropdownMenuTrigger render={<Button variant="ghost" size="icon" title={collapsed ? display : undefined} className={cn('max-lg:hidden', !collapsed && 'lg:h-12 lg:w-full lg:justify-start lg:gap-2.5 lg:px-2 lg:text-left')} aria-label={tr(`Account: ${display}`, `Conta: ${display}`)} />}>
					{/* The initials are drawn by CSS so they stay out of the visible label, which must match "Account: <name>"; the role below it is drawn the same way. */}
					<UserAvatar user={user} size="sm" />
					{!collapsed && (
						<>
							<span className="flex min-w-0 flex-col text-left leading-tight">
								<span className="truncate text-sm font-medium">{display}</span>
								{isAdmin && <span aria-hidden="true" data-role={tr('Administrator', 'Administrador')} className="truncate text-xs font-normal text-muted-foreground before:content-[attr(data-role)]" />}
							</span>
							<ChevronsUpDown className="ml-auto size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
						</>
					)}
				</DropdownMenuTrigger>
				<DropdownMenuContent align="end" className="w-56">
					{/* Base UI requires group labels inside a group. */}
					<DropdownMenuGroup>
						<DropdownMenuLabel className="truncate">{display}</DropdownMenuLabel>
					</DropdownMenuGroup>
					<DropdownMenuSeparator />
					<DropdownMenuItem onClick={() => navigate('/settings#profile')}><UserRound />{tr('Profile', 'Perfil')}</DropdownMenuItem>
					<DropdownMenuItem onClick={() => navigate('/settings#appearance')}><Palette />{tr('Appearance', 'Aparência')}</DropdownMenuItem>
					<DropdownMenuItem onClick={() => navigate('/history')}><History />{tr('Watch history', 'Histórico de aulas')}</DropdownMenuItem>
					<DropdownMenuItem onClick={() => navigate('/settings')}><Settings />{tr('Settings', 'Configurações')}</DropdownMenuItem>
					{transportKind === 'http' && <DropdownMenuItem onClick={requestSignOut}><LogOut />{tr('Sign out', 'Sair')}</DropdownMenuItem>}
				</DropdownMenuContent>
			</DropdownMenu>
			{dialog}
		</>
	);
}

/** The rail's quiet list (Rail board): up to five started courses, a colour tick in the cover's hue, the title and the percentage. Desktop only; hidden when empty. */
function InProgress() {
	useLocale();
	const catalog = useCatalog();
	const recent = useRecent();
	const courses = useMemo(() => buildLibrary({ catalog: catalog.data, recent: recent.data ?? [], favoriteCourseIds: new Set() }).entries
		.filter((entry) => entry.status === 'in_progress')
		.sort((a, b) => b.lastStudiedAt - a.lastStudiedAt)
		.slice(0, 5), [catalog.data, recent.data]);
	if (courses.length === 0) return null;
	return (
		<section aria-labelledby="rail-in-progress" className="hidden pt-[22px] lg:block">
			<h2 id="rail-in-progress" className="px-2.5 pb-1.5 text-xs font-medium text-muted-foreground">{tr('In progress', 'Em andamento')}</h2>
			<ul className="space-y-0.5">
				{courses.map((entry) => (
					<li key={entry.courseId}>
						<Link to={routerPath(href('course', entry.courseId))} className="flex h-9 items-center gap-2.5 rounded-lg px-2.5 text-sm text-secondary-foreground transition-colors touch:h-11 hover:bg-foreground/[0.04] hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
							<span aria-hidden="true" className={`cloth-tick cover-g${coverIndex(entry.courseId, entry.course.title)} h-4 w-1.5 shrink-0 rounded-[2px]`} />
							<span className="min-w-0 flex-1 truncate">{entry.course.title}</span>
							{entry.total > 0 && <span aria-hidden="true" className="text-xs text-muted-foreground tabular-nums">{Math.round((entry.done / entry.total) * 100)}%</span>}
						</Link>
					</li>
				))}
			</ul>
		</section>
	);
}

/** Saved by the library, so every way back returns to the filter the learner left. */
function libraryPath(): string {
	try {
		const saved = safeStorage()?.getItem('learnvault-library-return');
		return saved ? `/library?${saved}` : '/library';
	} catch {
		return '/library';
	}
}

/** The left of the phone bar: the wordmark on the five tabs, a way back on the pages below them. */
function PhoneBarStart() {
	const { pathname } = useLocation();
	const style = 'inline-flex min-h-11 items-center rounded-lg px-2 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none';
	const back = /^\/course\/[^/]+$/.test(pathname) ? { to: libraryPath(), label: tr('Library', 'Biblioteca') }
		: ['/notes', '/history', '/settings'].includes(pathname) ? { to: '/you', label: tr('You', 'Você') } : null;
	if (back) return <Link to={back.to} aria-label={tr(`Back to ${back.label}`, `Voltar para ${back.label}`)} className={cn(style, 'gap-0.5 pl-0.5 text-sm font-medium')}><ChevronLeft className="size-5" strokeWidth={1.75} aria-hidden="true" />{back.label}</Link>;
	return <Link to="/" aria-label={tr('LearnVault home', 'Início do LearnVault')} className={cn(style, 'font-reading text-lg font-semibold tracking-tight')}>LearnVault</Link>;
}

/** Phone search: the trigger the bottom bar used to carry; GlobalSearch listens for this event and opens its full-screen sheet. */
function MobileSearchButton() {
	return (
		<Button
			type="button"
			variant="ghost"
			size="icon"
			aria-label={tr('Search', 'Buscar')}
			className="text-foreground lg:hidden"
			onClick={(event) => {
				event.currentTarget.focus();
				window.dispatchEvent(new Event('learnvault:search'));
			}}
		>
			<Search className="size-[22px]" strokeWidth={1.75} />
		</Button>
	);
}

/** Phone tab bar (Mobile board): five destinations. Notes, history and settings sit behind "Você". */
function MobileTabs({ due, hidden }: { due: number; hidden?: boolean }) {
	const { pathname } = useLocation();
	const tabs = [
		{ to: '/', label: tr('My learning', 'Início'), icon: HomeGlyph, end: true },
		{ to: '/library', label: tr('Library', 'Biblioteca'), icon: LibraryGlyph, end: true },
		{ to: '/review', label: tr('Review', 'Revisão'), icon: CardGlyph, badge: due },
		{ to: '/progress', label: tr('Progress', 'Progresso'), icon: ProgressGlyph },
		{ to: '/you', label: tr('You', 'Você'), icon: YouGlyph, also: ['/notes', '/history', '/settings'] }
	];
	return (
		<nav data-app-chrome aria-label={tr('Sections', 'Seções')} className={cn('fixed inset-x-0 bottom-0 z-40 border-t border-border bg-card pb-[env(safe-area-inset-bottom)] lg:hidden print:hidden', hidden && 'max-sm:hidden')}>
			{/* Each tab is as wide as its label needs, so "My learning" stays on one line at 320 px with extra large text. */}
			<ul className="flex">
				{tabs.map((item) => (
					<li key={item.to} className="min-w-11 flex-auto">
						<NavLink to={item.to} end={item.end} className={({ isActive }) => cn('flex min-h-[60px] flex-col items-center justify-center gap-[3px] text-center text-2xs whitespace-nowrap transition-colors focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none focus-visible:ring-inset', isActive || item.also?.some((path) => pathname === path) ? 'font-semibold text-primary' : 'text-muted-foreground')}>
							<span className="relative">
								<item.icon className="size-[22px]" strokeWidth={1.75} aria-hidden="true" />
								{item.badge ? <span className="absolute -top-1 left-[22px] grid h-[1.125rem] min-w-5 place-items-center rounded-full bg-due-soft px-1 text-2xs font-medium text-due-text tabular-nums"><span className="sr-only">{tr(`${item.badge} due, `, `${item.badge} para hoje, `)}</span><span aria-hidden="true">{item.badge > 99 ? '99+' : item.badge}</span></span> : null}
							</span>
							{item.label}
						</NavLink>
					</li>
				))}
			</ul>
		</nav>
	);
}

/** Page title: display typography with no rule under it, so the lesson content leads. */
export function PageHeader({ title, description, actions, className }: { title: string; description?: ReactNode; actions?: ReactNode; icon?: LucideIcon; className?: string }) {
	return (
		<div className={cn('mb-6 flex flex-wrap items-end justify-between gap-x-6 gap-y-3', className)}>
			<div className="min-w-0 space-y-2">
				<h1 className="study-page-title">{title}</h1>
				{description && <div className="max-w-[65ch] text-sm leading-relaxed text-muted-foreground">{description}</div>}
			</div>
			{actions && <div className="flex flex-wrap gap-2">{actions}</div>}
		</div>
	);
}
