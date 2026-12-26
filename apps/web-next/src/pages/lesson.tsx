import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, ChevronLeft, ChevronRight, CircleCheck, FileText, PanelLeft, PanelRight, Search, Star, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { safeStorage } from '@/app/preferences';
import { ErrorBoundary } from '@/components/error-boundary';
import { QueryFailure } from '@/components/query-failure';
import { Curriculum, lessonLabels } from '@/components/curriculum';
import { FocusMenu } from '@/components/focus-menu';
import { GlobalSearch } from '@/components/global-search';
import { Materials } from '@/components/materials';
import { BreakOverlay } from '@/components/player/break-overlay';
import { Bookmarks } from '@/components/player/bookmarks';
import { SHORTCUTS_EVENT, ShortcutsDialog } from '@/components/player/shortcuts-dialog';
import { Flashcards, useCardDraft } from '@/components/player/flashcards';
import { PdfReader } from '@/components/player/pdf-reader';
import { UpNextPanel } from '@/components/player/up-next-panel';
import { MediaPlayer, type PlayerHandle } from '@/components/player/media-player';
import { hasDraft } from '@/components/player/study-drafts';
import { StudyNotes, useLessonNotes } from '@/components/player/study-notes';
import { Transcript } from '@/components/player/transcript';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { usePlayerPreferences } from '@/hooks/use-player-preferences';
import { useLocale } from '@/hooks/use-locale';
import { usePhone } from '@/hooks/use-phone';
import { usePageTitle } from '@/hooks/use-page-title';
import { useStore } from '@/hooks/use-store';
import { courseProgress, displayLessonTitle, playableLessons, lessonStudyMediaId } from '@/lib/catalog';
import { getLocale, tr } from '@/lib/i18n';
import { neighboringLessons } from '@/lib/navigation';
import { findLessonPdf, formatFileSize } from '@/lib/pdf';
import { findLessonText, loadText } from '@/lib/text-lesson';
import { formatDuration, mediaAvailability, mediaPlaybackKind, selectPlayableMedia, selectPlayableSubtitle, shouldAutoAdvance, studySyncSupported, subtitleFormat, subtitleLanguage } from '@/lib/player';
import { lessonPreferenceKey } from '@/lib/player-preferences';
import { normalizeForSearch } from '@/lib/search';
import { pomodoro, resetTimer, skipTimer, startTimer } from '@/lib/pomodoro-store';
import { findLesson, findLessonLocation, href } from '@/lib/router';
import { clearPosition, nextAttemptAt, progressOutbox, queuePosition } from '@/lib/progress-outbox';
import { createPositionSaver } from '@/lib/study';
import { transport, type CatalogNode, type FileEntry, type StudyProgress } from '@/lib/transport';
import { cn } from '@/lib/utils';
import { keys, useCatalog, useFavorites, useRecent, useSession, useSetLessonCompleted, useToggleLessonFavorite, useBookmarks } from '@/app/data';

