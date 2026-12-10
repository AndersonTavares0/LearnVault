import { CircleCheck, Clock, Download, FileText, Paperclip, Pencil, Play, RotateCcw, Search, Star, Tag, TriangleAlert, Video } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { CourseCategoryDialog } from '@/components/course-category-dialog';
import { CourseManagement } from '@/components/course-management';
import { CourseCover } from '@/components/course-cover';
import { Curriculum, lessonKindLabel, lessonLabels, lessonMediaId } from '@/components/curriculum';
import type { SegmentState } from '@/components/lesson-segments';
import { Markdown } from '@/components/markdown';
import { Panel } from '@/components/panel';
import { Materials } from '@/components/materials';
import { STAGE_CHIP } from '@/components/card-table';
import { QueryFailure } from '@/components/query-failure';
import { summarizeMaterials } from '@/lib/materials';
import { NoteEditor } from '@/components/note-editor';
import { Button, buttonVariants } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useLocale } from '@/hooks/use-locale';
import { usePageTitle } from '@/hooks/use-page-title';
import { useStore } from '@/hooks/use-store';
import { collectMaterials, countCatalogNode, displayLessonTitle, formatCount, formatTotalDuration, nodeDurationSeconds, playableLessons } from '@/lib/catalog';
import { courseCategoriesStore, resolveCourseCategory } from '@/lib/course-categories';
import { tr } from '@/lib/i18n';
import { buildLibrary } from '@/lib/library';
import { plainTextMarkdown } from '@/lib/markdown';
import { cardStage } from '@/lib/cards';
import { formatNotePosition } from '@/lib/notes-export';
import { findLessonPdf, isPdf } from '@/lib/pdf';
import { formatDuration, studySyncSupported } from '@/lib/player';
import { findCourse, findLessonLocation, href } from '@/lib/router';
import { normalizeForSearch } from '@/lib/search';
import { transport, transportKind, type Catalog, type CatalogNode, type CatalogScanStatus, type FileEntry, type Flashcard } from '@/lib/transport';
import { cn } from '@/lib/utils';
import { LessonPage } from './lesson';
import { useQuery } from '@tanstack/react-query';
import { useCatalog, useFavorites, useNotes, useRecent, useSession, useSetCourseDescription, useSetCourseOrder, useSetLessonsCompleted, useToggleCourseFavorite } from '@/app/data';
import { useMutation, useQueryClient } from '@tanstack/react-query';

const path = (hash: string) => hash.replace(/^#/, '');

/**
 * PDFs kept loose in the course or in its modules: no lesson holds them, so the course page
 * links each one to the reader. Other loose files stay in the Materials tab as downloads.
 */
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
	if (catalog.isPending && !catalog.data) return <p role="status" className="text-muted-foreground">{tr('Loading course…', 'Carregando curso…')}</p>;
	const course = findCourse(catalog.data ?? null, courseId);
	if (catalog.isError && !course) return <QueryFailure page message={tr('Could not load the course.', 'Não foi possível carregar o curso.')} retry={() => void catalog.refetch()} />;
	if (!course) return <NotFound />;
	if (lessonPath) return <LessonPage course={course} courseId={courseId} lessonPath={lessonPath} />;
	return <CourseOverview course={course} courseId={courseId} />;
}

