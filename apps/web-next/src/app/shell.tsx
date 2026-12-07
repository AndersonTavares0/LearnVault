import { Keyboard, KeyRound, ChartNoAxesColumn, History, House, Layers, Library, LogOut, Moon, NotebookPen, Palette, PanelLeftClose, PanelLeftOpen, Search, Settings, Sun, UserRound, type LucideIcon } from 'lucide-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, Navigate, NavLink, Outlet, useLocation, useNavigate } from 'react-router';
import { routerPath } from '@/components/course-card';
import { CourseCover } from '@/components/course-cover';
import { DesktopTitlebar } from '@/components/desktop-titlebar';
import { GlobalSearch } from '@/components/global-search';
import { IndexingIndicator } from '@/components/indexing-indicator';
import { OfflineBanner } from '@/components/offline-banner';
import { UpdateNotice } from '@/components/update-notice';
import { FocusMenu } from '@/components/focus-menu';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { useLocale } from '@/hooks/use-locale';
import { useWide } from '@/hooks/use-wide';
import { playerShortcuts } from '@/components/player/shortcuts-dialog';
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { useStore } from '@/hooks/use-store';
import { appearanceStore, resolveTheme, updateAppearance } from '@/lib/appearance';
import { tr } from '@/lib/i18n';
import { buildLibrary } from '@/lib/library';
import { findCourse, href } from '@/lib/router';
import { focusSaved, focusSync, retryFocusSessions, setFocusOutboxScope } from '@/lib/pomodoro-store';
import { playerPreferencesScope } from '@/lib/player-preferences';
import { progressOutbox, setProgressOutboxScope } from '@/lib/progress-outbox';
import { SESSION_EXPIRED_EVENT } from '@/lib/session-guard';
import { studySyncSupported } from '@/lib/player';
import { transport, transportKind } from '@/lib/transport';
import { cn } from '@/lib/utils';
import { keys, useCatalog, useRecent, useSession, useSignOut } from './data';
import { clearUserLocalData, safeStorage } from './preferences';

const navItems = () => [
	{ to: '/', label: tr('My learning', 'Início'), icon: House, end: true },
	{ to: '/library', label: tr('Library', 'Biblioteca'), icon: Library, end: true },
	{ to: '/review', label: tr('Review', 'Revisão'), icon: Layers },
	{ to: '/progress', label: tr('Progress', 'Progresso'), icon: ChartNoAxesColumn },
	{ to: '/notes', label: tr('Notes', 'Notas'), icon: NotebookPen }
];

/** Cards due now, for the Review badge; the same query the Review page uses. */
function useDueCount(): number {
	const due = useQuery({ queryKey: ['flashcards', 'due'], enabled: studySyncSupported, queryFn: () => transport.dueFlashcardCount() });
	return due.data ?? 0;
}

const NAV_ITEM = 'relative flex min-h-11 items-center rounded-[7px] text-sm font-medium whitespace-nowrap transition-colors duration-150 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none';
const NAV_ON = 'bg-sidebar-accent font-medium text-foreground shadow-[0_0_0_1px_var(--border)]';
const NAV_OFF = 'text-secondary-foreground hover:bg-foreground/[0.04] hover:text-foreground';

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

