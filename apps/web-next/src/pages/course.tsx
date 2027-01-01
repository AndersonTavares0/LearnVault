import { Download, FileText, ListTree, Pencil, Play, Search, Star, TriangleAlert } from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { CourseManagement } from '@/components/course-management';
import { ClothCard } from '@/components/course-cover';
import { Curriculum, lessonKindLabel, lessonLabels, lessonMediaId } from '@/components/curriculum';
import { Markdown } from '@/components/markdown';
import { Materials } from '@/components/materials';
import { STAGE_CHIP, plainCardText, stageName } from '@/components/card-table';
import { QueryFailure } from '@/components/query-failure';
import { showToast } from '@/components/ui/toaster';
import { summarizeMaterials } from '@/lib/materials';
import { NoteEditor } from '@/components/note-editor';
import { useDraft } from '@/components/player/study-drafts';
import { OptionSelect } from '@/components/option-select';
import { Button, buttonVariants } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useLocale } from '@/hooks/use-locale';
import { usePageTitle } from '@/hooks/use-page-title';
import { useStore } from '@/hooks/use-store';
import { collectMaterials, countCatalogNode, displayLessonTitle, formatCount, formatTotalDuration, isLessonMissing, nodeDurationSeconds, playableLessons } from '@/lib/catalog';
import { courseCategoriesStore, resolveCourseCategory } from '@/lib/course-categories';
import { tr } from '@/lib/i18n';
import { buildLibrary } from '@/lib/library';
import { plainTextMarkdown } from '@/lib/markdown';
import { cardStage } from '@/lib/cards';
import { formatNotePosition } from '@/lib/notes-export';
import { findLessonPdf, isPdf } from '@/lib/pdf';
import { isTextFile } from '@/lib/text-lesson';
import { formatDuration, studySyncSupported } from '@/lib/player';
import { findCourse, findLessonLocation, href } from '@/lib/router';
import { normalizeForSearch } from '@/lib/search';
import { transport, transportKind, type Catalog, type CatalogNode, type CatalogScanStatus, type FileEntry, type Flashcard } from '@/lib/transport';
import { cn } from '@/lib/utils';
import { pages } from '@/app/pages';
import { isStudyStateTruncated, keys, useCatalog, useFavorites, useFlashcards, useNotes, useRecent, useSession, useSetCourseOrder, useSetLessonsCompleted, useToggleCourseFavorite } from '@/app/data';
import { safeStorage } from '@/app/preferences';
import { playerPreferencesScope, readPlayerPreferences, writePlayerPreferences } from '@/lib/player-preferences';
import { flushDeletes, pendingDeletes } from '@/lib/undo';
import { useMutation, useQueryClient } from '@tanstack/react-query';