function CourseScanNotice({ status }: { status: Exclude<CatalogScanStatus, 'complete'> }) {
	return (
		<div role="status" className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-border bg-card px-3.5 py-3 text-sm">
			<p className="min-w-0 flex-1 text-muted-foreground">
				{status === 'incomplete'
					? tr('The latest scan could not verify this course. Previously indexed lessons remain available.', 'A última indexação não conseguiu verificar este curso. As aulas já indexadas continuam disponíveis.')
					: tr('This course has not been indexed yet.', 'Este curso ainda não foi indexado.')}
			</p>
			<Link to="/library" state={{ focusIndexing: true }} className={buttonVariants({ variant: 'outline', className: 'min-h-11' })}>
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
		<div className="space-y-4">
			<h1 className="text-2xl font-semibold">{title}</h1>
			<p className="text-muted-foreground">{tr('It may have been removed from the library or you may not have access to it.', 'Ele pode ter sido removido da biblioteca ou você pode não ter acesso a ele.')}</p>
			<Link to="/" className={buttonVariants({ variant: 'outline' })}>{tr('Back to My learning', 'Voltar ao Início')}</Link>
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
	const setCourseDescription = useSetCourseDescription();
	const batchComplete = useSetLessonsCompleted();
	const user = session.data?.user;
	const [signal, setSignal] = useState({ open: false, n: 0 });
	const [categorizing, setCategorizing] = useState(false);
	const [editingDescription, setEditingDescription] = useState<string | null>(null);
	const [lessonQuery, setLessonQuery] = useState('');
	const [status, setStatus] = useState<LessonStatus>('all');
	const [reorderMode, setReorderMode] = useState(false);
	const client = useQueryClient();
	const [confirmReset, setConfirmReset] = useState(false);
	const [resetNotes, setResetNotes] = useState(false);
	const [resetCards, setResetCards] = useState(false);
	const [resettingExtra, setResettingExtra] = useState(false);
	const [resetError, setResetError] = useState<string | null>(null);
	const [tab, setTab] = useState('content');
	const customCategories = useStore(courseCategoriesStore);
	const category = resolveCourseCategory(course, customCategories);

	const completed = useMemo(() => new Set((recent.data ?? []).filter((item) => item.completed).map((item) => item.mediaId)), [recent.data]);
	const favoriteMedia = useMemo(() => new Set(favorites.data?.mediaIds ?? []), [favorites.data]);
	const entry = useMemo(
		() => buildLibrary({ catalog: catalog.data, recent: recent.data ?? [], favoriteCourseIds: new Set(favorites.data?.courseIds ?? []) }).entries.find((item) => item.courseId === courseId),
		[catalog.data, recent.data, favorites.data, courseId]
	);
	const lastStudied = (recent.data ?? []).map((item) => ({ item, location: findLessonLocation(catalog.data ?? null, item.mediaId) })).find(({ location }) => location?.courseId === courseId);
	const counts = countCatalogNode(course);
	const materials = collectMaterials(course);
	const documents = loosePdfs(course);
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
	const concerns = (course.structure?.concerns ?? []).filter((concern) => concern !== 'loose_materials' && concern !== 'lessons_without_numbering' && (!scanUnverified || concern !== 'no_lessons'));
	const resumeAt = lastStudied && !lastStudied.item.completed ? lastStudied.item.positionSeconds : null;
	// One segment per playable lesson, in course order. The lesson to study next is the one with a saved
	// position, otherwise the first lesson not yet done after the last one studied. Done lessons never are.
	const lessons = useMemo(() => playableLessons(course), [course]);
	const isDone = (node: CatalogNode) => completed.has(lessonMediaId(node) ?? '');
	const doneMediaIds = useMemo(
		() => lessons.map((node) => lessonMediaId(node)).filter((id): id is string => Boolean(id && completed.has(id))),
		[lessons, completed]
	);
	const needle = normalizeForSearch(lessonQuery);
	const noteMedia = useMemo(() => {
		const counts = new Map<string, number>();
		for (const note of notes.data ?? []) counts.set(note.mediaId, (counts.get(note.mediaId) ?? 0) + 1);
		return counts;
	}, [notes.data]);
	const filtering = Boolean(needle) || status !== 'all';
	const filteredNodes = useMemo(
		() => filtering ? filterCurriculum(course.children, needle, status, { completed, favorites: favoriteMedia, notes: new Set(noteMedia.keys()), startedPath: resumeAt ? lastStudied?.location?.lesson.path ?? null : null }) : course.children,
		[filtering, course.children, needle, status, completed, favoriteMedia, noteMedia, resumeAt, lastStudied]
	);
	const statusSets: FilterSets = { completed, favorites: favoriteMedia, notes: new Set(noteMedia.keys()), startedPath: null };
	const showCurriculum = course.children.length > 0 && !readingOnly;
	const canReorder = Boolean(user?.isAdmin && !course.remote);
	// Untouched courses (0% done and never opened) stay calm and unhighlighted until study begins.
	const hasStarted = Boolean(lastStudied) || lessons.some(isDone);
	const resumeLesson = resumeAt ? lastStudied?.location?.lesson ?? null : null;
	const lastIndex = lastStudied?.location ? lessons.findIndex((node) => node.path === lastStudied.location!.lesson.path) : -1;
	const currentPath = hasStarted ? (resumeLesson ?? lessons.slice(lastIndex + 1).find((node) => !isDone(node)) ?? lessons.find((node) => !isDone(node)))?.path ?? null : null;
	const countStatus = (id: LessonStatus) => lessons.filter((node) => lessonMatches(node, id, { ...statusSets, startedPath: resumeAt ? lastStudied?.location?.lesson.path ?? null : null })).length;
	const statusChips: { id: LessonStatus; label: string; count: number }[] = [
		{ id: 'all', label: tr('All', 'Todas'), count: lessons.length },
		{ id: 'pending', label: tr('Incomplete', 'Incompletas'), count: countStatus('pending') },
		{ id: 'started', label: tr('In progress', 'Em andamento'), count: countStatus('started') },
		{ id: 'done', label: tr('Completed', 'Concluídas'), count: countStatus('done') },
		{ id: 'notes', label: tr('With notes', 'Com notas'), count: countStatus('notes') },
		{ id: 'favorites', label: tr('Favorites', 'Favoritas'), count: countStatus('favorites') }
	];
	const lessonStates = lessons.map((node): SegmentState => (isDone(node) ? 'done' : node.path === currentPath ? 'current' : 'pending'));
	const doneLessons = lessonStates.filter((state) => state === 'done').length;
	const isCourseComplete = lessons.length > 0 && doneLessons === lessons.length;
	const continuePath = isCourseComplete && !resumeLesson
		? (lessons[0]?.path ?? lastStudied?.location?.lesson.path ?? entry?.next?.path)
		: (currentPath ?? lastStudied?.location?.lesson.path ?? entry?.next?.path);
	const nextLessonIndex = lessons.findIndex((lesson) => lesson.path === continuePath);
	const nextLesson = lessons[nextLessonIndex];
	const nextLessonLocation = nextLesson ? findLessonLocation(catalog.data ?? null, lessonMediaId(nextLesson) ?? '') : null;
	const courseNotes = (notes.data ?? []).filter((note) => findLessonLocation(catalog.data ?? null, note.mediaId)?.courseId === courseId);
	const customCategory = customCategories[course.courseId || course.path]?.trim() || null;
	const folderName = course.sourceFolder === 'library' ? tr('Main library', 'Biblioteca principal') : course.sourceFolder;
	const shownCategory = customCategory ?? (category && category.toLowerCase() !== 'library' ? category : null);
	const sameAsFolder = !!shownCategory && (shownCategory === folderName || shownCategory === course.sourceFolder);
	const numberLabel = (nextLesson && lessonLabels(course.children).get(nextLesson.path)) || '';
	const at = numberLabel ? ` ${numberLabel}` : '';
	const primaryLabel = resumeLesson && resumeAt
		? findLessonPdf(resumeLesson)
			? tr(`Resume${at} on page ${resumeAt}`, `Continuar${at} na página ${resumeAt}`)
: tr(`Resume${at} at ${formatDuration(resumeAt)}`, `Continuar${at} de ${formatDuration(resumeAt)}`)
		: isCourseComplete
			? tr('Review course from start', 'Rever curso do início')
			: lastStudied ? tr('Continue studying', 'Continuar estudando') : tr('Start course', 'Começar curso');
	const missingLessons = counts.missingLessons;
	const totalDuration = useMemo(() => nodeDurationSeconds(course), [course]);
	// "Vídeo, PDF": the kinds of lesson this course holds, for the meta line.
	const kinds = [...new Set([...lessons.map(lessonKindLabel), ...(documents.length > 0 ? ['PDF'] : [])])].join(', ');
	const cards = useQuery({ queryKey: ['flashcards', 'all'], enabled: studySyncSupported, queryFn: () => transport.listFlashcards() });
	const courseMediaIds = useMemo(() => new Set(lessons.map((node) => lessonMediaId(node))), [lessons]);
	const courseCards = (cards.data ?? []).filter((card) => courseMediaIds.has(card.mediaId));
	const [now] = useState(() => Math.floor(Date.now() / 1000));
	const dueCards = courseCards.filter((card) => !card.suspended && card.nextDue <= now).length;
	const progressPercent = lessons.length > 0 ? Math.round((doneLessons / lessons.length) * 100) : 0;
	const tabClass = 'h-11 flex-none rounded-none px-0.5 text-sm after:inset-x-0 after:-bottom-px after:rounded-none';
	return (
		<div className="mx-auto w-full max-w-[1080px] space-y-6 pb-8">
			{catalog.isError && <QueryFailure message={tr('Could not refresh the course.', 'Não foi possível atualizar o curso.')} retry={() => void catalog.refetch()} />}
			{scanUnverified && <CourseScanNotice status={needsIndexing ? 'not_started' : 'incomplete'} />}
			<header data-course-hero className="flex flex-col gap-6 pt-2 sm:flex-row sm:gap-8">
				<CourseCover course={course} profile={user?.userId ?? ''} eager ribbon={doneLessons > 0 && doneLessons < lessons.length} total={lessons.length} className="book-cover w-[156px] shrink-0 self-start shadow-[inset_5px_0_0_rgba(0,0,0,.22),0_10px_24px_-14px_rgba(0,0,0,.45)] ring-0" />
				<div className="flex min-w-0 flex-1 flex-col gap-2.5">
					<div className="flex items-start gap-3">
						<h1 className="font-heading text-[24px] leading-[1.15] font-medium tracking-[-0.015em] wrap-anywhere text-balance min-[400px]:text-[28px] sm:text-4xl">{course.title}</h1>
						<div className="ml-auto flex shrink-0 gap-1">
							{studySyncSupported && entry && (
								<Button variant="ghost" size="icon" aria-label={tr('Favorite course', 'Favoritar curso')} aria-pressed={entry.favorite} disabled={toggleFavorite.isPending} onClick={() => toggleFavorite.mutate({ courseId, favorite: !entry.favorite })} className={cn(entry.favorite ? 'text-due' : 'text-muted-foreground')}>
									<Star className={cn(entry.favorite && 'fill-current')} aria-hidden="true" />
								</Button>
							)}
							{user?.isAdmin && !course.remote && <CourseManagement course={course} courseId={courseId} lessons={counts.lessons} compact onRemoved={() => navigate('/', { replace: true })} />}
						</div>
					</div>
					<div role="group" aria-label={tr('Course at a glance', 'Resumo do curso')} className="flex flex-wrap items-center gap-x-3.5 gap-y-1 text-[13px] text-muted-foreground">
						{counts.modules > 0 && <span><b className="font-mono font-normal text-foreground tabular-nums">{counts.modules}</b> {counts.modules === 1 ? tr('module', 'módulo') : tr('modules', 'módulos')}</span>}
						{lessons.length > 0 && <span><b className="font-mono font-normal text-foreground tabular-nums">{lessons.length}</b> {lessons.length === 1 ? tr('lesson', 'aula') : tr('lessons', 'aulas')}</span>}
						{totalDuration > 0 && <span><b className="font-mono font-normal text-foreground tabular-nums">{formatTotalDuration(totalDuration)}</b></span>}
						{materials.length > 0 && <span><b className="font-mono font-normal text-foreground tabular-nums">{materials.length}</b> {materials.length === 1 ? tr('material', 'material') : tr('materials', 'materiais')}</span>}
{kinds && <span>{kinds}</span>}
						<button type="button" onClick={() => setCategorizing(true)} aria-label={sameAsFolder ? tr('Change category', 'Alterar categoria') : undefined} className="-my-3 inline-flex min-h-11 items-center gap-1 rounded-md hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none">
							<Tag className="size-3.5 shrink-0" aria-hidden="true" />
							{!sameAsFolder && (shownCategory ?? tr('Add category', 'Adicionar categoria'))}
						</button>
						<CourseCategoryDialog course={course} courseId={courseId} open={categorizing} onOpenChange={setCategorizing} />
						{course.sourceFolder && (
							<span data-source-chip className="min-w-0 max-w-full truncate">{folderName} · {tr('Read only', 'Somente leitura')}</span>
						)}
					</div>
					<CourseDescriptionBlock
						description={course.description}
						canEdit={Boolean(user?.isAdmin && typeof transport.setCourseDescription === 'function')}
						draft={editingDescription}
						pending={setCourseDescription.isPending}
						error={setCourseDescription.error instanceof Error ? setCourseDescription.error.message : null}
						onStartEdit={() => {
							setCourseDescription.reset();
							setEditingDescription(course.description ?? '');
						}}
						onChangeDraft={setEditingDescription}
						onCancel={() => {
							setCourseDescription.reset();
							setEditingDescription(null);
						}}
						onSave={() => {
							if (editingDescription === null || setCourseDescription.isPending) return;
							setCourseDescription.mutate(
								{ courseId, description: editingDescription.trim() || null },
								{ onSuccess: () => setEditingDescription(null) }
							);
						}}
					/>
					{(lastStudied?.location || readingOnly) && (
						<p className="text-sm text-muted-foreground">
							{readingOnly && <span className="text-foreground">{documents[0].name}</span>}
							{lastStudied?.location && (
								<span className="block text-xs wrap-anywhere">
									{tr('Last activity:', 'Última atividade:')} {displayLessonTitle(lastStudied.location.lesson.title, lastStudied.location.moduleTitle)}, {lastStudied.item.completed
										? tr('completed', 'concluída')
										: findLessonPdf(lastStudied.location.lesson)
											? tr(`stopped on page ${lastStudied.item.positionSeconds}`, `parou na página ${lastStudied.item.positionSeconds}`)
											: tr(`stopped at ${formatDuration(lastStudied.item.positionSeconds)}`, `parou em ${formatDuration(lastStudied.item.positionSeconds)}`)}
								</span>
							)}
						</p>
					)}
					<div className="flex flex-wrap items-center gap-3 pt-3">
						{continuePath ? (
							<Link to={path(href('course', courseId, continuePath, resumeLesson ? resumeAt : null))} className={cn(buttonVariants(), 'h-auto min-h-10 px-[18px] py-2 whitespace-normal wrap-anywhere max-sm:min-h-12 max-sm:w-full max-sm:text-[15px]')}>
								{!isCourseComplete && <Play className="fill-current" aria-hidden="true" />}{primaryLabel}{nextLesson && !isCourseComplete && <span className="sr-only"> {displayLessonTitle(nextLesson.title, nextLessonLocation?.moduleTitle)}</span>}
							</Link>
						) : documents.length > 0 ? (
							<Link to={path(href('course', courseId, documents[0].path))} className={cn(buttonVariants(), 'h-10 px-[18px]')}>
								{tr('Start reading', 'Começar a ler')}
							</Link>
						) : scanUnverified ? null : (
							<p className="text-sm text-muted-foreground">{tr('No lessons available', 'Nenhuma aula disponível')}</p>
						)}
						{lessons.length > 0 && (
							<div className="flex min-w-[220px] max-w-[360px] flex-1 flex-col gap-1.5 max-sm:order-first max-sm:max-w-none max-sm:basis-full">
								<div role="progressbar" aria-label={tr(`${doneLessons} of ${lessons.length} lessons done`, `${doneLessons} de ${lessons.length} aulas concluídas`)} aria-valuemin={0} aria-valuemax={lessons.length} aria-valuenow={doneLessons} className="h-1 rounded-full bg-[var(--study-rule)]">
									<div className="h-1 rounded-full bg-primary" style={{ width: `${progressPercent}%` }} />
								</div>
								<span data-course-progress className="text-xs text-muted-foreground tabular-nums">{tr(`${doneLessons} of ${lessons.length} lessons · ${progressPercent}%`, `${doneLessons} de ${lessons.length} aulas · ${progressPercent}%`)}</span>
							</div>
						)}
					</div>
					{toggleFavorite.isError && <p role="alert" className="text-sm text-destructive">{tr('Could not update favorites. Try again.', 'Não foi possível atualizar os favoritos. Tente novamente.')}</p>}
					{isCourseComplete && <p role="status" className="text-sm font-medium text-ink-blue-text">{tr('Course complete. Well done.', 'Curso concluído. Muito bem.')}</p>}
				</div>
			</header>

			<Tabs value={tab} onValueChange={setTab}>
				<TabsList variant="line" aria-label={tr('Course sections', 'Seções do curso')} className="h-11 w-full max-w-full justify-start gap-5 overflow-x-auto border-b border-border p-0">
					<TabsTrigger value="content" className={tabClass}>{tr('Content', 'Conteúdo')}</TabsTrigger>
					<TabsTrigger value="overview" className={tabClass}>{tr('Overview', 'Visão geral')}</TabsTrigger>
					<TabsTrigger value="materials" className={tabClass}>{tr('Materials', 'Materiais')}<span className="font-mono text-xs tabular-nums">{materials.length}</span></TabsTrigger>
{studySyncSupported && <TabsTrigger value="notes" className={tabClass}>{tr('Notes', 'Notas')}<span className="font-mono text-xs tabular-nums">{courseNotes.length}</span></TabsTrigger>}
{studySyncSupported && <TabsTrigger value="cards" className={tabClass}>{tr('Cards', 'Cartões')}<span className="font-mono text-xs tabular-nums">{courseCards.length}</span></TabsTrigger>}
				</TabsList>
				<div className="grid items-start gap-8 pt-6 lg:grid-cols-[minmax(0,1fr)_300px]">
					<div className="min-w-0">
				<TabsContent value="content" className="pt-0">
					<div className="min-w-0 space-y-3">
						{!readingOnly && concerns.length > 0 && <StructureNotice concerns={concerns} />}
						{showCurriculum && (
							<div className="flex flex-wrap items-center gap-2">
								<div role="search" className="relative h-8 min-w-0 basis-full sm:basis-60">
									<Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
									<Input type="search" value={lessonQuery} onChange={(event) => { setLessonQuery(event.target.value); if (event.target.value) setReorderMode(false); }} placeholder={tr('Find a lesson', 'Buscar aula')} aria-label={tr('Find a lesson', 'Buscar aula')} className="h-8 rounded-lg pl-8 text-[13px]" />
								</div>
								{studySyncSupported && lessons.length > 0 && (
									<div role="group" aria-label={tr('Filter lessons', 'Filtrar aulas')} className="flex flex-wrap gap-2">
										{statusChips.map(({ id, label, count }) => (
											<button key={id} type="button" aria-pressed={status === id} disabled={id !== 'all' && id !== status && count === 0} onClick={() => { const next = status === id ? 'all' : id; setStatus(next); if (next !== 'all') setReorderMode(false); }}
												className="h-7 pointer-coarse:h-11 rounded-[7px] border border-[var(--study-rule)] bg-card px-2.5 text-[13px] font-medium text-secondary-foreground transition-colors hover:bg-[var(--segment)] focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none disabled:opacity-45 aria-pressed:border-foreground aria-pressed:bg-foreground aria-pressed:text-background">
												{label}
											</button>
										))}
									</div>
								)}
								<span className="ml-auto flex gap-1">
									<Button type="button" variant="ghost" size="sm" onClick={() => setSignal(({ n }) => ({ open: true, n: n + 1 }))}>{tr('Expand all', 'Expandir tudo')}</Button>
									<Button type="button" variant="ghost" size="sm" onClick={() => setSignal(({ n }) => ({ open: false, n: n + 1 }))}>{tr('Collapse all', 'Recolher tudo')}</Button>
									{canReorder && <Button type="button" variant={reorderMode ? 'secondary' : 'ghost'} size="sm" aria-pressed={reorderMode} onClick={() => { const next = !reorderMode; if (next) { setLessonQuery(''); setStatus('all'); } setReorderMode(next); }}>{reorderMode ? tr('Done reordering', 'Concluir ordenação') : tr('Reorder', 'Reordenar')}</Button>}
								</span>
							</div>
						)}
						{showCurriculum ? (
							<div className="space-y-3">
								{setCourseOrder.error && <p role="alert" className="text-sm text-destructive">{tr('Could not save the lesson order. Try moving the lesson again.', 'Não foi possível salvar a ordem das aulas. Tente mover a aula novamente.')}</p>}
								{batchComplete.error && <p role="alert" className="text-sm text-destructive">{tr('Could not update lesson progress. Try the action again.', 'Não foi possível atualizar o progresso das aulas. Tente a ação novamente.')}</p>}
								{filteredNodes.length === 0 ? (
									(!scanUnverified || lessons.length > 0) && <p role="status" className="py-4 text-sm text-muted-foreground">{tr('No lessons match that filter.', 'Nenhuma aula corresponde a esse filtro.')}</p>
								) : (
									<Curriculum
										nodes={filteredNodes}
										courseId={courseId}
										completed={completed}
										favorites={favoriteMedia}
										noted={noteMedia}
										activePath={currentPath}
										initialOpenPath={hasStarted ? null : continuePath}
										resumeSeconds={resumeAt}
										signal={needle ? { open: true, n: signal.n + needle.length + 1 } : signal}
										reorderMode={reorderMode && !filtering}
										reordering={setCourseOrder.isPending}
										onMove={(parent, children) => setCourseOrder.mutate({ courseId, parent, children })}
										onBatchComplete={studySyncSupported ? (mediaIds, value) => batchComplete.mutate({ mediaIds, completed: value }) : undefined}
										batchPending={batchComplete.isPending}
									/>
								)}
							</div>
						) : documents.length === 0 && !scanUnverified ? <p className="text-muted-foreground">{tr('No lessons found in this course yet.', 'Ainda não encontramos aulas neste curso.')}</p> : null}
						{documents.length > 0 && (
							<section aria-labelledby="course-documents" className="space-y-4">
								<h2 id="course-documents" className="flex items-baseline gap-2 text-lg font-bold">
									{readingOnly ? tr('Reading list', 'Lista de leitura') : tr('Documents', 'Documentos')}
									<span className="text-sm font-normal text-muted-foreground tabular-nums">{documents.length}</span>
								</h2>
								{documentGroups.map(([folder, files]) => (
									<div key={folder || 'root'} className="space-y-2">
										{folder && <h3 className="text-xs font-semibold tracking-wide text-muted-foreground">{folder.split('/').pop()!.replace(/_/g, ' ')}</h3>}
										<ul className="divide-y rounded-lg border bg-card">
											{files.map((file) => (
												<li key={file.path}>
													<Link to={path(href('course', courseId, file.path))} className="flex min-h-11 items-center gap-3 px-4 py-2 text-sm font-medium text-primary hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
														<FileText className="size-4 shrink-0" aria-hidden="true" />
														<span className="min-w-0 flex-1 break-words">{file.name}</span>
														{file.pageCount && <span className="shrink-0 font-mono text-xs text-muted-foreground tabular-nums">{file.pageCount} p.</span>}
													</Link>
												</li>
											))}
										</ul>
									</div>
								))}
							</section>
						)}
					</div>
				</TabsContent>
				<TabsContent value="overview" className="pt-0">
					<CourseSummary course={course} modules={course.children.filter((node) => node.role !== 'lesson')} />
				</TabsContent>
				<TabsContent value="materials" className="pt-0">
					<Materials files={materials} courseId={courseId} />
				</TabsContent>
				{studySyncSupported && (
					<TabsContent value="notes" className="pt-0">
						<CourseNotes course={course} courseId={courseId} />
</TabsContent>
)}
{studySyncSupported && (
<TabsContent value="cards" className="pt-0">
<CourseCards cards={courseCards} now={now} due={dueCards} catalog={catalog.data} courseId={courseId} loading={cards.isPending} />
</TabsContent>
)}
					</div>
					<aside aria-label={tr('About this course', 'Sobre este curso')} data-course-rail className="space-y-4 lg:sticky lg:top-4">
						<CourseIncludes lessons={lessons.length} totalDuration={totalDuration} documents={documents.length} materials={materials} notes={courseNotes} onOpenMaterials={() => setTab('materials')} />
						{missingLessons > 0 && (
							<div role="note" className="flex gap-2.5 rounded-xl bg-due-soft p-4 text-[13px] leading-normal text-due-text">
								<TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
								<span><strong className="font-semibold">{missingLessons === 1 ? tr('1 lesson without media.', '1 aula sem mídia.') : tr(`${missingLessons} lessons without media.`, `${missingLessons} aulas sem mídia.`)}</strong> {tr('Progress is kept; it returns when the file is back.', 'O progresso fica guardado; ele volta quando o arquivo voltar.')}</span>
							</div>
						)}
						<CourseStudy notes={courseNotes.length} cards={courseCards.length} due={dueCards} resetting={batchComplete.isPending} onResetProgress={studySyncSupported && doneMediaIds.length > 0 ? () => setConfirmReset(true) : undefined} />
					</aside>
				</div>
			</Tabs>
			<AlertDialog open={confirmReset} onOpenChange={(open) => { setConfirmReset(open); if (!open) { setResetNotes(false); setResetCards(false); } }}>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>{tr(`Reset progress in “${course.title}”?`, `Zerar o progresso em “${course.title}”?`)}</AlertDialogTitle>
						<AlertDialogDescription>
							{tr(
								`${doneMediaIds.length} ${doneMediaIds.length === 1 ? 'completed lesson' : 'completed lessons'} will return to not started and positions will be cleared.`,
								`${doneMediaIds.length} ${doneMediaIds.length === 1 ? 'aula concluída volta' : 'aulas concluídas voltam'} a “não iniciada” e as posições são apagadas.`
							)}
						</AlertDialogDescription>
					</AlertDialogHeader>
					{(courseNotes.length > 0 || courseCards.length > 0) && (
						<div className="space-y-2 text-sm">
							<p className="font-medium text-foreground">{tr('Also delete', 'Também apagar')}</p>
							{courseNotes.length > 0 && (
								<label className="flex min-h-9 cursor-pointer items-center gap-2.5">
									<input type="checkbox" checked={resetNotes} onChange={(event) => setResetNotes(event.target.checked)} className="size-4 shrink-0 accent-destructive" />
									<span>{formatCount(courseNotes.length, tr('note', 'nota'), tr('notes', 'notas'))}</span>
								</label>
							)}
							{courseCards.length > 0 && (
								<label className="flex min-h-9 cursor-pointer items-center gap-2.5">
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
								await batchComplete.mutateAsync({ mediaIds: doneMediaIds, completed: false });
								if (resetNotes && courseNotes.length > 0) {
									await Promise.all(courseNotes.map((note) => transport.deleteNote(note.noteId)));
								}
								if (resetCards && courseCards.length > 0) {
									await Promise.all(courseCards.map((card) => transport.deleteFlashcard(card.cardId)));
								}
								setConfirmReset(false);
								setResetNotes(false);
								setResetCards(false);
							} catch (cause) {
								setResetError(cause instanceof Error ? cause.message : tr('Could not reset everything in this course.', 'Não foi possível zerar tudo neste curso.'));
							} finally {
								if (resetNotes) void client.invalidateQueries({ queryKey: ['notes'] });
								if (resetCards) void client.invalidateQueries({ queryKey: ['flashcards'] });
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
function CourseCards({ cards, now, due, catalog, courseId, loading }: { cards: Flashcard[]; now: number; due: number; catalog: Catalog | undefined; courseId: string; loading: boolean }) {
	if (loading) return <p role="status" className="text-muted-foreground">{tr('Loading cards…', 'Carregando cartões…')}</p>;
	if (cards.length === 0) return <p className="text-muted-foreground">{tr('No cards in this course yet. Cards you make in a lesson appear here.', 'Ainda não há cartões neste curso. Os cartões que você criar numa aula aparecem aqui.')}</p>;
	const stage = (card: Flashcard) => ({ new: tr('New', 'Novo'), learning: tr('Learning', 'Aprendendo'), due: tr('Due', 'Revisão'), mastered: tr('Mastered', 'Dominado') })[cardStage(card, now)];
	return (
		<div className="space-y-3">
			{due > 0 && <Link to="/review" className={buttonVariants({ variant: 'outline' })}>{due === 1 ? tr('Review 1 card', 'Revisar 1 cartão') : tr(`Review ${due} cards`, `Revisar ${due} cartões`)}</Link>}
			<ul className="divide-y divide-[var(--study-rule)] overflow-hidden rounded-xl border border-border bg-card">
				{cards.map((card) => {
					const location = findLessonLocation(catalog ?? null, card.mediaId);
					return (
						<li key={card.cardId}>
							<Link to={location ? path(href('course', courseId, location.lesson.path, card.positionSeconds)) : '/review'} className="flex min-h-[52px] items-center gap-3 px-4 py-2 hover:bg-[var(--sheet-soft)] focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
								<span className="min-w-0 flex-1">
									<span className="line-clamp-2 text-sm wrap-anywhere">{plainTextMarkdown(card.front)}</span>
									{location && <span className="block truncate text-xs text-muted-foreground">{location.lesson.title}{card.positionSeconds ? <> · <span className="font-mono">{formatDuration(card.positionSeconds)}</span></> : null}</span>}
								</span>
								<span className={cn('shrink-0 rounded-[5px] px-[7px] py-0.5 text-[11px] font-medium', STAGE_CHIP[cardStage(card, now)])}>{stage(card)}</span>
							</Link>
						</li>
					);
				})}
			</ul>
		</div>
	);
}

function CourseDescriptionBlock({
	description,
	canEdit,
	draft,
	pending,
	error,
	onStartEdit,
	onChangeDraft,
	onCancel,
	onSave
}: {
	description?: string;
	canEdit: boolean;
	draft: string | null;
	pending: boolean;
	error: string | null;
	onStartEdit: () => void;
	onChangeDraft: (next: string) => void;
	onCancel: () => void;
	onSave: () => void;
}) {
	if (draft !== null) {
		const trimmedLen = [...draft.trim()].length;
		const tooLong = trimmedLen > 2000;
		return (
			<form
				onSubmit={(event) => { event.preventDefault(); if (!tooLong) onSave(); }}
				className="max-w-[65ch] space-y-2 pt-1"
				aria-label={tr('Course description', 'Descrição do curso')}
			>
				<textarea
					rows={3}
					maxLength={2000}
					value={draft}
					onChange={(event) => onChangeDraft(event.target.value)}
					placeholder={tr('Add a short description for this course…', 'Adicione uma breve descrição para este curso…')}
					aria-label={tr('Course description', 'Descrição do curso')}
					className="w-full resize-y rounded-lg border border-input bg-background px-3 py-2 text-sm leading-relaxed outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
				/>
				{error && <p role="alert" className="text-sm text-destructive">{error}</p>}
				<div className="flex flex-wrap items-center gap-2">
					<span className="font-mono text-xs text-muted-foreground tabular-nums">{trimmedLen}/2000</span>
					<div className="ml-auto flex gap-2">
						<Button type="button" variant="outline" size="sm" disabled={pending} onClick={onCancel}>{tr('Cancel', 'Cancelar')}</Button>
						<Button type="submit" size="sm" disabled={pending || tooLong}>{pending ? tr('Saving…', 'Salvando…') : tr('Save', 'Salvar')}</Button>
					</div>
				</div>
			</form>
		);
	}
	if (!description && !canEdit) return null;
	return (
		<div className="flex max-w-[65ch] flex-wrap items-baseline gap-x-2 gap-y-1">
			{description && <p className="text-sm leading-relaxed whitespace-pre-line text-secondary-foreground">{description}</p>}
			{canEdit && (
				<Button type="button" variant="ghost" size="xs" className="-ml-1.5 h-7 gap-1 px-1.5 text-xs text-muted-foreground hover:text-foreground" onClick={onStartEdit}>
					<Pencil className="size-3" aria-hidden="true" />
					{description ? tr('Edit description', 'Editar descrição') : tr('Add description', 'Adicionar descrição')}
				</Button>
			)}
		</div>
	);
}

/** What the course holds, as one list beside the curriculum (the Udemy "this course includes" pattern). */
function CourseIncludes({ lessons, totalDuration, documents, materials, notes, onOpenMaterials }: { lessons: number; totalDuration: number; documents: number; materials: FileEntry[]; notes: { mediaId: string }[]; onOpenMaterials: () => void }) {
	const items: { icon: typeof Video; text: string }[] = [];
	if (lessons > 0) items.push({ icon: Video, text: tr(`${lessons} ${lessons === 1 ? 'lesson' : 'lessons'}`, `${lessons} ${lessons === 1 ? 'aula' : 'aulas'}`) });
	if (totalDuration > 0) items.push({ icon: Clock, text: tr(`${formatTotalDuration(totalDuration)} of content`, `${formatTotalDuration(totalDuration)} de conteúdo`) });
	if (documents > 0) items.push({ icon: FileText, text: tr(`${documents} ${documents === 1 ? 'document' : 'documents'}`, `${documents} ${documents === 1 ? 'documento' : 'documentos'}`) });
	if (notes.length > 0) items.push({ icon: Pencil, text: tr(`${notes.length} ${notes.length === 1 ? 'note' : 'notes'}`, `${notes.length} ${notes.length === 1 ? 'nota' : 'notas'}`) });
	if (items.length === 0 && materials.length === 0) return null;
	return (
		<section aria-labelledby="course-includes" className="space-y-3 rounded-xl border border-border bg-card px-5 py-[18px] text-sm">
			<h2 id="course-includes" className="text-sm font-semibold">{tr('This course includes', 'Este curso inclui')}</h2>
			<ul className="space-y-2">
				{items.map(({ icon: Icon, text }) => <li key={text} className="flex items-center gap-2.5 text-secondary-foreground"><Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />{text}</li>)}
				{materials.length > 0 && (
					<li className="flex items-center gap-2.5 text-secondary-foreground">
						<Paperclip className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
						<span className="min-w-0 flex-1">{summarizeMaterials(materials)}</span>
						<button type="button" onClick={onOpenMaterials} className="shrink-0 rounded-md px-1 underline underline-offset-4 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">{tr('Open', 'Abrir')}</button>
					</li>
				)}
			</ul>
		</section>
	);
}

/** "Seu estudo aqui": what the learner has made in this course, with the way into its review. */
function CourseStudy({ notes, cards, due, resetting, onResetProgress }: { notes: number; cards: number; due: number; resetting: boolean; onResetProgress?: () => void }) {
	if (!studySyncSupported) return null;
	return (
		<section aria-labelledby="course-study" className="space-y-2.5 rounded-xl border border-border bg-card px-5 py-[18px]">
			<h2 id="course-study" className="text-sm font-semibold">{tr('Your study here', 'Seu estudo aqui')}</h2>
			<dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1.5 text-[13px]">
				<dt className="text-muted-foreground">{tr('Notes', 'Notas')}</dt><dd className="font-mono tabular-nums">{notes}</dd>
				<dt className="text-muted-foreground">{due > 0 ? tr(`Cards (${due} due)`, `Cartões (${due} devidos)`) : tr('Cards', 'Cartões')}</dt><dd className="font-mono tabular-nums">{cards}</dd>
			</dl>
			{due > 0 && <Link to="/review" className={cn(buttonVariants({ variant: 'outline' }), 'mt-1 w-full')}>{due === 1 ? tr('Review 1 card', 'Revisar 1 cartão') : tr(`Review ${due} cards`, `Revisar ${due} cartões`)}</Link>}
			{onResetProgress && (
				<Button type="button" variant="ghost" size="sm" className="-ml-2" disabled={resetting} onClick={onResetProgress}>
					<RotateCcw className="size-3.5" aria-hidden="true" />{tr('Reset course progress', 'Reiniciar progresso do curso')}
				</Button>
			)}
		</section>
	);
}

/** Overview tab: what the modules cover and where the course lives on disk. */
function CourseSummary({ course, modules }: { course: CatalogNode; modules: CatalogNode[] }) {
	const folder = course.sourceFolder === 'library' ? tr('Main library', 'Biblioteca principal') : course.sourceFolder;
	return (
		<div className="space-y-4">
			{modules.length > 0 && (
				<Panel className="rounded-[var(--radius-lg)] p-4">
					<section aria-labelledby="course-covers" className="space-y-2">
						<h2 id="course-covers" className="text-lg font-semibold">{tr('What you will study', 'O que você vai estudar')}</h2>
						<ul className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
							{modules.map((node) => {
								const count = countCatalogNode(node).lessons;
								return (
									<li key={node.path} className="flex min-h-9 items-start gap-2 py-1.5">
										<CircleCheck className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
										<span className="min-w-0 flex-1 wrap-anywhere">{node.title}{count > 0 && <span className="text-muted-foreground tabular-nums"> · {tr(`${count} ${count === 1 ? 'lesson' : 'lessons'}`, `${count} ${count === 1 ? 'aula' : 'aulas'}`)}</span>}</span>
									</li>
								);
							})}
						</ul>
					</section>
				</Panel>
			)}
			{folder && (
				<Panel className="rounded-[var(--radius-lg)] p-4">
					<section aria-labelledby="course-aside-folder" className="space-y-1 text-sm">
						<h2 id="course-aside-folder" className="text-lg font-semibold">{tr('Source folder', 'Pasta de origem')}</h2>
						<p className="break-all text-foreground/85">{folder}</p>
						<p className="text-muted-foreground">{tr('Read only. Your files are never changed.', 'Somente leitura. Seus arquivos nunca são alterados.')}</p>
					</section>
				</Panel>
			)}
		</div>
	);
}

function CourseNotes({ course, courseId }: { course: CatalogNode; courseId: string }) {
	const client = useQueryClient();
	const notes = useNotes();
	const catalog = useCatalog();
	const [query, setQuery] = useState('');
	const [editing, setEditing] = useState<{ id: string; content: string } | null>(null);
	const update = useMutation({
		mutationFn: ({ id, content }: { id: string; content: string }) => transport.updateNote(id, content),
		onSuccess: () => {
			setEditing(null);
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
				<ul className="space-y-3">
					{visible.map(({ note, location, pdf }) => (
						<li key={note.noteId} className="space-y-2 rounded-lg border bg-card p-4">
							<div className="flex flex-wrap items-center justify-between gap-2">
								<Link to={path(href('course', courseId, location.lesson.path, pdf && note.positionSeconds === 0 ? null : note.positionSeconds))} className="inline-flex min-h-11 items-center rounded-md text-sm font-medium text-primary hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
									{location.lesson.title} · {formatNotePosition(note.positionSeconds, pdf)}
								</Link>
								{editing?.id !== note.noteId && (
									<Button variant="ghost" size="sm" onClick={() => setEditing({ id: note.noteId, content: note.content })} aria-label={tr(`Edit note in ${location.lesson.title}`, `Editar nota em ${location.lesson.title}`)}>
										<Pencil aria-hidden="true" />{tr('Edit', 'Editar')}
									</Button>
								)}
							</div>
							{editing?.id === note.noteId ? (
								<form className="space-y-2" onSubmit={(event) => { event.preventDefault(); if (editing.content.trim() && !update.isPending) update.mutate({ id: editing.id, content: editing.content.trim() }); }}>
									<NoteEditor id={`course-note-${note.noteId}`} label={tr('Note text', 'Texto da nota')} focusOnOpen rows={4} value={editing.content} onChange={(content) => setEditing({ ...editing, content })} />
									<div className="flex justify-end gap-2">
										<Button type="button" variant="outline" size="sm" disabled={update.isPending} onClick={() => setEditing(null)}>{tr('Cancel', 'Cancelar')}</Button>
										<Button type="submit" size="sm" disabled={update.isPending || !editing.content.trim()}>{update.isPending ? tr('Saving…', 'Salvando…') : tr('Save', 'Salvar')}</Button>
									</div>
								</form>
							) : (
								<Markdown text={note.content} className="text-sm leading-relaxed" />
							)}
						</li>
					))}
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

type LessonStatus = 'all' | 'pending' | 'started' | 'done' | 'notes' | 'favorites';
type FilterSets = { completed: ReadonlySet<string>; favorites: ReadonlySet<string>; notes: ReadonlySet<string>; startedPath: string | null };

function lessonMatches(node: CatalogNode, status: LessonStatus, sets: FilterSets): boolean {
	const id = lessonMediaId(node);
	switch (status) {
		case 'pending': return !id || !sets.completed.has(id);
		case 'done': return Boolean(id && sets.completed.has(id));
		case 'started': return node.path === sets.startedPath && !(id && sets.completed.has(id));
		case 'notes': return Boolean(id && sets.notes.has(id));
		case 'favorites': return Boolean(id && sets.favorites.has(id));
		default: return true;
	}
}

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