function MainContent({ pathname, search }: { pathname: string; search: string }) {
	const main = useRef<HTMLElement>(null);
	const previousPath = useRef(pathname);
	const libraryPositions = useRef(new Map<string, number>());
	const [libraryBatchSizes] = useState(() => new Map<string, number>());
	useLayoutEffect(() => {
		if (previousPath.current === pathname) return;
		previousPath.current = pathname;
		const content = main.current;
		if (!content) return;
		const savedPosition = pathname === '/' ? (libraryPositions.current.get(search) ?? 0) : 0;
		const focusHeading = () => {
			const heading = content.querySelector('h1');
			if (!heading) return false;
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
		<main ref={main} id="main" tabIndex={-1} onScroll={pathname === '/' ? (event) => {
			const positions = libraryPositions.current;
			positions.delete(search);
			positions.set(search, event.currentTarget.scrollTop);
			if (positions.size > 20) positions.delete(positions.keys().next().value!);
		} : undefined} className="app-scroll min-h-0 flex-1 overflow-y-auto scroll-pb-[calc(4.5rem+env(safe-area-inset-bottom))] focus-visible:-outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring lg:scroll-pb-4 print:overflow-visible [&_h1:focus]:outline-none">
			{/* The phone tab bar floats over the bottom edge, hence the extra clearance. */}
			<div data-app-main-inner className="mx-auto w-full max-w-[var(--container-max,72.5rem)] px-5 pt-8 pb-[calc(7rem+env(safe-area-inset-bottom))] sm:px-10 sm:pt-8 sm:pb-[calc(8rem+env(safe-area-inset-bottom))] lg:pb-10">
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
	const [collapsed, setCollapsed] = useState(readSidebarCollapsed);
	const due = useDueCount();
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
	const userId = session.data?.user?.userId ?? null;
	const [sessionExpired, setSessionExpired] = useState(false);
	// Focus sessions and unsaved positions queue per user, so a shared browser never mixes accounts.
	useEffect(() => {
		const scope = playerPreferencesScope(transportKind, userId);
		setFocusOutboxScope(scope);
		setProgressOutboxScope(scope);
	}, [userId]);
	useEffect(() => focusSaved.subscribe(() => {
		void client.invalidateQueries({ queryKey: ['focus-summary'] });
		void client.invalidateQueries({ queryKey: keys.rewards });
	}), [client]);
	// A 401 from any API call re-reads the session; the guard below sends the visitor to /login.
	useEffect(() => {
		const onExpired = () => {
			if (!userId) return;
			setSessionExpired(true);
			void client.invalidateQueries({ queryKey: keys.session });
		};
		window.addEventListener(SESSION_EXPIRED_EVENT, onExpired);
		return () => window.removeEventListener(SESSION_EXPIRED_EVENT, onExpired);
	}, [client, userId]);

	if (session.isPending) return <p role="status" className="p-8 text-muted-foreground">{tr('Loading…', 'Carregando…')}</p>;
	if (!session.data?.user) return <Navigate to="/login" replace state={{ from: `${location.pathname}${location.search}${location.hash}`, sessionExpired }} />;

	const user = session.data.user;
	// A temporary password only unlocks the account page: every other route would answer 403.
	const locked = transportKind === 'http' && user.mustChangeCredentials;
	// A lesson is a workspace of its own: its header replaces the rail and the top bar from lg.
	const lessonRoute = !locked && /^\/course\/[^/]+\/.+/.test(location.pathname);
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
						'shrink-0 border-b border-[var(--study-rule)] bg-background/95 lg:border-r lg:border-b-0 lg:bg-sidebar lg:transition-[width] lg:duration-200 lg:ease-[var(--ease-out)] print:hidden',
						lessonRoute && 'lg:hidden',
						collapsed ? 'lg:w-[68px]' : 'lg:w-[232px]'
					)}
				>
					<div className={cn('mx-auto flex h-16 max-w-[var(--container-max,88rem)] items-center gap-x-3 px-4 sm:gap-x-8 sm:px-10 lg:h-full lg:max-w-none lg:flex-col lg:gap-1 lg:py-4', collapsed ? 'lg:items-center lg:px-2' : 'lg:items-stretch lg:px-3')}>
						<div className={cn('flex items-center lg:pb-2.5', collapsed ? 'lg:flex-col lg:gap-1' : 'lg:justify-between lg:gap-1')}>
							<Link
								to="/"
								title="LearnVault"
								aria-label={tr('LearnVault home', 'Início do LearnVault')}
								className={cn(
									'inline-flex min-h-11 items-center gap-2 rounded-lg font-reading text-xl font-semibold tracking-tight transition-colors hover:text-primary focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none sm:text-2xl lg:text-[19px]',
									collapsed ? 'lg:sr-only' : 'lg:px-2'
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
								className="hidden shrink-0 text-muted-foreground hover:text-foreground lg:inline-flex"
							>
								{collapsed ? <PanelLeftOpen /> : <PanelLeftClose />}
							</Button>
						</div>
						{!locked && !wide && <GlobalSearch collapsed={collapsed} shortcut={searchShortcut()} />}
						{!locked && (
							<nav id="app-sidebar-nav" aria-label={tr('Main', 'Principal')} className={cn('hidden flex-col gap-1 lg:mt-2 lg:flex', collapsed && 'lg:w-full lg:items-center')}>
								{[...navItems(), { to: '/history', label: tr('Watch history', 'Histórico'), icon: History, end: true }].map((item) => {
									const badge = item.to === '/review' && due > 0 ? due : 0;
									return (
										<NavLink
											key={item.to}
											to={item.to}
											end={item.end}
											title={collapsed ? item.label : undefined}
											className={({ isActive }) => cn(NAV_ITEM, collapsed ? 'lg:size-11 lg:justify-center lg:px-0' : 'gap-2.5 px-2.5', isActive ? NAV_ON : NAV_OFF)}
										>
											<item.icon className="size-[18px] shrink-0" strokeWidth={1.75} aria-hidden="true" />
											<span className={cn(collapsed && 'lg:sr-only')}>{item.label}</span>
											{badge > 0 && !collapsed && <span className="ml-auto rounded-[5px] bg-warning-tint px-1.5 py-px font-mono text-[11px] text-warning">{badge}</span>}
										</NavLink>
									);
								})}
							</nav>
						)}
						{!locked && !collapsed && <InProgress profile={user.userId} />}
						{!locked && (
							<NavLink to="/settings" title={collapsed ? tr('Settings', 'Configurações') : undefined} className={({ isActive }) => cn(NAV_ITEM, 'hidden lg:mt-auto lg:flex', collapsed ? 'lg:size-11 lg:justify-center lg:px-0' : 'gap-2.5 px-2.5', isActive ? NAV_ON : NAV_OFF)}>
								<Settings className="size-[18px] shrink-0" strokeWidth={1.75} aria-hidden="true" />
								<span className={cn(collapsed && 'lg:sr-only')}>{tr('Settings', 'Configurações')}</span>
							</NavLink>
						)}
						<div className={cn('ml-auto flex items-center gap-1 lg:ml-0 lg:ml-0 lg:w-full lg:border-t lg:border-[var(--study-rule)] lg:pt-2.5', collapsed ? 'lg:flex-col lg:items-center lg:gap-1' : 'lg:gap-0.5')}>
							{!locked && !wide && <FocusMenu collapsed={collapsed} />}
							{!wide && <ThemeToggle />}
							<AccountMenu username={user.username} userId={user.userId} collapsed={collapsed} />
						</div>
					</div>
				</header>
				<div className="flex min-h-0 min-w-0 flex-1 flex-col">
					{wide && !lessonRoute && <TopBar locked={locked} />}
					{locked ? <CredentialsBanner /> : (
						<>
							<UpdateNotice isAdmin={Boolean(user.isAdmin)} />
							<IndexingIndicator isAdmin={Boolean(user.isAdmin)} />
							<OfflineBanner />
						</>
					)}
					<MainContent key={user.userId} pathname={location.pathname} search={location.search} />
				</div>
				{!locked && <MobileTabs />}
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
			<div className="ml-auto flex min-w-0 flex-[0_1_26rem] items-center">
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
	const course = findCourse(catalog.data ?? null, decodeURIComponent(match[1]));
	let saved = '';
	try { saved = safeStorage()?.getItem('learnvault-library-return') ?? ''; } catch { /* storage is optional */ }
	return (
		<nav aria-label={tr('Breadcrumb', 'Trilha')} className="flex min-w-0 items-center gap-1.5 text-[13px] text-muted-foreground">
			<Link to={saved ? `/library?${saved}` : '/library'} className="rounded-md hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none">{tr('Library', 'Biblioteca')}</Link>
			{course && <><span aria-hidden="true">/</span><span className="truncate" aria-current="page">{course.title}</span></>}
		</nav>
	);
}

function ShortcutsButton() {
	const modifier = /Mac|iPhone|iPad|iPod/.test(navigator.userAgent) ? '⌘K' : 'Ctrl K';
	return (
		<Dialog>
			<DialogTrigger render={<Button variant="ghost" size="icon" className="text-muted-foreground hover:text-foreground" aria-label={tr('Keyboard shortcuts', 'Atalhos de teclado')} />}><Keyboard /></DialogTrigger>
			<DialogContent>
				<DialogTitle>{tr('Keyboard shortcuts', 'Atalhos de teclado')}</DialogTitle>
				<DialogDescription>{tr('Search works everywhere; the rest work while the player has focus.', 'A busca funciona em qualquer tela; o resto funciona com o player em foco.')}</DialogDescription>
				<dl className="space-y-1.5">
					<div className="flex items-center justify-between gap-3"><dt className="text-muted-foreground">{tr('Search everything', 'Buscar em tudo')}</dt><dd className="font-mono font-semibold">{modifier} / /</dd></div>
					{playerShortcuts().map(([label, keys]) => <div key={label} className="flex items-center justify-between gap-3"><dt className="text-muted-foreground">{label}</dt><dd className="font-mono font-semibold">{keys}</dd></div>)}
				</dl>
			</DialogContent>
		</Dialog>
	);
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

function AccountMenu({ username, userId, collapsed = false }: { username: string; userId: string; collapsed?: boolean }) {
	useLocale();
	const navigate = useNavigate();
	const signOut = useSignOut();
	const [unsynced, setUnsynced] = useState<{ sessions: number; positions: number } | null>(null);
	const leave = () => signOut.mutate(undefined, { onSettled: () => { clearUserLocalData(userId); navigate('/login', { replace: true }); } });

	return (
		<>
			<DropdownMenu>
				<DropdownMenuTrigger render={<Button variant="ghost" size="icon" title={collapsed ? username : undefined} className={cn(!collapsed && 'lg:order-first lg:min-w-0 lg:flex-1 lg:justify-start lg:gap-2 lg:px-2')} aria-label={tr(`Account: ${username}`, `Conta: ${username}`)} />}>
					{/* The initial is drawn by CSS so it stays out of the visible label, which must match "Account: <name>". */}
					<span data-initial={username.trim()[0]?.toUpperCase() ?? '?'} className="grid size-8 shrink-0 place-items-center rounded-full border border-border bg-muted text-sm font-bold text-foreground before:content-[attr(data-initial)]" aria-hidden="true" />
					<span className={cn('hidden truncate text-sm font-medium', !collapsed && 'lg:block')}>{username}</span>
				</DropdownMenuTrigger>
				<DropdownMenuContent align="end" className="w-56">
					{/* Base UI requires group labels inside a group. */}
					<DropdownMenuGroup>
						<DropdownMenuLabel className="truncate">{username}</DropdownMenuLabel>
					</DropdownMenuGroup>
					<DropdownMenuSeparator />
					<DropdownMenuItem onClick={() => navigate('/settings#profile')}><UserRound />{tr('Profile', 'Perfil')}</DropdownMenuItem>
					<DropdownMenuItem onClick={() => navigate('/settings#appearance')}><Palette />{tr('Appearance', 'Aparência')}</DropdownMenuItem>
					<DropdownMenuItem onClick={() => navigate('/history')}><History />{tr('Watch history', 'Histórico de aulas')}</DropdownMenuItem>
					<DropdownMenuItem onClick={() => navigate('/settings')}><Settings />{tr('Settings', 'Configurações')}</DropdownMenuItem>
					{transportKind === 'http' && (
						<DropdownMenuItem onClick={() => {
							const counts = { sessions: focusSync.get().pending.length, positions: progressOutbox.get().length };
							if (counts.sessions > 0 || counts.positions > 0) setUnsynced(counts);
							else leave();
						}}>
							<LogOut />{tr('Sign out', 'Sair')}
						</DropdownMenuItem>
					)}
				</DropdownMenuContent>
			</DropdownMenu>
			{/* Unsynced focus sessions stay queued for this user; unsaved positions are dropped. Sign-out warns first (docs/design/security.md). */}
			<AlertDialog open={unsynced !== null} onOpenChange={(open) => !open && setUnsynced(null)}>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>{tr('Some study data is not saved yet', 'Alguns dados de estudo ainda não foram salvos')}</AlertDialogTitle>
						<AlertDialogDescription>
							{[
								unsynced?.sessions ? tr(`${unsynced.sessions} focus session(s) are waiting to reach the server. If you sign out now they stay in this browser and sync the next time you sign in here.`, `${unsynced.sessions} sessão(ões) de foco aguardam envio ao servidor. Se você sair agora, elas ficam neste navegador e sincronizam no próximo acesso por aqui.`) : '',
								unsynced?.positions ? tr('Your latest lesson position is not saved and will be discarded if you sign out now.', 'Sua posição mais recente na aula não foi salva e será descartada se você sair agora.') : ''
							].filter(Boolean).join(' ')}
						</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel onClick={() => void retryFocusSessions()}>{tr('Stay and sync', 'Ficar e sincronizar')}</AlertDialogCancel>
						<AlertDialogAction onClick={() => { setUnsynced(null); leave(); }}>{tr('Sign out anyway', 'Sair mesmo assim')}</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</>
	);
}

/** The rail's quiet list: up to five started courses, most recently studied first. Desktop only; hidden when empty. */
function InProgress({ profile }: { profile: string }) {
	useLocale();
	const catalog = useCatalog();
	const recent = useRecent();
	const courses = useMemo(() => buildLibrary({ catalog: catalog.data, recent: recent.data ?? [], favoriteCourseIds: new Set() }).entries
		.filter((entry) => entry.status === 'in_progress')
		.sort((a, b) => b.lastStudiedAt - a.lastStudiedAt)
		.slice(0, 5), [catalog.data, recent.data]);
	if (courses.length === 0) return null;
	return (
		<section aria-labelledby="rail-in-progress" className="hidden pt-4 lg:block">
			<h2 id="rail-in-progress" className="px-2.5 pb-1.5 text-xs font-medium text-muted-foreground">{tr('In progress', 'Em andamento')}</h2>
			<ul className="space-y-0.5">
				{courses.map((entry) => (
					<li key={entry.courseId}>
						<Link to={routerPath(href('course', entry.courseId))} className="flex min-h-11 items-center gap-2.5 rounded-[7px] px-2.5 py-1 text-sm text-muted-foreground transition-colors hover:bg-foreground/[0.04] hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
							<CourseCover course={entry.course} profile={profile} compact className="aspect-[4/3] w-[34px] shrink-0 rounded-[4px] ring-0" />
							<span className="min-w-0 flex-1 truncate">{entry.course.title}</span>
							{entry.total > 0 && <span aria-hidden="true" className="font-mono text-[11px] text-muted-foreground">{Math.round((entry.done / entry.total) * 100)}%</span>}
						</Link>
					</li>
				))}
			</ul>
		</section>
	);
}

function MobileTabs() {
	return (
		<nav data-app-chrome aria-label={tr('Sections', 'Seções')} className="fixed inset-x-0 bottom-0 z-40 border-t border-border bg-card pb-[env(safe-area-inset-bottom)] lg:hidden print:hidden">
			<ul className="grid grid-cols-6">
				{navItems().map((item) => (
					<li key={item.to}>
						<NavLink to={item.to} end={item.end} className={({ isActive }) => cn('relative flex min-h-14 flex-col items-center justify-center gap-0.5 px-0.5 text-center text-[11px] transition-colors', isActive ? 'font-semibold text-primary' : 'text-muted-foreground')}>
							<item.icon className="size-[22px]" strokeWidth={1.75} aria-hidden="true" />
							{item.label}
						</NavLink>
					</li>
				))}
				{/* The account menu stays in the topbar; the fifth slot opens the search palette full-screen. */}
				<li>
					<button type="button" onClick={(event) => {
						event.currentTarget.focus();
						window.dispatchEvent(new Event('learnvault:search'));
					}} className="flex min-h-14 w-full flex-col items-center justify-center gap-0.5 text-[11px] text-muted-foreground">
						<Search className="size-[22px]" strokeWidth={1.75} aria-hidden="true" />
						{tr('Search', 'Buscar')}
					</button>
				</li>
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
