import { BookOpen, Bookmark, ChevronRight, FileText, FolderPlus, LayoutGrid, List, MoreHorizontal, PenLine, Play, Plus, RefreshCw, Rows3, Search, Video, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { flushSync } from 'react-dom';
import { useWide } from '@/hooks/use-wide';
import { Link, useLocation, useNavigate, useOutletContext, useSearchParams } from 'react-router';
import { CourseCard, routerPath } from '@/components/course-card';
import { lessonKindLabel, lessonLabels, lessonMediaId } from '@/components/curriculum';
import { QueryFailure } from '@/components/query-failure';

import { Button, buttonVariants } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { CourseCover } from '@/components/course-cover';
import { countCatalogNode, displayLessonTitle, formatCount, lessonDurationSeconds, lessonPageCount, playableLessons } from '@/lib/catalog';
import { coverIndex } from '@/lib/cover';
import { useLocale } from '@/hooks/use-locale';
import { useStore } from '@/hooks/use-store';
import { appearanceStore } from '@/lib/appearance';
import { categoryDisplayName, courseCategoriesStore, setCourseCategory } from '@/lib/course-categories';
import { buildGamification } from '@/lib/gamification';
import { getLocale, tr } from '@/lib/i18n';
import { plainTextMarkdown } from '@/lib/markdown';
import { formatNotePosition } from '@/lib/notes-export';
import { findLessonPdf } from '@/lib/pdf';
import { buildLibrary, type CourseEntry, type LibraryFilter } from '@/lib/library';
import { LIBRARY_VIEW_STORAGE_KEY, parseLibraryView, persistLibrarySort, persistLibraryView, readLibrarySort, type LibrarySort, type LibraryView } from '@/lib/library-view';
import { lessonPdfId } from '@/lib/pdf';
import { formatDuration, studySyncSupported } from '@/lib/player';
import { findCourse, findLessonLocation, href, type LessonLocation } from '@/lib/router';
import { courseIdOf, isCredentialsChange, transport, transportKind, type Catalog, type CatalogNode, type DiscoveredCourse, type RewardSummary, type StudyProgress } from '@/lib/transport';
import { cn } from '@/lib/utils';
import { refreshMessage } from '@/lib/library-refresh';
import { useCatalog, useFavorites, useImportCourse, useNotes, useRecent, useRescan, useRewards, useSession } from '@/app/data';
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
	useEffect(() => {
		if (!focusIndexing || catalog.isPending) return;
		(document.getElementById('library-indexing-status') ?? document.getElementById('library-heading'))?.focus();
		navigate(`${location.pathname}${location.search}`, { replace: true, state: null });
	}, [catalog.isPending, focusIndexing, location.pathname, location.search, navigate]);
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

	// Only the course studied last and still under way wears the blue ribbon.
	const activeId = library.entries.filter((entry) => entry.status === 'in_progress').sort((a, b) => b.lastStudiedAt - a.lastStudiedAt)[0]?.courseId ?? null;
	if (catalog.isPending) return <LibrarySkeleton />;
	if (catalog.isError && !catalog.data) return <QueryFailure page message={tr('Could not load your library.', 'Não foi possível carregar sua biblioteca.')} retry={() => void catalog.refetch()} />;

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
		</div>
	) : showStrip && (
		<div className="flex min-w-0 flex-col gap-4">
			{next && <ResumeCard next={next} profile={profile} />}
			<PhoneStats rewards={rewards.data} />
		</div>
	);
	const status = <StatusFilter counts={library.counts} filter={filter} onFilter={(value) => setParam('filter', value === 'all' ? null : value)} />;
	const search = (
		<div role="search" className="relative min-w-0 lg:w-52 lg:flex-none">
			<Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
			<Input type="search" value={queryText} onChange={(event) => { const text = event.target.value; setQueryText(text); sentQuery.current = text; setParam('q', text || null); }} placeholder={tr('Search courses', 'Buscar cursos')} aria-label={tr('Search courses', 'Buscar cursos')} className="h-9 pl-9 pointer-coarse:h-11" />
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
						<h1 className="study-page-title">{user ? greeting(user.displayName?.trim() || user.username) : tr('My learning', 'Início')}</h1>
						<p className="text-sm text-muted-foreground first-letter:uppercase">{new Date().toLocaleDateString(getLocale(), { weekday: 'long', day: 'numeric', month: 'long' })}</p>
					</div>
					<Link to="/settings#home" className={cn(buttonVariants({ variant: 'ghost', size: 'sm' }), 'ml-auto max-lg:hidden')}>{tr('Customize home', 'Personalizar início')}</Link>
				</header>
				{status_line}
				{discoveredBanner}
				{library.entries.length === 0 ? (
					<EmptyLibrary isAdmin={Boolean(user?.isAdmin)} onMessage={setMessage} onDiscovered={setDiscovered} />
				) : (
					<>
						{strip}
						{(studying.length > 0 || recent.isPending || recent.isError || (studySyncSupported && look.showBookmarks)) && (
							<div className="grid min-w-0 gap-6 empty:hidden lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
								{(studying.length > 0 || recent.isPending || recent.isError) && <UpNextQueue entries={studying} catalog={catalog.data} loading={recent.isPending} error={recent.isError} retry={() => void recent.refetch()} />}
								{studySyncSupported && look.showBookmarks ? <Marks mediaIds={favorites.data?.mediaIds ?? []} catalog={catalog.data} favoritesPending={favorites.isPending} favoritesError={favorites.isError} retryFavorites={() => void favorites.refetch()} /> : null}
							</div>
						)}
						{wide && <ShelfPreview entries={library.entries} profile={profile} total={library.entries.length} activeId={activeId} resumeCourseId={next?.courseId ?? null} />}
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
					{library.entries.length > 0 && <p className="text-sm text-muted-foreground"><span className="font-mono">{library.entries.length}</span> {library.entries.length === 1 ? tr('course', 'curso') : tr('courses', 'cursos')} · <span className="font-mono">{lessonTotal}</span> {lessonTotal === 1 ? tr('lesson', 'aula') : tr('lessons', 'aulas')}</p>}
				</div>
				<div className="ml-auto flex flex-wrap items-center gap-2">
					{library.entries.length > 0 && <LibraryActions admin={Boolean(user?.isAdmin)} onMessage={setMessage} onDiscovered={setDiscovered} phoneMenu={<PhoneSortView sort={sort} onSort={changeSort} view={view} onView={changeView} />} />}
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
					<Shelf key={resultsKey} resultsKey={resultsKey} entries={sorted} profile={profile} canManage={Boolean(user?.isAdmin)} activeId={activeId} />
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
							activeId={activeId}
							variant={view === 'covers' ? 'grid' : view}
							className={view === 'covers' ? 'grid grid-cols-2 gap-x-5 gap-y-7 sm:grid-cols-[repeat(auto-fill,minmax(9.75rem,1fr))]' : view === 'compact' ? 'divide-y divide-[var(--study-rule)] border-y border-[var(--study-rule)]' : ''}
						/>
					</div>
				)}
			</section>
		</div>
	);
}