const path = (hash: string) => hash.replace(/^#/, '');
const TABS = ['content', 'overview', 'materials', 'notes', 'cards'] as const;
const quietLink = 'inline-flex min-h-8 items-center rounded-sm underline decoration-[var(--border-strong)] underline-offset-4 touch:min-h-11 hover:text-foreground hover:decoration-current focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none';

/**
 * PDFs kept loose in the course or in its modules: no lesson holds them, so the course page
 * links each one to the reader. Other loose files stay in the Materials tab as downloads.
 */
/** Lesson nodes that hold a readable text or PDF file even without video/audio. */
function readableLessonNodes(node: CatalogNode): CatalogNode[] {
	const list: CatalogNode[] = [];
	const walk = (current: CatalogNode) => {
		if (current.role === 'lesson') {
			const files = [...current.files, ...current.looseFiles];
			if (files.some((file) => (isTextFile(file) || isPdf(file)) && file.availability?.trim().toLowerCase() !== 'missing')) list.push(current);
			return;
		}
		current.children.forEach(walk);
	};
	walk(node);
	return list;
}
function loosePdfs(node: CatalogNode): FileEntry[] {
	const files: FileEntry[] = [];
	const walk = (current: CatalogNode) => {
		for (const file of current.looseFiles) {
			if (isPdf(file) && file.mediaId && file.availability?.trim().toLowerCase() !== 'missing') files.push(file);
		}
		current.children.forEach(walk);
	};
	walk(node);
	return files;
}

export function CourseRoute() {
	useLocale();
	const { courseId = '', '*': lessonPath } = useParams();
	const catalog = useCatalog();
	if (catalog.isPending && !catalog.data) return <CourseSkeleton />;
	const course = findCourse(catalog.data ?? null, courseId);
	if (catalog.isError && !course) return <QueryFailure page message={tr('Could not load the course.', 'Não foi possível carregar o curso.')} retry={() => void catalog.refetch()} />;
	if (!course) return <NotFound />;
	if (lessonPath) return <pages.lesson key={courseId} course={course} courseId={courseId} lessonPath={lessonPath} />;
	return <CourseOverview course={course} courseId={courseId} />;
}

/** The shape of the page to come: the cloth, the tabs, the modules. */
function CourseSkeleton() {
	const bar = 'rounded-md bg-[var(--segment)]';
	return (
		<div role="status">
			<span className="sr-only">{tr('Loading course…', 'Carregando curso…')}</span>
			<div aria-hidden="true" className="flex flex-col gap-6 motion-safe:animate-pulse">
				<div className={cn(bar, 'h-80 rounded-[var(--radius-xl)]')} />
				<div className={cn(bar, 'h-5 w-72 max-w-full')} />
				{Array.from({ length: 5 }, (_, index) => <div key={index} className={cn(bar, 'h-4 w-1/2')} />)}
			</div>
		</div>
	);
}

function CourseScanNotice({ status }: { status: Exclude<CatalogScanStatus, 'complete'> }) {
	return (
		<div role="status" className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-border bg-card px-3.5 py-3 text-sm">
			<p className="min-w-0 flex-1 text-muted-foreground">
				{status === 'incomplete'
					? tr('The latest scan could not verify this course. Previously indexed lessons remain available.', 'A última indexação não conseguiu verificar este curso. As aulas já indexadas continuam disponíveis.')
					: tr('This course has not been indexed yet.', 'Este curso ainda não foi indexado.')}
			</p>
			<Link to="/library" state={{ focusIndexing: true }} className={buttonVariants({ variant: 'outline' })}>
				{transportKind === 'http'
					? tr('View indexing in Library', 'Ver indexação na Biblioteca')
					: tr('Open Library to refresh', 'Abrir a Biblioteca para atualizar')}
			</Link>
		</div>
	);
}

function NotFound() {
	const title = tr('Course not found', 'Curso não encontrado');
	usePageTitle(title);
	return (
		<div className="mx-auto flex w-full max-w-[28rem] flex-col items-center gap-3 py-12 text-center sm:py-16">
			<h1 className="font-heading text-[1.375rem] leading-tight font-medium text-balance">{title}</h1>
			<p className="text-sm leading-relaxed text-muted-foreground">{tr('It may have been removed from the library or you may not have access to it.', 'Ele pode ter sido removido da biblioteca ou você pode não ter acesso a ele.')}</p>
			<Link to="/library" className={cn(buttonVariants(), 'mt-2')}>{tr('Open the library', 'Abrir a biblioteca')}</Link>
		</div>
	);
}

function CourseOverview({ course, courseId }: { course: CatalogNode; courseId: string }) {
	usePageTitle(course.title);
	const navigate = useNavigate();
	const session = useSession();
	const catalog = useCatalog();
	const recent = useRecent();
	const favorites = useFavorites();
	const notes = useNotes();
	const toggleFavorite = useToggleCourseFavorite();
	const setCourseOrder = useSetCourseOrder();
	const batchComplete = useSetLessonsCompleted();
	const user = session.data?.user;
	const [signal, setSignal] = useState({ open: false, n: 0 });
	const [lessonQuery, setLessonQuery] = useState('');
	const [status, setStatus] = useState<LessonStatus>('all');
	const [reorderMode, setReorderMode] = useState(false);
	const client = useQueryClient();
	const [confirmReset, setConfirmReset] = useState(false);
	// The lesson stays set while the dialog closes, so its text does not vanish on the way out.
	const [earlierTo, setEarlierTo] = useState<string | null>(null);
	const [earlierCount, setEarlierCount] = useState(0);
	const [confirmEarlier, setConfirmEarlier] = useState(false);
	const [resetNotes, setResetNotes] = useState(false);
	const [resetCards, setResetCards] = useState(false);
	const [resettingExtra, setResettingExtra] = useState(false);
	const [resetError, setResetError] = useState<string | null>(null);
	const customCategories = useStore(courseCategoriesStore);
	const category = resolveCourseCategory(course, customCategories);

	const completed = useMemo(() => new Set((recent.data ?? []).filter((item) => item.completed).map((item) => item.mediaId)), [recent.data]);
	const favoriteMedia = useMemo(() => new Set(favorites.data?.mediaIds ?? []), [favorites.data]);
	const entry = useMemo(
		() => buildLibrary({ catalog: catalog.data, recent: recent.data ?? [], favoriteCourseIds: new Set(favorites.data?.courseIds ?? []) }).entries.find((item) => item.courseId === courseId),
		[catalog.data, recent.data, favorites.data, courseId]
	);
	const lastStudied = (recent.data ?? [])
		.filter((item) => item.completed || item.positionSeconds > 0)
		.map((item) => ({ item, location: findLessonLocation(catalog.data ?? null, item.mediaId) }))
		.find(({ location }) => location?.courseId === courseId);
	const counts = countCatalogNode(course);
	const materials = collectMaterials(course);
	const documents = loosePdfs(course);
	const readableLessons = useMemo(() => readableLessonNodes(course), [course]);
	// Files keep their folder in the path; grouping restores the reading list's own structure.
	const documentGroups = useMemo(() => {
		const groups = new Map<string, FileEntry[]>();
		for (const file of documents) {
			const folder = file.path.includes('/') ? file.path.slice(0, file.path.lastIndexOf('/')) : '';
			const list = groups.get(folder);
			if (list) list.push(file);
			else groups.set(folder, [file]);
		}
		return [...groups];
	}, [documents]);
	// A course made only of PDFs is a reading list, not a broken course: no notice, no empty map,
	// and the documents become the primary content.
	const readingOnly = counts.lessons === 0 && documents.length > 0;
	// A material beside the course (a syllabus, a guide) is normal and already in Materials, so it is no warning.
	const needsIndexing = course.scanStatus === 'not_started';
	const scanIncomplete = course.scanStatus === 'incomplete';
	const scanUnverified = needsIndexing || scanIncomplete;
	const concerns = (course.structure?.concerns ?? []).filter((concern) => concern !== 'loose_materials' && concern !== 'lessons_without_numbering' && (!scanUnverified || concern !== 'no_lessons') && (readableLessons.length === 0 || concern !== 'no_lessons'));
	const resumeAt = lastStudied && !lastStudied.item.completed ? lastStudied.item.positionSeconds : null;
	// One segment per playable lesson, in course order. The lesson to study next is the one with a saved
	// position, otherwise the first lesson not yet done after the last one studied. Done lessons never are.
	const lessons = useMemo(() => playableLessons(course), [course]);
	const isDone = (node: CatalogNode) => completed.has(lessonMediaId(node) ?? '');
	const courseProgressItems = useMemo(
		() => (recent.data ?? []).filter((item) => findLessonLocation(catalog.data ?? null, item.mediaId)?.courseId === courseId),
		[recent.data, catalog.data, courseId]
	);
	const doneMediaIds = useMemo(
		() => [...new Set([...lessons.map((node) => lessonMediaId(node)).filter((id): id is string => Boolean(id && completed.has(id))), ...courseProgressItems.filter((item) => item.completed).map((item) => item.mediaId)])],
		[lessons, completed, courseProgressItems]
	);
	const positionedMediaIds = useMemo(
		() => [...new Set(courseProgressItems.filter((item) => item.positionSeconds > 0).map((item) => item.mediaId))],
		[courseProgressItems]
	);
	const prefScope = playerPreferencesScope(transportKind, user?.userId);
	const courseTextPrefKeys = (() => {
		const prefs = readPlayerPreferences(safeStorage(), prefScope);
		return Object.entries(prefs.lessons).flatMap(([key, value]) => {
			if (!value.textPercent) return [];
			try {
				const parsed: unknown = JSON.parse(key);
				return Array.isArray(parsed) && parsed[0] === courseId ? [key] : [];
			} catch {
				return [];
			}
		});
	})();
	const hasResettableProgress = doneMediaIds.length > 0 || positionedMediaIds.length > 0 || courseTextPrefKeys.length > 0;
	const needle = normalizeForSearch(lessonQuery);
	const noteMedia = useMemo(() => {
		const counts = new Map<string, number>();
		for (const note of notes.data ?? []) counts.set(note.mediaId, (counts.get(note.mediaId) ?? 0) + 1);
		return counts;
	}, [notes.data]);
	const filtering = Boolean(needle) || status !== 'all';
	const started = useMemo(() => new Set((recent.data ?? []).filter((item) => !item.completed && item.positionSeconds > 0).map((item) => item.mediaId)), [recent.data]);
	const sets = useMemo((): FilterSets => ({ completed, favorites: favoriteMedia, notes: noteMedia, started }), [completed, favoriteMedia, noteMedia, started]);
	const filteredNodes = useMemo(
		() => filtering ? filterCurriculum(course.children, needle, status, sets) : course.children,
		[filtering, course.children, needle, status, sets]
	);
	const foundLessons = filtering ? countLessons(filteredNodes) : 0;
	const showCurriculum = course.children.length > 0 && !readingOnly;
	const canReorder = Boolean(user?.isAdmin && !course.remote);
	// Untouched courses (0% done and never opened) stay calm and unhighlighted until study begins.
	const hasStarted = Boolean(lastStudied) || lessons.some(isDone);
	const resumeLesson = resumeAt ? lastStudied?.location?.lesson ?? null : null;
	const lastIndex = lastStudied?.location ? lessons.findIndex((node) => node.path === lastStudied.location!.lesson.path) : -1;
	const currentPath = hasStarted ? (resumeLesson ?? lessons.slice(lastIndex + 1).find((node) => !isDone(node)) ?? lessons.find((node) => !isDone(node)))?.path ?? null : null;
	const countStatus = (id: LessonStatus) => countLessons(filterCurriculum(course.children, '', id, sets));
	const statusItems = ([
		['all', tr('All lessons', 'Todas as aulas')],
		['pending', tr('Incomplete', 'Incompletas')],
		['started', tr('In progress', 'Em andamento')],
		['done', tr('Completed', 'Concluídas')],
		['notes', tr('With notes', 'Com notas')],
		['favorites', tr('Favorites', 'Favoritas')],
		['missing', tr('Without media', 'Sem mídia')]
	] satisfies [LessonStatus, string][])
		.map(([value, label]) => ({ value, label, count: countStatus(value) }))
		.filter(({ value, count }) => value === 'all' || value === status || count > 0)
		.map(({ value, label, count }) => ({ value, label: `${label} (${count})` }));
	const doneLessons = lessons.filter(isDone).length;
	const isCourseComplete = lessons.length > 0 && doneLessons === lessons.length;
	const continuePath = isCourseComplete && !resumeLesson
		? (lessons[0]?.path ?? lastStudied?.location?.lesson.path ?? entry?.next?.path)
		: (currentPath ?? lastStudied?.location?.lesson.path ?? entry?.next?.path);
	const nextLessonIndex = lessons.findIndex((lesson) => lesson.path === continuePath);
	const nextLesson = lessons[nextLessonIndex];
	const nextLessonLocation = nextLesson ? findLessonLocation(catalog.data ?? null, lessonMediaId(nextLesson) ?? '') : null;
	const courseNotes = (notes.data ?? []).filter((note) => findLessonLocation(catalog.data ?? null, note.mediaId)?.courseId === courseId);
	const folderName = course.sourceFolder === 'library' ? tr('Main library', 'Biblioteca principal') : course.sourceFolder;
	const shownCategory = customCategories[course.courseId || course.path]?.trim() || (category && category.toLowerCase() !== 'library' && category !== folderName ? category : null);
	const numberLabel = (nextLesson && lessonLabels(course.children).get(nextLesson.path)) || '';
	const at = numberLabel ? ` ${numberLabel}` : '';
	const primaryLabel = resumeLesson && resumeAt
		? findLessonPdf(resumeLesson)
			? tr(`Resume${at} on page ${resumeAt}`, `Continuar${at} na página ${resumeAt}`)
			: tr(`Resume${at} at ${formatDuration(resumeAt)}`, `Continuar${at} de ${formatDuration(resumeAt)}`)
		: isCourseComplete
			? tr('Watch again', 'Rever o curso')
			: hasStarted ? tr(`Continue with${at || ' the course'}`, `Continuar com${at || ' o curso'}`) : tr('Start course', 'Começar curso');
	const missingLessons = counts.missingLessons;
	const totalDuration = useMemo(() => nodeDurationSeconds(course), [course]);
	// "Vídeo, PDF": the kinds of lesson this course holds, for the meta line.
	const kinds = [...new Set([...lessons.map(lessonKindLabel), ...(documents.length > 0 ? ['PDF'] : [])])].join(', ');
	const cards = useFlashcards('all');
	const courseCards = (cards.data ?? []).filter((card) => findLessonLocation(catalog.data ?? null, card.mediaId)?.courseId === courseId);
	const [now] = useState(() => Math.floor(Date.now() / 1000));
	const dueCards = courseCards.filter((card) => !card.suspended && card.nextDue <= now).length;
	const progressPercent = lessons.length > 0 ? Math.round((doneLessons / lessons.length) * 100) : 0;
	const [params, setParams] = useSearchParams();
	// The ribbon marks one book in the whole library: the course studied last.
	const latestStudied = (recent.data ?? []).find((item) => item.completed || item.positionSeconds > 0);
	const isLastStudied = Boolean(latestStudied && findLessonLocation(catalog.data ?? null, latestStudied.mediaId)?.courseId === courseId);
	const tab = TABS.find((id) => id === params.get('tab')) ?? 'content';
	const setTab = (next: string) => setParams(next === 'content' ? {} : { tab: next }, { replace: true });
	// Until the history arrives the page cannot tell a new course from one to resume, so it does not guess.
	const progressPending = studySyncSupported && recent.isPending;
	const progressUnknown = recent.isError && !recent.data;
	const favoritesUnknown = favorites.isError && !favorites.data;
	const stoppedHere = resumeLesson ? lastStudied!.location! : null;
	const target = stoppedHere ?? nextLessonLocation;
	const targetIntro = stoppedHere ? tr('You stopped in', 'Você parou em') : hasStarted ? tr('Next lesson', 'Próxima aula') : tr('First lesson', 'Primeira aula');
	const firstReadable = lessons.length === 0 ? readableLessons[0] ?? null : null;
	const facts = [
		counts.modules > 0 && formatCount(counts.modules, tr('module', 'módulo'), tr('modules', 'módulos')),
		(lessons.length > 0 ? lessons.length : readableLessons.length) > 0 && formatCount(lessons.length > 0 ? lessons.length : readableLessons.length, tr('lesson', 'aula'), tr('lessons', 'aulas')),
		totalDuration > 0 && formatTotalDuration(totalDuration),
		materials.length > 0 && formatCount(materials.length, tr('material', 'material'), tr('materials', 'materiais'))
	].filter(Boolean);
	const canBatchComplete = studySyncSupported && !filtering && recent.isSuccess && Boolean(recent.data) && !recent.isError && !isStudyStateTruncated(recent.data);
	// Unfinished lessons before each lesson, in course order.
	const earlierLessons = (path: string) => {
		const index = lessons.findIndex((item) => item.path === path);
		return lessons.slice(0, Math.max(0, index)).flatMap((item) => lessonMediaId(item) ?? []).filter((id) => !completed.has(id));
	};
	const firstOpen = lessons.findIndex((item) => { const id = lessonMediaId(item); return Boolean(id) && !completed.has(id!); });
	const earlierOpen = new Set(firstOpen < 0 ? [] : lessons.slice(firstOpen + 1).map((item) => item.path));
	const completeEarlier = () => {
		const mediaIds = earlierLessons(earlierTo!);
		setConfirmEarlier(false);
		batchComplete.mutate({ mediaIds, completed: true, elsewhere: true }, {
			onSuccess: () => showToast({
				text: tr(`${formatCount(mediaIds.length, 'lesson', 'lessons')} marked as completed`, `${formatCount(mediaIds.length, 'aula marcada como concluída', 'aulas marcadas como concluídas')}`),
				action: { label: tr('Undo', 'Desfazer'), onClick: () => batchComplete.mutate({ mediaIds, completed: false, elsewhere: true }) }
			})
		});
	};
	const clearFilters = () => { setLessonQuery(''); setStatus('all'); };
	const tabClass = 'h-11 flex-none rounded-none px-0.5 text-sm after:inset-x-0 after:-bottom-px after:rounded-none';
	return (
		<div className="flex flex-col gap-6">
			{catalog.isError && <QueryFailure message={tr('Could not refresh the course.', 'Não foi possível atualizar o curso.')} retry={() => void catalog.refetch()} />}
			{scanUnverified && <CourseScanNotice status={needsIndexing ? 'not_started' : 'incomplete'} />}
			<header data-course-hero className="flex flex-col gap-3">
				<ClothCard course={course} profile={user?.userId ?? ''} ribbon={isLastStudied} label={tr('Course', 'Curso')}>
					<h1 className="pr-10 pb-1 font-heading text-[min(1.625rem,8vw)] leading-[1.18] font-medium tracking-[-0.015em] text-balance wrap-anywhere sm:text-[2.125rem]">{course.title}</h1>
					<div role="group" aria-label={tr('Course at a glance', 'Resumo do curso')} className="mt-1.5 flex flex-wrap gap-x-3.5 gap-y-1 text-sm text-muted-foreground">
						{facts.map((fact) => <span key={String(fact)}>{fact}</span>)}
					</div>
					{course.description && <p className="mt-3 line-clamp-2 max-w-[65ch] text-sm leading-relaxed">{course.description}</p>}
					{progressPending ? (
						<div role="status" className="mt-6 h-32">
							<span className="sr-only">{tr('Loading your progress…', 'Carregando seu progresso…')}</span>
							<div aria-hidden="true" className="flex h-full flex-col justify-between motion-safe:animate-pulse"><i className="block h-1 rounded-full bg-[var(--segment)]" /><i className="block h-4 w-1/2 rounded-md bg-[var(--segment)]" /><i className="block h-12 w-48 rounded-lg bg-[var(--segment)]" /></div>
						</div>
					) : (
						<>
							{hasStarted && lessons.length > 0 && (
								<div className="mt-5 flex items-center gap-3">
									<div role="progressbar" aria-label={tr(`${doneLessons} of ${lessons.length} lessons done`, `${doneLessons} de ${lessons.length} aulas concluídas`)} aria-valuemin={0} aria-valuemax={lessons.length} aria-valuenow={doneLessons} className="h-1 flex-1 overflow-hidden rounded-full bg-[var(--segment)]">
										<div className="h-full rounded-full bg-ink-blue" style={{ width: `${progressPercent}%` }} />
									</div>
									<span className="shrink-0 text-xs text-muted-foreground">{tr(`${doneLessons} of ${lessons.length} lessons · ${progressPercent}%`, `${doneLessons} de ${lessons.length} aulas · ${progressPercent}%`)}</span>
								</div>
							)}
							{isCourseComplete && !resumeLesson ? (
								<div role="status" className="mt-5 space-y-1">
									<p className="text-base font-medium">{tr('Course complete', 'Curso concluído')}</p>
									{studySyncSupported && (courseNotes.length > 0 || courseCards.length > 0) && (
										<p className="text-sm text-muted-foreground">
											<button type="button" onClick={() => setTab('notes')} className={quietLink}>
												{formatCount(courseNotes.length, tr('note', 'nota'), tr('notes', 'notas'))}
											</button>
											{', '}
											<button type="button" onClick={() => setTab('cards')} className={quietLink}>
												{formatCount(courseCards.length, tr('card', 'cartão'), tr('cards', 'cartões'))}
											</button>{' '}
											{tr('from this course', 'deste curso')}
										</p>
									)}
								</div>
							) : (target || firstReadable || readingOnly) && (
								<p className="mt-5 flex flex-col gap-0.5">
									<span className="text-xs text-muted-foreground">{readingOnly ? tr('First document', 'Primeiro documento') : progressUnknown || firstReadable ? tr('First lesson', 'Primeira aula') : targetIntro}</span>
									<span className="line-clamp-2 text-base font-medium wrap-anywhere">{readingOnly ? documents[0].name : firstReadable ? firstReadable.title : displayLessonTitle(target!.lesson.title, target!.moduleTitle)}</span>
								</p>
							)}
							<div className="mt-5 flex flex-wrap items-center gap-2">
								{isCourseComplete && !resumeLesson ? (
									<>
										{dueCards > 0 ? (
											<Link to={`/review?course=${encodeURIComponent(courseId)}&start=1`} className={cn(buttonVariants({ size: 'lg' }), 'h-auto min-h-12 py-2 whitespace-normal wrap-anywhere max-sm:w-full')}>
												{dueCards === 1 ? tr('Review 1 card', 'Revisar 1 cartão') : tr(`Review ${dueCards} cards`, `Revisar ${dueCards} cartões`)}
											</Link>
										) : (
											<Link to="/library" className={cn(buttonVariants({ size: 'lg' }), 'h-auto min-h-12 py-2 whitespace-normal wrap-anywhere max-sm:w-full')}>
												{tr('Open the library', 'Abrir a biblioteca')}
											</Link>
										)}
										{continuePath && (
											<Link to={path(href('course', courseId, continuePath))} className={cn(buttonVariants({ variant: 'outline', size: 'lg' }), 'h-auto min-h-12 py-2 whitespace-normal wrap-anywhere max-sm:flex-auto max-sm:px-2')}>
												{tr('Watch again', 'Rever o curso')}
											</Link>
										)}
									</>
								) : continuePath ? (
									<Link to={path(href('course', courseId, continuePath))} className={cn(buttonVariants({ size: 'lg' }), 'h-auto min-h-12 py-2 whitespace-normal wrap-anywhere max-sm:w-full')}>
										<Play className="fill-current" aria-hidden="true" />{progressUnknown ? tr(`Open${at}`, `Abrir${at}`) : primaryLabel}{nextLesson && <span className="sr-only"> {displayLessonTitle(nextLesson.title, nextLessonLocation?.moduleTitle)}</span>}
									</Link>
								) : firstReadable ? (
									<Link to={path(href('course', courseId, firstReadable.path))} className={cn(buttonVariants({ size: 'lg' }), 'max-sm:w-full')}>
										{tr('Start reading', 'Começar a ler')}
									</Link>
								) : documents.length > 0 ? (
									<Link to={path(href('course', courseId, documents[0].path))} className={cn(buttonVariants({ size: 'lg' }), 'max-sm:w-full')}>
										{tr('Start reading', 'Começar a ler')}
									</Link>
								) : scanUnverified ? null : (
									<p className="w-full text-sm">{missingLessons > 0 ? tr('The lesson files cannot be found right now.', 'Os arquivos das aulas não foram encontrados agora.') : tr('No lessons available', 'Nenhuma aula disponível')}</p>
								)}
								{studySyncSupported && entry && (
									<Button variant="outline" size="lg" className={cn('max-sm:flex-1', isCourseComplete && !resumeLesson && 'max-sm:flex-auto max-sm:px-2')} aria-label={tr('Favorite course', 'Favoritar curso')} aria-pressed={entry.favorite} disabled={toggleFavorite.isPending || favoritesUnknown} onClick={() => toggleFavorite.mutate({ courseId, favorite: !entry.favorite })}>
										<Star className={cn(entry.favorite && 'fill-current')} aria-hidden="true" />{tr('Favorite', 'Favoritar')}
									</Button>
								)}
								<CourseManagement course={course} courseId={courseId} lessons={counts.lessons} compact outline canManage={Boolean(user?.isAdmin && !course.remote)} onRemoved={() => navigate('/', { replace: true })}>
									{studySyncSupported && hasResettableProgress && (
										<DropdownMenuItem disabled={batchComplete.isPending} onClick={() => setConfirmReset(true)}>{tr('Reset course progress', 'Reiniciar progresso do curso')}</DropdownMenuItem>
									)}
								</CourseManagement>
							</div>
						</>
					)}
				</ClothCard>
				{progressUnknown && <QueryFailure message={tr('Could not load your progress in this course.', 'Não foi possível carregar seu progresso neste curso.')} retry={() => void recent.refetch()} />}
				{favoritesUnknown && <QueryFailure message={tr('Could not load your favorites.', 'Não foi possível carregar seus favoritos.')} retry={() => void favorites.refetch()} />}
				{toggleFavorite.isError && <p role="alert" className="text-sm text-destructive">{tr('Could not update favorites. Try again.', 'Não foi possível atualizar os favoritos. Tente novamente.')}</p>}
			</header>

			<Tabs value={tab} onValueChange={setTab}>
				<TabsList variant="line" aria-label={tr('Course sections', 'Seções do curso')} className="h-11 w-full max-w-full justify-start gap-5 overflow-x-auto border-b border-border p-0">
					<TabsTrigger value="content" className={tabClass}>{tr('Content', 'Conteúdo')}</TabsTrigger>
					<TabsTrigger value="overview" className={tabClass}>{tr('Overview', 'Visão geral')}</TabsTrigger>
					<TabsTrigger value="materials" className={tabClass}>{tr('Materials', 'Materiais')}<span className="text-xs font-normal">{materials.length}</span></TabsTrigger>
					{studySyncSupported && <TabsTrigger value="notes" className={tabClass}>{tr('Notes', 'Notas')}<span className="text-xs font-normal">{courseNotes.length}</span></TabsTrigger>}
					{studySyncSupported && <TabsTrigger value="cards" className={tabClass}>{tr('Cards', 'Cartões')}<span className="text-xs font-normal">{courseCards.length}</span></TabsTrigger>}
				</TabsList>
				<div className="flex flex-col gap-6 pt-4 lg:grid lg:grid-cols-[minmax(0,1fr)_16rem] lg:items-start lg:gap-x-10 xl:grid-cols-[minmax(0,1fr)_19rem]">
					<div className="min-w-0">
						<TabsContent value="content" className="flex flex-col gap-4">
							{!readingOnly && concerns.length > 0 && <StructureNotice concerns={concerns} />}
							{missingLessons > 0 && (
								<div role="note" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg bg-due-soft px-4 py-3 text-sm text-due-text">
									<TriangleAlert className="size-4 shrink-0" aria-hidden="true" />
									<p className="min-w-0 flex-1 basis-60"><strong className="font-semibold">{missingLessons === 1 ? tr('1 lesson without media.', '1 aula sem mídia.') : tr(`${missingLessons} lessons without media.`, `${missingLessons} aulas sem mídia.`)}</strong> {tr('Progress is kept; it returns when the file is back.', 'O progresso fica guardado; ele volta quando o arquivo voltar.')}</p>
									{status !== 'missing' && lessons.length > 0 && <button type="button" onClick={() => setStatus('missing')} className="inline-flex min-h-8 items-center rounded-sm underline underline-offset-4 touch:min-h-11 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">{tr('Show them', 'Mostrar')}</button>}
								</div>
							)}
							{showCurriculum ? (
								<>
									<div className="flex flex-wrap items-center gap-2">
										<div role="search" className="relative min-w-0 basis-full sm:max-w-88 sm:flex-1 sm:basis-0">
											<Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
											<Input type="search" value={lessonQuery} onChange={(event) => { setLessonQuery(event.target.value); if (event.target.value) setReorderMode(false); }} placeholder={tr('Find a lesson', 'Buscar aula')} aria-label={tr('Find a lesson', 'Buscar aula')} className="pl-9" />
										</div>
										<OptionSelect aria-label={tr('Filter lessons', 'Filtrar aulas')} className="min-w-0 max-sm:flex-1" value={status} onChange={(next) => { setStatus(next); if (next !== 'all') setReorderMode(false); }} items={statusItems} />
										<span className="ml-auto flex">
											{reorderMode ? (
												<Button type="button" variant="outline" onClick={() => setReorderMode(false)}>{tr('Done reordering', 'Concluir ordenação')}</Button>
											) : (
												<DropdownMenu>
													<DropdownMenuTrigger render={<Button type="button" variant="outline" size="icon" aria-label={tr('Module actions', 'Ações dos módulos')} title={tr('Module actions', 'Ações dos módulos')} />}><ListTree aria-hidden="true" /></DropdownMenuTrigger>
													<DropdownMenuContent align="end" className="min-w-52">
														<DropdownMenuItem onClick={() => setSignal(({ n }) => ({ open: true, n: n + 1 }))}>{tr('Expand all', 'Expandir tudo')}</DropdownMenuItem>
														<DropdownMenuItem onClick={() => setSignal(({ n }) => ({ open: false, n: n + 1 }))}>{tr('Collapse all', 'Recolher tudo')}</DropdownMenuItem>
														{canReorder && <DropdownMenuItem onClick={() => { clearFilters(); setReorderMode(true); }}>{tr('Reorder', 'Reordenar')}</DropdownMenuItem>}
													</DropdownMenuContent>
												</DropdownMenu>
											)}
										</span>
									</div>
									{setCourseOrder.error && <p role="alert" className="text-sm text-destructive">{tr('Could not save the lesson order. Try moving the lesson again.', 'Não foi possível salvar a ordem das aulas. Tente mover a aula novamente.')}</p>}
									{batchComplete.error && <p role="alert" className="text-sm text-destructive">{tr('Could not update lesson progress. Try the action again.', 'Não foi possível atualizar o progresso das aulas. Tente a ação novamente.')}</p>}
									{filtering && (
										<div className="flex flex-wrap items-center gap-x-3 text-sm text-muted-foreground">
											<p role="status">{foundLessons === 0 ? tr('No lessons match that filter.', 'Nenhuma aula corresponde a esse filtro.') : formatCount(foundLessons, tr('lesson found', 'aula encontrada'), tr('lessons found', 'aulas encontradas'))}</p>
											<button type="button" onClick={clearFilters} className={quietLink}>{tr('Clear filters', 'Limpar filtros')}</button>
										</div>
									)}
									{filteredNodes.length > 0 && (
										<Curriculum
											key={filtering ? `${status} ${needle}` : ''}
											nodes={filteredNodes}
											filteredFrom={filtering ? course.children : undefined}
											courseId={courseId}
											completed={completed}
											favorites={favoriteMedia}
											noted={noteMedia}
											activePath={currentPath}
											initialOpenPath={hasStarted ? null : continuePath}
											resumeSeconds={resumeAt}
											signal={signal}
											reorderMode={reorderMode && !filtering}
											reordering={setCourseOrder.isPending}
											onMove={(parent, children) => setCourseOrder.mutate({ courseId, parent, children })}
											onBatchComplete={canBatchComplete ? (mediaIds, value) => {
												const changedIds = mediaIds.filter((id) => value ? !completed.has(id) : completed.has(id));
												if (changedIds.length === 0) return;
												batchComplete.mutate(
													{ mediaIds: changedIds, completed: value },
													value ? {
														onSuccess: () => showToast({
															text: tr('Module marked as completed', 'Módulo marcado como concluído'),
															action: {
																label: tr('Undo', 'Desfazer'),
																onClick: () => batchComplete.mutate({ mediaIds: changedIds, completed: false })
															}
														})
													} : undefined
												);
											} : undefined}
											batchPending={batchComplete.isPending}
											earlierOpen={earlierOpen}
											onCompleteEarlier={canBatchComplete ? (path) => { setEarlierTo(path); setEarlierCount(earlierLessons(path).length); setConfirmEarlier(true); } : undefined}
										/>
									)}
								</>
							) : documents.length === 0 && !scanUnverified ? <p className="text-muted-foreground">{tr('No lessons found in this course yet.', 'Ainda não encontramos aulas neste curso.')}</p> : null}
							{documents.length > 0 && !filtering && (
								<section aria-labelledby="course-documents" className={cn('flex flex-col gap-3', !readingOnly && 'pt-4')}>
									<h2 id="course-documents" className="flex items-baseline gap-2 text-base font-semibold">
										{readingOnly ? tr('Reading list', 'Lista de leitura') : tr('Documents', 'Documentos')}
										<span className="text-sm font-normal text-muted-foreground">{documents.length}</span>
									</h2>
									{documentGroups.map(([folder, files]) => (
										<div key={folder || 'root'}>
											{folder && <h3 className="pb-1.5 text-xs font-medium text-muted-foreground">{folder.split('/').pop()!.replace(/_/g, ' ')}</h3>}
											<ul className="divide-y divide-[var(--study-rule)] border-y border-[var(--study-rule)]">
												{files.map((file) => (
													<li key={file.path}>
														<Link to={path(href('course', courseId, file.path))} className="flex min-h-12 items-center gap-3 rounded-sm px-2 py-2 text-sm font-medium transition-colors hover:bg-[var(--sheet-soft)] focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
															<FileText className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
															<span className="min-w-0 flex-1 wrap-anywhere">{file.name}</span>
															{file.pageCount && <span className="shrink-0 text-xs font-normal text-muted-foreground">{file.pageCount} p.</span>}
														</Link>
													</li>
												))}
											</ul>
										</div>
									))}
								</section>
							)}
						</TabsContent>
						<TabsContent value="overview"><CourseAbout course={course} category={shownCategory} formats={kinds} materials={materials} /></TabsContent>
						<TabsContent value="materials"><Materials files={materials} courseId={courseId} /></TabsContent>
						{studySyncSupported && <TabsContent value="notes"><CourseNotes course={course} courseId={courseId} /></TabsContent>}
						{studySyncSupported && (
							<TabsContent value="cards">
								{cards.isError && !cards.data
									? <QueryFailure message={tr('Could not load the cards of this course.', 'Não foi possível carregar os cartões deste curso.')} retry={() => void cards.refetch()} />
									: <CourseCards cards={courseCards} now={now} catalog={catalog.data} courseId={courseId} loading={cards.isPending} />}
							</TabsContent>
						)}
					</div>
					{studySyncSupported && <CourseStudy lessonsShown={tab === 'content'} notes={courseNotes.length} cards={courseCards.length} due={dueCards} courseId={courseId} />}
				</div>
			</Tabs>
			<AlertDialog open={confirmEarlier} onOpenChange={setConfirmEarlier}>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>{tr('Mark the previous lessons as completed?', 'Marcar as aulas anteriores como concluídas?')}</AlertDialogTitle>
						<AlertDialogDescription>{earlierTo !== null && tr(
							`${formatCount(earlierCount, 'lesson', 'lessons')} before “${lessons.find((item) => item.path === earlierTo)?.title}” will be marked. Use this for what you studied elsewhere: your streak, missions and XP do not change.`,
							`${formatCount(earlierCount, 'aula', 'aulas')} antes de “${lessons.find((item) => item.path === earlierTo)?.title}” ${earlierCount === 1 ? 'será marcada' : 'serão marcadas'}. Use para o que você estudou em outro lugar: sua sequência, missões e XP não mudam.`
						)}</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel>{tr('Cancel', 'Cancelar')}</AlertDialogCancel>
						<AlertDialogAction onClick={completeEarlier}>{tr('Mark as completed', 'Marcar como concluídas')}</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
			<AlertDialog open={confirmReset} onOpenChange={(open) => { setConfirmReset(open); if (!open) { setResetNotes(false); setResetCards(false); } }}>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>{tr(`Reset progress in “${course.title}”?`, `Zerar o progresso em “${course.title}”?`)}</AlertDialogTitle>
						<AlertDialogDescription>
							{doneMediaIds.length > 0
								? tr(
									`${doneMediaIds.length} ${doneMediaIds.length === 1 ? 'completed lesson' : 'completed lessons'} will return to not started and positions will be cleared.`,
									`${doneMediaIds.length} ${doneMediaIds.length === 1 ? 'aula concluída volta' : 'aulas concluídas voltam'} a “não iniciada” e as posições são apagadas.`
								)
								: positionedMediaIds.length > 0
									? tr(
										`Saved positions in ${formatCount(positionedMediaIds.length, 'lesson', 'lessons')} will be cleared.`,
										`As posições salvas em ${formatCount(positionedMediaIds.length, 'aula', 'aulas')} serão apagadas.`
									)
									: tr(
										`Reading positions in ${formatCount(courseTextPrefKeys.length, 'text lesson', 'text lessons')} will be cleared.`,
										`As posições de leitura em ${formatCount(courseTextPrefKeys.length, 'aula de texto', 'aulas de texto')} serão apagadas.`
									)}
						</AlertDialogDescription>
					</AlertDialogHeader>
					{(courseNotes.length > 0 || courseCards.length > 0) && (
						<div className="space-y-2 text-sm">
							<p className="font-medium text-foreground">{tr('Also delete', 'Também apagar')}</p>
							{courseNotes.length > 0 && (
								<label className="flex min-h-9 touch:min-h-11 cursor-pointer items-center gap-2.5">
									<input type="checkbox" checked={resetNotes} onChange={(event) => setResetNotes(event.target.checked)} className="size-4 shrink-0 accent-destructive" />
									<span>{formatCount(courseNotes.length, tr('note', 'nota'), tr('notes', 'notas'))}</span>
								</label>
							)}
							{courseCards.length > 0 && (
								<label className="flex min-h-9 touch:min-h-11 cursor-pointer items-center gap-2.5">
									<input type="checkbox" checked={resetCards} onChange={(event) => setResetCards(event.target.checked)} className="size-4 shrink-0 accent-destructive" />
									<span>{tr(`${formatCount(courseCards.length, 'card', 'cards')} and review history`, `${formatCount(courseCards.length, 'cartão', 'cartões')} e o histórico de revisão`)}</span>
								</label>
							)}
						</div>
					)}
					{resetError && <p role="alert" className="text-sm text-destructive">{resetError}</p>}
					<AlertDialogFooter>
						<AlertDialogCancel onClick={() => setResetError(null)}>{tr('Cancel', 'Cancelar')}</AlertDialogCancel>
						<AlertDialogAction variant="destructive" disabled={batchComplete.isPending || resettingExtra} onClick={async () => {
							setResettingExtra(true);
							setResetError(null);
							try {
								if (resetNotes || resetCards) await flushDeletes();
								if (doneMediaIds.length > 0) {
									await batchComplete.mutateAsync({ mediaIds: doneMediaIds, completed: false });
								}
								if (positionedMediaIds.length > 0) {
									await Promise.all(positionedMediaIds.map((mediaId) => transport.recordPosition(mediaId, 0)));
								}
								if (courseTextPrefKeys.length > 0 && prefScope) {
									const storage = safeStorage();
									const prefs = readPlayerPreferences(storage, prefScope);
									const lessons = { ...prefs.lessons };
									for (const key of courseTextPrefKeys) {
										const entry = lessons[key];
										if (!entry) continue;
										const { textPercent: _removed, ...rest } = entry;
										if (Object.keys(rest).length > 0) lessons[key] = rest;
										else delete lessons[key];
									}
									writePlayerPreferences(storage, prefScope, { ...prefs, lessons });
								}
								const hidden = pendingDeletes.get();
								if (resetNotes) {
									const notesToDelete = (client.getQueryData<{ noteId: string; mediaId: string }[]>(['notes']) ?? [])
										.filter((note) => !hidden.has(note.noteId) && findLessonLocation(catalog.data ?? null, note.mediaId)?.courseId === courseId);
									if (notesToDelete.length > 0) await Promise.all(notesToDelete.map((note) => transport.deleteNote(note.noteId)));
								}
								if (resetCards) {
									const cardsToDelete = (client.getQueryData<Flashcard[]>(['flashcards', 'all']) ?? [])
										.filter((card) => !hidden.has(card.cardId) && findLessonLocation(catalog.data ?? null, card.mediaId)?.courseId === courseId);
									if (cardsToDelete.length > 0) await Promise.all(cardsToDelete.map((card) => transport.deleteFlashcard(card.cardId)));
								}
								setConfirmReset(false);
								setResetNotes(false);
								setResetCards(false);
							} catch (cause) {
								setResetError(cause instanceof Error ? cause.message : tr('Could not reset everything in this course.', 'Não foi possível zerar tudo neste curso.'));
							} finally {
								void client.invalidateQueries({ queryKey: keys.recent });
								for (const mediaId of [...new Set([...doneMediaIds, ...positionedMediaIds])]) {
									void client.invalidateQueries({ queryKey: ['progress', mediaId] });
								}
								if (resetNotes) void client.invalidateQueries({ queryKey: ['notes'] });
								if (resetCards) void client.invalidateQueries({ queryKey: ['flashcards'] });
								if (resetNotes || resetCards) void client.invalidateQueries({ queryKey: ['search'] });
								setResettingExtra(false);
							}
						}}>
							{tr('Reset progress', 'Zerar progresso')}
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</div>
	);
}

/** Cards tab: this course's flashcards with their stage and the lesson moment they came from. */
function CourseCards({ cards, now, catalog, courseId, loading }: { cards: Flashcard[]; now: number; catalog: Catalog | undefined; courseId: string; loading: boolean }) {
	if (loading) return <p role="status" className="text-muted-foreground">{tr('Loading cards…', 'Carregando cartões…')}</p>;
	if (cards.length === 0) return <p className="text-muted-foreground">{tr('No cards in this course yet. Cards you make in a lesson appear here.', 'Ainda não há cartões neste curso. Os cartões que você criar numa aula aparecem aqui.')}</p>;
	return (
		<div className="flex flex-col gap-3">
			<Link to={`/review?course=${encodeURIComponent(courseId)}`} className={cn(buttonVariants({ variant: 'outline', size: 'sm' }), 'self-start')}>{tr('Open the deck', 'Abrir o baralho')}</Link>
			<ul className="divide-y divide-[var(--study-rule)] border-y border-[var(--study-rule)]">
				{cards.map((card) => {
					const location = findLessonLocation(catalog ?? null, card.mediaId);
					const stage = cardStage(card, now);
					return (
						<li key={card.cardId}>
							<Link to={location ? path(href('course', courseId, location.lesson.path, card.positionSeconds)) : '/review'} className="flex min-h-14 items-center gap-3 rounded-sm px-2 py-2.5 transition-colors hover:bg-[var(--sheet-soft)] focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
								<span className="min-w-0 flex-1">
									<span className="line-clamp-2 text-sm wrap-anywhere">{plainCardText(card.front)}</span>
									{location && <span className="block truncate text-xs text-muted-foreground">{location.lesson.title}{card.positionSeconds ? ` · ${formatDuration(card.positionSeconds)}` : null}</span>}
								</span>
								<span className={cn('shrink-0 rounded-md px-1.5 py-0.5 text-2xs font-medium', STAGE_CHIP[stage])}>{stageName(stage)}</span>
							</Link>
						</li>
					);
				})}
			</ul>
		</div>
	);
}

/** "Your study here": what the learner has made in this course. Under lg the tabs carry the counts, so only the due cards show. */
function CourseStudy({ lessonsShown, notes, cards, due, courseId }: { lessonsShown: boolean; notes: number; cards: number; due: number; courseId: string }) {
	return (
		<section aria-labelledby="course-study" className={cn('flex flex-col max-lg:order-first', (due === 0 || !lessonsShown) && 'max-lg:hidden')}>
			<h2 id="course-study" className="pb-2 text-base font-semibold max-lg:sr-only">{tr('Your study here', 'Seu estudo aqui')}</h2>
			<div className="flex flex-col border-[var(--study-rule)] text-sm lg:divide-y lg:border-y lg:divide-[var(--study-rule)]">
				{notes + cards === 0 ? (
					<p className="py-3 text-muted-foreground max-lg:hidden">{tr('Notes and cards you make in a lesson appear here.', 'As notas e os cartões que você criar numa aula aparecem aqui.')}</p>
				) : (
					<>
						<p className="flex justify-between gap-3 py-3 max-lg:hidden"><span>{tr('Notes', 'Notas')}</span><span className="text-muted-foreground">{notes}</span></p>
						<p className="flex justify-between gap-3 py-3 max-lg:hidden"><span>{tr('Cards', 'Cartões')}</span><span className="text-muted-foreground">{cards}</span></p>
					</>
				)}
				{due > 0 && (
					<div className="flex items-center justify-between gap-3 lg:py-2.5">
						<span className="font-medium text-due-text">{formatCount(due, tr('card due', 'cartão para hoje'), tr('cards due', 'cartões para hoje'))}</span>
						<Link to={`/review?course=${encodeURIComponent(courseId)}&start=1`} aria-label={due === 1 ? tr('Review 1 card', 'Revisar 1 cartão') : tr(`Review ${due} cards`, `Revisar ${due} cartões`)} className={buttonVariants({ variant: 'outline', size: 'sm' })}>{tr('Review', 'Revisar')}</Link>
					</div>
				)}
			</div>
		</section>
	);
}

/** Overview tab: what the course is and where it lives on disk. */
function CourseAbout({ course, category, formats, materials }: { course: CatalogNode; category: string | null; formats: string; materials: FileEntry[] }) {
	const folder = course.sourceFolder === 'library' ? tr('Main library', 'Biblioteca principal') : course.sourceFolder;
	const rows: [string, ReactNode][] = [
		[tr('Category', 'Categoria'), category],
		[tr('Lesson formats', 'Formatos das aulas'), formats],
		[tr('Materials', 'Materiais'), materials.length > 0 && summarizeMaterials(materials)],
		[tr('Source folder', 'Pasta de origem'), folder && <><span className="block wrap-anywhere">{folder}</span><span className="text-muted-foreground">{tr('Read only. Your files are never changed.', 'Somente leitura. Seus arquivos nunca são alterados.')}</span></>]
	];
	return (
		<div className="flex flex-col gap-6">
			{course.description && <p className="max-w-[65ch] text-sm leading-relaxed whitespace-pre-line wrap-anywhere">{course.description}</p>}
			<dl className="divide-y divide-[var(--study-rule)] border-y border-[var(--study-rule)] text-sm">
				{rows.map(([term, value]) => value && (
					<div key={term} className="grid gap-x-4 gap-y-0.5 py-3 sm:grid-cols-[11rem_minmax(0,1fr)]"><dt className="text-muted-foreground">{term}</dt><dd>{value}</dd></div>
				))}
			</dl>
		</div>
	);
}

const EMPTY_NOTE_DRAFT = { id: '', content: '' };

function CourseNotes({ course, courseId }: { course: CatalogNode; courseId: string }) {
	const client = useQueryClient();
	const notes = useNotes();
	const catalog = useCatalog();
	const [query, setQuery] = useState('');
	const [draft, setDraft] = useDraft(`course-note:${courseId}`, EMPTY_NOTE_DRAFT);
	const [editingId, setEditingId] = useState<string | null>(() => draft.id || null);
	const activeId = editingId ?? (draft.id || null);
	const update = useMutation({
		mutationFn: ({ id, content }: { id: string; content: string }) => transport.updateNote(id, content),
		onSuccess: () => {
			setEditingId(null);
			setDraft(EMPTY_NOTE_DRAFT);
			return Promise.all([client.invalidateQueries({ queryKey: ['notes'] })]);
		}
	});
	const items = useMemo(
		() => (notes.data ?? []).flatMap((note) => {
			const location = findLessonLocation(catalog.data ?? null, note.mediaId);
			if (!location || location.courseId !== courseId) return [];
			const pdf = Boolean(findLessonPdf(location.lesson));
			return [{ note, location, pdf }];
		}),
		[notes.data, catalog.data, courseId]
	);
	const needle = normalizeForSearch(query);
	const visible = useMemo(
		() => needle
			? items.filter(({ note, location }) => normalizeForSearch(`${location.lesson.title} ${plainTextMarkdown(note.content)}`).includes(needle))
			: items,
		[items, needle]
	);
	const exportMarkdown = useMemo(() => {
		if (!items.length || typeof URL.createObjectURL !== 'function') return null;
		const body = [`# ${course.title}`, '', ...items.map(({ note, location, pdf }) => `## ${location.lesson.title} (${formatNotePosition(note.positionSeconds, pdf)})\n\n${note.content}`)].join('\n\n');
		return URL.createObjectURL(new Blob([body], { type: 'text/markdown;charset=utf-8' }));
	}, [course.title, items]);
	useEffect(() => () => { if (exportMarkdown) URL.revokeObjectURL(exportMarkdown); }, [exportMarkdown]);
	if (notes.isPending) return <p role="status" className="text-muted-foreground">{tr('Loading notes…', 'Carregando notas…')}</p>;
	if (notes.isError && !notes.data) return <QueryFailure message={tr('Could not load course notes.', 'Não foi possível carregar as notas do curso.')} retry={() => void notes.refetch()} />;
	if (!items.length) return <p className="text-muted-foreground">{tr(`No notes in ${course.title} yet. Notes you take in a lesson appear here.`, `Ainda não há notas em ${course.title}. As notas que você fizer numa aula aparecem aqui.`)}</p>;
	return (
		<div className="space-y-4">
			<div className="flex flex-wrap items-center justify-between gap-3">
				<div role="search" className="relative min-w-0 flex-1 sm:max-w-xs">
					<Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
					<Input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder={tr('Filter notes', 'Filtrar notas')} aria-label={tr('Filter notes', 'Filtrar notas')} className="pl-9" />
				</div>
				{exportMarkdown && (
					<a href={exportMarkdown} download={`${course.title.toLowerCase().replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '') || 'course'}-notes.md`} className={buttonVariants({ variant: 'outline', size: 'sm' })}>
						<Download className="size-4" aria-hidden="true" />{tr('Export Markdown', 'Exportar Markdown')}
					</a>
				)}
			</div>
			{update.error && <p role="alert" className="text-sm text-destructive">{tr('Could not save the note. Try saving it again.', 'Não foi possível salvar a nota. Tente salvá-la novamente.')}</p>}
			{visible.length === 0 ? (
				<p className="text-sm text-muted-foreground">{tr('No notes match that search.', 'Nenhuma nota corresponde à busca.')}</p>
			) : (
				<ul className="divide-y divide-[var(--study-rule)] border-y border-[var(--study-rule)]">
					{visible.map(({ note, location, pdf }) => {
						const isEditing = activeId === note.noteId;
						const content = draft.id === note.noteId ? draft.content : note.content;
						return (
						<li key={note.noteId} className="space-y-1 py-3">
							<div className="flex flex-wrap items-center justify-between gap-2">
								<Link to={path(href('course', courseId, location.lesson.path, pdf && note.positionSeconds === 0 ? null : note.positionSeconds))} className="group/note inline-flex min-h-8 min-w-0 items-center gap-2 rounded-md text-sm font-medium touch:min-h-11 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
									<span className="rounded-md bg-ink-blue-soft px-1.5 py-0.5 text-xs text-ink-blue-text">{formatNotePosition(note.positionSeconds, pdf)}</span>
									<span className="wrap-anywhere group-hover/note:underline">{location.lesson.title}</span>
								</Link>
								{!isEditing && (
									<Button variant="ghost" size="sm" onClick={() => { setEditingId(note.noteId); if (draft.id && draft.id !== note.noteId) setDraft(EMPTY_NOTE_DRAFT); }} aria-label={tr(`Edit note in ${location.lesson.title}`, `Editar nota em ${location.lesson.title}`)}>
										<Pencil aria-hidden="true" />{tr('Edit', 'Editar')}
									</Button>
								)}
							</div>
							{isEditing ? (
								<form className="space-y-2" onSubmit={(event) => { event.preventDefault(); if (content.trim() && !update.isPending) update.mutate({ id: note.noteId, content: content.trim() }); }}>
									<NoteEditor id={`course-note-${note.noteId}`} label={tr('Note text', 'Texto da nota')} focusOnOpen rows={4} value={content} onChange={(next) => setDraft(next === note.content ? EMPTY_NOTE_DRAFT : { id: note.noteId, content: next })} />
									<div className="flex justify-end gap-2">
										<Button type="button" variant="outline" size="sm" disabled={update.isPending} onClick={() => { setEditingId(null); setDraft(EMPTY_NOTE_DRAFT); }}>{tr('Cancel', 'Cancelar')}</Button>
										<Button type="submit" size="sm" disabled={update.isPending || !content.trim()}>{update.isPending ? tr('Saving…', 'Salvando…') : tr('Save', 'Salvar')}</Button>
									</div>
								</form>
							) : (
								<Markdown text={note.content} className="text-sm leading-relaxed" />
							)}
						</li>
						);
					})}
				</ul>
			)}
		</div>
	);
}

/** Why the course's organization may not match what the learner expects, in plain words. */
function StructureNotice({ concerns }: { concerns: string[] }) {
	const headline = tr('Check your course files', 'Confira os arquivos do curso');
	return (
		<div role="note" className="max-w-xl space-y-1 text-sm">
			<p className="font-medium">{headline}</p>
			<ul className="list-disc space-y-0.5 pl-5 text-muted-foreground">
				{concerns.map((concern) => <li key={concern}>{concernText(concern)}</li>)}
			</ul>
		</div>
	);
}

type LessonStatus = 'all' | 'pending' | 'started' | 'done' | 'notes' | 'favorites' | 'missing';
type FilterSets = Record<'completed' | 'favorites' | 'notes' | 'started', { has: (mediaId: string) => boolean }>;

function lessonMatches(node: CatalogNode, status: LessonStatus, sets: FilterSets): boolean {
	const id = lessonMediaId(node);
	switch (status) {
		case 'pending': return !isLessonMissing(node) && !(id && sets.completed.has(id));
		case 'done': return Boolean(id && sets.completed.has(id));
		case 'started': return Boolean(id && sets.started.has(id));
		case 'notes': return Boolean(id && sets.notes.has(id));
		case 'favorites': return Boolean(id && sets.favorites.has(id));
		case 'missing': return isLessonMissing(node);
		default: return true;
	}
}

const countLessons = (nodes: CatalogNode[]): number => nodes.reduce((sum, node) => sum + (node.role === 'lesson' ? 1 : countLessons(node.children)), 0);

function filterCurriculum(nodes: CatalogNode[], needle: string, status: LessonStatus, sets: FilterSets): CatalogNode[] {
	return nodes.flatMap((node) => {
		if (node.role === 'lesson') {
			const matchesText = !needle || normalizeForSearch(node.title).includes(needle);
			return matchesText && lessonMatches(node, status, sets) ? [node] : [];
		}
		const children = filterCurriculum(node.children, needle, status, sets);
		return children.length > 0 ? [{ ...node, children }] : [];
	});
}

function concernText(concern: string): string {
	switch (concern) {
		case 'no_lessons': return tr('No lesson has a video, so the lesson list may be empty.', 'Nenhuma aula tem vídeo, então a lista de aulas pode estar vazia.');
		case 'loose_media': return tr('Some videos are outside any lesson, so they are not listed as lessons.', 'Alguns vídeos estão fora de qualquer aula, então não aparecem como aulas.');
		default: return tr('Some files aren’t listed as lessons or materials.', 'Alguns arquivos não aparecem como aulas nem como materiais.');
	}
}
