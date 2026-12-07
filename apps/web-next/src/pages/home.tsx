import { Award, BookOpen, Bookmark, ChevronRight, FileText, Flame, FolderPlus, LayoutGrid, List, Play, RefreshCw, Rows3, Search, Sparkles, Video, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { flushSync } from 'react-dom';
import { useWide } from '@/hooks/use-wide';
import { Link, useNavigate, useOutletContext, useSearchParams } from 'react-router';
import { CourseCard, routerPath } from '@/components/course-card';
import { lessonMediaId } from '@/components/curriculum';
import { LessonSegments } from '@/components/lesson-segments';
import { QueryFailure } from '@/components/query-failure';
import { Badge } from '@/components/ui/badge';
import { Button, buttonVariants } from '@/components/ui/button';
import { Hero } from '@/components/panel';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Separator } from '@/components/ui/separator';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { CourseCover } from '@/components/course-cover';
import { countCatalogNode, displayLessonTitle, formatCount, playableLessons } from '@/lib/catalog';
import { coverIndex } from '@/lib/cover';
import { useLocale } from '@/hooks/use-locale';
import { useStore } from '@/hooks/use-store';
import { appearanceStore } from '@/lib/appearance';
import { courseCategoriesStore } from '@/lib/course-categories';
import { buildGamification } from '@/lib/gamification';
import { getLocale, tr } from '@/lib/i18n';
import { buildLibrary, type CourseEntry, type LibraryFilter } from '@/lib/library';
import { LIBRARY_VIEW_STORAGE_KEY, parseLibraryView, persistLibrarySort, persistLibraryView, readLibrarySort, type LibrarySort, type LibraryView } from '@/lib/library-view';
import { lessonPdfId } from '@/lib/pdf';
import { formatDuration, studySyncSupported } from '@/lib/player';
import { findLessonLocation, href, type LessonLocation } from '@/lib/router';
import { courseIdOf, isCredentialsChange, transport, transportKind, type Catalog, type CatalogNode, type DiscoveredCourse, type RewardSummary, type StudyProgress } from '@/lib/transport';
import { cn } from '@/lib/utils';
import { refreshMessage } from '@/lib/library-refresh';
import { useCatalog, useFavorites, useImportCourse, useRecent, useRescan, useRewards, useSession } from '@/app/data';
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
	const recent = useRecent();
	const favorites = useFavorites();
	const rewards = useRewards();
	const [params, setParams] = useSearchParams();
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
		() => buildLibrary({ catalog: catalog.data, recent: recent.data ?? [], favoriteCourseIds: favoriteIds, courseCategories: customCategories, query, filter, category }),
		[catalog.data, recent.data, favoriteIds, customCategories, query, filter, category]
	);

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
		const list = [...library.visible];
		if (sort === 'title') list.sort((a, b) => collator.compare(a.course.title, b.course.title));
		else if (sort === 'progress') list.sort((a, b) => (b.total ? b.done / b.total : 0) - (a.total ? a.done / a.total : 0) || collator.compare(a.course.title, b.course.title));
		else list.sort((a, b) => b.lastStudiedAt - a.lastStudiedAt || collator.compare(a.course.title, b.course.title));
		return list;
	}, [library.visible, sort]);

	if (catalog.isPending) return <LibrarySkeleton />;
	if (catalog.isError && !catalog.data) return <QueryFailure message={tr('Could not load your library.', 'Não foi possível carregar sua biblioteca.')} retry={() => void catalog.refetch()} />;

	const profile = user?.userId ?? '';
	const filtered = Boolean(query || filter !== 'all' || category);
	const resultsKey = JSON.stringify([view, query, filter, category, sort]);

	const completedCourses = library.entries.filter((entry) => entry.status === 'completed').length;
	const showStrip = mode === 'home' && !filtered && library.entries.length > 0;
	const next = showStrip && studySyncSupported && look.showContinue ? upNext(catalog.data, recent.data ?? []) : null;
	// From lg up the library leads with a wide hero and a habit strip; below it the phone layout is unchanged.
	const strip = showStrip && wide ? (
		<div className="flex min-w-0 flex-col gap-4">
			{next && <WideResume next={next} catalog={catalog.data} profile={profile} />}
			<HabitStrip rewards={rewards.data} completedCourses={completedCourses} />
			{studySyncSupported && look.showBookmarks && <FavoriteLessons mediaIds={favorites.data?.mediaIds ?? []} catalog={catalog.data} />}
		</div>
	) : showStrip && (
		<div className="grid min-w-0 gap-3 lg:grid-cols-3 lg:gap-4">
			{next && <ResumeCard next={next} profile={profile} />}
			<div className={cn('flex min-w-0 flex-col gap-3 empty:hidden', next ? 'lg:col-span-1' : 'lg:col-span-3')}>
				<Today rewards={rewards.data} completedCourses={completedCourses} />
				{studySyncSupported && look.showBookmarks && <Bookmarks mediaIds={favorites.data?.mediaIds ?? []} catalog={catalog.data} />}
			</div>
		</div>
	);
	const status = <StatusFilter counts={library.counts} filter={filter} onFilter={(value) => setParam('filter', value === 'all' ? null : value)} />;
	const search = (
		<div role="search" className="relative min-w-0 lg:max-w-md lg:flex-1">
			<Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
			<Input type="search" value={queryText} onChange={(event) => { const text = event.target.value; setQueryText(text); sentQuery.current = text; setParam('q', text || null); }} placeholder={tr('Search courses', 'Buscar cursos')} aria-label={tr('Search courses', 'Buscar cursos')} className="h-11 pl-9" />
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
		return (
			<div className="flex flex-col gap-7">
				<header className="flex flex-wrap items-end gap-3">
					<div className="flex min-w-0 flex-col gap-1">
						<h1 className="study-page-title">{user ? greeting(user.username) : tr('My learning', 'Início')}</h1>
						<p className="text-sm text-muted-foreground first-letter:uppercase">{new Date().toLocaleDateString(getLocale(), { weekday: 'long', day: 'numeric', month: 'long' })}</p>
					</div>
					<Link to="/settings#home" className={cn(buttonVariants({ variant: 'ghost', size: 'sm' }), 'ml-auto')}>{tr('Customize home', 'Personalizar início')}</Link>
					<Link to="/history" aria-label={tr('Watch history', 'Histórico de aulas')} className={cn(buttonVariants({ variant: 'ghost', size: 'sm' }), 'lg:hidden')}>{tr('History', 'Histórico')}</Link>
				</header>
				{status_line}
				{discoveredBanner}
				{library.entries.length === 0 ? (
					<EmptyLibrary isAdmin={Boolean(user?.isAdmin)} onMessage={setMessage} onDiscovered={setDiscovered} />
				) : (
					<>
						{strip}
						{wide && (studying.length > 0 || (studySyncSupported && look.showBookmarks && (favorites.data?.mediaIds.length ?? 0) > 0)) && (
							<div className="grid min-w-0 grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)] gap-6">
								<UpNextQueue entries={studying} />
								{studySyncSupported && look.showBookmarks ? <Marks mediaIds={favorites.data?.mediaIds ?? []} catalog={catalog.data} /> : <div />}
							</div>
						)}
						<ShelfPreview entries={library.entries} profile={profile} total={library.entries.length} />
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
					<h1 className="study-page-title">{tr('Library', 'Biblioteca')}</h1>
					{library.entries.length > 0 && <p className="text-sm text-muted-foreground"><span className="font-mono">{library.entries.length}</span> {library.entries.length === 1 ? tr('course', 'curso') : tr('courses', 'cursos')} · <span className="font-mono">{lessonTotal}</span> {lessonTotal === 1 ? tr('lesson', 'aula') : tr('lessons', 'aulas')}</p>}
				</div>
				<div className="ml-auto flex flex-wrap items-center gap-2">
					<Link to="/history" aria-label={tr('Watch history', 'Histórico de aulas')} className={cn(buttonVariants({ variant: 'ghost' }), 'px-2 lg:hidden')}>{tr('History', 'Histórico')}</Link>
					{user?.isAdmin && library.entries.length > 0 && <LibraryActions onMessage={setMessage} onDiscovered={setDiscovered} />}
				</div>
			</header>
			{status_line}
			{discoveredBanner}
			<section aria-labelledby="courses-heading" className="flex min-w-0 flex-col gap-5">
				<h2 id="courses-heading" className="sr-only">{filtered ? tr('Results', 'Resultados') : tr('Your library', 'Sua biblioteca')}</h2>
				{library.entries.length > 0 && (
					<div className="flex min-w-0 flex-col gap-2.5">
						<div className="flex min-w-0 flex-col gap-2.5 border-t border-[var(--study-rule)] pt-3 lg:flex-row lg:flex-wrap lg:items-center">
							{search}
							{status}
							{tools}
						</div>
						{filtered && library.visible.length > 0 && (
							<div className="flex flex-wrap items-center justify-between gap-x-2 text-sm text-muted-foreground">
								<span className="tabular-nums">{formatCount(sorted.length, tr('course found', 'curso encontrado'), tr('courses found', 'cursos encontrados'))}</span>
								<Button type="button" variant="ghost" size="xs" className="min-h-11" onClick={() => setParams({}, { replace: true })}>{tr('Clear filters', 'Limpar filtros')}</Button>
							</div>
						)}
					</div>
				)}
				{library.entries.length === 0 ? (
					<EmptyLibrary isAdmin={Boolean(user?.isAdmin)} onMessage={setMessage} onDiscovered={setDiscovered} />
				) : library.visible.length === 0 ? (
					<EmptyResults filter={query || category ? 'all' : filter} onClear={() => setParams({}, { replace: true })} />
				) : view === 'shelf' ? (
					<Shelf key={resultsKey} resultsKey={resultsKey} entries={sorted} profile={profile} canManage={Boolean(user?.isAdmin)} />
				) : (
					<div>
						{view === 'list' && (
							<div aria-hidden="true" className="hidden items-center gap-4 px-3 pb-2 text-xs font-medium text-muted-foreground sm:flex">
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
							variant={view === 'covers' ? 'grid' : view}
							className={view === 'covers' ? 'grid grid-cols-2 gap-x-5 gap-y-7 sm:grid-cols-[repeat(auto-fill,minmax(9.75rem,1fr))]' : view === 'compact' ? 'divide-y divide-[var(--study-rule)] border-y border-[var(--study-rule)]' : ''}
						/>
					</div>
				)}
			</section>
		</div>
	);
}

/** "A seguir": the next lesson of every other course under way, newest first. */
function UpNextQueue({ entries }: { entries: CourseEntry[] }) {
	const items = [...entries].sort((a, b) => b.lastStudiedAt - a.lastStudiedAt).slice(0, 5);
	return (
		<section aria-labelledby="up-next-heading" className="flex min-w-0 flex-col gap-2.5">
			<div className="flex items-center gap-2.5">
				<h2 id="up-next-heading" className="text-base font-semibold">{tr('Up next', 'A seguir')}</h2>
				<Link to="/library?filter=in_progress" className="ml-auto text-sm text-muted-foreground hover:text-foreground hover:underline">{tr('All in progress', 'Todos em andamento')}</Link>
			</div>
			{items.length === 0 ? (
				<p className="rounded-[var(--radius-lg)] border border-[var(--study-rule)] bg-card px-4 py-3 text-sm text-muted-foreground">{tr('Start another course and its next lesson shows up here.', 'Comece outro curso e a próxima aula dele aparece aqui.')}</p>
			) : (
				<ol className="overflow-hidden rounded-[var(--radius-lg)] border border-[var(--study-rule)] bg-card py-1">
					{items.map((entry) => (
						<li key={entry.courseId}>
							<Link to={routerPath(href('course', entry.courseId, entry.next!.path))} className="flex h-[52px] items-center gap-3 border-b border-[var(--study-rule)] px-4 last:border-b-0 hover:bg-[var(--sheet-soft)] focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
								<span aria-hidden="true" className={`cover-plate cover-g${coverIndex(entry.courseId, entry.course.title)} h-7 w-1 shrink-0 rounded-sm shadow-none`} />
								<span className="flex min-w-0 flex-1 flex-col leading-tight">
									<span className="truncate font-medium">{displayLessonTitle(entry.next!.title)}</span>
									<span className="truncate text-xs text-muted-foreground">{entry.course.title}</span>
								</span>
								<span className="font-mono text-xs text-muted-foreground tabular-nums">{entry.total ? `${Math.round((entry.done / entry.total) * 100)}%` : ''}</span>
							</Link>
						</li>
					))}
				</ol>
			)}
		</section>
	);
}

/** "Seus marcadores": starred lessons in the reading serif, blue mark icon. */
function Marks({ mediaIds, catalog }: { mediaIds: string[]; catalog: Catalog | undefined }) {
	const items = mediaIds.map((id) => findLessonLocation(catalog ?? null, id)).filter((location): location is LessonLocation => location !== null).slice(0, 5);
	return (
		<section aria-labelledby="bookmarks-heading" className="flex min-w-0 flex-col gap-2.5">
			<div className="flex items-center">
				<h2 id="bookmarks-heading" className="text-base font-semibold">{tr('Your bookmarks', 'Seus marcadores')}</h2>
				<Link to="/notes" className="ml-auto text-sm text-muted-foreground hover:text-foreground hover:underline">{tr('See notes', 'Ver notas')}</Link>
			</div>
			{items.length === 0 ? (
				<p className="rounded-[var(--radius-lg)] border border-[var(--study-rule)] bg-card px-4 py-3 text-sm text-muted-foreground">{tr('Star a lesson to keep it here.', 'Marque uma aula com estrela para guardá-la aqui.')}</p>
			) : (
				<ul className="rounded-[var(--radius-lg)] border border-[var(--study-rule)] bg-card py-1.5">
					{items.map((location) => (
						<li key={`${location.courseId}/${location.lesson.path}`}>
							<Link to={routerPath(href('course', location.courseId, location.lesson.path))} className="flex gap-2.5 px-4 py-2.5 hover:bg-[var(--sheet-soft)] focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
								<Bookmark className="mt-0.5 size-[18px] shrink-0 text-ink-blue" aria-hidden="true" />
								<span className="flex min-w-0 flex-1 flex-col leading-snug">
									<span className="truncate font-reading text-sm">{location.lesson.title}</span>
									<span className="truncate text-xs text-muted-foreground">{location.courseTitle}</span>
								</span>
							</Link>
						</li>
					))}
				</ul>
			)}
		</section>
	);
}

/** "Na estante": six covers from one shelf and the way to the full library. */
function ShelfPreview({ entries, profile, total }: { entries: CourseEntry[]; profile: string; total: number }) {
	const tabs = [
		{ key: 'in_progress', label: tr('In progress', 'Em andamento'), pick: (entry: CourseEntry) => entry.status === 'in_progress' },
		{ key: 'favorites', label: tr('Favorites', 'Favoritos'), pick: (entry: CourseEntry) => entry.favorite },
		{ key: 'all', label: tr('All', 'Todos'), pick: () => true }
	] as const;
	const [tab, setTab] = useState<(typeof tabs)[number]['key']>(() => (entries.some((entry) => entry.status === 'in_progress') ? 'in_progress' : 'all'));
	const shown = entries.filter(tabs.find((item) => item.key === tab)!.pick).sort((a, b) => b.lastStudiedAt - a.lastStudiedAt).slice(0, 6);
	return (
		<section aria-labelledby="shelf-heading" className="flex min-w-0 flex-col gap-3.5">
			<div className="flex flex-wrap items-center gap-3">
				<h2 id="shelf-heading" className="text-base font-semibold">{tr('On the shelf', 'Na estante')}</h2>
				<div role="group" aria-label={tr('Shelf', 'Estante')} className="flex gap-0.5 rounded-lg bg-[var(--segment)] p-0.5">
					{tabs.map((item) => (
						<button key={item.key} type="button" aria-pressed={tab === item.key} onClick={() => setTab(item.key)} className="h-7 rounded-md px-2.5 text-[13px] font-medium text-muted-foreground aria-pressed:bg-card aria-pressed:text-foreground aria-pressed:shadow-[0_1px_2px_rgb(25_29_26/0.12)] focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">{item.label}</button>
					))}
				</div>
				<Link to="/library" className="ml-auto text-sm text-muted-foreground hover:text-foreground hover:underline">{tr(`Full library · ${total}`, `Biblioteca completa · ${total}`)}</Link>
			</div>
			{shown.length === 0 ? (
				<p className="text-sm text-muted-foreground">{tab === 'favorites' ? tr('Star a course to keep it here.', 'Marque um curso com estrela para mantê-lo aqui.') : tr('Nothing here yet.', 'Nada aqui ainda.')}</p>
			) : (
				<ul className="grid grid-cols-3 gap-5 sm:grid-cols-6">
					{shown.map((entry) => {
						const percent = entry.total ? Math.round((entry.done / entry.total) * 100) : 0;
						return (
							<li key={entry.courseId} className="min-w-0">
								<Link to={routerPath(href('course', entry.courseId))} className="flex flex-col gap-2 rounded-md focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
									<CourseCover course={entry.course} profile={profile} done={entry.done} total={entry.total} className="book-cover w-full" />
									<span className="line-clamp-2 text-sm leading-snug font-medium">{entry.course.title}</span>
									<span className="flex items-center gap-2 text-xs text-muted-foreground">
										<span aria-hidden="true" className="h-[3px] flex-1 overflow-hidden rounded-full bg-border"><span className={cn('block h-full', percent === 100 ? 'bg-primary' : 'bg-ink-blue')} style={{ width: `${percent}%` }} /></span>
										<span className="font-mono tabular-nums">{percent === 100 ? tr('done', 'feito') : `${percent}%`}</span>
									</span>
								</Link>
							</li>
						);
					})}
				</ul>
			)}
		</section>
	);
}

/** Tabs with counters; on phones they scroll sideways instead of stacking or hiding options. */
function StatusFilter({ counts, filter, onFilter }: { counts: Record<LibraryFilter, number>; filter: LibraryFilter; onFilter: (value: LibraryFilter) => void }) {
	const options: { value: LibraryFilter; label: string }[] = [
		{ value: 'all', label: tr('All', 'Todos') },
		{ value: 'in_progress', label: tr('In progress', 'Em andamento') },
		{ value: 'not_started', label: tr('Not started', 'Por iniciar') },
		{ value: 'completed', label: tr('Completed', 'Concluídos') }
	];
	if (studySyncSupported) options.push({ value: 'favorites', label: tr('Favorites', 'Favoritos') });
	return (
		<div role="group" aria-label={tr('Show', 'Mostrar')} className="flex flex-wrap items-center gap-x-1 border-b border-[var(--study-rule)]">
			{options.map(({ value, label }) => (
				<button
					key={value}
					type="button"
					aria-pressed={filter === value}
					onClick={() => onFilter(value)}
					className={cn(
						'inline-flex min-h-11 min-w-11 shrink-0 items-center gap-1.5 border-b-2 px-3 text-sm whitespace-nowrap transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none',
						filter === value ? 'border-primary font-semibold text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground'
					)}
				>
					{label}
					{counts[value] > 0 && (
						<Badge variant={filter === value ? 'default' : 'secondary'} className="h-5 min-w-5 px-1.5 text-xs tabular-nums">
							{counts[value]}
						</Badge>
					)}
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
		const location = findLessonLocation(catalog, item.mediaId);
		const course = catalog.nodes.find((node) => courseIdOf(node) === location?.courseId);
		if (!location || !course) continue;
		const lessons = playableLessons(course);
		const studied = lessons.findIndex((node) => node.path === location.lesson.path);
		const done = lessons.filter(isDone).length;
		if (studied < 0) {
			const pdfNode = !item.completed ? findLessonNode(course, location.lesson.path) : null;
			if (pdfNode && lessonPdfId(pdfNode)) {
				return {
					courseId: courseIdOf(course),
					course,
					lesson: pdfNode,
					title: displayLessonTitle(pdfNode.title, location.moduleTitle),
					index: 0,
					lessons: lessons.length > 0 ? lessons : [pdfNode],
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

/** The next unfinished lesson: the course is the headline, the lesson says where to pick up. */
function ResumeCard({ next, profile }: { next: UpNext; profile: string }) {
	const { courseId, course, lesson, title, index, lessons, done, position } = next;
	const percent = lessons.length ? Math.round((done / lessons.length) * 100) : 0;
	return (
		<section aria-label={tr('Continue learning', 'Continuar estudando')} className="min-w-0 lg:col-span-2">
			<Hero className="h-full p-4 sm:p-5">
				<div className="grid h-full grid-cols-[5.5rem_minmax(0,1fr)] gap-x-4 gap-y-3 sm:grid-cols-[10rem_minmax(0,1fr)] sm:items-center sm:gap-x-5">
					<CourseCover course={course} profile={profile} eager done={Math.max(done, 1)} total={Math.max(lessons.length, done + 1)} className="aspect-[4/3] w-full" />
					<div className="flex min-w-0 flex-col gap-1.5">
						<p className="text-xs font-medium text-muted-foreground">{tr('Continue', 'Continuar')}</p>
						<h2 className="text-lg leading-tight font-semibold tracking-tight wrap-anywhere sm:text-2xl">{course.title}</h2>
						<p className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-sm text-muted-foreground">
							<span className="min-w-0 font-medium wrap-anywhere">{title}</span>
							<span className="text-xs tabular-nums">{tr(`Lesson ${index + 1} of ${lessons.length}`, `Aula ${index + 1} de ${lessons.length}`)}</span>
						</p>
					</div>
					<div className="col-span-2 flex min-w-0 flex-col gap-3 sm:col-span-2">
						<div className="flex flex-col gap-1.5">
							<LessonSegments done={done} total={lessons.length} current={index} />
							<p className="text-xs text-muted-foreground tabular-nums">{tr(`${done} of ${lessons.length} lessons · ${percent}%`, `${done} de ${lessons.length} aulas · ${percent}%`)}</p>
						</div>
						<div className="flex flex-wrap items-center gap-x-2 gap-y-1">
							<Link to={routerPath(href('course', courseId, lesson.path, position))} className={cn(buttonVariants(), 'max-[360px]:gap-1.5 max-[360px]:px-2.5')}>
								<Play data-icon="inline-start" className="fill-current" aria-hidden="true" />{position
									? lessonPdfId(lesson)
										? tr(`Resume on page ${position}`, `Continuar na página ${position}`)
										: tr(`Resume at ${formatDuration(position)}`, `Continuar de ${formatDuration(position)}`)
									: tr('Start lesson', 'Começar aula')}
							</Link>
							<Link to={routerPath(href('course', courseId))} className={cn(buttonVariants({ variant: 'ghost' }), 'max-[360px]:px-1')}>{tr('Open course', 'Abrir curso')}</Link>
						</div>
					</div>
				</div>
			</Hero>
		</section>
	);
}

/** Desktop lead: one "Continuar" sheet (cover with the blue ribbon, lesson in the serif, where you stopped) and the lessons after it. */
function WideResume({ next, catalog, profile }: { next: UpNext; catalog: Catalog | undefined; profile: string }) {
	const { courseId, course, lesson, title, index, lessons, done, position } = next;
	const pdf = Boolean(lessonPdfId(lesson));
	const percent = lessons.length ? Math.round((done / lessons.length) * 100) : 0;
	const after = lessons.slice(index + 1, index + 5);
	return (
		<section aria-label={tr('Continue learning', 'Continuar estudando')} className="grid min-w-0 grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)] overflow-hidden rounded-[var(--radius-lg)] border border-[var(--study-rule)] bg-card">
			<div className="flex min-w-0 gap-6 border-r border-[var(--study-rule)] p-6">
				<CourseCover course={course} profile={profile} eager done={Math.max(done, 1)} total={Math.max(lessons.length, done + 1)} className="book-cover w-32 shrink-0 self-start" />
				<div className="flex min-w-0 flex-1 flex-col gap-2">
					<h2 className="text-[13px] font-medium text-muted-foreground wrap-anywhere">{tr(`Continue · ${course.title}`, `Continuar · ${course.title}`)}</h2>
					<p className="font-reading text-2xl leading-tight font-medium tracking-tight wrap-anywhere">{title}</p>
					<p className="flex items-center gap-2 text-sm text-muted-foreground tabular-nums">
						{pdf ? <FileText className="size-[18px]" aria-hidden="true" /> : <Video className="size-[18px]" aria-hidden="true" />}
						<span>{tr(`Lesson ${index + 1} of ${lessons.length}`, `Aula ${index + 1} de ${lessons.length}`)}</span>
						{position ? <><span aria-hidden="true">·</span><span>{pdf ? tr('page', 'página') : tr('stopped at', 'parou em')} <span className="font-mono font-medium text-ink-blue">{pdf ? position : formatDuration(position)}</span></span></> : null}
					</p>
					<div role="progressbar" aria-label={tr(`${done} of ${lessons.length} lessons`, `${done} de ${lessons.length} aulas`)} aria-valuemin={0} aria-valuemax={lessons.length} aria-valuenow={done} className="mt-2 mb-1 h-1 w-full overflow-hidden rounded-full bg-[var(--segment)]">
						<div className="h-full rounded-full bg-ink-blue" style={{ width: `${percent}%` }} />
					</div>
					<div className="mt-auto flex flex-wrap items-center gap-2">
						<Link to={routerPath(href('course', courseId, lesson.path, position))} className={buttonVariants()}>
							<Play data-icon="inline-start" className="fill-current" aria-hidden="true" />{position
								? pdf
									? tr(`Resume on page ${position}`, `Continuar na página ${position}`)
									: tr(`Resume at ${formatDuration(position)}`, `Continuar de ${formatDuration(position)}`)
								: tr('Start lesson', 'Começar aula')}
						</Link>
						<Link to={routerPath(href('course', courseId))} className={buttonVariants({ variant: 'outline' })}>{tr('Open course', 'Abrir curso')}</Link>
					</div>
				</div>
			</div>
			<div className="flex min-w-0 flex-col gap-1 bg-[var(--sheet-soft)] px-6 py-5">
				<h3 className="mb-1.5 flex text-[13px] font-medium text-muted-foreground">{tr('After this one', 'Depois desta')}<span className="ml-auto font-mono tabular-nums">{tr(`${index + 1} of ${lessons.length}`, `${index + 1} de ${lessons.length}`)}</span></h3>
				{after.length === 0 ? <p className="text-sm text-muted-foreground">{tr('This is the last lesson of the course.', 'Esta é a última aula do curso.')}</p> : (
					<ol>
						{after.map((item, offset) => {
							const media = [...item.files, ...item.looseFiles].find((file) => file.kind === 'media' && file.mediaId);
							const label = displayLessonTitle(item.title, findLessonLocation(catalog ?? null, media?.mediaId ?? null)?.moduleTitle);
							return (
								<li key={item.path}>
									<Link to={routerPath(href('course', courseId, item.path))} className="flex min-h-[34px] items-baseline text-sm hover:text-ink-blue focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
										<span aria-hidden="true" className="w-[30px] shrink-0 font-mono text-muted-foreground">{index + offset + 2}</span>
										<span className="min-w-0 truncate">{label}</span>
										<span aria-hidden="true" className="dot-leader" />
									</Link>
								</li>
							);
						})}
					</ol>
				)}
				<p className="mt-auto pt-2.5 text-[13px] text-muted-foreground">{tr(`Course ${percent}% · ${done} of ${lessons.length} lessons`, `Curso ${percent}% · ${done} de ${lessons.length} aulas`)}</p>
			</div>
		</section>
	);
}

/**
 * Desktop Today: three sheets in a row (due reviews, weekly goal, streak and level). Each follows its own setting;
 * with all of them hidden the strip goes away and "View full progress" stays reachable from the Progress item.
 */
function HabitStrip({ rewards, completedCourses }: { rewards: RewardSummary | undefined; completedCourses: number }) {
	const look = useStore(appearanceStore);
	const dueQuery = useQuery({ queryKey: ['flashcards', 'due'], enabled: studySyncSupported, queryFn: () => transport.dueFlashcardCount() });
	const study = rewards?.study;
	if (!rewards || !study || !(look.showStreak || look.showXp || look.showGoal || look.showBadges)) return null;
	const game = buildGamification({ rewards, completedCourses });
	const goalMet = study.weekActiveDays >= rewards.weeklyGoal;
	const streak = study.currentStreak;
	const earned = game.badges.filter((badge) => badge.earned).length;
	const due = dueQuery.data ?? 0;
	const week = study.days.slice(-7);
	const dayLetter = (day: string) => new Date(`${day}T12:00:00`).toLocaleDateString(getLocale(), { weekday: 'narrow' });
	return (
		<section aria-labelledby="today-heading" className="grid min-w-0 grid-cols-3 divide-x divide-[var(--study-rule)] rounded-[var(--radius-lg)] border border-[var(--study-rule)] bg-card">
			<h2 id="today-heading" className="sr-only">{tr('Today', 'Hoje')}</h2>
			<div className="flex min-w-0 items-center gap-4 px-5 py-[18px]">
				<div className="flex min-w-0 flex-1 flex-col gap-0.5">
					<span className="text-[13px] text-muted-foreground">{tr('Review', 'Revisão')}</span>
					<span className="text-xl font-semibold tracking-tight"><span className={cn('font-mono', due > 0 && 'text-[var(--due)]')}>{due}</span> {due === 1 ? tr('card due', 'cartão devido') : tr('cards due', 'cartões devidos')}</span>
					<span className="text-[13px] text-muted-foreground">{due > 0 ? tr(`about ${Math.max(1, Math.round(due / 3))} min`, `cerca de ${Math.max(1, Math.round(due / 3))} min`) : tr('nothing due now', 'nada devido agora')}</span>
				</div>
				<Link to="/review" className={buttonVariants({ variant: 'outline' })}>{tr('Review now', 'Revisar agora')}</Link>
			</div>
			{look.showGoal ? (
				<div className="flex min-w-0 flex-col gap-2 px-5 py-[18px]">
					<span className="flex text-[13px] text-muted-foreground">{tr('Weekly goal', 'Meta da semana')}<span className="ml-auto font-mono tabular-nums">{study.weekActiveDays}/{rewards.weeklyGoal} {tr('days', 'dias')}</span></span>
					<ol aria-label={tr(`${study.weekActiveDays} of 7 days studied this week`, `${study.weekActiveDays} de 7 dias estudados nesta semana`)} className="grid grid-cols-7 gap-1">
						{week.map((day) => {
							const today = day.day === study.today;
							return (
								<li key={day.day} className="flex flex-col items-center gap-1">
									<span aria-hidden="true" className={cn('h-[30px] w-full max-w-[26px] rounded', day.active ? 'bg-primary' : 'bg-[var(--segment)]', today && 'outline-2 outline-offset-1 outline-ink-blue')} />
									<span className={cn('text-[11px]', today ? 'font-semibold text-foreground' : 'text-muted-foreground')}>{dayLetter(day.day)}</span>
									<span className="sr-only">{day.active ? tr('studied', 'estudou') : tr('no study', 'sem estudo')}</span>
								</li>
							);
						})}
					</ol>
					<span className="sr-only">{goalMet ? tr('Goal reached', 'Meta atingida') : tr(`${rewards.weeklyGoal - study.weekActiveDays} more to reach the goal of ${rewards.weeklyGoal}`, `Faltam ${rewards.weeklyGoal - study.weekActiveDays} para a meta de ${rewards.weeklyGoal}`)}</span>
				</div>
			) : <div />}
			<div className="flex min-w-0 items-center gap-3.5 px-5 py-[18px]">
				<div className="flex min-w-0 flex-1 flex-col gap-0.5">
					<span className="text-[13px] text-muted-foreground">{tr('Streak', 'Sequência')}</span>
					{look.showStreak && <span className="text-xl font-semibold tracking-tight"><span className="font-mono">{streak}</span> {streak === 1 ? tr('day in a row', 'dia seguido') : tr('days in a row', 'dias seguidos')}</span>}
					<span className="text-[13px] text-muted-foreground">
						{look.showXp && tr(`Level ${game.level.level} · ${game.level.xp} XP`, `Nível ${game.level.level} · ${game.level.xp} XP`)}
						{look.showXp && look.showBadges && ' · '}
						{look.showBadges && tr(`Badges ${earned}/${game.badges.length}`, `Emblemas ${earned}/${game.badges.length}`)}
					</span>
				</div>
				<Link to="/progress" className={cn(buttonVariants({ variant: 'ghost', size: 'sm' }), 'text-[13px]')}>{tr('Progress', 'Progresso')}<ChevronRight className="size-3.5" aria-hidden="true" /></Link>
			</div>
		</section>
	);
}

/** Starred lessons below the habit strip, only when there are some. */
function FavoriteLessons({ mediaIds, catalog }: { mediaIds: string[]; catalog: Catalog | undefined }) {
	const items = mediaIds.map((id) => findLessonLocation(catalog ?? null, id)).filter((location): location is LessonLocation => location !== null).slice(0, 5);
	if (items.length === 0) return null;
	return (
		<section aria-labelledby="favorite-lessons-heading" className="min-w-0">
			<h2 id="favorite-lessons-heading" className="mb-1 text-sm font-semibold">{tr('Favorite lessons', 'Aulas favoritas')}</h2>
			<ul className="grid grid-cols-2 gap-x-6 xl:grid-cols-3">
				{items.map((location) => (
					<li key={`${location.courseId}/${location.lesson.path}`} className="min-w-0 border-b border-[var(--study-rule)]">
						<Link to={routerPath(href('course', location.courseId, location.lesson.path))} className="group/bm flex min-h-11 items-center gap-2 py-1.5 text-xs transition-colors duration-150 hover:text-primary focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
							<span className="min-w-0 flex-1"><span className="block truncate font-semibold">{location.lesson.title}</span><span className="block truncate text-xs text-muted-foreground">{location.courseTitle}</span></span>
							<ChevronRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
						</Link>
					</li>
				))}
			</ul>
		</section>
	);
}

function LibrarySkeleton() {
	return (
		<div role="status" className="flex flex-col gap-4">
			<span className="sr-only">{tr('Loading your courses…', 'Carregando seus cursos…')}</span>
			<div aria-hidden="true" className="flex flex-col gap-4 motion-safe:animate-pulse">
				<div className="h-44 rounded-[var(--radius-xl)] bg-muted" />
				<div className="h-11 rounded-lg bg-muted" />
				<div className="grid grid-cols-2 gap-3 sm:grid-cols-[repeat(auto-fill,minmax(12.5rem,1fr))] sm:gap-4">
					{Array.from({ length: 6 }, (_, index) => <div key={index} className="aspect-[4/3] rounded-[var(--radius-lg)] bg-muted" />)}
				</div>
			</div>
		</div>
	);
}

function CourseList({ batchKey, entries, profile, canManage, variant, className }: {
	batchKey: string;
	entries: CourseEntry[];
	profile: string;
	canManage: boolean;
	variant: 'grid' | 'list' | 'compact' | 'shelf';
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
				{entries.slice(0, limit).map((entry) => <CourseCard key={entry.courseId} entry={entry} profile={profile} canManage={canManage} variant={variant} />)}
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
function Shelf({ resultsKey, entries, profile, canManage }: { resultsKey: string; entries: CourseEntry[]; profile: string; canManage: boolean }) {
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
							<h3 className="text-lg font-bold">{label}</h3>
							<span className="text-sm text-muted-foreground tabular-nums">{items.length}</span>
						</div>
						<CourseList batchKey={`${resultsKey}:${status}`} entries={items} profile={profile} canManage={canManage} variant="shelf" className="grid grid-cols-2 gap-x-4 gap-y-7 sm:grid-cols-[repeat(auto-fill,minmax(11.5rem,1fr))] sm:gap-x-6" />
					</section>
				);
			})}
		</div>
	);
}

/** Starred lessons. Open on desktop beside the resume card; a collapsed line on phones so the library stays near the top. */
function Bookmarks({ mediaIds, catalog }: { mediaIds: string[]; catalog: Catalog | undefined }) {
	const [open, setOpen] = useState(() => typeof window.matchMedia !== 'function' || window.matchMedia('(min-width: 1024px)').matches);
	const items = mediaIds.map((id) => findLessonLocation(catalog ?? null, id)).filter((location): location is LessonLocation => location !== null).slice(0, 5);
	if (items.length === 0) return null;
	return (
		<section aria-labelledby="bookmarks-heading" className="min-w-0 lg:rounded-[var(--radius-xl)] lg:border lg:border-[var(--study-rule)] lg:bg-card lg:px-4 lg:py-2">
			<details open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
				<summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 rounded-md focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none [&::-webkit-details-marker]:hidden">
					<h2 id="bookmarks-heading" className="text-sm font-semibold">{tr('Bookmarks', 'Favoritos')}</h2>
					<span className="study-timecode text-muted-foreground">{items.length}</span>
				</summary>
				<ul className="divide-y divide-[var(--study-rule)]">
					{items.map((location) => (
						<li key={`${location.courseId}/${location.lesson.path}`}>
							<Link to={routerPath(href('course', location.courseId, location.lesson.path))} className="group/bm flex min-h-11 items-center gap-2 py-1.5 text-xs transition-colors duration-150 hover:text-primary focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
								<span className="min-w-0 flex-1"><span className="block truncate font-semibold">{location.lesson.title}</span><span className="block truncate text-xs text-muted-foreground">{location.courseTitle}</span></span>
								<ChevronRight className="size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 group-hover/bm:translate-x-0.5" aria-hidden="true" />
							</Link>
						</li>
					))}
				</ul>
			</details>
		</section>
	);
}

/** Seven arcs, one per day of the week; studied days are filled. */
function WeekRing({ days, label, small = false }: { days: number; label: string; small?: boolean }) {
	const centre = 40;
	const radius = 33;
	const step = (Math.PI * 2) / 7;
	const point = (angle: number) => `${(centre + radius * Math.cos(angle)).toFixed(2)} ${(centre + radius * Math.sin(angle)).toFixed(2)}`;
	return (
		<svg viewBox="0 0 80 80" role="img" aria-label={label} className={cn(small ? 'size-12' : 'size-20', 'shrink-0')}>
			{Array.from({ length: 7 }, (_, i) => {
				const start = -Math.PI / 2 + i * step + 0.1;
				const end = -Math.PI / 2 + (i + 1) * step - 0.1;
				return <path key={i} d={`M ${point(start)} A ${radius} ${radius} 0 0 1 ${point(end)}`} fill="none" strokeWidth="7" className={i < days ? 'stroke-primary' : 'stroke-border-strong/30'} />;
			})}
			{!small && <text x={centre} y={centre} textAnchor="middle" dominantBaseline="central" className="fill-foreground text-[17px] font-semibold tabular-nums">{days}/7</text>}
		</svg>
	);
}

/** Today: the week's goal ring and streak beside the resume card. A single line on phones. Detail lives in Progress. */
function Today({ rewards, completedCourses }: { rewards: RewardSummary | undefined; completedCourses: number }) {
	const look = useStore(appearanceStore);
	const study = rewards?.study;
	if (!rewards || !study) return null;
	if (!(look.showStreak || look.showXp || look.showGoal || look.showBadges)) return null;
	const game = buildGamification({ rewards, completedCourses });
	const days = Math.min(7, study.weekActiveDays);
	const goalMet = study.weekActiveDays >= rewards.weeklyGoal;
	const earned = game.badges.filter((badge) => badge.earned).length;
	const week = tr(`${days} of 7 days studied`, `${days} de 7 dias estudados`);
	const streak = study.currentStreak;
	return (
		<section aria-labelledby="today-heading" className="min-w-0 lg:rounded-[var(--radius-xl)] lg:border lg:border-[var(--study-rule)] lg:bg-card lg:p-4">
			<h2 id="today-heading" className="mb-3 text-sm font-semibold max-lg:sr-only">{tr('Today', 'Hoje')}</h2>
			<div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm lg:flex-col lg:items-stretch lg:gap-3">
				{look.showStreak && (
					<p className="flex min-h-11 items-center gap-1.5 tabular-nums lg:order-2 lg:min-h-0">
						<Flame className="size-4 text-[var(--reward)]" aria-hidden="true" />
						<span className="font-medium">{tr(`${streak} day streak`, `${streak} ${streak === 1 ? 'dia' : 'dias'} de sequência`)}</span>
					</p>
				)}
				{look.showStreak && look.showGoal && <span aria-hidden="true" className="text-muted-foreground lg:hidden">·</span>}
				{look.showGoal && (
					<>
						<p className="tabular-nums lg:hidden">{tr('Goal', 'Meta')} <b className="font-semibold">{days}/7</b></p>
						<div className="flex items-center gap-4 max-lg:hidden">
							<WeekRing days={days} label={tr(`${study.weekActiveDays} of 7 days studied this week`, `${study.weekActiveDays} de 7 dias estudados nesta semana`)} />
							<div className="min-w-0 space-y-0.5">
								<p className="font-medium">{tr('Weekly goal', 'Meta da semana')}</p>
								<p className="text-xs text-muted-foreground tabular-nums">{week}</p>
								<p className="text-xs text-muted-foreground">{goalMet ? tr('Goal reached', 'Meta atingida') : tr(`${rewards.weeklyGoal - study.weekActiveDays} more to reach the goal of ${rewards.weeklyGoal}`, `Faltam ${rewards.weeklyGoal - study.weekActiveDays} para a meta de ${rewards.weeklyGoal}`)}</p>
							</div>
						</div>
					</>
				)}
				{(look.showXp || look.showBadges) && (
					<ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground tabular-nums max-lg:hidden lg:order-3">
						{look.showXp && <li className="flex items-center gap-1"><Sparkles className="size-3.5 text-primary/80" aria-hidden="true" />{tr(`Level ${game.level.level} · ${game.level.xp} XP`, `Nível ${game.level.level} · ${game.level.xp} XP`)}</li>}
						{look.showBadges && <li className="flex items-center gap-1"><Award className="size-3.5 text-[var(--reward)]" aria-hidden="true" /><span>{tr('Badges', 'Emblemas')}</span><span>{earned}/{game.badges.length}</span></li>}
					</ul>
				)}
				<Link to="/progress" className="inline-flex min-h-11 items-center gap-1 text-xs font-medium text-primary hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none max-lg:ml-auto lg:order-4 lg:min-h-0">
					<span className="lg:hidden">{tr('Progress', 'Progresso')}</span>
					<span className="max-lg:hidden">{tr('View full progress', 'Ver progresso completo')}</span>
					<ChevronRight className="size-3.5" aria-hidden="true" />
				</Link>
			</div>
		</section>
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
		<div className="study-surface flex flex-col items-start gap-2 p-5 sm:p-6">
			<h3 className="text-base font-semibold">{title}</h3>
			<p className="text-sm text-muted-foreground">{hint}</p>
			<Button variant="outline" className="mt-1" onClick={onClear}>{filter === 'all' ? tr('Clear filters and search', 'Limpar filtros e busca') : tr('Show all courses', 'Mostrar todos os cursos')}</Button>
		</div>
	);
}

function Filters(props: { categories: string[]; category: string | null; onCategory: (value: string | null) => void; view: LibraryView; onView: (view: LibraryView) => void; sort: LibrarySort; onSort: (sort: LibrarySort) => void }) {
	const views: [LibraryView, string, typeof LayoutGrid][] = [
		['covers', tr('Grid', 'Grade'), LayoutGrid],
		['list', tr('List', 'Lista'), List],
		['compact', tr('Compact', 'Compacta'), Rows3],
		['shelf', tr('Shelf', 'Estante'), BookOpen]
	];
	const categoryItems = [
		{ value: null as string | null, label: tr('All categories', 'Todas as categorias') },
		...props.categories.map((name) => ({ value: name, label: name }))
	];
	const sortItems = [
		{ value: 'recent', label: tr('Recent', 'Recentes') },
		{ value: 'title', label: props.view === 'shelf' ? tr('Title within each shelf', 'Título por estante') : tr('Title', 'Título') },
		{ value: 'progress', label: tr('Progress', 'Progresso') }
	];
	return (
		<div className="flex min-w-0 flex-wrap items-center gap-2 lg:ml-auto lg:flex-nowrap">
			{props.categories.length > 1 && (
				<Select items={categoryItems} value={props.category} onValueChange={(value) => props.onCategory(value ?? null)}>
					<SelectTrigger aria-label={tr('Category', 'Categoria')} className="min-h-11 min-w-0 max-w-full max-lg:min-w-32 max-lg:flex-1">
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
			<Select items={sortItems} value={props.sort} onValueChange={(value) => { if (value) props.onSort(value as LibrarySort); }}>
				<SelectTrigger aria-label={tr('Sort', 'Ordenar')} className="min-h-11 min-w-0 max-w-full max-lg:min-w-20 max-lg:flex-1">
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
			<Separator orientation="vertical" className="hidden h-5 self-center lg:block" />
			<ToggleGroup
				value={[props.view]}
				onValueChange={(next) => {
					const picked = next.find((value) => value !== props.view) ?? next[0];
					if (picked) props.onView(picked as LibraryView);
				}}
				aria-label={tr('View', 'Visualização')}
				spacing={0}
				variant="outline"
				className="shrink-0"
			>
				{views.map(([value, label, Icon]) => (
					<ToggleGroupItem key={value} value={value} aria-label={label} title={label} className="min-h-11 min-w-11">
						<Icon aria-hidden="true" />
					</ToggleGroupItem>
				))}
			</ToggleGroup>
		</div>
	);
}

/** Admin actions: refresh and import, always visible. */
export function LibraryActions({ onMessage, onDiscovered, empty = false }: { onMessage: (message: string) => void; onDiscovered?: (items: DiscoveredCourse[]) => void; /** First run: import leads, refresh becomes a quiet outline button. */ empty?: boolean }) {
	const rescan = useRescan();
	const importCourse = useImportCourse();
	const navigate = useNavigate();
	const [importOpen, setImportOpen] = useState(false);
	const [importPath, setImportPath] = useState('');
	const [importError, setImportError] = useState('');
	const importLabel = transportKind === 'desktop' ? tr('Choose course folder', 'Escolher pasta do curso') : tr('Import course', 'Importar curso');
	const failure = (error: unknown) => {
		if (isCredentialsChange(error)) return tr('Change your password on the server before managing courses.', 'Troque sua senha no servidor antes de gerenciar cursos.');
		// The transport already worded these two for the user; any other error stays generic.
		if (error instanceof Error && (error.name === 'NoCoursesError' || error.name === 'RescanBusyError')) return error.message;
		return tr('The library action failed. Try again.', 'A ação da biblioteca falhou. Tente novamente.');
	};

	const runImport = (folder?: string) =>
		importCourse.mutate(folder, {
			onSuccess: () => {
				onMessage(tr('Course imported. Existing files are read in place; unsupported files are skipped without changing your folder.', 'Curso importado. Os arquivos são lidos no lugar; arquivos não suportados são ignorados sem alterar sua pasta.'));
				setImportOpen(false);
				setImportPath('');
				navigate('/');
			},
			onError: (error) => { if (transportKind === 'http') setImportError(failure(error)); else onMessage(failure(error)); }
		});
	const refresh = () => {
		onMessage(tr('Reading courses…', 'Lendo os cursos…'));
		rescan.mutate({ onProgress: onMessage }, { onSuccess: (outcome) => { onMessage(refreshMessage(outcome)); onDiscovered?.(outcome.discovered); }, onError: (error) => onMessage(failure(error)) });
	};
	const startImport = () => (transportKind === 'desktop' ? runImport() : setImportOpen(true));
	const submit = (event: FormEvent) => {
		event.preventDefault();
		if (importPath.trim()) runImport(importPath);
	};

	return (
		<>
			{empty ? <>
				<Button aria-label={importLabel} className="px-3 sm:px-4" disabled={importCourse.isPending} aria-haspopup={transportKind === 'http' ? 'dialog' : undefined} onClick={startImport}>
				<FolderPlus />
					<span>{importLabel}</span>
			</Button>
				<Button variant={empty ? 'outline' : 'ghost'} aria-label={tr('Refresh courses', 'Atualizar cursos')} className="min-w-11 px-3 sm:px-3.5" disabled={rescan.isPending} onClick={refresh}>
				<RefreshCw className={cn(rescan.isPending && 'motion-safe:animate-spin')} />
				<span className="hidden sm:inline">{tr('Refresh courses', 'Atualizar cursos')}</span>
				<span className="hidden min-[361px]:max-sm:inline" aria-hidden="true">{tr('Refresh', 'Atualizar')}</span>
			</Button>
			</> : <>
			<Button variant={empty ? 'outline' : 'ghost'} aria-label={tr('Refresh courses', 'Atualizar cursos')} className="min-w-11 px-3 sm:px-3.5" disabled={rescan.isPending} onClick={refresh}>
				<RefreshCw className={cn(rescan.isPending && 'motion-safe:animate-spin')} />
				<span className="hidden sm:inline">{tr('Refresh courses', 'Atualizar cursos')}</span>
				<span className="hidden min-[361px]:max-sm:inline" aria-hidden="true">{tr('Refresh', 'Atualizar')}</span>
			</Button>
			<Button aria-label={importLabel} className="px-3 sm:px-4" disabled={importCourse.isPending} aria-haspopup={transportKind === 'http' ? 'dialog' : undefined} onClick={startImport}>
				<FolderPlus />
					<span>{importLabel}</span>
			</Button>
			</>}
			<Dialog open={importOpen} onOpenChange={(open) => { setImportOpen(open); if (!open) { setImportError(''); importCourse.reset(); } }}>
				<DialogContent className="sm:max-w-lg">
					<DialogHeader>
						<DialogTitle className="text-2xl">{tr('Import a course', 'Importar um curso')}</DialogTitle>
						<DialogDescription>{tr('Choose a folder for this course. Your files are never moved, renamed or changed.', 'Escolha a pasta do curso. Seus arquivos não serão movidos, renomeados nem alterados.')}</DialogDescription>
					</DialogHeader>
					<form onSubmit={submit} className="space-y-4">
						<div className="space-y-2">
							<Label htmlFor="import-path">{tr('Course folder on the server', 'Pasta do curso no servidor')}</Label>
							<Input id="import-path" value={importPath} onChange={(event) => { setImportPath(event.target.value); setImportError(''); }} placeholder="/courses/rust-from-zero" required autoComplete="off" spellCheck={false} aria-describedby="import-help import-error" aria-invalid={importError ? true : undefined} />
							<p id="import-help" className="text-sm text-muted-foreground">{tr('Type a path the server can read. The course name is taken from the folder name.', 'Digite um caminho que o servidor consiga ler. O nome do curso vem do nome da pasta.')}</p>
							<p id="import-error" role="alert" className="text-sm font-medium text-destructive empty:hidden">{importError}</p>
						</div>
						<DialogFooter>
							<DialogClose render={<Button type="button" variant="outline" />}>{tr('Cancel', 'Cancelar')}</DialogClose>
							<Button type="submit" disabled={importCourse.isPending}>{importCourse.isPending ? tr('Reading folder…', 'Lendo pasta…') : tr('Import course', 'Importar curso')}</Button>
						</DialogFooter>
					</form>
				</DialogContent>
			</Dialog>
		</>
	);
}

/** First run: say what the app does, and put the one action that matters right here. */
function EmptyLibrary({ isAdmin, onMessage, onDiscovered }: { isAdmin: boolean; onMessage: (message: string) => void; onDiscovered?: (items: DiscoveredCourse[]) => void }) {
	return (
		<div className="flex min-h-[22.5rem] flex-col items-center justify-center gap-3 rounded-[14px] border border-border bg-card p-6 text-center">
			<div aria-hidden="true" className="mb-1.5 flex gap-1.5">
				<i className="h-[46px] w-[34px] rounded-[3px] bg-[#45505C]" />
				<i className="h-[46px] w-[34px] rounded-[3px] bg-border" />
				<i className="h-[46px] w-[34px] rounded-[3px] bg-border" />
			</div>
			<h3 className="font-reading text-[22px] leading-tight text-balance">{tr('Your shelf is empty', 'Sua estante está vazia')}</h3>
			<p className="max-w-[23.75rem] text-[13px] text-secondary-foreground">
				{isAdmin
					? tr('Import a folder with videos or documents. Your files stay where they are.', 'Importe uma pasta com vídeos ou documentos. Seus arquivos ficam onde estão.')
					: tr('Courses are added by an administrator. When one is added, it shows up here.', 'Os cursos são adicionados por um administrador. Quando houver um, ele aparece aqui.')}
			</p>
			{isAdmin && <div className="mt-1.5 flex flex-wrap items-center justify-center gap-2">
				<LibraryActions empty onMessage={onMessage} onDiscovered={onDiscovered} />
			</div>}
			{isAdmin && transportKind === 'http' && <Link to="/settings#sources" className="inline-flex min-h-6 items-center text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground pointer-coarse:min-h-11">{tr('Connect a remote source', 'Conectar fonte remota')}</Link>}
		</div>
	);
}