const path = (hash: string) => hash.replace(/^#/, '');
const AUTO_NEXT_SECONDS = 5;
/** Writing in a field, or text of this lesson not saved yet: autoplay stays out of the way. */
const isWriting = (mediaId: string) => hasDraft(mediaId) || Boolean(document.activeElement?.matches('textarea, [contenteditable="true"], input:not([type="range"], [type="checkbox"], [type="radio"])'));
// On phones only the open tab keeps its count, so five tabs fit one row down to 320px.
const PHONE_COUNTS = 'max-sm:[&:not([data-active])>span]:hidden';

/**
 * Lesson page, laid out as a study workspace: the player, its title and the study
 * tools (Notes with timestamps, Cards) in the main column, and the course outline in a sticky column
 * beside it. On phones the outline becomes a third tab. When a focus block ends the lesson pauses and a break
 * screen covers the video (docs/design/redesign.md, "Player").
 */
export function LessonPage({ course, courseId, lessonPath: requestedPath }: { course: CatalogNode; courseId: string; lessonPath: string }) {
	useLocale();
	const session = useSession();
	const catalog = useCatalog();
	const recent = useRecent();
	const favorites = useFavorites();
	const client = useQueryClient();
	const navigate = useNavigate();
	const [params] = useSearchParams();
	const [preferences, savePreferences] = usePlayerPreferences(session.data?.user?.userId);
	const setCompleted = useSetLessonCompleted();
	const toggleFavorite = useToggleLessonFavorite();
	const player = useRef<PlayerHandle | null>(null);
	const playerArea = useRef<HTMLDivElement>(null);
	// From lg the lesson uses the full content width (app.css, html[data-lesson]).
	useEffect(() => {
		document.documentElement.dataset.lesson = '';
		return () => { delete document.documentElement.dataset.lesson; };
	}, []);
	const [time, setTime] = useState(0);
	const [duration, setDuration] = useState(0);
	// The PDF reader reports where it is, so the top bar can say how far the learner has read.
	const [pdfAt, setPdfAt] = useState<{ page: number; pages: number } | null>(null);
	const [tab, setTab] = useState('notes');
	// Phones: the study tools sit in a bottom sheet that opens from its tab strip.
	const phone = usePhone();
	const [sheetOpen, setSheetOpen] = useState(false);
	// Udemy-inspired separation: sticky right sidebar for Course Contents (or Live Transcript),
	// and clean study tabs (Overview · Notes · Cards · Timestamps) below the player.
	const [cinema, setCinema] = useStoredFlag('learnvault-cinema', false);
	const [contentOpen, setContentOpen] = useStoredFlag('learnvault-lesson-content', true);
	const [panelOpen, setPanelOpen] = useStoredFlag('learnvault-lesson-panel', true);
	const [sideMode, setSideMode] = useState<'contents' | 'transcript'>('contents');
	const [find, setFind] = useState('');
	const needle = normalizeForSearch(find.trim());
	const found = useMemo(() => (needle ? filterLessons(course.children, needle) : course.children), [course.children, needle]);
	const [noteRequest, setNoteRequest] = useState(0);
	const [cardSeed, setCardSeed] = useState<{ key: number; back: string } | null>(null);
	const [breakPhase, setBreakPhase] = useState<'break' | 'over' | null>(null);
	const timer = useStore(pomodoro);
	const [seenRound, setSeenRound] = useState(timer.lastCompleted?.at ?? 0);
	const [countdown, setCountdown] = useState<number | null>(null);

	const lesson = findLesson(catalog.data ?? null, courseId, requestedPath);
	const lessonPath = lesson?.path ?? requestedPath;
	const linkedMediaId = requestedPath !== lessonPath
		? lesson?.media.find((file) => file.path === requestedPath)?.mediaId
		: undefined;
	// A lesson with nothing to play and a PDF is a PDF lesson: the PDF is read here and drives progress.
	const pdf = lesson ? findLessonPdf(lesson) : null;
	const text = lesson ? findLessonText(lesson, Boolean(pdf)) : null;
	const location = useMemo(() => {
		const media = lesson?.media.find((file) => file.mediaId) ?? pdf;
		return media?.mediaId ? findLessonLocation(catalog.data ?? null, media.mediaId) : null;
	// eslint-disable-next-line react-hooks/preserve-manual-memoization -- the compiler cannot prove catalog.data stays untouched once the header reads lesson labels
	}, [catalog.data, lesson, pdf]);
	const { next } = neighboringLessons([course], lessonPath);
	const playableMedia = lesson ? mediaAvailability(lesson.media) === 'playable' : false;
	const preferredMediaId = linkedMediaId ?? preferences.lessons[lessonPreferenceKey(courseId, lessonPath)]?.mediaId;
	const selectedMedia = lesson && !pdf && !text ? selectPlayableMedia(lesson.media, preferredMediaId) : null;
	const audioLesson = Boolean(selectedMedia && mediaPlaybackKind(selectedMedia) === 'audio' && lesson && mediaAvailability(lesson.media) === 'playable');
	const cinemaActive = cinema && Boolean(selectedMedia && mediaPlaybackKind(selectedMedia) === 'video');
	const sidebarVisible = !cinemaActive && contentOpen;
	const mediaId = pdf?.mediaId ?? (lesson ? lessonStudyMediaId(lesson.media, preferredMediaId) : null);
	const hasNotes = studySyncSupported && Boolean(mediaId);
	const completed = useMemo(() => new Set((recent.data ?? []).filter((item) => item.completed).map((item) => item.mediaId)), [recent.data]);
	const favoriteMedia = useMemo(() => new Set(favorites.data?.mediaIds ?? []), [favorites.data]);
	const progress = useQuery({ queryKey: ['progress', mediaId], enabled: Boolean(mediaId) && studySyncSupported, queryFn: () => transport.studyProgress(mediaId!) });
	const isDone = Boolean(mediaId && (progress.data?.completed ?? completed.has(mediaId)));
	const overall = courseProgress(course, completed);
	// A position the server rejected or never received still beats an older saved one.
	const pending = useStore(progressOutbox);
	const queued = pending.find((entry) => entry.mediaId === mediaId) ?? null;
	const localPosition = queued && !progress.data?.completed &&
		queued.positionSeconds > (progress.data?.recorded ? progress.data.positionSeconds : 0)
		? queued.positionSeconds
		: null;
	// `?t=` (resume links, note timestamps) starts there; otherwise the saved position is
	// applied automatically. A completed lesson starts from the beginning unless `?t=` says otherwise.
	const rawT = params.get('t');
	const queryTime = rawT === null ? Number.NaN : Number(rawT);
	const requestedPosition = Number.isFinite(queryTime) && queryTime >= 0 ? queryTime : null;
	const savedPosition = progress.data?.recorded && !progress.data.completed && progress.data.positionSeconds > 5 ? progress.data.positionSeconds : null;
	const resumeAt = requestedPosition ?? (localPosition !== null && localPosition > 5 ? localPosition : null) ?? savedPosition;
	const pdfResumeAt = requestedPosition ?? (localPosition !== null && localPosition > 1 ? localPosition : null) ?? (progress.data?.recorded && !progress.data.completed && progress.data.positionSeconds > 1 ? progress.data.positionSeconds : null);
	const bookmarks = useBookmarks(playableMedia ? mediaId : null);
	// The transcript is the lesson's own subtitle file (.vtt or .srt), chosen the way the player chooses its track.
	const transcriptFile = lesson ? selectPlayableSubtitle(lesson.subtitles.filter((file) => ['vtt', 'srt'].includes(subtitleFormat(file.path))), preferences.lessons[lessonPreferenceKey(courseId, lessonPath)]?.subtitleId ?? undefined, preferences.subtitleLanguage) : null;

	// One saver per lesson keeps writes ordered; a failed or coalesced position stays in the
	// durable outbox until the server has it, so leaving the lesson never loses progress.
	const saver = useMemo(() => createPositionSaver(async (id, seconds) => {
		const at = nextAttemptAt();
		try {
			const saved = await transport.recordPosition(id, seconds);
			clearPosition(id, at);
			return saved;
		} catch (cause) {
			queuePosition({ mediaId: id, positionSeconds: seconds, at });
			throw cause;
		}
	}), []);
	const recordPosition = async (id: string, seconds: number) => {
		if (!studySyncSupported) return;
		const result = await saver.request(id, seconds);
		if (result.kind === 'saved') {
			client.setQueryData(['progress', id], result.progress);
			client.setQueryData<StudyProgress[]>(keys.recent, (items = []) => [result.progress, ...items.filter((item) => item.mediaId !== id)]);
		}
	};

	// Retry an unsaved position when the lesson opens and when the tab comes back. A newer
	// server position wins over the queue; an older one leaves the local position as resume point.
	useEffect(() => {
		if (!mediaId || progress.isPending) return;
		const flush = () => {
			// A save in flight already carries a newer position; retrying now would only
			// queue an older one behind it and let it land last.
			if (saver.saving) return;
			const entry = progressOutbox.get().find((item) => item.mediaId === mediaId);
			if (!entry) return;
			const remote = progress.data;
			if (remote?.completed || (remote?.recorded && remote.positionSeconds >= entry.positionSeconds)) {
				clearPosition(mediaId, entry.at);
				return;
			}
			void recordPosition(mediaId, entry.positionSeconds);
		};
		flush();
		const onVisibility = () => { if (document.visibilityState === 'visible') flush(); };
		document.addEventListener('visibilitychange', onVisibility);
		return () => document.removeEventListener('visibilitychange', onVisibility);
	}, [mediaId, progress.isPending, progress.data]); // eslint-disable-line react-hooks/exhaustive-deps -- recordPosition is recreated each render; the effect follows the lesson and its saved progress

	const lessonNotes = useLessonNotes(mediaId);
	const lessonCards = useQuery({ queryKey: ['flashcards', mediaId], enabled: Boolean(mediaId) && studySyncSupported, queryFn: () => transport.listFlashcards(mediaId!) });
	const noteCount = lessonNotes.data?.length ?? 0;
	const cardCount = lessonCards.data?.length ?? 0;
	const cardDraft = useCardDraft(mediaId ?? '');
	const goTo = (target: string) => navigate(path(href('course', courseId, target)));
	const complete = (id: string, done: boolean) => setCompleted.mutate({ mediaId: id, completed: done }, { onSuccess: (updated) => client.setQueryData(['progress', id], updated) });
	const finished = (id: string) => {
		if (studySyncSupported) complete(id, true);
		if (shouldAutoAdvance(preferences.autoNext, Boolean(next)) && !isWriting(id)) setCountdown(AUTO_NEXT_SECONDS);
	};

	// Reset per-lesson state when the lesson changes.
	const [shownLesson, setShownLesson] = useState(requestedPath);
	if (shownLesson !== requestedPath) {
		setShownLesson(requestedPath);
		setCountdown(null);
		setNoteRequest(0);
		setCardSeed(null);
		setTime(0);
		setDuration(0);
		setPdfAt(null);
		setSideMode('contents');
	}

	const nextPath = next?.path ?? null;
	useEffect(() => {
		if (countdown === null) return;
		if (countdown === 0) {
			if (nextPath) navigate(path(href('course', courseId, nextPath)));
			return;
		}
		const timer = setTimeout(() => setCountdown((value) => (value === null || (mediaId && isWriting(mediaId)) ? null : value - 1)), 1000);
		return () => clearTimeout(timer);
	}, [countdown, courseId, mediaId, navigate, nextPath]);

	// A finished focus block pauses the lesson (if the setting is on); a finished break offers to resume.
	// Derived while rendering, like the per-lesson reset above; the effect below only pauses the media.
	const finishedRound = timer.lastCompleted;
	if (finishedRound && finishedRound.at !== seenRound) {
		setSeenRound(finishedRound.at);
		if (finishedRound.mode === 'focus') {
			if (timer.settings.pauseVideoOnRoundEnd) setBreakPhase('break');
		} else if (breakPhase === 'break') {
			setBreakPhase('over');
		}
	}
	// Starting the next focus round from the timer card or the top bar ends the break screen.
	if (breakPhase && timer.mode === 'focus' && timer.status !== 'idle') setBreakPhase(null);
	useEffect(() => {
		if (breakPhase === 'break') player.current?.pause();
	}, [breakPhase]);

	const exitCinema = useCallback(() => {
		setCinema(false);
		playerArea.current?.querySelector<HTMLButtonElement>('button[aria-keyshortcuts="t"]')?.focus({ preventScroll: true });
	}, [setCinema]);
	useEffect(() => {
		if (!cinemaActive) return;
		const leave = (event: globalThis.KeyboardEvent) => {
			if (event.key !== 'Escape' || event.defaultPrevented || document.fullscreenElement || breakPhase) return;
			if (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]')) return;
			exitCinema();
		};
		window.addEventListener('keydown', leave);
		return () => window.removeEventListener('keydown', leave);
	}, [cinemaActive, breakPhase, exitCinema]);

	const missingTitle = tr('Lesson not found', 'Aula não encontrada');
	const displayTitle = lesson ? displayLessonTitle(lesson.title, location?.moduleTitle) : missingTitle;
	usePageTitle(lesson ? `${displayTitle} · ${course.title}` : missingTitle);

	const sequence = useMemo(() => playableLessons(course), [course]);
	const labels = useMemo(() => lessonLabels(course.children), [course.children]);
	if (!lesson) {
		return (
			<div className="space-y-4">
				<BackLink course={course} courseId={courseId} />
				<h1 className="text-2xl font-semibold">{missingTitle}</h1>
				{catalog.isError && <QueryFailure message={tr('Could not load the course.', 'Não foi possível carregar o curso.')} retry={() => void catalog.refetch()} />}
				<p className="text-muted-foreground">{tr('It may have been renamed or removed. Pick a lesson from the course.', 'Ela pode ter sido renomeada ou removida. Escolha uma aula do curso.')}</p>
			</div>
		);
	}

	const position = sequence.findIndex((item) => item.path === lessonPath);
	const hasCards = hasNotes;
	const subtitleLangs = [...new Set(lesson.subtitles.map((file) => subtitleLanguage(file.name)?.split(/[-_]/)[0].toUpperCase()).filter(Boolean))] as string[];
	const subtitleLabel = lesson.subtitles.length === 0 ? null : subtitleLangs.length > 0 ? `${tr('subtitles', 'legendas')} ${new Intl.ListFormat(getLocale(), { type: 'conjunction' }).format(subtitleLangs)}` : tr('with subtitles', 'com legendas');
	// "N materials" in the meta line opens the Overview tab and scrolls to the materials list below the player.
	const showMaterials = () => {
		setTab('overview');
		setSheetOpen(true);
		requestAnimationFrame(() => {
			const target = document.querySelector<HTMLElement>('[data-lesson-materials]');
			if (!target) return;
			if (target instanceof HTMLDetailsElement) target.open = true;
			target.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
			target.focus?.();
		});
	};
	const activeTab = (tab === 'notes' && !hasNotes) || (tab === 'cards' && !hasCards) || (tab === 'marks' && !(hasNotes && playableMedia)) || (tab === 'transcript' && !(hasNotes && playableMedia)) ? 'overview' : tab;
	const openNotes = () => {
		if (hasNotes) {
			setTab('notes');
			setSheetOpen(true);
			setNoteRequest((value) => value + 1);
		}
	};
	const toggleTranscript = () => {
		if (!hasNotes || !playableMedia) return;
		if (phone) {
			setTab('transcript');
			setSheetOpen(true);
			return;
		}
		if (sidebarVisible && sideMode === 'transcript') {
			setSideMode('contents');
			return;
		}
		if (cinemaActive) setCinema(false);
		setSideMode('transcript');
		setContentOpen(true);
	};
	const closeBreak = () => setBreakPhase(null);

	const moduleTitle = location?.moduleTitle === displayTitle ? null : location?.moduleTitle;
	const materialCount = lesson.materials.length + lesson.subtitles.length;
	// Shared by the optional left outline rail and the panel's Contents tab.
	const outline = (
		<div className="space-y-3">
		<div className="sr-only">
			<h2 className="text-base font-semibold">{tr('Course contents', 'Conteúdo do curso')}</h2>
			<p className="text-xs text-muted-foreground tabular-nums">{tr(`${overall.done} of ${overall.total} video lessons done`, `${overall.done} de ${overall.total} videoaulas concluídas`)}</p>
		</div>
		<div role="search" className="relative">
			<Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
			<Input type="search" value={find} onChange={(event) => setFind(event.target.value)} placeholder={tr('Find a lesson', 'Buscar aula')} aria-label={tr('Find a lesson', 'Buscar aula')} className="pl-9" />
		</div>
		{found.length === 0 ? <p role="status" className="py-3 text-sm text-muted-foreground">{tr('No lesson matches.', 'Nenhuma aula corresponde.')}</p> : <Curriculum compact nodes={found} courseId={courseId} completed={completed} favorites={favoriteMedia} activePath={lessonPath} signal={needle ? { open: true, n: needle.length } : undefined} />}

		</div>
	);
	const favoriteButton = studySyncSupported && mediaId && (
		<Button variant="ghost" size="icon" aria-pressed={favoriteMedia.has(mediaId)} disabled={toggleFavorite.isPending} onClick={() => toggleFavorite.mutate({ mediaId, favorite: !favoriteMedia.has(mediaId) })} aria-label={favoriteMedia.has(mediaId) ? tr('Remove lesson from favorites', 'Remover aula dos favoritos') : tr('Favorite lesson', 'Favoritar aula')} className={favoriteMedia.has(mediaId) ? 'text-due' : 'text-muted-foreground'}>
			<Star className={cn(favoriteMedia.has(mediaId) && 'fill-current')} aria-hidden="true" />
		</Button>
	);
	const markButton = studySyncSupported && mediaId && (
		<Button variant="outline" className="max-sm:h-11" aria-pressed={isDone} disabled={setCompleted.isPending} title={tr('Mark or unmark this lesson completed regardless of playback position', 'Marcar ou desmarcar esta aula como concluída, independente da posição do vídeo')} onClick={() => complete(mediaId, !isDone)}>
						<CircleCheck className={cn(isDone && 'text-primary')} />{isDone ? tr('Completed', 'Concluída') : tr('Mark as completed', 'Marcar como concluída')}
					</Button>
	);
	const makeCard = (content: string, at: number | null) => {
		player.current?.pause();
		setTab('cards');
		cardDraft.fromNote(content, at);
		setCardSeed({ key: (cardSeed?.key ?? 0) + 1, back: content });
	};
	// Both buttons go back to the saved state when the server refuses, so the reason is said beside them.
	const { variables: mark, isError: markFailed } = setCompleted;
	const { variables: star, isError: starFailed } = toggleFavorite;
	const saveFailure = <>
		{markFailed && mark.mediaId === mediaId && <QueryFailure message={mark.completed ? tr('This lesson could not be marked as completed.', 'Não foi possível marcar esta aula como concluída.') : tr('This lesson could not be marked as not completed.', 'Não foi possível desmarcar esta aula.')} retry={() => complete(mark.mediaId, mark.completed)} />}
		{starFailed && star.mediaId === mediaId && <QueryFailure message={tr('Your favorites could not be updated.', 'Não foi possível atualizar seus favoritos.')} retry={() => toggleFavorite.mutate(star)} />}
	</>;
	// The notes and cards panels sit in the side column of a lesson and in the right panel of the PDF reader.
	const notesPanel = hasNotes && mediaId ? (
		<StudyNotes
			key={mediaId}
			mediaId={mediaId}
			currentTime={time}
			onSeek={!pdf && !text ? (seconds) => player.current?.seek(seconds) : undefined}
			addRequest={noteRequest}
			onMakeCard={hasCards ? (note) => makeCard(note.content, !pdf && !text ? note.positionSeconds : null) : undefined}
			allNotesTo={`/notes?course=${encodeURIComponent(courseId)}`}
		/>
	) : null;
	const transcriptPanel = hasNotes && mediaId && playableMedia ? (
		<Transcript key={mediaId} file={transcriptFile} courseId={courseId} mediaId={mediaId} time={time} onSeek={(seconds) => player.current?.seek(seconds)} onMakeCard={makeCard} />
	) : null;
	const cardsPanel = hasCards && mediaId ? (
		<Flashcards key={mediaId} mediaId={mediaId} courseId={courseId} currentTime={time} cardSeed={cardSeed} onSeek={!pdf && !text ? (seconds) => player.current?.seek(seconds) : undefined} />
	) : null;
	const header = (
		<header className="flex items-center justify-between gap-3 lg:sticky lg:top-0 lg:z-30 lg:h-[52px] lg:flex-nowrap lg:gap-2 lg:border-b lg:border-border lg:bg-card lg:px-3">
			<Link to={path(href('course', courseId))} aria-label={tr('Back to course', 'Voltar ao curso')} className="hidden size-9 shrink-0 items-center justify-center rounded-lg text-secondary-foreground hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none lg:inline-flex"><ChevronLeft className="size-[18px]" strokeWidth={1.75} aria-hidden="true" /></Link>
			{pdf && <Button variant="ghost" size="icon" className="hidden shrink-0 @min-[56rem]/lesson:inline-flex" aria-pressed={contentOpen} onClick={() => setContentOpen(!contentOpen)} aria-label={contentOpen ? tr('Hide contents', 'Ocultar conteúdo') : tr('Show contents', 'Mostrar conteúdo')}><PanelLeft strokeWidth={1.75} /></Button>}
			<nav aria-label={tr('Breadcrumb', 'Caminho')} className="flex min-w-0 flex-1 items-center gap-1.5 text-sm lg:text-[13px]">
				<Link to={path(href('course', courseId))} className="inline-flex min-h-11 min-w-0 items-center gap-1 font-medium text-muted-foreground hover:text-foreground">
					<ChevronLeft className="size-4 shrink-0 lg:hidden" aria-hidden="true" /><span className="truncate">{course.title}</span>
				</Link>
				{moduleTitle && <span aria-hidden="true" className="hidden text-muted-foreground lg:inline">/</span>}
				{moduleTitle && <span className="hidden min-w-0 truncate text-muted-foreground lg:inline">{moduleTitle}</span>}
				<span aria-hidden="true" className="hidden text-muted-foreground lg:inline">/</span>
				<span aria-current="page" className="hidden min-w-0 truncate font-medium lg:inline">{labels.get(lessonPath) && `${labels.get(lessonPath)} `}{displayTitle}</span>
			</nav>
			<div className="flex shrink-0 items-center gap-1.5">
				{cinemaActive && <Button variant="secondary" className="hidden lg:inline-flex" onClick={exitCinema}>{tr('Exit cinema', 'Sair do cinema')}</Button>}
				{pdf && (pdfAt || pdf.pageCount) && (
					<span className="hidden text-xs text-muted-foreground lg:inline">
						{pdfAt
							? <>{tr('Read up to p.', 'Lido até a p.')} <span className="font-mono tabular-nums">{pdfAt.page}</span> {tr('of', 'de')} <span className="font-mono tabular-nums">{pdfAt.pages}</span></>
							: <><span className="font-mono tabular-nums">{pdf.pageCount}</span> {pdf.pageCount === 1 ? tr('page', 'página') : tr('pages', 'páginas')}</>}
					</span>
				)}
				{pdf && studySyncSupported && mediaId && (
					<Button variant="ghost" size="icon" className="hidden lg:inline-flex" aria-pressed={favoriteMedia.has(mediaId)} disabled={toggleFavorite.isPending} onClick={() => toggleFavorite.mutate({ mediaId, favorite: !favoriteMedia.has(mediaId) })} aria-label={favoriteMedia.has(mediaId) ? tr('Remove lesson from favorites', 'Remover aula dos favoritos') : tr('Favorite lesson', 'Favoritar aula')}>
						<Star className={cn(favoriteMedia.has(mediaId) ? 'fill-current text-due' : 'text-muted-foreground')} aria-hidden="true" />
					</Button>
				)}
				{phone && <Button variant="ghost" size="icon" aria-label={tr('Search', 'Buscar')} onClick={(event) => { event.currentTarget.focus(); window.dispatchEvent(new Event('learnvault:search')); }}><Search strokeWidth={1.75} aria-hidden="true" /></Button>}
				<span className="hidden items-center gap-0.5 max-sm:flex lg:flex"><FocusMenu /><GlobalSearch collapsed shortcut={/Mac|iPhone|iPad|iPod/.test(navigator.userAgent) ? '⌘K' : 'Ctrl K'} /></span>
				{!phone && markButton}
				{next && <Button className="hidden lg:inline-flex" onClick={() => goTo(next.path)}>{tr('Next', 'Próxima')}{labels.get(next.path) ? `: ${labels.get(next.path)}` : ''}<ArrowRight aria-hidden="true" /></Button>}
				{pdf ? (
					<Button variant="ghost" size="icon" className="hidden shrink-0 lg:inline-flex" aria-pressed={panelOpen} onClick={() => setPanelOpen(!panelOpen)} aria-label={panelOpen ? tr('Hide panel', 'Ocultar painel') : tr('Show panel', 'Mostrar painel')}><PanelRight strokeWidth={1.75} /></Button>
				) : !cinemaActive ? (
					<Button variant="ghost" size="icon" className="hidden shrink-0 lg:inline-flex" aria-pressed={contentOpen} onClick={() => setContentOpen(!contentOpen)} aria-label={contentOpen ? tr('Hide contents', 'Ocultar conteúdo') : tr('Show contents', 'Mostrar conteúdo')}><PanelRight strokeWidth={1.75} /></Button>
				) : null}
			</div>
		</header>
	);
	if (pdf) {
		return (
			<div className={cn('@container/lesson flex min-h-0 flex-col lg:h-dvh', phone && 'pb-[calc(5.5rem+env(safe-area-inset-bottom))]')}>
				{header}
				<h1 className="sr-only">{displayTitle}</h1>
				{saveFailure}
				{progress.isError && <QueryFailure message={tr('Could not load your progress for this lesson.', 'Não foi possível carregar seu progresso nesta aula.')} retry={() => void progress.refetch()} />}
				{localPosition !== null && <p role="status" aria-live="polite" className="px-3 py-1 text-sm text-muted-foreground">{tr('Progress is not saved yet. It will retry when the connection is back.', 'O progresso ainda não foi salvo. Vamos tentar de novo quando a conexão voltar.')}</p>}
				{!studySyncSupported || !progress.isPending ? (
					<ErrorBoundary key={pdf.mediaId ?? pdf.path}>
						<PdfReader key={`${pdf.path}:${requestedPosition ?? ''}`} file={pdf} courseId={courseId} initialPage={pdfResumeAt} onPage={(page, pages) => { setPdfAt({ page, pages }); if (pdf.mediaId) void recordPosition(pdf.mediaId, page); }} preferences={preferences} onPreferencesChange={savePreferences} course={outline} leftOpen={contentOpen} onLeftOpen={setContentOpen} rightOpen={panelOpen} onRightOpen={setPanelOpen} openTab={cardSeed ? { id: 'cards', key: cardSeed.key } : undefined} tabs={[
							{ id: 'contents', label: tr('Contents', 'Conteúdo'), content: outline },
							...(notesPanel ? [{ id: 'notes', label: tr('Notes', 'Notas'), count: noteCount, content: notesPanel }] : []),
							...(cardsPanel ? [{ id: 'cards', label: tr('Cards', 'Cartões'), count: cardCount, content: cardsPanel }] : [])
						]} />
					</ErrorBoundary>
				) : <p role="status" className="p-4 text-muted-foreground">{tr('Loading…', 'Carregando…')}</p>}
				{phone && markButton && <div className="px-3 pt-3">{markButton}</div>}
			</div>
		);
	}
	const phoneSheet = phone && !audioLesson;
	return (
		<div className={cn('@container/lesson space-y-3.5 lg:space-y-0', phoneSheet && 'pb-[calc(min(28dvh,13rem)+env(safe-area-inset-bottom))]')}>
			{!pdf && !text && <ShortcutsDialog />}
			{header}

			{progress.isError && <QueryFailure message={tr('Could not load your progress for this lesson.', 'Não foi possível carregar seu progresso nesta aula.')} retry={() => void progress.refetch()} />}

			<div className={cn('grid gap-x-0 gap-y-6 lg:gap-y-0 lg:items-start', sidebarVisible ? 'lg:grid-cols-[minmax(0,1fr)_340px] [:root[data-sidebar=left]_&]:lg:grid-cols-[340px_minmax(0,1fr)]' : 'lg:grid-cols-[minmax(0,1fr)]')}>
				{/* Udemy-inspired main stage: player on top, clean study tabs directly below it. */}
				<div className={cn('min-w-0 space-y-4 lg:col-start-1 lg:row-start-1 lg:px-6 lg:py-5', sidebarVisible && '[:root[data-sidebar=left]_&]:lg:col-start-2', phone && 'flex flex-col gap-3 space-y-0')}>
					<div ref={playerArea} className={cn('relative', !pdf && !text && 'max-sm:order-first max-sm:-mx-5', !pdf && !text && playableMedia && !audioLesson && 'max-lg:sticky max-lg:top-0 max-lg:z-20 max-lg:bg-background', cinemaActive && 'lg:rounded-[var(--radius-lg)] lg:bg-[#141210] lg:p-5')}>
						{/* While the break screen is up, the player under it takes no focus or keys. */}
						<div inert={Boolean(breakPhase)}>
						{text ? (
							<TextLesson file={text} courseId={courseId} />
						) : (
						<ErrorBoundary key={`${courseId}/${lessonPath}`}>
						<MediaPlayer
							lesson={lesson}
							courseId={courseId}
							initialPosition={resumeAt}
							preferredMediaId={preferredMediaId}
							onSelectMedia={linkedMediaId ? () => navigate(path(href('course', courseId, lessonPath)), { replace: true }) : undefined}
							preferences={preferences}
							onPreferencesChange={savePreferences}
							onPosition={recordPosition}
							onEnded={finished}
							onTime={setTime}
							onDuration={setDuration}
							onOpenNotes={openNotes}
							bookmarks={bookmarks.data?.map((bookmark) => ({ id: bookmark.bookmarkId, positionSeconds: bookmark.positionSeconds, label: bookmark.label }))}
							markers={hasNotes ? lessonNotes.data?.map((note) => note.positionSeconds) : undefined}
							cinema={cinemaActive}
							onCinema={() => setCinema(!cinema)}
							transcriptOpen={phone ? activeTab === 'transcript' && sheetOpen : sidebarVisible && sideMode === 'transcript'}
							onTranscript={hasNotes && playableMedia ? toggleTranscript : undefined}
							handle={(value) => { player.current = value; }}
							audioHeading={audioLesson ? { title: displayTitle, context: [moduleTitle, position >= 0 ? tr(`Track ${position + 1} of ${sequence.length}`, `Faixa ${position + 1} de ${sequence.length}`) : null].filter(Boolean).join(' · '), action: favoriteButton } : undefined}
						/>
						</ErrorBoundary>
						)}
						</div>
						{countdown !== null && next && !breakPhase && (
							<UpNextPanel seconds={countdown} total={AUTO_NEXT_SECONDS} done={tr(`${displayTitle} completed${location?.moduleTitle ? ` · ${location.moduleTitle}` : ''}`, `${displayTitle} concluída${location?.moduleTitle ? ` · ${location.moduleTitle}` : ''}`)} nextTitle={next.title} onPlayNow={() => goTo(next.path)} onCancel={() => setCountdown(null)} onReplay={() => { setCountdown(null); player.current?.seek(0); player.current?.play(); }} />
						)}
						{breakPhase && (
							<BreakOverlay
								phase={breakPhase}
								mode={timer.mode}
								remainingSeconds={timer.remainingSeconds}
								running={timer.status === 'running'}
								notes={noteCount}
								resumeAt={!pdf && !text && (time > 0 || (resumeAt !== null && resumeAt > 0)) ? Math.floor(time > 0 ? time : resumeAt!) : undefined}
								onStart={startTimer}
								onOpenNotes={() => { openNotes(); closeBreak(); }}
								onSkip={() => { skipTimer(); closeBreak(); player.current?.play(); }}
								onEnd={() => { resetTimer(); closeBreak(); }}
								onResume={() => { closeBreak(); player.current?.play(); }}
							/>
						)}
					</div>

					{localPosition !== null && (
						<p role="status" aria-live="polite" className="text-sm text-muted-foreground">
							{tr('Progress is not saved yet. It will retry when the connection is back.', 'O progresso ainda não foi salvo. Vamos tentar de novo quando a conexão voltar.')}
						</p>
					)}

					<div className="flex flex-wrap items-start gap-x-3 gap-y-2">
						<div className={cn('min-w-0 flex-1 basis-52 space-y-1', audioLesson && 'sr-only')}>
							<h1 className="font-heading text-2xl leading-tight font-medium tracking-[-0.015em] text-balance [overflow-wrap:anywhere] max-sm:text-lg lg:text-2xl">{displayTitle}</h1>
							<p className="text-[13px] text-muted-foreground">
								{[
									text ? tr('Text', 'Texto') : audioLesson ? tr('Audio', 'Áudio') : tr('Video', 'Vídeo'),
									duration > 0 || (selectedMedia?.durationSeconds ?? 0) > 0 ? <span key="d" className="font-mono tabular-nums">{formatDuration(duration > 0 ? duration : selectedMedia!.durationSeconds!)}</span> : null,
									position >= 0 ? <span key="p" className="tabular-nums">{tr(`Lesson ${position + 1} of ${sequence.length}`, `Aula ${position + 1} de ${sequence.length}`)}</span> : null,
									subtitleLabel,
									materialCount > 0 ? <button key="m" type="button" onClick={showMaterials} className="inline-flex min-h-6 items-center underline underline-offset-2 hover:text-foreground">{materialCount === 1 ? tr('1 material', '1 material') : tr(`${materialCount} materials`, `${materialCount} materiais`)}</button> : null
								].filter(Boolean).flatMap((part, index) => (index === 0 ? [part] : [<span key={`s${index}`} aria-hidden="true"> · </span>, part]))}
							</p>
						</div>
						{!audioLesson && favoriteButton}
						{phone && markButton}
						{next && playableMedia && <label className="inline-flex min-h-11 shrink-0 cursor-pointer items-center gap-2 text-[13px] whitespace-nowrap text-secondary-foreground hover:text-foreground has-[:focus-visible]:ring-3 has-[:focus-visible]:ring-ring/50 max-sm:ml-auto" title={tr('When playback ends, mark completed and advance after 5 s', 'Ao chegar ao fim, marca como concluída e avança em 5 s')}>
							<input type="checkbox" className="peer sr-only" checked={preferences.autoNext} onChange={(event) => savePreferences({ ...preferences, autoNext: event.target.checked })} />
							<span aria-hidden="true" className="relative inline-flex h-[18px] w-[30px] shrink-0 items-center rounded-full bg-border-strong/45 transition-colors duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] peer-checked:bg-primary">
								<span className={cn('size-3.5 translate-x-0.5 rounded-full bg-card shadow-xs transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)]', preferences.autoNext && 'translate-x-[14px]')} />
							</span>
							{tr('Autoplay next', 'Próxima automática')}
						</label>}
					</div>

					{saveFailure}

					{(next || (!pdf && playableMedia && resumeAt !== null && time < resumeAt)) && <div className={cn('flex flex-wrap items-center gap-x-3 gap-y-2 text-sm', !(playableMedia && resumeAt !== null && time < resumeAt) && 'lg:hidden')}>
						{!pdf && playableMedia && resumeAt !== null && time < resumeAt && (
							<Button variant="secondary" onClick={() => player.current?.seek(resumeAt)}>{tr(`Resume from ${formatDuration(resumeAt)}`, `Retomar de ${formatDuration(resumeAt)}`)}</Button>
						)}
						{next && <Button variant="ghost" onClick={() => goTo(next.path)} className="h-auto min-h-11 max-w-full min-w-0 justify-start px-2.5 py-2 text-left whitespace-normal lg:hidden"><span className="shrink-0 text-muted-foreground">{tr('Up next', 'A seguir')}:</span><span className="min-w-0 font-medium [overflow-wrap:anywhere]">{next.title}</span><ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" /></Button>}
					</div>}

					{/* Below-the-video workspace: 4 clean tabs on desktop (Overview · Notes · Cards · Timestamps); bottom sheet with Contents & Transcript on phones (in-flow for audio lessons). */}
					<div className={cn(
						phoneSheet
							? ['fixed inset-x-0 bottom-0 z-40 flex flex-col rounded-t-[18px] border-t border-border bg-card pb-[env(safe-area-inset-bottom)] shadow-[0_-16px_40px_-20px_rgba(0,0,0,.4)]', sheetOpen ? 'h-[min(65dvh,max(16rem,calc(100dvh-23rem)))]' : 'h-[min(28dvh,13rem)]']
							: 'pt-1'
					)}>
						{phoneSheet && (
							<button type="button" aria-expanded={sheetOpen} aria-label={sheetOpen ? tr('Close study panel', 'Fechar painel de estudo') : tr('Open study panel', 'Abrir painel de estudo')} onClick={() => setSheetOpen(!sheetOpen)} className="mx-auto flex min-h-11 w-full shrink-0 items-center justify-center focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
								<i aria-hidden="true" className="h-1 w-9 rounded-full bg-border-strong" />
							</button>
						)}
						<Tabs value={activeTab} onValueChange={(value) => { setTab(String(value)); setSheetOpen(true); }} className={cn('gap-0', phoneSheet && 'min-h-0 flex-1')}>
							<TabsList variant="line" aria-label={tr('Lesson tools', 'Ferramentas da aula')} onClickCapture={() => setSheetOpen(true)} onKeyDownCapture={(event) => { if (event.key === 'Enter' || event.key === ' ') setSheetOpen(true); }} className={cn("w-full justify-start gap-5 overflow-x-auto border-b border-border px-0 group-data-horizontal/tabs:h-11 [&>[role=tab]]:h-11 [&>[role=tab]]:flex-none [&>[role=tab]]:rounded-none [&>[role=tab]]:px-0 [&>[role=tab]]:text-[13.5px] [&>[role=tab]]:after:inset-x-0 [&>[role=tab]]:after:-bottom-px [&>[role=tab]]:after:rounded-none", phone && 'gap-x-3 px-3 group-data-horizontal/tabs:h-auto flex-wrap [&>[role=tab]]:text-[12.5px]')}>
								<TabsTrigger value="overview">{tr('Overview', 'Visão geral')}</TabsTrigger>
								{hasNotes && <TabsTrigger value="notes" className={PHONE_COUNTS}>{tr('Notes', 'Notas')}{' '}<span className="font-mono text-[11px] tabular-nums text-muted-foreground">{noteCount}</span></TabsTrigger>}
								{hasCards && <TabsTrigger value="cards" className={PHONE_COUNTS}>{tr('Cards', 'Cartões')}{' '}<span className="font-mono text-[11px] tabular-nums text-muted-foreground">{cardCount}</span></TabsTrigger>}
								{hasNotes && playableMedia && <TabsTrigger value="marks" className={PHONE_COUNTS}>{audioLesson ? tr('Chapters', 'Capítulos') : tr('Timestamps', 'Marcadores')}{' '}<span className="font-mono text-[11px] tabular-nums text-muted-foreground">{bookmarks.data?.length ?? 0}</span></TabsTrigger>}
								<TabsTrigger value="contents" className="lg:hidden">{tr('Contents', 'Conteúdo')}</TabsTrigger>
								{hasNotes && playableMedia && <TabsTrigger value="transcript" className="lg:hidden">{tr('Transcript', 'Transcrição')}</TabsTrigger>}
							</TabsList>
							<div onClickCapture={phoneSheet && !sheetOpen ? () => setSheetOpen(true) : undefined} className={cn(phoneSheet && 'min-h-0 flex-1 overflow-y-auto overscroll-contain px-5', phoneSheet && !sheetOpen && 'overflow-hidden')}>
								<TabsContent value="overview" className="space-y-5 py-5">
									{((bookmarks.data?.length ?? 0) > 0 || materialCount > 0 || next) ? (
										<section aria-label={tr('In this lesson', 'Nesta aula')} className={cn('grid gap-6', (bookmarks.data?.length ?? 0) > 0 && (materialCount > 0 || next) ? 'sm:grid-cols-2' : 'grid-cols-1')}>
											{(bookmarks.data?.length ?? 0) > 0 && (
												<div className="min-w-0 space-y-2">
													<h2 className="text-[11px] font-medium tracking-[0.06em] uppercase text-muted-foreground">
														{tr('Chapters', 'Capítulos')} · <span className="font-mono tabular-nums">{bookmarks.data!.length}</span>
													</h2>
													<ol className="space-y-1">
														{(() => {
															const sorted = [...bookmarks.data!].sort((a, b) => a.positionSeconds - b.positionSeconds);
															const currentIdx = sorted.reduce((acc, b, idx) => (time >= b.positionSeconds ? idx : acc), -1);
															return sorted.map((chapter, idx) => {
																const isCurrent = idx === currentIdx;
																const isPast = currentIdx > idx;
																return (
																	<li key={chapter.bookmarkId}>
																		<button
																			type="button"
																			onClick={() => player.current?.seek(chapter.positionSeconds)}
																			className={cn(
																				'flex w-full min-h-9 items-center gap-3 rounded-lg px-2.5 py-1.5 text-left text-sm transition-colors hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none',
																				isCurrent && 'border border-border bg-card font-medium'
																			)}
																		>
																			<span className={cn('shrink-0 rounded-md px-1.5 py-0.5 font-mono text-xs tabular-nums', isCurrent ? 'bg-ink-blue-soft font-medium text-ink-blue-text' : 'text-muted-foreground')}>
																				{formatDuration(chapter.positionSeconds)}
																			</span>
																			<span className="min-w-0 flex-1 truncate">{chapter.label || tr('Bookmark', 'Marcador')}</span>
																			{isCurrent ? (
																				<span className="shrink-0 font-mono text-xs text-muted-foreground">{tr('now', 'agora')}</span>
																			) : isPast ? (
																				<CircleCheck className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
																			) : null}
																		</button>
																	</li>
																);
															});
														})()}
													</ol>
												</div>
											)}
											{(materialCount > 0 || next) && (
												<div className="min-w-0 space-y-4">
													{materialCount > 0 && (
														<div data-lesson-materials tabIndex={-1} className="space-y-2 outline-none">
															<h2 className="text-[11px] font-medium tracking-[0.06em] uppercase text-muted-foreground">
																{tr('Materials', 'Materiais')} · <span className="font-mono tabular-nums">{materialCount}</span>
															</h2>
															<Materials files={[...lesson.subtitles, ...lesson.materials]} courseId={courseId} />
														</div>
													)}
													{next && (
														<Link to={path(href('course', courseId, next.path))} className="group flex items-center justify-between gap-3 rounded-[10px] border border-border bg-card px-3.5 py-3 transition-colors hover:border-border-strong focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
															<span className="min-w-0">
																<span className="block text-[11px] font-medium tracking-[0.06em] uppercase text-muted-foreground">{tr('Up next', 'A seguir')}</span>
																<span className="mt-0.5 block truncate text-sm font-medium text-foreground">
																	{labels.get(next.path) && <span className="mr-1.5 font-mono text-muted-foreground">{labels.get(next.path)}</span>}
																	{next.title}
																	{(() => {
																		const nextNode = findNodeByPath(course.children, next.path);
																		const nextMedia = nextNode ? [...nextNode.files, ...nextNode.looseFiles].find((file) => file.durationSeconds || file.pageCount) : undefined;
																		if (nextMedia?.durationSeconds) return <span className="ml-2 font-mono text-xs font-normal text-muted-foreground tabular-nums">{formatDuration(nextMedia.durationSeconds)}</span>;
																		if (nextMedia?.pageCount) return <span className="ml-2 font-mono text-xs font-normal text-muted-foreground tabular-nums">{nextMedia.pageCount} p.</span>;
																		return null;
																	})()}
																</span>
															</span>
															<ArrowRight className="size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-foreground" aria-hidden="true" />
														</Link>
													)}
												</div>
											)}
										</section>
									) : (
										<p className="text-sm text-muted-foreground">{tr('No extra materials or chapters in this lesson yet.', 'Nenhum material extra ou capítulo nesta aula ainda.')}</p>
									)}
									{!pdf && !text && playableMedia && (
										<p className="hidden flex-wrap gap-x-3.5 gap-y-1 border-t border-border pt-4 text-xs text-muted-foreground lg:flex">
											{[['K', tr('play/pause', 'pausar')], ['J L', '10 s'], ['[ ]', tr('speed', 'velocidade')], ['N', tr('new note', 'nova nota')], ['B', tr('timestamp', 'marcador')], ['?', tr('all shortcuts', 'todos os atalhos')]].map(([keys, label]) => {
												const chips = keys.split(' ').map((key) => <kbd key={key} className="mr-1 rounded border border-b-2 border-border-strong bg-card px-[5px] py-px font-mono text-[11px] text-muted-foreground">{key}</kbd>);
												return keys === '?'
													? <button key={keys} type="button" aria-haspopup="dialog" aria-keyshortcuts="?" onClick={() => window.dispatchEvent(new Event(SHORTCUTS_EVENT))} className="rounded-sm hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none">{chips}{label}</button>
													: <span key={keys}>{chips}{label}</span>;
											})}
										</p>
									)}
								</TabsContent>
								{hasNotes && mediaId && (
									<TabsContent value="notes" keepMounted className="max-w-[72ch] space-y-4 py-5">
										{notesPanel}
									</TabsContent>
								)}
								{hasCards && mediaId && (
									<TabsContent value="cards" keepMounted className="max-w-[72ch] py-5">
										{cardsPanel}
									</TabsContent>
								)}
								{hasNotes && mediaId && playableMedia && (
									<TabsContent value="marks" className="max-w-[72ch] py-5">
										<section aria-label={tr('Timestamps', 'Marcadores')} className="space-y-3">
											<h2 className="sr-only">{tr('Timestamps', 'Marcadores')}</h2>
											<Bookmarks key={mediaId} mediaId={mediaId} currentTime={time} onSeek={(seconds) => player.current?.seek(seconds)} />
										</section>
									</TabsContent>
								)}
								<TabsContent value="contents" className="py-4 lg:hidden">{outline}</TabsContent>
								{transcriptPanel && (
									<TabsContent value="transcript" className="py-4 lg:hidden">{transcriptPanel}</TabsContent>
								)}
							</div>
						</Tabs>
					</div>
				</div>

				{/* Sticky right sidebar (Udemy-style, respects data-sidebar=left): dedicated to Course Contents, or Live Transcript when toggled from the player. */}
				<aside
					aria-label={sideMode === 'transcript' ? tr('Transcript', 'Transcrição') : tr('Course outline', 'Estrutura do curso')}
					data-outline-scroll
					className={cn(
						'lesson-rail hidden min-w-0 lg:col-start-2 lg:row-start-1 lg:sticky lg:top-[52px] lg:h-[calc(100dvh-52px)] lg:self-start lg:flex-col lg:border-l lg:border-border lg:bg-card [:root[data-sidebar=left]_&]:lg:col-start-1 [:root[data-sidebar=left]_&]:lg:border-r [:root[data-sidebar=left]_&]:lg:border-l-0',
						sidebarVisible && 'lg:flex'
					)}
				>
					<div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-border px-4">
						{sideMode === 'transcript' ? (
							<div className="flex min-w-0 items-center gap-2">
								<button type="button" onClick={() => setSideMode('contents')} className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none">
									<ChevronLeft className="size-3.5" aria-hidden="true" />
									{tr('Contents', 'Conteúdo')}
								</button>
								<span aria-hidden="true" className="text-border-strong">/</span>
								<span className="truncate text-sm font-medium text-foreground">{tr('Transcript', 'Transcrição')}</span>
							</div>
						) : (
							<div className="flex min-w-0 items-center gap-2">
								<span className="truncate text-sm font-semibold text-foreground">{tr('Course contents', 'Conteúdo do curso')}</span>
								<span className="shrink-0 font-mono text-xs text-muted-foreground tabular-nums">{overall.done}/{overall.total}</span>
							</div>
						)}
						<div className="flex shrink-0 items-center gap-1">
							{sideMode === 'contents' && transcriptPanel && (
								<button type="button" onClick={() => setSideMode('transcript')} className="inline-flex h-7 items-center rounded-md px-2 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none">
									{tr('Transcript', 'Transcrição')}
								</button>
							)}
							<Button variant="ghost" size="icon-sm" onClick={() => setContentOpen(false)} aria-label={tr('Close panel', 'Fechar painel')} className="shrink-0 text-muted-foreground hover:text-foreground">
								<X className="size-4" aria-hidden="true" />
							</Button>
						</div>
					</div>
					<div className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
						{sideMode === 'transcript' && transcriptPanel ? transcriptPanel : outline}
					</div>
				</aside>
			</div>
		</div>
	);
}

/** Finds a lesson node anywhere in a course tree by its exact path (including PDF/text lessons). */
function findNodeByPath(nodes: CatalogNode[], targetPath: string): CatalogNode | null {
	for (const node of nodes) {
		if (node.path === targetPath) return node;
		const hit = findNodeByPath(node.children, targetPath);
		if (hit) return hit;
	}
	return null;
}

/** The modules and lessons whose titles contain the text; a module is kept when one of its lessons matches. */
function filterLessons(nodes: CatalogNode[], needle: string): CatalogNode[] {
	return nodes.flatMap((node) => {
		if (node.role === 'lesson') return normalizeForSearch(node.title).includes(needle) ? [node] : [];
		const children = filterLessons(node.children, needle);
		return children.length > 0 ? [{ ...node, children }] : [];
	});
}

/** A yes/no choice kept in this browser; unreadable storage just means the default. */
function useStoredFlag(key: string, fallback: boolean) {
	const [value, setValue] = useState(() => {
		try {
			const saved = safeStorage()?.getItem(key);
			return saved === null || saved === undefined ? fallback : saved === '1';
		} catch {
			return fallback;
		}
	});
	const set = useCallback((next: boolean) => {
		setValue(next);
		try {
			safeStorage()?.setItem(key, next ? '1' : '0');
		} catch {
			// The choice just is not kept.
		}
	}, [key]);
	return [value, set] as const;
}

/** A lesson that is a text file: shown as plain text, never as HTML, and the original is never changed. */
function TextLesson({ file, courseId }: { file: FileEntry; courseId: string }) {
	const url = transport.mediaUrl(file, courseId);
	const content = useQuery({ queryKey: ['lesson-text', courseId, file.mediaId ?? file.path], enabled: Boolean(url), staleTime: Infinity, queryFn: () => loadText(file, courseId) });
	return (
		<div className="space-y-3">
			<p role="note" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
				<span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--segment)] px-2.5 py-0.5 text-xs font-medium text-foreground"><FileText className="size-3.5" aria-hidden="true" />{tr('Text', 'Texto')}</span>
				<span>{formatFileSize(file.size)}</span>
				<span>{tr('Read it here; the original file is never changed.', 'Leia aqui; o arquivo original nunca é alterado.')}</span>
			</p>
			{content.isPending ? <p role="status" className="text-muted-foreground">{tr('Loading…', 'Carregando…')}</p> : content.isError ? (
				<p role="alert" className="rounded-lg border bg-card p-4">{tr('Could not load this text.', 'Não foi possível carregar este texto.')}</p>
			) : (
				<article aria-label={file.name} className="max-h-[70vh] overflow-auto rounded-lg border bg-card p-5">
					<pre className="font-sans text-[15px] leading-relaxed break-words whitespace-pre-wrap">{content.data.text}</pre>
					{content.data.truncated && <p className="mt-4 text-sm text-muted-foreground">{tr('This file is long; only the beginning is shown. Open it from Materials to read all of it.', 'Este arquivo é longo; só o começo é mostrado. Abra-o em Materiais para ler tudo.')}</p>}
				</article>
			)}
		</div>
	);
}

function BackLink({ course, courseId }: { course: CatalogNode; courseId: string }) {
	return (
		<Link to={path(href('course', courseId))} className="inline-flex min-h-11 min-w-0 items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
			<ChevronLeft className="size-4 shrink-0" aria-hidden="true" /><span className="truncate">{course.title}</span>
		</Link>
	);
}
