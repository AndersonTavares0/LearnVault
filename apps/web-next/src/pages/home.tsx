import { BookOpen, FileText, Folder, FolderPlus, LayoutGrid, List, MoreHorizontal, Play, Plus, RefreshCw, Rows3, Search, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { flushSync } from 'react-dom';
import { useWide } from '@/hooks/use-wide';
import { Link, useLocation, useNavigate, useOutletContext, useSearchParams } from 'react-router';
import { CourseCard, routerPath, type CourseResume } from '@/components/course-card';
import { lessonKindLabel, lessonLabels, lessonMediaId } from '@/components/curriculum';
import { QueryFailure } from '@/components/query-failure';

import { Button, buttonVariants } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { ClothCard, CourseCover } from '@/components/course-cover';
import { EmptyState } from '@/components/empty-state';
import { WeekMarks, goalDays } from '@/components/week-marks';
import { countCatalogNode, displayLessonTitle, formatCount, playableLessons } from '@/lib/catalog';
import { useLocale } from '@/hooks/use-locale';
import { useStore } from '@/hooks/use-store';
import { appearanceStore } from '@/lib/appearance';
import { categoryDisplayName, courseCategoriesStore, setCourseCategory } from '@/lib/course-categories';
import { aboutReviewTime } from '@/lib/cards';
import { buildGamification } from '@/lib/gamification';
import { getLocale, tr } from '@/lib/i18n';
import { plainTextMarkdown } from '@/lib/markdown';
import { neighboringLessons } from '@/lib/navigation';
import { formatNotePosition } from '@/lib/notes-export';
import { findLessonPdf } from '@/lib/pdf';
import { buildLibrary, filterLibraryEntries, type CourseEntry, type LibraryFilter } from '@/lib/library';
import { LIBRARY_VIEW_STORAGE_KEY, parseLibraryView, persistLibrarySort, persistLibraryView, readLibrarySort, type LibrarySort, type LibraryView } from '@/lib/library-view';
import { lessonPdfId } from '@/lib/pdf';
import { formatDuration, studySyncSupported } from '@/lib/player';
import { findCourse, findLessonLocation, findLessonLocations, href, type LessonLocation } from '@/lib/router';
import { courseIdOf, isCredentialsChange, transport, transportKind, type Catalog, type CatalogNode, type DiscoveredCourse, type RewardSummary, type StudyProgress } from '@/lib/transport';
import { cn } from '@/lib/utils';
import { isNoCourses, refreshMessage } from '@/lib/library-refresh';
import { keys, useBookmarks, useCatalog, useDueFlashcardCount, useFavorites, useImportCourse, useNotes, usePdfAnnotations, useRecent, useRescan, useRewards, useSession } from '@/app/data';
import { safeStorage } from '@/app/preferences';

// Four views share one filter and sort state (docs/design/parity.md).

const LIBRARY_RETURN_KEY = 'learnvault-library-return';
const COURSE_BATCH_SIZE = 60;

/** The board's greeting line: the time of day and the signed-in name. */
function greeting(name: string): string {
	const hour = new Date().getHours();
	return hour < 12 ? tr(`Good morning, ${name}`, `Bom dia, ${name}`) : hour < 18 ? tr(`Good afternoon, ${name}`, `Boa tarde, ${name}`) : tr(`Good evening, ${name}`, `Boa noite, ${name}`);
}

/** `/` leads with where you stopped; `/library` is the same course shelf without the habit strip. */
export function HomePage({ mode = 'home' }: { mode?: 'home' | 'library' } = {}) {
	useLocale();
	const session = useSession();
	const user = session.data?.user;
	const catalog = useCatalog();
	const location = useLocation();
	const navigate = useNavigate();
	const recent = useRecent();
	const favorites = useFavorites();
	const rewards = useRewards();
	const [params, setParams] = useSearchParams();
	const focusIndexing = typeof location.state === 'object' && location.state !== null && (location.state as { focusIndexing?: unknown }).focusIndexing === true;
	const [focusCourseId, setFocusCourseId] = useState<string | null>(null);
	useEffect(() => {
		if (!focusIndexing || catalog.isPending) return;
		(document.getElementById('library-indexing-status') ?? document.getElementById('library-heading'))?.focus();
		navigate(`${location.pathname}${location.search}`, { replace: true, state: null });
	}, [catalog.isPending, focusIndexing, location.pathname, location.search, navigate]);
	useEffect(() => {
		if (!focusCourseId || catalog.isPending) return;
		const target = `/course/${encodeURIComponent(focusCourseId)}`;
		const frame = requestAnimationFrame(() => {
			const link = document.querySelector<HTMLAnchorElement>(`main a[href="${target}"]:not([tabindex="-1"]), main a[href^="${target}/"]:not([tabindex="-1"])`);
			link?.focus();
			if (link) setFocusCourseId(null);
		});
		return () => cancelAnimationFrame(frame);
	}, [focusCourseId, catalog.isPending, catalog.data]);
	// The filter and search stay one click away: the course page's breadcrumb returns to them.
	useEffect(() => { try { safeStorage()?.setItem(LIBRARY_RETURN_KEY, params.toString()); } catch { /* storage is optional */ } }, [params]);
	const look = useStore(appearanceStore);
	const customCategories = useStore(courseCategoriesStore);
	const [view, setView] = useState<LibraryView>(() => {
		try {
			return parseLibraryView(safeStorage()?.getItem(LIBRARY_VIEW_STORAGE_KEY)) ?? (appearanceStore.get().homeLayout === 'list' ? 'list' : 'covers');
		} catch {
			return appearanceStore.get().homeLayout === 'list' ? 'list' : 'covers';
		}
	});
	const [sort, setSort] = useState<LibrarySort>(() => readLibrarySort(safeStorage()));
	const wide = useWide();
	const [message, setMessage] = useState('');
	const [discovered, setDiscovered] = useState<DiscoveredCourse[]>([]);
	const importDiscovered = useImportCourse();

	const query = params.get('q') ?? '';
	const filter = (params.get('filter') as LibraryFilter | null) ?? 'all';
	const category = params.get('category');
	const favoriteIds = useMemo(() => new Set(favorites.data?.courseIds ?? []), [favorites.data]);
	const library = useMemo(
		() => buildLibrary({ catalog: catalog.data, recent: recent.data ?? [], favoriteCourseIds: favoriteIds, courseCategories: customCategories }),
		[catalog.data, recent.data, favoriteIds, customCategories]
	);
	// Same last-opened source as ResumeHero and CourseOverview (includes PDFs and text lessons).
	const resumeByCourse = useMemo(() => {
		const map = new Map<string, CourseResume>();
		const items = recent.data ?? [];
		if (!catalog.data || items.length === 0) return map;
		const locations = findLessonLocations(catalog.data, items.map((item) => item.mediaId));
		for (const item of items) {
			if (item.completed || item.positionSeconds === 0) continue;
			const location = locations.get(item.mediaId);
			if (!location || map.has(location.courseId)) continue;
			map.set(location.courseId, { path: location.lesson.path, title: location.lesson.title, started: true });
		}
		return map;
	}, [catalog.data, recent.data]);

	const setParam = (key: string, value: string | null) => {
		const next = new URLSearchParams(params);
		if (value) next.set(key, value);
		else next.delete(key);
		setParams(next, { replace: true });
	};
	// The field keeps its own text: the URL updates a render later, and reading it back while typing
	// fast drops letters. It follows the URL only when something else changes it (Clear filters).
	const [queryText, setQueryText] = useState(query);
	const sentQuery = useRef(query);
	useEffect(() => {
		if (query !== sentQuery.current) {
			sentQuery.current = query;
			setQueryText(query);
		}
	}, [query]);
	const changeView = (next: LibraryView) => {
		setView(next);
		persistLibraryView(safeStorage(), next);
	};
	const changeSort = (next: LibrarySort) => {
		setSort(next);
		persistLibrarySort(safeStorage(), next);
	};
	const sorted = useMemo(() => {
		const collator = new Intl.Collator(getLocale(), { sensitivity: 'base', numeric: true });
		const list = [...filterLibraryEntries(library.entries, query, filter, category)];
		if (sort === 'title') list.sort((a, b) => collator.compare(a.course.title, b.course.title));
		else if (sort === 'progress') list.sort((a, b) => (b.total ? b.done / b.total : 0) - (a.total ? a.done / a.total : 0) || collator.compare(a.course.title, b.course.title));
		else list.sort((a, b) => b.lastStudiedAt - a.lastStudiedAt || collator.compare(a.course.title, b.course.title));
		return list;
	}, [library.entries, query, filter, category, sort]);

	// Only the course studied last and still under way wears the blue ribbon.
	const activeId = library.entries.filter((entry) => entry.status === 'in_progress').sort((a, b) => b.lastStudiedAt - a.lastStudiedAt)[0]?.courseId ?? null;
	if (catalog.isPending) return <LibrarySkeleton mode={mode} />;
	if (catalog.isError && !catalog.data) return <QueryFailure page message={tr('Could not load your library.', 'Não foi possível carregar sua biblioteca.')} retry={() => void catalog.refetch()} />;

	const profile = user?.userId ?? '';
	const filtered = Boolean(query || filter !== 'all' || category);
	const resultsKey = JSON.stringify([view, query, filter, category, sort]);

	const completedCourses = library.entries.filter((entry) => entry.status === 'completed').length;
	const next = mode === 'home' && studySyncSupported && look.showContinue ? upNext(catalog.data, recent.data ?? []) : null;
	const status = <StatusFilter counts={library.counts} filter={filter} onFilter={(value) => setParam('filter', value === 'all' ? null : value)} />;
	const search = (
		<div role="search" className="relative min-w-0 lg:max-w-88 lg:flex-1">
			<Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
			<Input type="search" value={queryText} onChange={(event) => { const text = event.target.value; setQueryText(text); sentQuery.current = text; setParam('q', text || null); }} placeholder={tr('Search courses', 'Buscar cursos')} aria-label={tr('Search courses', 'Buscar cursos')} className="pl-9" />
		</div>
	);
	const tools = <Filters categories={library.categories} category={category} onCategory={(value) => setParam('category', value)} view={view} onView={changeView} sort={sort} onSort={changeSort} />;

	const discoveredBanner = user?.isAdmin && discovered.length > 0 && (
		<section aria-label={tr('New course folders found', 'Novas pastas de cursos encontradas')} className="flex flex-col gap-2 rounded-[var(--radius-lg)] border border-[var(--study-rule)] bg-[var(--sheet-soft)] px-4 py-2.5">
			<div className="flex items-center gap-3">
				<FolderPlus className="size-[18px] shrink-0" aria-hidden="true" />
				<h2 className="min-w-0 flex-1 text-sm"><strong className="font-semibold">{discovered.length === 1 ? tr('1 new folder', '1 pasta nova') : tr(`${discovered.length} new folders`, `${discovered.length} pastas novas`)}</strong> {tr('in your library', 'na sua biblioteca')}</h2>
				<Button type="button" variant="ghost" size="icon-sm" aria-label={tr('Dismiss discovered folders', 'Fechar pastas encontradas')} onClick={() => setDiscovered([])}><X /></Button>
			</div>
			<p className="sr-only">{tr('These folders were found under the library folder and have not been imported yet.', 'Estas pastas foram encontradas na pasta raiz da biblioteca e ainda não foram importadas.')}</p>
			<ul className="divide-y divide-[var(--study-rule)]">
				{discovered.map((item) => (
					<li key={item.id} className="flex flex-wrap items-center justify-between gap-3 py-2">
						<div className="min-w-0">
							<p className="truncate text-sm font-medium">{item.title || item.folder}</p>
							<p className="truncate font-mono text-xs text-muted-foreground">{item.folder}</p>
						</div>
						<Button
							type="button"
							size="sm"
							variant="outline"
							disabled={importDiscovered.isPending}
							onClick={() => {
								importDiscovered.mutate({ folder: item.folder }, {
									onSuccess: () => {
										setDiscovered((current) => current.filter((entry) => entry.id !== item.id));
										setMessage(tr(`Imported “${item.title || item.folder}”.`, `“${item.title || item.folder}” importado.`));
									},
									onError: (error) => setMessage(error instanceof Error ? error.message : tr('Could not import folder.', 'Não foi possível importar a pasta.'))
								});
							}}
						>
							<FolderPlus />{tr('Import', 'Importar')}
						</Button>
					</li>
				))}
			</ul>
		</section>
	);
	const status_line = <p role="status" aria-live="polite" className="text-xs font-medium text-muted-foreground empty:hidden">{message}</p>;

	if (mode === 'home') {
		const studying = library.entries.filter((entry) => entry.status === 'in_progress' && entry.next && entry.courseId !== next?.courseId);
		// Until the history arrives nobody knows which lesson to resume, so the page does not offer a first one.
		const heroPending = studySyncSupported && recent.isPending;
		const historyFailed = studySyncSupported && recent.isError && !recent.data;
		const unstartedEntry = !next
			? [...library.entries]
				.filter((entry) => entry.status === 'not_started' && entry.next)
				.sort((a, b) => Number(b.favorite) - Number(a.favorite) || a.course.title.localeCompare(b.course.title))[0]
			: undefined;
		const today = <Today rewards={rewards.data} rewardsPending={rewards.isPending} completedCourses={completedCourses} wide={wide} />;
		return (
			<div className="flex flex-col gap-6 lg:gap-8">
				<header className="flex flex-wrap items-end gap-3">
					<div className="flex min-w-0 flex-col gap-1">
						<h1 className="study-page-title">{user && transportKind === 'http' ? greeting(user.displayName?.trim() || user.username) : tr('My learning', 'Início')}</h1>
						<p className="text-sm text-muted-foreground first-letter:uppercase">{new Date().toLocaleDateString(getLocale(), { weekday: 'long', day: 'numeric', month: 'long' })}</p>
					</div>
					<Link to="/settings#home" className={cn(quietLink, 'ml-auto max-lg:hidden')}>{tr('Customize home', 'Personalizar início')}</Link>
				</header>
				{status_line}
				{discoveredBanner}
				{library.entries.length === 0 ? (
					<EmptyLibrary isAdmin={Boolean(user?.isAdmin)} onMessage={setMessage} onDiscovered={setDiscovered} onImported={setFocusCourseId} />
				) : (
					<>
						{/* What to do now on the left; how the week is going and what you wrote on the right. */}
						<div className="grid min-w-0 items-start gap-8 lg:grid-cols-[minmax(0,1fr)_16rem] lg:gap-x-10 xl:grid-cols-[minmax(0,1fr)_19rem]">
							<div className="contents min-w-0 flex-col gap-8 lg:flex">
								{heroPending ? (
									<div role="status" className="h-72 rounded-[var(--radius-xl)] bg-[var(--segment)] motion-safe:animate-pulse sm:h-80"><span className="sr-only">{tr('Loading your progress…', 'Carregando seu progresso…')}</span></div>
								) : historyFailed ? (
									<QueryFailure message={tr('Could not load your progress.', 'Não foi possível carregar seu progresso.')} retry={() => void recent.refetch()} />
								) : next ? (
									<ResumeHero next={next} profile={profile} />
								) : unstartedEntry ? (
									<StartHereHero entry={unstartedEntry} catalog={catalog.data} profile={profile} />
								) : (
									<LibraryHero course={library.entries[0].course} profile={profile} isAdmin={Boolean(user?.isAdmin)} complete={completedCourses === library.entries.length} />
								)}
								{!wide && today}
								{(studying.length > 0 || recent.isPending || (recent.isError && !historyFailed)) && <UpNextQueue entries={studying} catalog={catalog.data} profile={profile} loading={recent.isPending} error={recent.isError} retry={() => void recent.refetch()} />}
								{studying.length < 3 && !recent.isPending && <ShelfPreview entries={library.entries.filter((entry) => entry.courseId !== next?.courseId && !studying.includes(entry))} profile={profile} total={library.entries.length} />}
							</div>
							<div className="flex min-w-0 flex-col gap-8">
								{wide && today}
								{studySyncSupported && look.showBookmarks ? <Marks mediaIds={favorites.data?.mediaIds ?? []} catalog={catalog.data} favoritesPending={favorites.isPending} favoritesError={favorites.isError} retryFavorites={() => void favorites.refetch()} /> : null}
							</div>
						</div>
					</>
				)}
			</div>
		);
	}

	const lessonTotal = library.entries.reduce((sum, entry) => sum + (entry.total || countCatalogNode(entry.course).lessons), 0);
	return (
		<div className="flex flex-col gap-5">
			<header className="flex flex-wrap items-end gap-3">
				<div className="flex min-w-0 flex-col gap-1">
					<h1 id="library-heading" tabIndex={-1} className="study-page-title">{tr('Library', 'Biblioteca')}</h1>
					{library.entries.length > 0 && <p className="text-sm text-muted-foreground">{library.entries.length} {library.entries.length === 1 ? tr('course', 'curso') : tr('courses', 'cursos')} · {lessonTotal} {lessonTotal === 1 ? tr('lesson', 'aula') : tr('lessons', 'aulas')}</p>}
				</div>
				<div className="ml-auto flex flex-wrap items-center gap-2">
					{library.entries.length > 0 && <LibraryActions admin={Boolean(user?.isAdmin)} onMessage={setMessage} onDiscovered={setDiscovered} onImported={setFocusCourseId} phoneMenu={<PhoneSortView sort={sort} onSort={changeSort} view={view} onView={changeView} />} />}
				</div>
			</header>
			{status_line}
			{discoveredBanner}
			<section aria-labelledby="courses-heading" className="flex min-w-0 flex-col gap-5">
				<h2 id="courses-heading" className="sr-only">{filtered ? tr('Results', 'Resultados') : tr('Your library', 'Sua biblioteca')}</h2>
				{library.entries.length > 0 && (
					<div className="flex min-w-0 flex-col gap-2.5">
						<div className="flex min-w-0 flex-col gap-3 lg:flex-row lg:flex-wrap lg:items-center">
							{search}
							{tools}
							{status}
						</div>
						{filtered && sorted.length > 0 && (
							<div className="flex flex-wrap items-center justify-between gap-x-2 text-sm text-muted-foreground">
								<span className="tabular-nums">{formatCount(sorted.length, tr('course found', 'curso encontrado'), tr('courses found', 'cursos encontrados'))}</span>
								<Button type="button" variant="ghost" size="xs" className="min-h-11 underline decoration-[var(--border-strong)] underline-offset-4 hover:decoration-current" onClick={() => setParams({}, { replace: true })}>{tr('Clear filters', 'Limpar filtros')}</Button>
							</div>
						)}
					</div>
				)}
				{library.entries.length === 0 ? (
					<EmptyLibrary isAdmin={Boolean(user?.isAdmin)} onMessage={setMessage} onDiscovered={setDiscovered} onImported={setFocusCourseId} />
				) : filter === 'favorites' && favorites.isError && !favorites.data ? (
					<QueryFailure message={tr('Could not load your favorites.', 'Não foi possível carregar seus favoritos.')} retry={() => void favorites.refetch()} />
				) : sorted.length === 0 ? (
					<EmptyResults filter={query || category ? 'all' : filter} onClear={() => setParams({}, { replace: true })} />
				) : view === 'shelf' ? (
					<Shelf key={resultsKey} resultsKey={resultsKey} entries={sorted} profile={profile} canManage={Boolean(user?.isAdmin)} activeId={activeId} resumeByCourse={resumeByCourse} />
				) : (
					<div>
						{view === 'list' && (
							<div aria-hidden="true" className="-mx-3 hidden items-center gap-4 px-3 pb-2 text-xs font-medium text-muted-foreground sm:flex">
								<div className="w-11 shrink-0" />
								<div className="min-w-0 flex-1">{tr('Course', 'Curso')}</div>
								<div className="w-56 shrink-0">{tr('Progress', 'Progresso')}</div>
								<div className="hidden w-32 shrink-0 md:block">{tr('Last studied', 'Último estudo')}</div>
								<div className="w-16 shrink-0" />
								{user?.isAdmin && <div className="w-11 shrink-0" />}
							</div>
						)}
						<CourseList
							key={resultsKey}
							batchKey={resultsKey}
							entries={sorted}
							profile={profile}
							canManage={Boolean(user?.isAdmin)}
							activeId={activeId}
							resumeByCourse={resumeByCourse}
							variant={view === 'covers' ? 'grid' : view}
							className={view === 'covers' ? 'grid grid-cols-2 gap-x-4 gap-y-8 sm:grid-cols-[repeat(auto-fill,minmax(10.5rem,1fr))] sm:gap-x-6' : view === 'compact' ? 'divide-y divide-[var(--study-rule)] border-y border-[var(--study-rule)]' : ''}
						/>
					</div>
				)}
			</section>
		</div>
	);
}

const quietLink = 'inline-flex min-h-8 items-center rounded-sm text-sm text-muted-foreground underline decoration-[var(--border-strong)] underline-offset-4 touch:min-h-11 hover:text-foreground hover:decoration-current focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none';

/** "A seguir": where every other course under way stopped, newest first. */
function UpNextQueue({ entries, catalog, profile, loading, error, retry }: { entries: CourseEntry[]; catalog: Catalog | undefined; profile: string; loading: boolean; error: boolean; retry: () => void }) {
	const items = [...entries].sort((a, b) => b.lastStudiedAt - a.lastStudiedAt).slice(0, 5);
	if (items.length === 0 && !loading && !error) return null;
	return (
		<section aria-labelledby="up-next-heading" className="flex min-w-0 flex-col gap-2">
			<div className="flex items-center justify-between gap-3">
				<h2 id="up-next-heading" className="text-base font-semibold">{tr('Up next', 'A seguir')}</h2>
				<Link to="/library?filter=in_progress" className={quietLink}>{tr('All in progress', 'Todos em andamento')}</Link>
			</div>
			{items.length === 0 && loading ? (
				<p role="status" className="text-sm text-muted-foreground">{tr('Loading your next lessons…', 'Carregando suas próximas aulas…')}</p>
			) : items.length === 0 && error ? (
				<QueryFailure message={tr('Could not load your recent lessons.', 'Não foi possível carregar suas aulas recentes.')} retry={retry} />
			) : (
				<ol className="study-surface overflow-hidden">
					{items.map((entry) => {
						const lesson = findLessonNode(entry.course, entry.next!.path);
						const number = lessonLabels(entry.course.children).get(entry.next!.path);
						const percent = entry.total ? Math.round((entry.done / entry.total) * 100) : 0;
						return (
							<li key={entry.courseId} className="border-b border-[var(--study-rule)] last:border-b-0">
								<Link to={routerPath(href('course', entry.courseId, entry.next!.path))} className="flex items-center gap-3.5 px-4 py-2.5 transition-colors duration-150 hover:bg-[var(--sheet-soft)] focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none focus-visible:ring-inset">
									<CourseCover course={entry.course} profile={profile} compact className="w-8 shrink-0" />
									<span className="flex min-w-0 flex-1 flex-col gap-0.5">
										<span className="truncate text-sm font-medium">{displayLessonTitle(entry.next!.title, findLessonLocation(catalog ?? null, lesson ? lessonMediaId(lesson) : null)?.moduleTitle)}</span>
										<span className="truncate text-xs text-muted-foreground">{entry.course.title}{number && ` · ${number}`}</span>
									</span>
									<span aria-hidden="true" className="h-1 w-24 shrink-0 overflow-hidden rounded-full bg-[var(--segment)] max-xl:hidden"><span className="block h-full rounded-full bg-ink-blue" style={{ width: `${percent}%` }} /></span>
									<span className="w-9 shrink-0 text-right text-xs text-muted-foreground tabular-nums">{percent}%</span>
								</Link>
							</li>
						);
					})}
				</ol>
			)}
		</section>
	);
}

/**
 * "Seus marcadores": latest notes, timestamp bookmarks, and PDF highlights merged by recency,
 * then starred lessons to fill the list.
 */
function Marks({ mediaIds, catalog, favoritesPending, favoritesError, retryFavorites }: { mediaIds: string[]; catalog: Catalog | undefined; favoritesPending: boolean; favoritesError: boolean; retryFavorites: () => void }) {
	const notes = useNotes();
	const bookmarks = useBookmarks('all');
	const annotations = usePdfAnnotations('all');
	type MarkItem = { key: string; kind: 'note' | 'bookmark' | 'highlight'; location: LessonLocation; text: string; position: number | null; positionLabel: string; at: number };
	const unified: MarkItem[] = [
		...(notes.data ?? []).flatMap((note): MarkItem[] => {
			const location = findLessonLocation(catalog ?? null, note.mediaId);
			return location ? [{ key: `n:${note.noteId}`, kind: 'note', location, text: plainTextMarkdown(note.content) || location.lesson.title, position: note.positionSeconds || null, positionLabel: formatNotePosition(note.positionSeconds, Boolean(findLessonPdf(location.lesson))), at: note.updatedAt }] : [];
		}),
		...(bookmarks.data ?? []).flatMap((bookmark): MarkItem[] => {
			const location = findLessonLocation(catalog ?? null, bookmark.mediaId);
			return location ? [{ key: `b:${bookmark.bookmarkId}`, kind: 'bookmark', location, text: bookmark.label || location.lesson.title, position: bookmark.positionSeconds || null, positionLabel: formatDuration(bookmark.positionSeconds), at: bookmark.createdAt }] : [];
		}),
		...(annotations.data ?? []).flatMap((annotation): MarkItem[] => {
			const location = findLessonLocation(catalog ?? null, annotation.mediaId);
			return location ? [{ key: `a:${annotation.annotationId}`, kind: 'highlight', location, text: annotation.quote || annotation.content || location.lesson.title, position: annotation.page, positionLabel: `p. ${annotation.page}`, at: annotation.updatedAt || annotation.createdAt }] : [];
		})
	].sort((a, b) => b.at - a.at).slice(0, 4);
	const starred = mediaIds.map((id) => findLessonLocation(catalog ?? null, id)).filter((location): location is LessonLocation => location !== null && !unified.some((item) => item.location.lesson.path === location.lesson.path)).slice(0, 4 - unified.length);
	const pending = favoritesPending || notes.isPending || bookmarks.isPending || annotations.isPending;
	const failed = favoritesError || notes.isError || bookmarks.isError || annotations.isError;
	const hasMarks = unified.length + starred.length > 0;
	if (!hasMarks && !pending && !failed) return null;
	const retry = () => {
		if (favoritesError) retryFavorites();
		if (notes.isError) void notes.refetch();
		if (bookmarks.isError) void bookmarks.refetch();
		if (annotations.isError) void annotations.refetch();
	};
	const labelOf = (location: LessonLocation) => lessonLabels(findCourse(catalog ?? null, location.courseId)?.children ?? []).get(location.lesson.path);
	const row = 'group/mark flex flex-col gap-0.5 rounded-sm py-2.5 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none';
	const quote = 'line-clamp-2 text-sm leading-snug wrap-anywhere decoration-[var(--border-strong)] underline-offset-4 group-hover/mark:underline';
	return (
		<section aria-labelledby="bookmarks-heading" className="flex min-w-0 flex-col gap-1">
			<div className="flex items-center justify-between gap-3">
				<h2 id="bookmarks-heading" className="text-base font-semibold">{tr('Your bookmarks', 'Seus marcadores')}</h2>
				<Link to="/notes" className={quietLink}>{tr('See notes', 'Ver notas')}</Link>
			</div>
			{pending && !hasMarks ? (
				<p role="status" className="text-sm text-muted-foreground">{tr('Loading your bookmarks…', 'Carregando seus marcadores…')}</p>
			) : failed && !hasMarks ? (
				<QueryFailure message={tr('Could not load your bookmarks.', 'Não foi possível carregar seus marcadores.')} retry={retry} />
			) : (
				<ul className="divide-y divide-[var(--study-rule)] border-y border-[var(--study-rule)]">
					{unified.map((item) => (
						<li key={item.key}>
							<Link to={routerPath(href('course', item.location.courseId, item.location.lesson.path, item.position))} className={row}>
								<span className={quote}>{item.text}</span>
								<span className="flex min-w-0 gap-1 text-xs text-muted-foreground"><span className="truncate">{item.kind === 'note' ? tr('Note', 'Nota') : item.kind === 'bookmark' ? tr('Timestamp', 'Marcador') : tr('Highlight', 'Destaque')} · {item.location.courseTitle}{labelOf(item.location) && <> {labelOf(item.location)}</>}</span><span className="shrink-0 text-ink-blue-text tabular-nums">{item.positionLabel}</span></span>
							</Link>
						</li>
					))}
					{starred.map((location) => (
						<li key={`${location.courseId}/${location.lesson.path}`}>
							<Link to={routerPath(href('course', location.courseId, location.lesson.path))} className={row}>
								<span className={quote}>{location.lesson.title}</span>
								<span className="truncate text-xs text-muted-foreground">{tr('Starred', 'Favorita')} · {location.courseTitle}{labelOf(location) && <> {labelOf(location)}</>}</span>
							</Link>
						</li>
					))}
				</ul>
			)}
		</section>
	);
}

/** "Na estante": what to open when Up next is short. Favorites first, then the newest study; courses under way never repeat here. */
function ShelfPreview({ entries, profile, total }: { entries: CourseEntry[]; profile: string; total: number }) {
	const shown = [...entries].sort((a, b) => Number(b.favorite) - Number(a.favorite) || Number(a.status === 'completed') - Number(b.status === 'completed') || b.lastStudiedAt - a.lastStudiedAt).slice(0, 6);
	return (
		<section aria-labelledby="shelf-heading" className="flex min-w-0 flex-col gap-3">
			<div className="flex items-center justify-between gap-3">
				<h2 id="shelf-heading" className="text-base font-semibold">{tr('On the shelf', 'Na estante')}</h2>
				<Link to="/library" className={quietLink}>{tr(`Full library · ${total}`, `Biblioteca completa · ${total}`)}</Link>
			</div>
			{shown.length > 0 && (
				<ul className="grid grid-cols-3 gap-4 xl:grid-cols-6">
					{shown.map((entry) => (
						<li key={entry.courseId} className="min-w-0">
							<Link to={routerPath(href('course', entry.courseId))} className="flex flex-col gap-2 rounded-md hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
								<CourseCover course={entry.course} profile={profile} className="w-full" />
								<span className="line-clamp-2 text-xs leading-snug font-medium wrap-anywhere">{entry.course.title}</span>
							</Link>
						</li>
					))}
				</ul>
			)}
		</section>
	);
}

/** Filters with counters; on phones they wrap, so every option stays in view. */
function StatusFilter({ counts, filter, onFilter }: { counts: Record<LibraryFilter, number>; filter: LibraryFilter; onFilter: (value: LibraryFilter) => void }) {
	const options: { value: LibraryFilter; label: string }[] = [
		{ value: 'all', label: tr('All', 'Todos') },
		{ value: 'in_progress', label: tr('In progress', 'Em andamento') },
		{ value: 'not_started', label: tr('Not started', 'Por iniciar') },
		{ value: 'completed', label: tr('Completed', 'Concluídos') }
	];
	if (studySyncSupported) options.push({ value: 'favorites', label: tr('Favorites', 'Favoritos') });
	return (
		<div role="group" aria-label={tr('Show', 'Mostrar')} className="-mx-2.5 flex flex-wrap gap-0.5 lg:basis-full">
			{options.map(({ value, label }) => (
				<button
					key={value}
					type="button"
					aria-pressed={filter === value}
					onClick={() => onFilter(value)}
					className={cn(
						'inline-flex h-9 min-w-9 shrink-0 touch:h-11 touch:min-w-11 touch:min-w-11 items-center justify-center gap-1.5 rounded-lg px-2.5 text-sm font-medium whitespace-nowrap transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
						filter === value ? 'bg-[var(--segment)] text-foreground' : 'text-muted-foreground hover:bg-[var(--segment)]/60 hover:text-foreground'
					)}
				>
					{label}
					<span className="text-xs font-normal text-muted-foreground tabular-nums">{counts[value]}</span>
				</button>
			))}
		</div>
	);
}

type UpNext = { courseId: string; course: CatalogNode; lesson: CatalogNode; title: string; index: number; lessons: CatalogNode[]; done: number; position: number | null };

function findLessonNode(node: CatalogNode, path: string): CatalogNode | null {
	if (node.role === 'lesson' && node.path === path) return node;
	for (const child of node.children) {
		const hit = findLessonNode(child, path);
		if (hit) return hit;
	}
	return null;
}

/**
 * The lesson to study next. The newest study that is not finished resumes where it stopped; a
 * finished lesson hands over to the next unfinished lesson of its course, as the course page does.
 * Null when every studied course is complete, so the hero hides.
 */
function upNext(catalog: Catalog | undefined, recent: StudyProgress[]): UpNext | null {
	if (!catalog) return null;
	const completed = new Set(recent.filter((item) => item.completed).map((item) => item.mediaId));
	const isDone = (node: CatalogNode) => completed.has(lessonMediaId(node) ?? '');
	for (const item of recent) {
		if (!item.completed && item.positionSeconds === 0) continue;
		const location = findLessonLocation(catalog, item.mediaId);
		const course = catalog.nodes.find((node) => courseIdOf(node) === location?.courseId);
		if (!location || !course) continue;
		const lessons = playableLessons(course);
		const studied = lessons.findIndex((node) => node.path === location.lesson.path);
		const done = lessons.filter(isDone).length;
		if (studied < 0) {
			// A PDF is outside the course's lesson count, so it has no place in "Lesson 2 of 9".
			const pdf = !item.completed ? findLessonPdf(location.lesson) : null;
			if (pdf) {
				const pdfNode = findLessonNode(course, location.lesson.path) ?? { title: location.lesson.title, path: location.lesson.path, role: 'lesson', files: [pdf], looseFiles: [], children: [] };
				return {
					courseId: courseIdOf(course),
					course,
					lesson: pdfNode,
					title: displayLessonTitle(pdfNode.title, location.moduleTitle),
					index: -1,
					lessons,
					done,
					position: item.positionSeconds
				};
			}
			continue;
		}
		const index = !item.completed ? studied : [...lessons.keys()].find((i) => i > studied && !isDone(lessons[i])) ?? lessons.findIndex((node) => !isDone(node));
		if (index < 0) continue;
		const lesson = lessons[index];
		const media = [...lesson.files, ...lesson.looseFiles].find((file) => file.kind === 'media' && file.mediaId);
		const source = index === studied ? location : findLessonLocation(catalog, media?.mediaId ?? null);
		const position = !item.completed ? item.positionSeconds : recent.find((progress) => progress.mediaId === media?.mediaId && !progress.completed)?.positionSeconds ?? null;
		return { courseId: courseIdOf(course), course, lesson, title: displayLessonTitle(lesson.title, source?.moduleTitle), index, lessons, done, position };
	}
	return null;
}

/** "Continuar 3.4 de 14:32" (or "na página 12"), and "Começar aula" when nothing was started. */
function resumeLabel(next: UpNext): string {
	const { course, lesson, position } = next;
	if (!position) return tr('Start lesson', 'Começar aula');
	const number = lessonLabels(course.children).get(lesson.path);
	const at = number ? ` ${number}` : '';
	return lessonPdfId(lesson)
		? tr(`Resume${at} on page ${position}`, `Continuar${at} na página ${position}`)
		: tr(`Resume${at} at ${formatDuration(position)}`, `Continuar${at} de ${formatDuration(position)}`);
}

/** The one thing to do next, on the cloth of the book it is in: the lesson, where you stopped, and Resume. */
function ResumeHero({ next, profile }: { next: UpNext; profile: string }) {
	const { courseId, course, lesson, title, index, lessons, done, position } = next;
	const pdf = Boolean(lessonPdfId(lesson));
	const percent = lessons.length ? Math.round((done / lessons.length) * 100) : 0;
	const { next: after } = neighboringLessons([course], lesson.path);
	return (
		<ClothCard course={course} profile={profile} ribbon label={tr('Continue learning', 'Continuar estudando')}>
			<h2 className="pr-10 text-sm font-medium text-muted-foreground wrap-anywhere">{tr(`Continue · ${course.title}`, `Continuar · ${course.title}`)}</h2>
			<p className="mt-2 line-clamp-4 pb-1 font-heading text-[1.625rem] leading-[1.18] font-medium tracking-[-0.015em] text-balance wrap-anywhere sm:text-[2.125rem]">{title}</p>
			<p className="mt-2 flex flex-wrap gap-x-1.5 text-sm text-muted-foreground tabular-nums">
				<span>{lessonKindLabel(lesson)}</span>
				{index >= 0 && <><span aria-hidden="true">·</span><span>{tr(`Lesson ${index + 1} of ${lessons.length}`, `Aula ${index + 1} de ${lessons.length}`)}</span></>}
				{position ? <><span aria-hidden="true">·</span><span>{pdf ? tr('stopped on page', 'parou na página') : tr('stopped at', 'parou em')} <span>{pdf ? position : formatDuration(position)}</span></span></> : null}
			</p>
			{lessons.length > 0 && <div className="mt-5 flex items-center gap-3">
				<div role="progressbar" aria-label={tr(`${done} of ${lessons.length} lessons`, `${done} de ${lessons.length} aulas`)} aria-valuemin={0} aria-valuemax={lessons.length} aria-valuenow={done} className="h-1 flex-1 overflow-hidden rounded-full bg-[var(--segment)]">
					<div className="h-full rounded-full bg-ink-blue" style={{ width: `${percent}%` }} />
				</div>
				<span className="shrink-0 text-xs text-muted-foreground tabular-nums">{tr(`${percent}% of the course`, `${percent}% do curso`)}</span>
			</div>}
			<div className="mt-6 flex flex-wrap gap-2">
				<Link to={routerPath(href('course', courseId, lesson.path))} className={cn(buttonVariants({ size: 'lg' }), 'max-sm:w-full')}>
					<Play data-icon="inline-start" className="fill-current" aria-hidden="true" />{resumeLabel(next)}
				</Link>
				<Link to={routerPath(href('course', courseId))} className={cn(buttonVariants({ variant: 'outline', size: 'lg' }), 'max-sm:-mb-3 max-sm:h-11 max-sm:w-full max-sm:border-transparent max-sm:underline max-sm:underline-offset-4')}>{tr('Open course', 'Abrir curso')}</Link>
			</div>
			{(after || index >= 0) && <p className="mt-5 text-sm text-muted-foreground max-sm:hidden">
				{after ? <>{tr('After this one:', 'Depois desta:')} <Link to={routerPath(href('course', courseId, after.path))} className="rounded-sm text-foreground underline decoration-[var(--study-rule)] underline-offset-4 hover:decoration-current focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">{after.title}</Link></> : tr('This is the last lesson of the course.', 'Esta é a última aula do curso.')}
			</p>}
		</ClothCard>
	);
}

/** First step when courses exist and none have been started yet. */
function StartHereHero({ entry, catalog, profile }: { entry: CourseEntry; catalog: Catalog | undefined; profile: string }) {
	const lesson = entry.next!;
	const number = lessonLabels(entry.course.children).get(lesson.path);
	const lessonNode = findLessonNode(entry.course, lesson.path);
	const title = displayLessonTitle(lesson.title, findLessonLocation(catalog ?? null, lessonNode ? lessonMediaId(lessonNode) : null)?.moduleTitle);
	const buttonLabel = number ? tr(`Start lesson ${number}`, `Começar a aula ${number}`) : tr('Start lesson', 'Começar a aula');
	return (
		<ClothCard course={entry.course} profile={profile} label={tr('Start here', 'Comece por aqui')}>
			<h2 className="pr-10 text-sm font-medium text-muted-foreground wrap-anywhere">{tr(`Start here · ${entry.course.title}`, `Comece por aqui · ${entry.course.title}`)}</h2>
			<p className="mt-2 line-clamp-4 pb-1 font-heading text-[1.625rem] leading-[1.18] font-medium tracking-[-0.015em] text-balance wrap-anywhere sm:text-[2.125rem]">{title}</p>
			<div className="mt-6 flex flex-wrap gap-2">
				<Link to={routerPath(href('course', entry.courseId, lesson.path))} className={cn(buttonVariants({ size: 'lg' }), 'max-sm:w-full')}>
					<Play data-icon="inline-start" className="fill-current" aria-hidden="true" />{buttonLabel}
				</Link>
				<Link to="/library" className={cn(buttonVariants({ variant: 'outline', size: 'lg' }), 'max-sm:w-full')}>{tr('Choose another course', 'Escolher outro curso')}</Link>
			</div>
		</ClothCard>
	);
}

/** Library and review actions when there is no next lesson to offer. */
function LibraryHero({ course, profile, isAdmin, complete }: { course: CatalogNode; profile: string; isAdmin: boolean; complete: boolean }) {
	const dueQuery = useDueFlashcardCount();
	const due = dueQuery.data ?? 0;
	return (
		<ClothCard course={course} profile={profile} label={complete ? tr('Course complete', 'Curso concluído') : tr('Study options', 'Opções de estudo')}>
			<h2 className="pr-10 font-heading text-[1.625rem] leading-[1.18] font-medium tracking-[-0.015em] text-balance wrap-anywhere sm:text-[2.125rem]">
				{complete ? tr('You finished every course here', 'Você concluiu todos os cursos daqui') : tr('No lesson ready to resume', 'Nenhuma aula pronta para retomar')}
			</h2>
			<div className="mt-6 flex flex-wrap gap-2">
				{due > 0 ? (
					<Link to="/review" className={cn(buttonVariants({ size: 'lg' }), 'max-sm:w-full')}>
						{due === 1 ? tr('Review 1 card', 'Revisar 1 cartão') : tr(`Review ${due} cards`, `Revisar ${due} cartões`)}
					</Link>
				) : (
					<Link to="/library" className={cn(buttonVariants({ size: 'lg' }), 'max-sm:w-full')}>
						{tr('Open the library', 'Abrir a biblioteca')}
					</Link>
				)}
				{isAdmin && (
					<Link to="/library" className={cn(buttonVariants({ variant: 'outline', size: 'lg' }), 'max-sm:w-full')}>
						{tr('Import course', 'Importar curso')}
					</Link>
				)}
			</div>
		</ClothCard>
	);
}

/**
 * Today: cards due, the week, and the streak, one line each. Cards due always show when study is supported;
 * streak, XP, goal and badges obey their own settings.
 */
function Today({ rewards, rewardsPending, completedCourses, wide }: { rewards: RewardSummary | undefined; rewardsPending: boolean; completedCourses: number; wide: boolean }) {
	const look = useStore(appearanceStore);
	const dueQuery = useDueFlashcardCount();
	if (!studySyncSupported) return null;
	const study = rewards?.study;
	const showHabits = Boolean(rewards && study && (look.showStreak || look.showXp || look.showGoal || look.showBadges));
	const game = rewards && study ? buildGamification({ rewards, completedCourses }) : null;
	const streak = study?.currentStreak ?? 0;
	const earned = game ? game.badges.filter((badge) => badge.earned).length : 0;
	const due = dueQuery.data ?? 0;
	return (
		<section aria-labelledby="today-heading" className="flex min-w-0 flex-col gap-1">
			<h2 id="today-heading" className="text-base leading-8 font-semibold max-lg:sr-only">{tr('Today', 'Hoje')}</h2>
			<div className="flex flex-col divide-y divide-[var(--study-rule)] border-y border-[var(--study-rule)]">
				<div className="flex min-h-[4.25rem] items-center justify-between gap-3 py-3">
					{dueQuery.isPending && dueQuery.data === undefined ? (
						<div role="status" className="flex w-full items-center justify-between gap-3 motion-safe:animate-pulse">
							<span className="sr-only">{tr('Counting cards…', 'Contando cartões…')}</span>
							<div aria-hidden="true" className="h-4 w-28 rounded bg-[var(--segment)]" />
							<div aria-hidden="true" className="h-9 w-24 rounded-lg bg-[var(--segment)]" />
						</div>
					) : dueQuery.isError && dueQuery.data === undefined ? (
						<>
							<p role="alert" className="text-sm text-destructive">{tr('Could not count your cards.', 'Não foi possível contar os cartões.')}</p>
							<Button type="button" variant="outline" size="sm" onClick={() => void dueQuery.refetch()}>{tr('Try again', 'Tentar novamente')}</Button>
						</>
					) : (
						<>
							<p className="flex min-w-0 flex-col">
								<span className="font-semibold">{due === 0 ? tr('No cards due', 'Nenhum cartão para hoje') : <><span className="text-due">{due}</span> {due === 1 ? tr('card due', 'cartão para hoje') : tr('cards due', 'cartões para hoje')}</>}</span>
								{due > 0 && <span className="text-xs text-muted-foreground">{aboutReviewTime(due)}</span>}
							</p>
							<Link to="/review" className={due > 0 ? buttonVariants({ variant: 'outline' }) : quietLink}>{due > 0 ? tr('Review now', 'Revisar agora') : tr('Review', 'Revisão')}</Link>
						</>
					)}
				</div>
				{!rewards && rewardsPending && (look.showGoal || look.showStreak || look.showXp || look.showBadges) && (
					<div aria-hidden="true" className="flex flex-col gap-2 py-3.5 motion-safe:animate-pulse">
						<i className="block h-3.5 w-24 rounded bg-[var(--segment)]" />
						<i className="block h-6 w-full rounded bg-[var(--segment)]" />
					</div>
				)}
				{showHabits && look.showGoal && rewards && study && (
					<div className="flex min-w-0 flex-col gap-2 py-3.5">
						<p className="flex justify-between gap-2 text-sm"><span className="font-medium">{tr('Weekly goal', 'Meta da semana')}</span><span className="text-muted-foreground tabular-nums">{goalDays(study.weekActiveDays, rewards.weeklyGoal)}</span></p>
						<WeekMarks days={study.days} today={study.today} label={tr(`${study.weekActiveDays} of 7 days studied this week`, `${study.weekActiveDays} de 7 dias estudados nesta semana`)} />
						<span className="sr-only">{study.weekActiveDays >= rewards.weeklyGoal ? tr('Goal reached', 'Meta atingida') : tr(`${rewards.weeklyGoal - study.weekActiveDays} more to reach the goal of ${rewards.weeklyGoal}`, `Faltam ${rewards.weeklyGoal - study.weekActiveDays} para a meta de ${rewards.weeklyGoal}`)}</span>
					</div>
				)}
				{showHabits && game && wide && (
					<div className="flex min-w-0 items-center justify-between gap-3 py-3">
						<p className="flex min-w-0 flex-col">
							{look.showStreak && <span className="text-sm font-medium tabular-nums"><span className="sr-only">{tr('Streak', 'Sequência')}</span> <span>{streak} {streak === 1 ? tr('day in a row', 'dia seguido') : tr('days in a row', 'dias seguidos')}</span></span>}
							<span className="text-xs text-muted-foreground tabular-nums">
								{look.showXp && tr(`Level ${game.level.level} · ${game.level.xp} XP`, `Nível ${game.level.level} · ${game.level.xp} XP`)}
								{look.showXp && look.showBadges && ' · '}
								{look.showBadges && tr(`Badges ${earned}/${game.badges.length}`, `Emblemas ${earned}/${game.badges.length}`)}
							</span>
						</p>
						<Link to="/progress" className={quietLink}>{tr('Progress', 'Progresso')}</Link>
					</div>
				)}
			</div>
		</section>
	);
}

/** The shape of the page that is coming: the open book and its rows on Home, the shelf in the library. */
function LibrarySkeleton({ mode }: { mode: 'home' | 'library' }) {
	const bar = 'rounded-md bg-[var(--segment)]';
	return (
		<div role="status">
			<span className="sr-only">{tr('Loading your courses…', 'Carregando seus cursos…')}</span>
			<div aria-hidden="true" className="flex flex-col gap-6 motion-safe:animate-pulse lg:gap-8">
				<div className="flex flex-col gap-2"><div className={cn(bar, 'h-9 w-64 max-w-full')} /><div className={cn(bar, 'h-4 w-40')} /></div>
				{mode === 'home' ? (
					<div className="flex max-w-3xl flex-col gap-8">
						<div className={cn(bar, 'h-80 rounded-[var(--radius-xl)]')} />
						{Array.from({ length: 3 }, (_, index) => <div key={index} className="flex items-center gap-3.5"><div className={cn(bar, 'aspect-[3/4] w-8')} /><div className={cn(bar, 'h-4 w-1/2')} /></div>)}
					</div>
				) : (
					<>
						<div className={cn(bar, 'h-10')} />
						<div className="grid grid-cols-2 gap-x-4 gap-y-8 sm:grid-cols-[repeat(auto-fill,minmax(10.5rem,1fr))] sm:gap-x-6">
							{Array.from({ length: 10 }, (_, index) => <div key={index} className="flex flex-col gap-3"><div className={cn(bar, 'book-cover')} /><div className={cn(bar, 'h-4 w-3/4')} /><div className={cn(bar, 'h-3 w-1/2')} /></div>)}
						</div>
					</>
				)}
			</div>
		</div>
	);
}

function CourseList({ batchKey, entries, profile, canManage, activeId, resumeByCourse, variant, className }: {
	batchKey: string;
	entries: CourseEntry[];
	profile: string;
	canManage: boolean;
	activeId: string | null;
	resumeByCourse: ReadonlyMap<string, CourseResume>;
	variant: 'grid' | 'list' | 'compact';
	className: string;
}) {
	const batches = useOutletContext<Map<string, number>>();
	const [limit, setLimit] = useState(() => batches?.get(batchKey) ?? COURSE_BATCH_SIZE);
	const list = useRef<HTMLUListElement>(null);

	const showMore = () => {
		const nextLimit = limit + COURSE_BATCH_SIZE;
		if (batches) {
			batches.delete(batchKey);
			batches.set(batchKey, nextLimit);
			if (batches.size > 20) batches.delete(batches.keys().next().value!);
		}
		flushSync(() => setLimit(nextLimit));
		list.current?.children[limit]?.querySelector<HTMLAnchorElement>('a:not([tabindex="-1"])')?.focus();
	};

	return (
		<>
			<ul ref={list} className={className}>
				{entries.slice(0, limit).map((entry) => <CourseCard key={entry.courseId} entry={entry} profile={profile} canManage={canManage} variant={variant} active={entry.courseId === activeId} resume={resumeByCourse.get(entry.courseId)} />)}
			</ul>
			{entries.length > limit && (
				<Button type="button" variant="outline" className="mt-3 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foreground" onClick={showMore}>
					{tr('Show more courses', 'Mostrar mais cursos')}
				</Button>
			)}
		</>
	);
}

/** Courses grouped into shelves by study status. */
function Shelf({ resultsKey, entries, profile, canManage, activeId, resumeByCourse }: { resultsKey: string; entries: CourseEntry[]; profile: string; canManage: boolean; activeId: string | null; resumeByCourse: ReadonlyMap<string, CourseResume> }) {
	const groups = [
		{ status: 'in_progress', label: tr('In progress', 'Em andamento') },
		{ status: 'not_started', label: tr('Not started', 'Por iniciar') },
		{ status: 'completed', label: tr('Completed', 'Concluídos') }
	] as const;
	return (
		<div className="space-y-8">
			{groups.map(({ status, label }) => {
				const items = entries.filter((entry) => entry.status === status);
				if (items.length === 0) return null;
				return (
					<section key={status} aria-label={label} className="space-y-3">
						<div className="flex items-baseline justify-between gap-3 border-t border-[var(--study-rule)] pt-3">
							<h3 className="text-base font-semibold">{label}</h3>
							<span className="text-sm text-muted-foreground tabular-nums">{items.length}</span>
						</div>
						<CourseList batchKey={`${resultsKey}:${status}`} entries={items} profile={profile} canManage={canManage} activeId={activeId} resumeByCourse={resumeByCourse} variant="grid" className="grid grid-cols-2 gap-x-4 gap-y-8 sm:grid-cols-[repeat(auto-fill,minmax(10.5rem,1fr))] sm:gap-x-6" />
					</section>
				);
			})}
		</div>
	);
}

/** Why a filter shows nothing: say what the tab means and how to fill it, instead of a bare "no results". */
function EmptyResults({ filter, onClear }: { filter: LibraryFilter; onClear: () => void }) {
	const copy: Partial<Record<LibraryFilter, [string, string]>> = {
		completed: [tr('No completed courses yet', 'Nenhum curso concluído ainda'), tr('Finish every lesson of a course and it shows up here.', 'Conclua todas as aulas de um curso e ele aparece aqui.')],
		in_progress: [tr('Nothing in progress', 'Nada em andamento'), tr('Start a lesson and its course shows up here.', 'Comece uma aula e o curso dela aparece aqui.')],
		favorites: [tr('No favorite courses yet', 'Nenhum curso favorito ainda'), tr('Star a course to keep it here.', 'Marque um curso com estrela para mantê-lo aqui.')],
		not_started: [tr('Every course has been started', 'Todos os cursos já foram iniciados'), tr('Courses you have not opened yet would be listed here.', 'Os cursos que você ainda não abriu apareceriam aqui.')]
	};
	const [title, hint] = copy[filter] ?? [tr('No results found', 'Nenhum resultado encontrado'), tr('Try another search or remove the active filters.', 'Tente outra busca ou remova os filtros ativos.')];
	return (
		<EmptyState icon={Search} title={title} actions={<Button variant="outline" onClick={onClear}>{filter === 'all' ? tr('Clear filters and search', 'Limpar filtros e busca') : tr('Show all courses', 'Mostrar todos os cursos')}</Button>}>{hint}</EmptyState>
	);
}

const libraryViews = (): [LibraryView, string, typeof LayoutGrid][] => [
	['covers', tr('Grid', 'Grade'), LayoutGrid],
	['list', tr('List', 'Lista'), List],
	['compact', tr('Compact', 'Compacta'), Rows3],
	['shelf', tr('Shelf', 'Estante'), BookOpen]
];
const librarySortItems = (view: LibraryView) => [
	{ value: 'recent', label: tr('Recently studied', 'Visto recentemente') },
	{ value: 'title', label: view === 'shelf' ? tr('Title within each shelf', 'Título por estante') : tr('Title', 'Título') },
	{ value: 'progress', label: tr('Progress', 'Progresso') }
];

function Filters(props: { categories: string[]; category: string | null; onCategory: (value: string | null) => void; view: LibraryView; onView: (view: LibraryView) => void; sort: LibrarySort; onSort: (sort: LibrarySort) => void }) {
	const views = libraryViews();
	const categoryItems = [
		{ value: null as string | null, label: tr('All categories', 'Todas as categorias') },
		...props.categories.map((name) => ({ value: name, label: categoryDisplayName(name) }))
	];
	const sortItems = librarySortItems(props.view);
	return (
		<div className={cn('flex min-w-0 flex-wrap items-center gap-2 lg:ml-auto', props.categories.length <= 1 && 'max-sm:hidden')}>
			{props.categories.length > 1 && (
				<Select items={categoryItems} value={props.category} onValueChange={(value) => props.onCategory(value ?? null)}>
					<SelectTrigger aria-label={tr('Category', 'Categoria')} className="max-w-full shrink-0 max-lg:min-w-32 max-lg:flex-1">
						<SelectValue />
					</SelectTrigger>
					<SelectContent align="start">
						<SelectGroup>
							{categoryItems.map((item) => (
								<SelectItem key={item.value ?? '__all__'} value={item.value}>{item.label}</SelectItem>
							))}
						</SelectGroup>
					</SelectContent>
				</Select>
			)}
			<div className="contents max-sm:hidden">
<Select items={sortItems} value={props.sort} onValueChange={(value) => { if (value) props.onSort(value as LibrarySort); }}>
				<SelectTrigger aria-label={tr('Sort', 'Ordenar')} className="max-w-full shrink-0 max-lg:min-w-20 max-lg:flex-1">
					<SelectValue />
				</SelectTrigger>
				<SelectContent align="start">
					<SelectGroup>
						{sortItems.map((item) => (
							<SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>
						))}
					</SelectGroup>
				</SelectContent>
			</Select>
			
			<ToggleGroup
				value={[props.view]}
				onValueChange={(next) => {
					const picked = next.find((value) => value !== props.view) ?? next[0];
					if (picked) props.onView(picked as LibraryView);
				}}
				aria-label={tr('View', 'Visualização')}
				spacing={0}
className="shrink-0 gap-0.5"
>
				{views.map(([value, label, Icon]) => (
<ToggleGroupItem key={value} value={value} aria-label={label} title={label} className="size-9 !rounded-lg p-0 aria-pressed:bg-[var(--segment)] aria-pressed:text-foreground">
						<Icon aria-hidden="true" />
					</ToggleGroupItem>
				))}
			</ToggleGroup>
</div>
</div>
);
}

/** Sort and view as radio groups inside the phone menu. */
function PhoneSortView({ sort, onSort, view, onView }: { sort: LibrarySort; onSort: (sort: LibrarySort) => void; view: LibraryView; onView: (view: LibraryView) => void }) {
	return (
		<>
			<DropdownMenuGroup>
				<DropdownMenuLabel>{tr('Sort', 'Ordenar')}</DropdownMenuLabel>
				<DropdownMenuRadioGroup value={sort} onValueChange={(value) => onSort(value as LibrarySort)}>
					{librarySortItems(view).map((item) => <DropdownMenuRadioItem key={item.value} value={item.value}>{item.label}</DropdownMenuRadioItem>)}
				</DropdownMenuRadioGroup>
			</DropdownMenuGroup>
			<DropdownMenuSeparator />
			<DropdownMenuGroup>
				<DropdownMenuLabel>{tr('View', 'Visualização')}</DropdownMenuLabel>
				<DropdownMenuRadioGroup value={view} onValueChange={(value) => onView(value as LibraryView)}>
					{libraryViews().map(([value, label]) => <DropdownMenuRadioItem key={value} value={value}>{label}</DropdownMenuRadioItem>)}
				</DropdownMenuRadioGroup>
			</DropdownMenuGroup>
		</>
	);
}

/** The phone's one menu: refresh and import (admins) plus sort and view, so the covers start near the top. */
function PhoneLibraryMenu({ children }: { children: ReactNode }) {
	return (
		<DropdownMenu>
			<DropdownMenuTrigger render={<Button variant="outline" size="icon" aria-label={tr('Library options', 'Opções da biblioteca')} className="sm:hidden" />}>
				<MoreHorizontal aria-hidden="true" />
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end" className="min-w-60">{children}</DropdownMenuContent>
		</DropdownMenu>
	);
}

/** Admin actions: refresh and import. Both stay quiet beside a full shelf; import leads on the first run. */
export function LibraryActions({ onMessage, onDiscovered, onImported, empty = false, admin = true, phoneMenu }: { onMessage: (message: string) => void; onDiscovered?: (items: DiscoveredCourse[]) => void; onImported?: (courseId: string) => void; /** First run: import is the primary action. */ empty?: boolean; /** Not an admin: only the phone menu shows. */ admin?: boolean; /** Sort and view items for the phone menu; the buttons below collapse into it. */ phoneMenu?: ReactNode }) {
	const client = useQueryClient();
	const rescan = useRescan();
	const importCourse = useImportCourse();
	const navigate = useNavigate();
	const location = useLocation();
	const [importOpen, setImportOpen] = useState(false);
	const [importPath, setImportPath] = useState('');
	const [importCategory, setImportCategory] = useState('');
	const [importError, setImportError] = useState('');
	const [scanning, setScanning] = useState(false);
	const [scanError, setScanError] = useState('');
	const [found, setFound] = useState<DiscoveredCourse[]>([]);
	const [selected, setSelected] = useState<Set<string>>(() => new Set());
	const [rowErrors, setRowErrors] = useState<Record<string, string>>({});
	const [showPath, setShowPath] = useState(false);
	const [importingBatch, setImportingBatch] = useState(false);
	const importPathInput = useRef<HTMLInputElement>(null);
	const scanId = useRef(0);
	const derivedFolderName = importPath.trim().replace(/[\\/]+$/, '').split(/[\\/]/).filter(Boolean).pop() ?? '';
	const importLabel = transportKind === 'desktop' ? tr('Choose course folder', 'Escolher pasta do curso') : tr('Import course', 'Importar curso');
	const failure = (error: unknown) => {
		if (isCredentialsChange(error)) return tr('Change your password on the server before managing courses.', 'Troque sua senha no servidor antes de gerenciar cursos.');
		if (error instanceof Error && error.name !== 'TypeError' && error.message.trim()) return error.message;
		return tr('The library action failed. Try again.', 'A ação da biblioteca falhou. Tente novamente.');
	};

	const resetDialog = () => {
		scanId.current += 1;
		setImportError('');
		setScanError('');
		setRowErrors({});
		setFound([]);
		setSelected(new Set());
		setShowPath(false);
		setScanning(false);
		importCourse.reset();
	};

	const runImport = (folder?: string) => {
		const before = new Set((client.getQueryData<Catalog>(keys.catalog)?.nodes ?? []).map(courseIdOf));
		const categoryToSave = importCategory.trim();
		const expectedFolder = derivedFolderName;
		importCourse.mutate(folder, {
			onSuccess: () => {
				const nodes = client.getQueryData<Catalog>(keys.catalog)?.nodes ?? [];
				const added = nodes.find((node) => !before.has(courseIdOf(node)))
					?? (expectedFolder ? nodes.find((node) => node.path === expectedFolder || node.title === expectedFolder) : undefined);
				const addedId = added ? courseIdOf(added) : '';
				if (categoryToSave && (addedId || expectedFolder)) {
					setCourseCategory(addedId || expectedFolder, categoryToSave, safeStorage());
				}
				onMessage(tr('Course imported. Existing files are read in place; unsupported files are skipped without changing your folder.', 'Curso importado. Os arquivos são lidos no lugar; arquivos não suportados são ignorados sem alterar sua pasta.'));
				setImportOpen(false);
				setImportPath('');
				setImportCategory('');
				resetDialog();
				if (addedId) onImported?.(addedId);
				if (location.pathname !== '/library') navigate('/');
			},
			onError: (error) => {
				if (transportKind === 'http') {
					setImportError(failure(error));
					importPathInput.current?.focus();
				} else onMessage(failure(error));
			}
		});
	};

	const runBatchImport = async () => {
		const chosen = found.filter((item) => selected.has(item.id));
		if (chosen.length === 0) return;
		setImportingBatch(true);
		setImportError('');
		const nextErrors: Record<string, string> = {};
		const succeeded = new Set<string>();
		let lastAddedId = '';
		const categoryToSave = importCategory.trim();
		for (const item of chosen) {
			const before = new Set((client.getQueryData<Catalog>(keys.catalog)?.nodes ?? []).map(courseIdOf));
			try {
				await importCourse.mutateAsync({ folder: item.folder });
				succeeded.add(item.id);
				const nodes = client.getQueryData<Catalog>(keys.catalog)?.nodes ?? [];
				const added = nodes.find((node) => !before.has(courseIdOf(node)));
				if (added) {
					lastAddedId = courseIdOf(added);
					if (categoryToSave) setCourseCategory(lastAddedId, categoryToSave, safeStorage());
				}
			} catch (error) {
				nextErrors[item.id] = failure(error);
			}
		}
		setImportingBatch(false);
		const remaining = found.filter((item) => !succeeded.has(item.id));
		setFound(remaining);
		onDiscovered?.(remaining);
		setSelected((current) => new Set([...current].filter((id) => !succeeded.has(id))));
		setRowErrors(nextErrors);
		if (succeeded.size > 0 && Object.keys(nextErrors).length === 0) {
			onMessage(succeeded.size === 1
				? tr('Course imported. Existing files are read in place; unsupported files are skipped without changing your folder.', 'Curso importado. Os arquivos são lidos no lugar; arquivos não suportados são ignorados sem alterar sua pasta.')
				: tr(`${succeeded.size} courses imported.`, `${succeeded.size} cursos importados.`));
			setImportOpen(false);
			setImportPath('');
			setImportCategory('');
			resetDialog();
			if (lastAddedId) onImported?.(lastAddedId);
			if (location.pathname !== '/library') navigate('/');
		}
	};

	const refresh = () => {
		onMessage(tr('Reading courses…', 'Lendo os cursos…'));
		rescan.mutate({ onProgress: onMessage }, { onSuccess: (outcome) => { onMessage(refreshMessage(outcome)); onDiscovered?.(outcome.discovered); }, onError: (error) => onMessage(failure(error)) });
	};

	const openWebImport = () => {
		resetDialog();
		const id = scanId.current;
		setImportOpen(true);
		setScanning(true);
		// Discovery runs only the catalog rescan, never every remote source one by one.
		void transport.rescan().then(
			(outcome) => {
				// Always refresh the catalog when a scan completes, even if the dialog closed meanwhile.
				void client.invalidateQueries({ queryKey: keys.catalog });
				if (scanId.current !== id) return;
				setScanning(false);
				const list = outcome && 'discovered' in outcome ? outcome.discovered ?? [] : [];
				setFound(list);
				onDiscovered?.(list);
				// Never preselect discovered folders, so one click cannot silently import everything.
				setSelected(new Set());
			},
			(error) => {
				if (scanId.current !== id) return;
				setScanning(false);
				setFound([]);
				if (isNoCourses(error)) {
					onDiscovered?.([]);
					setSelected(new Set());
					return;
				}
				setScanError(failure(error));
			}
		);
	};

	const startImport = () => (transportKind === 'desktop' ? runImport() : openWebImport());
	const wantsOpenImport = admin && typeof location.state === 'object' && location.state !== null && (location.state as { openImport?: unknown }).openImport === true;
	const handledOpenImport = useRef(false);
	useEffect(() => {
		if (!wantsOpenImport) {
			handledOpenImport.current = false;
			return;
		}
		if (handledOpenImport.current) return;
		handledOpenImport.current = true;
		navigate(`${location.pathname}${location.search}`, { replace: true, state: null });
		queueMicrotask(startImport);
	// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [wantsOpenImport]);
	const toggleFolder = (id: string) => {
		setSelected((current) => {
			const next = new Set(current);
			if (next.has(id)) next.delete(id);
			else next.add(id);
			return next;
		});
	};
	const submit = (event: FormEvent) => {
		event.preventDefault();
		if (importPath.trim()) {
			runImport(importPath);
			return;
		}
		if (selected.size > 0) void runBatchImport();
	};
	const pathVisible = showPath || found.length === 0 || Boolean(importPath.trim()) || Boolean(importError) || Boolean(scanError);
	const submitLabel = importingBatch || importCourse.isPending
		? tr('Reading folder…', 'Lendo pasta…')
		: selected.size > 0 && !importPath.trim()
			? selected.size === 1 ? tr('Import 1 course', 'Importar 1 curso') : tr(`Import ${selected.size} courses`, `Importar ${selected.size} cursos`)
			: tr('Import course', 'Importar curso');

	return (
<>
{phoneMenu && (
<PhoneLibraryMenu>
{admin && <DropdownMenuItem disabled={rescan.isPending} onClick={refresh}><RefreshCw aria-hidden="true" />{tr('Refresh courses', 'Atualizar cursos')}</DropdownMenuItem>}
{admin && <DropdownMenuItem disabled={importCourse.isPending} onClick={startImport}><Plus aria-hidden="true" />{importLabel}</DropdownMenuItem>}
{admin && <DropdownMenuSeparator />}
{phoneMenu}
</PhoneLibraryMenu>
)}
{admin && <div className={cn('flex items-center gap-2', phoneMenu && 'max-sm:hidden')}>
	<Button variant="outline" aria-label={tr('Refresh courses', 'Atualizar cursos')} className={cn(empty && 'order-last')} disabled={rescan.isPending} onClick={refresh}>
		<RefreshCw className={cn(rescan.isPending && 'motion-safe:animate-spin')} />
		<span aria-hidden="true">{tr('Refresh', 'Atualizar')}</span>
	</Button>
	<Button variant={empty ? 'default' : 'outline'} disabled={importCourse.isPending} aria-haspopup={transportKind === 'http' ? 'dialog' : undefined} onClick={startImport}>
		<Plus />{importLabel}
	</Button>
</div>}
<Dialog open={importOpen} onOpenChange={(open) => { setImportOpen(open); if (!open) resetDialog(); }}>
				<DialogContent className="sm:max-w-lg">
					<DialogHeader>
						<DialogTitle>{tr('Import a course', 'Importar um curso')}</DialogTitle>
						<DialogDescription>{tr('Choose a folder for this course. Your files are never moved, renamed or changed.', 'Escolha a pasta do curso. Seus arquivos não serão movidos, renomeados nem alterados.')}</DialogDescription>
					</DialogHeader>
					<form onSubmit={submit} className="space-y-4">
						{scanning && (
							<p role="status" className="text-sm text-muted-foreground">{tr('Looking for folders…', 'Procurando pastas…')}</p>
						)}
						{!scanning && scanError && (
							<div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/40 bg-card px-3.5 py-2.5 text-sm text-destructive">
								<p className="min-w-0 flex-1">{scanError}</p>
								<Button type="button" variant="outline" size="sm" onClick={openWebImport}>{tr('Try again', 'Tentar novamente')}</Button>
							</div>
						)}
						{!scanning && found.length > 0 && (
							<fieldset className="space-y-2">
								<legend className="text-sm font-medium">{tr('Found in your library folder', 'Encontradas na pasta da biblioteca')}</legend>
								<ul className="divide-y divide-[var(--study-rule)] overflow-hidden rounded-lg border border-border">
									{found.map((item) => (
										<li key={item.id} className="px-3 py-2.5">
											<label className="flex cursor-pointer items-start gap-3">
												<input
													type="checkbox"
													checked={selected.has(item.id)}
													onChange={() => toggleFolder(item.id)}
													className="mt-1 size-4 accent-[var(--primary)]"
												/>
												<span className="min-w-0 flex-1">
													<span className="block truncate text-sm font-medium text-foreground">{item.title || item.folder}</span>
													{item.title && item.title !== item.folder && (
														<span className="block truncate font-mono text-xs text-muted-foreground">{item.folder}</span>
													)}
												</span>
											</label>
											{rowErrors[item.id] && (
												<p role="alert" className="mt-1 pl-7 text-xs font-medium text-destructive">{rowErrors[item.id]}</p>
											)}
										</li>
									))}
								</ul>
								{!showPath && (
									<button type="button" onClick={() => setShowPath(true)} className={quietLink}>
										{tr('Another folder on the server', 'Outra pasta no servidor')}
									</button>
								)}
							</fieldset>
						)}
						{!scanning && !scanError && found.length === 0 && (
							<p role="status" className="text-sm text-muted-foreground">
								{tr('No new folders found.', 'Nenhuma pasta nova encontrada.')}
							</p>
						)}
						{pathVisible && (
							<div className="space-y-2">
								<Label htmlFor="import-path">{tr('Course folder on the server', 'Pasta do curso no servidor')}</Label>
								<Input ref={importPathInput} id="import-path" value={importPath} onChange={(event) => { setImportPath(event.target.value); setImportError(''); }} placeholder="/courses/rust-from-zero" required={found.length === 0 || selected.size === 0} autoComplete="off" spellCheck={false} aria-describedby={importError ? 'import-error import-help' : 'import-help'} aria-invalid={importError ? true : undefined} />
								{importError && <p id="import-error" role="alert" className="text-sm font-medium text-destructive">{importError}</p>}
								<p id="import-help" className="text-sm text-muted-foreground">{derivedFolderName && !importError ? <>{tr('Course name', 'Nome do curso')} <strong className="font-medium text-foreground wrap-anywhere">{derivedFolderName}</strong></> : tr('Enter the path to an existing folder on the server.', 'Digite o caminho de uma pasta existente no servidor.')}</p>
							</div>
						)}
						<div className="space-y-1.5">
							<Label htmlFor="import-category">{tr('Category (optional)', 'Categoria (opcional)')}</Label>
							<Input id="import-category" value={importCategory} onChange={(event) => setImportCategory(event.target.value)} placeholder={tr('e.g. Technology, Design, Data', 'ex.: Tecnologia, Design, Dados')} maxLength={40} />
						</div>
						<DialogFooter>
							<DialogClose render={<Button type="button" variant="outline" />}>{tr('Cancel', 'Cancelar')}</DialogClose>
							<Button type="submit" disabled={importingBatch || importCourse.isPending || (found.length > 0 && selected.size === 0 && !importPath.trim()) || (found.length === 0 && !importPath.trim())}>{submitLabel}</Button>
						</DialogFooter>
					</form>
				</DialogContent>
			</Dialog>
		</>
	);
}

/** First run: say what a course folder looks like, and put the one action that matters right here. */
function EmptyLibrary({ isAdmin, onMessage, onDiscovered, onImported }: { isAdmin: boolean; onMessage: (message: string) => void; onDiscovered?: (items: DiscoveredCourse[]) => void; onImported?: (courseId: string) => void }) {
	const folders: [indent: string, name: string, role: string][] = [
		['', tr('Rust from zero', 'Rust do zero'), tr('the course', 'o curso')],
		['pl-5', tr('1. First steps', '1. Primeiros passos'), tr('a module', 'um módulo')],
		['pl-10', tr('1. Installing.mp4', '1. Instalação.mp4'), tr('a lesson', 'uma aula')],
		['pl-10', tr('2. Hello world.mp4', '2. Olá, mundo.mp4'), tr('a lesson', 'uma aula')],
		['pl-10', tr('Slides.pdf', 'Slides.pdf'), tr('a material', 'um material')]
	];
	return (
		<section className="grid items-center gap-8 py-4 lg:grid-cols-2 lg:gap-16 lg:py-10">
			<div className="flex flex-col items-start gap-3">
				<h2 className="font-heading text-[1.625rem] leading-tight font-medium text-balance">{tr('Your shelf is empty', 'Sua estante está vazia')}</h2>
				<p className="max-w-[46ch] text-sm leading-relaxed text-muted-foreground">
					{isAdmin
						? tr('Import a folder with videos or documents. Your files stay where they are.', 'Importe uma pasta com vídeos ou documentos. Seus arquivos ficam onde estão.')
						: tr('Courses are added by an administrator. When one is added, it shows up here.', 'Os cursos são adicionados por um administrador. Quando houver um, ele aparece aqui.')}
				</p>
				{isAdmin && <div className="mt-2 flex flex-wrap items-center gap-2"><LibraryActions empty onMessage={onMessage} onDiscovered={onDiscovered} onImported={onImported} /></div>}
				{isAdmin && transportKind === 'http' && <Link to="/settings#sources" className={quietLink}>{tr('Connect a remote source', 'Conectar fonte remota')}</Link>}
			</div>
			{isAdmin && (
				<figure className="study-surface p-5">
					<figcaption className="mb-3 text-sm font-medium">{tr('One folder becomes one course', 'Uma pasta vira um curso')}</figcaption>
					<ul className="flex flex-col gap-2 text-sm">
						{folders.map(([indent, name, role]) => (
							<li key={name} className={cn('flex items-center gap-2.5', indent)}>
								{indent === 'pl-10' ? <FileText className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" /> : <Folder className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />}
								<span className="min-w-0 truncate">{name}</span>
								<span className="ml-auto shrink-0 text-xs text-muted-foreground">{role}</span>
							</li>
						))}
					</ul>
				</figure>
			)}
		</section>
	);
}