/** "A seguir": the next lesson of every other course under way, newest first, with its kind and place in the course. */
function UpNextQueue({ entries, catalog, loading, error, retry }: { entries: CourseEntry[]; catalog: Catalog | undefined; loading: boolean; error: boolean; retry: () => void }) {
	const items = [...entries].sort((a, b) => b.lastStudiedAt - a.lastStudiedAt).slice(0, 5);
	if (items.length === 0 && !loading && !error) return null;
	return (
		<section aria-labelledby="up-next-heading" className="flex min-w-0 flex-col gap-2.5">
			<div className="flex items-center gap-2.5">
				<h2 id="up-next-heading" className="text-base font-semibold">{tr('Up next', 'A seguir')}</h2>
				<Link to="/library?filter=in_progress" className="ml-auto text-sm text-muted-foreground hover:text-foreground hover:underline">{tr('All in progress', 'Todos em andamento')}</Link>
			</div>
			{items.length === 0 && loading ? (
				<p role="status" className="text-sm text-muted-foreground">{tr('Loading your next lessons…', 'Carregando suas próximas aulas…')}</p>
			) : items.length === 0 && error ? (
				<QueryFailure message={tr('Could not load your recent lessons.', 'Não foi possível carregar suas aulas recentes.')} retry={retry} />
			) : (
				<ol className="overflow-hidden rounded-[var(--radius-lg)] border border-[var(--study-rule)] bg-card">
					{items.map((entry) => {
						const lesson = findLessonNode(entry.course, entry.next!.path);
						const number = lessonLabels(entry.course.children).get(entry.next!.path);
						const duration = lesson ? lessonDurationSeconds(lesson) : null;
						const pages = lesson && duration === null ? lessonPageCount(lesson) : null;
						return (
							<li key={entry.courseId}>
								<Link to={routerPath(href('course', entry.courseId, entry.next!.path))} className="flex min-h-[53px] items-center gap-3 border-b border-[var(--study-rule)] px-4 py-2 last:border-b-0 hover:bg-[var(--sheet-soft)] focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
									<span aria-hidden="true" className={`cover-plate cover-g${coverIndex(entry.courseId, entry.course.title)} h-7 w-1 shrink-0 rounded-sm shadow-none`} />
									<span className="flex min-w-0 flex-1 flex-col leading-tight">
										<span className="truncate font-medium">{displayLessonTitle(entry.next!.title, findLessonLocation(catalog ?? null, lesson ? lessonMediaId(lesson) : null)?.moduleTitle)}</span>
										<span className="truncate text-xs text-muted-foreground">{entry.course.title}{number && <> · <span className="font-mono">{number}</span></>}</span>
									</span>
									{lesson && <span className="shrink-0 text-xs text-muted-foreground">{duration ? <span className="font-mono tabular-nums">{formatDuration(duration)}</span> : pages ? <span className="font-mono tabular-nums">{pages} p.</span> : lessonKindLabel(lesson)}</span>}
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
	const bookmarks = useQuery({ queryKey: ['bookmarks', 'all'], enabled: studySyncSupported, queryFn: () => transport.listBookmarks() });
	const annotations = useQuery({ queryKey: ['pdf-annotations', 'all'], enabled: studySyncSupported, queryFn: () => transport.listPdfAnnotations() });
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
	].sort((a, b) => b.at - a.at).slice(0, 5);
	const starred = mediaIds.map((id) => findLessonLocation(catalog ?? null, id)).filter((location): location is LessonLocation => location !== null && !unified.some((item) => item.location.lesson.path === location.lesson.path)).slice(0, 5 - unified.length);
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
	const chip = 'font-mono text-ink-blue-text tabular-nums';
	const row = 'flex gap-2.5 px-4 py-2.5 hover:bg-[var(--sheet-soft)] focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none';
	return (
		<section aria-labelledby="bookmarks-heading" className="flex min-w-0 flex-col gap-2.5">
			<div className="flex items-center">
				<h2 id="bookmarks-heading" className="text-base font-semibold">{tr('Your bookmarks', 'Seus marcadores')}</h2>
				<Link to="/notes" className="ml-auto text-sm text-muted-foreground hover:text-foreground hover:underline">{tr('See notes', 'Ver notas')}</Link>
			</div>
			{pending && !hasMarks ? (
				<p role="status" className="text-sm text-muted-foreground">{tr('Loading your bookmarks…', 'Carregando seus marcadores…')}</p>
			) : failed && !hasMarks ? (
				<QueryFailure message={tr('Could not load your bookmarks.', 'Não foi possível carregar seus marcadores.')} retry={retry} />
			) : (
				<ul className="rounded-[var(--radius-lg)] border border-[var(--study-rule)] bg-card py-1.5">
					{unified.map((item) => (
						<li key={item.key}>
							<Link to={routerPath(href('course', item.location.courseId, item.location.lesson.path, item.position))} className={row}>
								{item.kind === 'bookmark' ? <Bookmark className="mt-0.5 size-[18px] shrink-0 text-ink-blue" aria-hidden="true" /> : <PenLine className="mt-0.5 size-[18px] shrink-0 text-ink-blue" aria-hidden="true" />}
								<span className="flex min-w-0 flex-1 flex-col leading-snug">
									<span className="line-clamp-2 font-reading text-sm wrap-anywhere">{item.text}</span>
									<span className="truncate text-xs text-muted-foreground">{item.kind === 'note' ? tr('Note', 'Nota') : item.kind === 'bookmark' ? tr('Timestamp', 'Marcador') : tr('Highlight', 'Destaque')} · {item.location.courseTitle}{labelOf(item.location) && <> {labelOf(item.location)}</>} · <span className={chip}>{item.positionLabel}</span></span>
								</span>
							</Link>
						</li>
					))}
					{starred.map((location) => (
						<li key={`${location.courseId}/${location.lesson.path}`}>
							<Link to={routerPath(href('course', location.courseId, location.lesson.path))} className={row}>
								<Bookmark className="mt-0.5 size-[18px] shrink-0 text-ink-blue" aria-hidden="true" />
								<span className="flex min-w-0 flex-1 flex-col leading-snug">
									<span className="truncate font-reading text-sm">{location.lesson.title}</span>
									<span className="truncate text-xs text-muted-foreground">{tr('Starred', 'Favorita')} · {location.courseTitle}{labelOf(location) && <> {labelOf(location)}</>}</span>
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
function ShelfPreview({ entries, profile, total, activeId, resumeCourseId }: { entries: CourseEntry[]; profile: string; total: number; activeId: string | null; resumeCourseId: string | null }) {
	const tabs = [
		{ key: 'in_progress', label: tr('In progress', 'Em andamento'), pick: (entry: CourseEntry) => entry.status === 'in_progress' },
		{ key: 'favorites', label: tr('Favorites', 'Favoritos'), pick: (entry: CourseEntry) => entry.favorite },
		{ key: 'all', label: tr('All', 'Todos'), pick: () => true }
	] as const;
	const inProgress = entries.filter((entry) => entry.status === 'in_progress');
	const onlyResumeInProgress = inProgress.length === 1 && inProgress[0].courseId === resumeCourseId;
	const [selectedTab, setSelectedTab] = useState<(typeof tabs)[number]['key'] | null>(null);
	const tab = selectedTab ?? (onlyResumeInProgress ? null : (inProgress.length > 0 ? 'in_progress' : 'all'));
	const shown = entries.filter((entry) => tabs.find((item) => item.key === (tab ?? 'all'))!.pick(entry) && !(tab === null && onlyResumeInProgress && entry.courseId === resumeCourseId)).sort((a, b) => b.lastStudiedAt - a.lastStudiedAt).slice(0, 6);
	return (
		<section aria-labelledby="shelf-heading" className="flex min-w-0 flex-col gap-3.5">
			<div className="flex flex-wrap items-center gap-3">
				<h2 id="shelf-heading" className="text-base font-semibold">{tr('On the shelf', 'Na estante')}</h2>
				<div role="group" aria-label={tr('Shelf', 'Estante')} className="flex gap-0.5 rounded-lg bg-[var(--segment)] p-0.5">
					{tabs.map((item) => (
						<button key={item.key} type="button" aria-pressed={tab === item.key} onClick={() => setSelectedTab(item.key)} className="h-7 rounded-md px-2.5 text-[13px] font-medium text-muted-foreground aria-pressed:bg-card aria-pressed:text-foreground aria-pressed:shadow-[0_1px_2px_rgb(25_29_26/0.12)] focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">{item.label}</button>
					))}
				</div>
				<Link to="/library" className="ml-auto text-sm text-muted-foreground hover:text-foreground hover:underline">{tr(`Full library · ${total}`, `Biblioteca completa · ${total}`)}</Link>
			</div>
			{shown.length === 0 ? (
				tab !== null && <p className="text-sm text-muted-foreground">{tab === 'favorites' ? tr('Star a course to keep it here.', 'Marque um curso com estrela para mantê-lo aqui.') : tr('Nothing here yet.', 'Nada aqui ainda.')}</p>
			) : (
				<ul className="grid grid-cols-3 gap-5 sm:grid-cols-6">
					{shown.map((entry) => {
						const percent = entry.total ? Math.round((entry.done / entry.total) * 100) : 0;
						return (
							<li key={entry.courseId} className="min-w-0">
								<Link to={routerPath(href('course', entry.courseId))} className="flex flex-col gap-2 rounded-md focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
									<CourseCover course={entry.course} profile={profile} ribbon={entry.courseId === activeId} total={entry.total} className="book-cover w-full" />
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
		<div role="group" aria-label={tr('Show', 'Mostrar')} className="flex flex-wrap gap-0.5 rounded-[9px] bg-[var(--segment)] p-[3px] lg:shrink-0 lg:flex-nowrap">
			{options.map(({ value, label }) => (
				<button
					key={value}
					type="button"
					aria-pressed={filter === value}
					onClick={() => onFilter(value)}
					className={cn(
						'inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1.5 rounded-md px-2.5 text-[13px] font-medium whitespace-nowrap transition-colors duration-150 sm:h-[30px] sm:min-h-0 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
						filter === value ? 'bg-card text-foreground shadow-[0_1px_2px_rgb(25_29_26/0.12)]' : 'text-muted-foreground hover:text-foreground'
					)}
				>
					{label}
					<span className="font-mono text-[11px] font-normal text-muted-foreground tabular-nums">{counts[value]}</span>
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

/** The next unfinished lesson: the course is the headline, the lesson says where to pick up. */
function ResumeCard({ next, profile }: { next: UpNext; profile: string }) {
	const { courseId, course, lesson, title, index, lessons, done, position } = next;
	const percent = lessons.length ? Math.round((done / lessons.length) * 100) : 0;
	const pdf = Boolean(lessonPdfId(lesson));
	return (
		<section aria-label={tr('Continue learning', 'Continuar estudando')} className="min-w-0 overflow-hidden rounded-[var(--radius-xl)] border border-[var(--study-rule)] bg-card">
			<div className="relative">
				<CourseCover course={course} profile={profile} eager ribbon total={Math.max(lessons.length, done + 1)} className="h-[150px] aspect-auto w-full rounded-none ring-0" />
				<Link to={routerPath(href('course', courseId))} aria-label={tr('Open course', 'Abrir curso')} className="absolute inset-0 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none focus-visible:ring-inset" />
			</div>
			<div className="flex flex-col gap-2.5 px-4 py-3.5">
				<h2 className="font-reading text-lg leading-snug font-normal wrap-anywhere">{displayLessonTitle(title)}</h2>
				<p className="text-[13px] text-[var(--ink-blue-text)]">
	{lessonKindLabel(lesson)} · {position
		? <>{pdf ? tr('stopped on page ', 'parou na página ') : tr('stopped at ', 'parou em ')}<span className="font-mono tabular-nums">{pdf ? position : formatDuration(position)}</span></>
		: tr(`Lesson ${index + 1} of ${lessons.length}`, `Aula ${index + 1} de ${lessons.length}`)}
</p>
				<div role="img" aria-label={tr(`${done} of ${lessons.length} lessons · ${percent}%`, `${done} de ${lessons.length} aulas · ${percent}%`)} className="h-0.5 bg-border"><i className="block h-full bg-ink-blue" style={{ width: `${percent}%` }} /></div>
				<Link to={routerPath(href('course', courseId, lesson.path, position))} className={cn(buttonVariants({ size: 'lg' }), 'w-full text-[15px]')}>{resumeLabel(next)}</Link>
			</div>
		</section>
	);
}

/** Phone tiles (Mobile board): cards to review today and study time this week, each a link to its page. */
function PhoneStats({ rewards }: { rewards: RewardSummary | undefined }) {
	const due = useQuery({ queryKey: ['flashcards', 'due'], enabled: studySyncSupported, queryFn: () => transport.dueFlashcardCount() });
	const focus = useQuery({ queryKey: ['focus-summary'], enabled: studySyncSupported, queryFn: () => transport.focusSummary() });
	if (!studySyncSupported) return null;
	const cards = due.data ?? 0;
	const minutes = focus.data?.weekMinutes ?? 0;
	const goal = rewards && rewards.weeklyGoal > 0 ? Math.min(1, (rewards.study?.weekActiveDays ?? 0) / rewards.weeklyGoal) : 0;
	const tile = 'flex min-w-0 flex-col rounded-[var(--radius-xl)] border border-[var(--study-rule)] bg-card p-3.5 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none';
	return (
		<div className="grid grid-cols-2 gap-2.5">
			<Link to="/review" className={tile}>
				<span className="text-xs text-muted-foreground">{tr('Review', 'Revisão')}</span>
				<span className="mt-1 font-mono text-2xl tabular-nums">{cards}</span>
				<span className={cn('text-xs', cards > 0 ? 'text-[var(--due-text)]' : 'text-muted-foreground')}>{tr(cards === 1 ? 'card today' : 'cards today', cards === 1 ? 'cartão hoje' : 'cartões hoje')}</span>
			</Link>
			<Link to="/progress" className={tile}>
				<span className="text-xs text-muted-foreground">{tr('Week', 'Semana')}</span>
				<span className="mt-1 font-mono text-2xl tabular-nums">{Math.floor(minutes / 60)} h {String(Math.round(minutes % 60)).padStart(2, '0')}</span>
				<span aria-hidden="true" className="mt-2 h-0.5 bg-border"><i className="block h-full bg-primary" style={{ width: `${Math.round(goal * 100)}%` }} /></span>
			</Link>
		</div>
	);
}

/** Desktop lead: one "Continuar" sheet (cover with the blue ribbon, lesson in the serif, where you stopped) and the lessons after it. */
function WideResume({ next, catalog, profile }: { next: UpNext; catalog: Catalog | undefined; profile: string }) {
	const { courseId, course, lesson, title, index, lessons, done, position } = next;
	const pdf = Boolean(lessonPdfId(lesson));
	const percent = lessons.length ? Math.round((done / lessons.length) * 100) : 0;
	const after = lessons.slice(index + 1, index + 5);
const labels = lessonLabels(course.children);
// "módulo 3 · 3 de 7": where this lesson sits in its module, when the course has modules.
const [moduleNo, inModule] = (labels.get(lesson.path) ?? '').split('.');
const moduleNode = inModule ? course.children[Number(moduleNo) - 1] : undefined;
const moduleTotal = moduleNode ? Math.max(Number(inModule) || 0, [...labels.keys()].filter((p) => (labels.get(p) ?? '').startsWith(`${moduleNo}.`)).length) : 0;
const place = moduleNode ? tr(`module ${moduleNo} · ${inModule} of ${moduleTotal}`, `módulo ${moduleNo} · ${inModule} de ${moduleTotal}`) : tr(`${index + 1} of ${lessons.length}`, `${index + 1} de ${lessons.length}`);
	return (
		<section aria-label={tr('Continue learning', 'Continuar estudando')} className="grid min-w-0 grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)] overflow-hidden rounded-[var(--radius-lg)] border border-[var(--study-rule)] bg-card">
			<div className="flex min-w-0 gap-6 border-r border-[var(--study-rule)] p-6">
				<CourseCover course={course} profile={profile} eager ribbon total={Math.max(lessons.length, done + 1)} className="book-cover w-32 shrink-0 self-start" />
				<div className="flex min-w-0 flex-1 flex-col gap-2">
					<h2 className="text-[13px] font-medium text-muted-foreground wrap-anywhere">{tr(`Continue · ${course.title}`, `Continuar · ${course.title}`)}</h2>
					<p className="font-reading text-2xl leading-tight font-medium tracking-tight wrap-anywhere">{title}</p>
					<p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground tabular-nums">
						{pdf ? <FileText className="size-[18px]" aria-hidden="true" /> : <Video className="size-[18px]" aria-hidden="true" />}
						<span>{lessonKindLabel(lesson)}</span>
						<span aria-hidden="true">·</span>
						<span>{tr(`Lesson ${index + 1} of ${lessons.length}`, `Aula ${index + 1} de ${lessons.length}`)}</span>
						{position ? <><span aria-hidden="true">·</span><span>{pdf ? tr('stopped on page', 'parou na página') : tr('stopped at', 'parou em')} <span className="font-mono font-medium text-ink-blue">{pdf ? position : formatDuration(position)}</span></span></> : null}
					</p>
					<div role="progressbar" aria-label={tr(`${done} of ${lessons.length} lessons`, `${done} de ${lessons.length} aulas`)} aria-valuemin={0} aria-valuemax={lessons.length} aria-valuenow={done} className="mt-2 mb-1 h-1 w-full overflow-hidden rounded-full bg-[var(--segment)]">
						<div className="h-full rounded-full bg-ink-blue" style={{ width: `${percent}%` }} />
					</div>
					<div className="mt-auto flex flex-wrap items-center gap-2">
						<Link to={routerPath(href('course', courseId, lesson.path, position))} className={buttonVariants()}>
							<Play data-icon="inline-start" className="fill-current" aria-hidden="true" />{resumeLabel(next)}
						</Link>
						<Link to={routerPath(href('course', courseId))} className={buttonVariants({ variant: 'outline' })}>{tr('Open course', 'Abrir curso')}</Link>
					</div>
				</div>
			</div>
			<div className="flex min-w-0 flex-col gap-1 bg-[var(--sheet-soft)] px-6 py-5">
				<h3 className="mb-1.5 flex text-[13px] font-medium text-muted-foreground">{tr('After this one', 'Depois desta')}<span className="ml-auto font-mono tabular-nums">{place}</span></h3>
				{after.length === 0 ? <p className="text-sm text-muted-foreground">{tr('This is the last lesson of the course.', 'Esta é a última aula do curso.')}</p> : (
					<ol>
						{after.map((item, offset) => {
							const media = [...item.files, ...item.looseFiles].find((file) => file.kind === 'media' && file.mediaId);
							const label = displayLessonTitle(item.title, findLessonLocation(catalog ?? null, media?.mediaId ?? null)?.moduleTitle);
							const itemDuration = lessonDurationSeconds(item);
							const itemPages = itemDuration === null ? lessonPageCount(item) : null;
							return (
								<li key={item.path}>
									<Link to={routerPath(href('course', courseId, item.path))} className="flex min-h-[34px] items-baseline text-sm hover:text-ink-blue focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
										<span aria-hidden="true" className="w-[34px] shrink-0 font-mono text-muted-foreground">{labels.get(item.path) ?? index + offset + 2}</span>
<span className="min-w-0 truncate">{label}</span>
<span aria-hidden="true" className="dot-leader" />
<span className="shrink-0 text-xs text-muted-foreground">{itemDuration ? <span className="font-mono tabular-nums">{formatDuration(itemDuration)}</span> : itemPages ? <span className="font-mono tabular-nums">{itemPages} p.</span> : lessonKindLabel(item)}</span>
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

function LibrarySkeleton() {
	return (
		<div role="status" className="flex flex-col gap-4">
			<span className="sr-only">{tr('Loading your courses…', 'Carregando seus cursos…')}</span>
			<div aria-hidden="true" className="flex flex-col gap-4 motion-safe:animate-pulse">
				<div className="h-44 rounded-[var(--radius-xl)] bg-muted" />
				<div className="h-11 rounded-lg bg-muted" />
				<div className="grid grid-cols-2 gap-3 sm:grid-cols-[repeat(auto-fill,minmax(12.5rem,1fr))] sm:gap-4">
					{Array.from({ length: 6 }, (_, index) => <div key={index} className="flex flex-col gap-2"><div className="aspect-[5/7] rounded-[var(--radius-lg)] bg-[var(--segment)]" /><div className="h-3 w-3/4 rounded-md bg-[var(--segment)]" /><div className="h-3 w-1/2 rounded-md bg-[var(--segment)]" /></div>)}
				</div>
			</div>
		</div>
	);
}

function CourseList({ batchKey, entries, profile, canManage, activeId, variant, className }: {
	batchKey: string;
	entries: CourseEntry[];
	profile: string;
	canManage: boolean;
	activeId: string | null;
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
				{entries.slice(0, limit).map((entry) => <CourseCard key={entry.courseId} entry={entry} profile={profile} canManage={canManage} variant={variant} active={entry.courseId === activeId} />)}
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
function Shelf({ resultsKey, entries, profile, canManage, activeId }: { resultsKey: string; entries: CourseEntry[]; profile: string; canManage: boolean; activeId: string | null }) {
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
						<CourseList batchKey={`${resultsKey}:${status}`} entries={items} profile={profile} canManage={canManage} activeId={activeId} variant="shelf" className="grid grid-cols-2 gap-x-4 gap-y-7 sm:grid-cols-[repeat(auto-fill,minmax(11.5rem,1fr))] sm:gap-x-6" />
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
		<div className="study-surface flex flex-col items-start gap-2 p-5 sm:p-6">
			<h3 className="text-base font-semibold">{title}</h3>
			<p className="text-sm text-muted-foreground">{hint}</p>
			<Button variant="outline" className="mt-1" onClick={onClear}>{filter === 'all' ? tr('Clear filters and search', 'Limpar filtros e busca') : tr('Show all courses', 'Mostrar todos os cursos')}</Button>
		</div>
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
		<div className={cn('flex min-w-0 flex-wrap items-center gap-2 lg:contents', props.categories.length <= 1 && 'max-sm:hidden')}>
			{props.categories.length > 1 && (
				<Select items={categoryItems} value={props.category} onValueChange={(value) => props.onCategory(value ?? null)}>
					<SelectTrigger aria-label={tr('Category', 'Categoria')} className="h-9 max-w-full shrink-0 pointer-coarse:h-11 max-lg:min-w-32 max-lg:flex-1">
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
				<SelectTrigger aria-label={tr('Sort', 'Ordenar')} className="h-9 max-w-full shrink-0 pointer-coarse:h-11 max-lg:min-w-20 max-lg:flex-1">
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
className="shrink-0 gap-0.5 rounded-[9px] bg-[var(--segment)] p-[3px] lg:ml-auto"
>
				{views.map(([value, label, Icon]) => (
<ToggleGroupItem key={value} value={value} aria-label={label} title={label} className="h-[30px] min-h-0 min-w-8 !rounded-md px-2 pointer-coarse:h-11 pointer-coarse:min-w-11 aria-pressed:bg-card aria-pressed:font-normal aria-pressed:text-foreground aria-pressed:shadow-[0_1px_2px_rgb(25_29_26/0.12)] hover:bg-transparent aria-pressed:hover:bg-card">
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

/** Admin actions: refresh and import, always visible. */
export function LibraryActions({ onMessage, onDiscovered, empty = false, admin = true, phoneMenu }: { onMessage: (message: string) => void; onDiscovered?: (items: DiscoveredCourse[]) => void; /** First run: import leads, refresh becomes a quiet outline button. */ empty?: boolean; /** Not an admin: only the phone menu shows. */ admin?: boolean; /** Sort and view items for the phone menu; the buttons below collapse into it. */ phoneMenu?: ReactNode }) {
	const rescan = useRescan();
	const importCourse = useImportCourse();
	const navigate = useNavigate();
	const location = useLocation();
	const [importOpen, setImportOpen] = useState(false);
	const [importPath, setImportPath] = useState('');
	const [importCategory, setImportCategory] = useState('');
	const [importError, setImportError] = useState('');
	const derivedFolderName = importPath.trim().replace(/[\\/]+$/, '').split(/[\\/]/).filter(Boolean).pop() ?? '';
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
				if (importCategory.trim() && derivedFolderName) {
					setCourseCategory(derivedFolderName, importCategory.trim(), safeStorage());
				}
				onMessage(tr('Course imported. Existing files are read in place; unsupported files are skipped without changing your folder.', 'Curso importado. Os arquivos são lidos no lugar; arquivos não suportados são ignorados sem alterar sua pasta.'));
				setImportOpen(false);
				setImportPath('');
				setImportCategory('');
				if (location.pathname !== '/library') navigate('/');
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
{phoneMenu && (
<PhoneLibraryMenu>
{admin && <DropdownMenuItem disabled={rescan.isPending} onClick={refresh}><RefreshCw aria-hidden="true" />{tr('Refresh courses', 'Atualizar cursos')}</DropdownMenuItem>}
{admin && <DropdownMenuItem disabled={importCourse.isPending} onClick={startImport}><Plus aria-hidden="true" />{importLabel}</DropdownMenuItem>}
{admin && <DropdownMenuSeparator />}
{phoneMenu}
</PhoneLibraryMenu>
)}
{admin && <div className={cn('flex items-center gap-2', phoneMenu && 'max-sm:hidden')}>
{empty ? <>
				<Button aria-label={importLabel} className="px-3 sm:px-4" disabled={importCourse.isPending} aria-haspopup={transportKind === 'http' ? 'dialog' : undefined} onClick={startImport}>
				<Plus />
					<span>{importLabel}</span>
			</Button>
				<Button variant="outline" aria-label={tr('Refresh courses', 'Atualizar cursos')} className="min-w-11 px-3 sm:px-3.5" disabled={rescan.isPending} onClick={refresh}>
				<RefreshCw className={cn(rescan.isPending && 'motion-safe:animate-spin')} />
				<span className="max-sm:sr-only" aria-hidden="true">{tr('Refresh', 'Atualizar')}</span>
			</Button>
			</> : <>
			<Button variant="outline" aria-label={tr('Refresh courses', 'Atualizar cursos')} className="min-w-11 px-3 sm:px-3.5" disabled={rescan.isPending} onClick={refresh}>
				<RefreshCw className={cn(rescan.isPending && 'motion-safe:animate-spin')} />
				<span className="max-sm:sr-only" aria-hidden="true">{tr('Refresh', 'Atualizar')}</span>
			</Button>
			<Button aria-label={importLabel} className="px-3 sm:px-4" disabled={importCourse.isPending} aria-haspopup={transportKind === 'http' ? 'dialog' : undefined} onClick={startImport}>
				<Plus />
					<span>{importLabel}</span>
			</Button>
</>}
</div>}
<Dialog open={importOpen} onOpenChange={(open) => { setImportOpen(open); if (!open) { setImportError(''); importCourse.reset(); } }}>
				<DialogContent className="sm:max-w-lg">
					<DialogHeader>
						<DialogTitle>{tr('Import a course', 'Importar um curso')}</DialogTitle>
						<DialogDescription>{tr('Choose a folder for this course. Your files are never moved, renamed or changed.', 'Escolha a pasta do curso. Seus arquivos não serão movidos, renomeados nem alterados.')}</DialogDescription>
					</DialogHeader>
					<form onSubmit={submit} className="space-y-4">
						<div className="space-y-2">
							<Label htmlFor="import-path">{tr('Course folder on the server', 'Pasta do curso no servidor')}</Label>
							<Input id="import-path" value={importPath} onChange={(event) => { setImportPath(event.target.value); setImportError(''); }} placeholder="/courses/rust-from-zero" required autoComplete="off" spellCheck={false} aria-describedby="import-help import-error" aria-invalid={importError ? true : undefined} />
							<p id="import-help" className="text-sm text-muted-foreground">{tr('Type a path the server can read. The course name is taken from the folder name.', 'Digite um caminho que o servidor consiga ler. O nome do curso vem do nome da pasta.')}</p>
							<p id="import-error" role="alert" className="text-sm font-medium text-destructive empty:hidden">{importError}</p>
						</div>
						{derivedFolderName && (
							<div className="rounded-lg border border-border bg-[var(--sheet-soft)] px-3.5 py-2.5 text-sm">
								<p className="font-medium text-foreground">{derivedFolderName}</p>
								<p className="mt-0.5 text-xs text-muted-foreground">{tr('Read in place; files are never copied or renamed.', 'Lido no lugar; os arquivos nunca são copiados nem renomeados.')}</p>
							</div>
						)}
						<div className="space-y-1.5">
							<Label htmlFor="import-category">{tr('Category (optional)', 'Categoria (opcional)')}</Label>
							<Input id="import-category" value={importCategory} onChange={(event) => setImportCategory(event.target.value)} placeholder={tr('e.g. Technology, Design, Data', 'ex.: Tecnologia, Design, Dados')} maxLength={40} />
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
