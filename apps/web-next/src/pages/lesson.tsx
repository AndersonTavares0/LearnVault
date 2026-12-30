import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, ChevronLeft, CircleCheck, FileQuestion, PanelLeft, PanelRight, Search, Star, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { safeStorage } from '@/app/preferences';
import { AiTabContent, useAiHost } from '@/components/ai/ai-tab';
import { EmptyState } from '@/components/empty-state';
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
import { TextReader } from '@/components/player/text-reader';
import { UpNextPanel } from '@/components/player/up-next-panel';
import { MediaPlayer, type PlayerHandle } from '@/components/player/media-player';
import { hasDraft } from '@/components/player/study-drafts';
import { StudyNotes, useLessonNotes } from '@/components/player/study-notes';
import { Transcript } from '@/components/player/transcript';
import { TranscriptionSlot } from '@/components/transcription/transcription-slot';
import { Button, buttonVariants } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { usePlayerPreferences } from '@/hooks/use-player-preferences';
import { useTranscription } from '@/hooks/use-transcription';
import { useLocale } from '@/hooks/use-locale';
import { usePhone } from '@/hooks/use-phone';
import { useWide } from '@/hooks/use-wide';
import { usePageTitle } from '@/hooks/use-page-title';
import { useStore } from '@/hooks/use-store';
import { courseProgress, displayLessonTitle, lessonDurationSeconds, playableLessons, lessonStudyMediaId } from '@/lib/catalog';
import { getLocale, tr } from '@/lib/i18n';
import { neighboringLessons } from '@/lib/navigation';
import { findLessonPdf, formatFileSize } from '@/lib/pdf';
import { findLessonText } from '@/lib/text-lesson';
import { formatDuration, mediaAvailability, mediaPlaybackKind, selectPlayableMedia, selectPlayableSubtitle, shouldAutoAdvance, studySyncSupported, subtitleFormat, subtitleLanguage } from '@/lib/player';
import { lessonPreferenceKey, updateLessonPreference } from '@/lib/player-preferences';
import { normalizeForSearch } from '@/lib/search';
import { pomodoro, resetTimer, skipTimer, startTimer } from '@/lib/pomodoro-store';
import { findLesson, findLessonLocation, href } from '@/lib/router';
import { clearPosition, nextAttemptAt, progressOutbox, queuePosition } from '@/lib/progress-outbox';
import { createPositionSaver } from '@/lib/study';
import { withGeneratedTrack } from '@/lib/transcription';
import { transport, type CatalogNode, type FileEntry, type StudyProgress } from '@/lib/transport';
import { pendingDeletes } from '@/lib/undo';
import { cn } from '@/lib/utils';
import { keys, useCatalog, useFavorites, useRecent, useSession, useSetLessonCompleted, useToggleLessonFavorite, useBookmarks } from '@/app/data';

const path = (hash: string) => hash.replace(/^#/, '');
const AUTO_NEXT_SECONDS = 5;
const tabCount = 'text-2xs text-muted-foreground';
/** Writing in a field, or text of this lesson not saved yet: autoplay stays out of the way. */
const isWriting = (mediaId: string) => hasDraft(mediaId) || Boolean(document.activeElement?.matches('textarea, [contenteditable="true"], input:not([type="range"], [type="checkbox"], [type="radio"])'));
/** Navigation shortcuts stay quiet while typing or when a dialog/menu owns the keyboard. */
const canRunLessonShortcut = (target: EventTarget | null) =>
	!(target instanceof HTMLElement) ||
	!target.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"], [role="dialog"], [role="alertdialog"], [role="menu"], [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"]');

/**
 * Lesson page, laid out as a study workspace: the player, its title and the study
 * tools (Notes with timestamps, Cards) in the main column, and the course outline in a sticky column
 * beside it. On phones the outline becomes a third tab. When a focus block ends the lesson pauses and a break
 * screen covers the video (docs/design/redesign.md, "Player").
 */
export function LessonPage({ course, courseId, lessonPath: requestedPath }: { course: CatalogNode; courseId: string; lessonPath: string }) {
	useLocale();
	const session = useSession();
	const aiHost = useAiHost(session.data?.user?.userId);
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
	const pausedForNoteRef = useRef(false);
	const seekTranscript = useCallback((seconds: number) => player.current?.seek(seconds), []);
	const playerArea = useRef<HTMLDivElement>(null);
	const tabStrip = useRef<HTMLDivElement>(null);
	const transcriptTab = useRef<HTMLButtonElement>(null);
	const sheetBody = useRef<HTMLDivElement>(null);
	const sidebarBack = useRef<HTMLButtonElement>(null);
	const sidebarTranscript = useRef<HTMLButtonElement>(null);
	const focusSidebarHeader = useRef<'contents' | 'transcript' | null>(null);
	const [time, setTime] = useState(0);
	const [duration, setDuration] = useState(0);
	// The PDF reader reports where it is, so the top bar can say how far the learner has read.
	const [pdfAt, setPdfAt] = useState<{ page: number; pages: number } | null>(null);
	const [tab, setTab] = useState('notes');
	// Phones: the study tools sit in a bottom sheet that opens from its tab strip.
	const phone = usePhone();
	const wide = useWide();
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
	const [endPanel, setEndPanel] = useState(false);
	const [endAtSec, setEndAtSec] = useState(0);
	const [endFocus, setEndFocus] = useState(false);

	const lesson = findLesson(catalog.data ?? null, courseId, requestedPath);
	const lessonPath = lesson?.path ?? requestedPath;
	const linkedMediaId = requestedPath !== lessonPath
		? lesson?.media.find((file) => file.path === requestedPath)?.mediaId
		: undefined;
	// A lesson with nothing to play and a PDF is a PDF lesson: the PDF is read here and drives progress.
	const pdf = lesson ? findLessonPdf(lesson) : null;
	const text = lesson ? findLessonText(lesson, Boolean(pdf)) : null;
	const location = useMemo(() => {
		const media = lesson?.media.find((file) => file.mediaId) ?? pdf ?? text;
		return media?.mediaId ? findLessonLocation(catalog.data ?? null, media.mediaId) : null;
	// eslint-disable-next-line react-hooks/preserve-manual-memoization -- the compiler cannot prove catalog.data stays untouched once the header reads lesson labels
	}, [catalog.data, lesson, pdf, text]);
	const { previous, next } = neighboringLessons([course], lessonPath);
	const playableMedia = lesson ? mediaAvailability(lesson.media) === 'playable' : false;
	const preferredMediaId = linkedMediaId ?? preferences.lessons[lessonPreferenceKey(courseId, lessonPath)]?.mediaId;
	const selectedMedia = lesson && !pdf && !text ? selectPlayableMedia(lesson.media, preferredMediaId) : null;
	const audioLesson = Boolean(selectedMedia && mediaPlaybackKind(selectedMedia) === 'audio' && lesson && mediaAvailability(lesson.media) === 'playable');
	const phoneSheet = phone && !audioLesson;
	const cinemaActive = cinema && Boolean(selectedMedia && mediaPlaybackKind(selectedMedia) === 'video');
	const sidebarVisible = !cinemaActive && contentOpen;
	useEffect(() => {
		const target = focusSidebarHeader.current;
		if (!target || !sidebarVisible) return;
		focusSidebarHeader.current = null;
		(target === 'transcript' ? sidebarBack.current : sidebarTranscript.current)?.focus();
	}, [sideMode, sidebarVisible]);
	const mediaId = pdf?.mediaId ?? text?.mediaId ?? (lesson ? lessonStudyMediaId(lesson.media, preferredMediaId) : null);
	const hasNotes = studySyncSupported && Boolean(mediaId);
	// Transcription exists only on the server, for available local media; the hook stays off elsewhere.
	const transcription = useTranscription(lesson && !course.remote && playableMedia ? mediaId : null);
	const completed = useMemo(() => new Set((recent.data ?? []).filter((item) => item.completed).map((item) => item.mediaId)), [recent.data]);
	const favoritesUnknown = favorites.isError && !favorites.data;
	const favoriteMedia = useMemo(() => new Set(favorites.data?.mediaIds ?? []), [favorites.data]);
	const progress = useQuery({ queryKey: ['progress', mediaId], enabled: Boolean(mediaId) && studySyncSupported, staleTime: 0, queryFn: () => transport.studyProgress(mediaId!) });
	// Another device may be ahead of the cache: until the read made on opening settles, cached progress counts
	// as not loaded. If that read fails, the cache is the best there is.
	const checkingCache = Boolean(progress.data) && !progress.isFetchedAfterMount;
	const known = checkingCache ? undefined : progress.data;
	const hasProgressData = Boolean(known);
	const progressUnknown = Boolean(mediaId) && studySyncSupported && progress.isError && !progress.data;
	const minSaved = pdf ? 1 : 5;
	const minMoved = pdf ? 1 : 2;
	const [heldResume, setHeldResume] = useState<{ mediaId: string; savedAt: number } | null>(null);
	const movedBeforeLoadRef = useRef<string | null>(null);
	const currentPosRef = useRef<{ mediaId: string | null; value: number }>({ mediaId: null, value: 0 });
	const trackedPosRef = useRef<number | null>(null);
	// Playback passed the first seconds, or the PDF is open: from here on a newer position is held, not jumped to.
	const underWayRef = useRef(false);
	// The cached progress in use since a read failed, until the server is read again.
	const unconfirmedRef = useRef<StudyProgress | null>(null);
	const retryRef = useRef<() => void>(() => undefined);
	useEffect(() => {
		if (currentPosRef.current.mediaId !== mediaId) {
			// Ignore any stale position carried over from the previous lesson.
			movedBeforeLoadRef.current = null;
			underWayRef.current = false;
			unconfirmedRef.current = null;
			currentPosRef.current = { mediaId, value: 0 };
			trackedPosRef.current = pdf ? (pdfAt?.page ?? 0) : 0;
			return;
		}
		const value = pdf ? (pdfAt?.page ?? 0) : time;
		if (trackedPosRef.current !== value) {
			trackedPosRef.current = value;
			currentPosRef.current = { mediaId, value };
		}
		if (currentPosRef.current.value > (pdf ? 0 : minMoved)) underWayRef.current = true;
		if (mediaId && !known && currentPosRef.current.value > minMoved) {
			movedBeforeLoadRef.current = mediaId;
		}
	}, [mediaId, pdf, pdfAt?.page, time, known, minMoved]);
	// Noted when the read fails, not at the next save: a background refetch may bring a newer position before it.
	useEffect(() => {
		if (progress.isError && progress.data) unconfirmedRef.current ??= progress.data;
	}, [progress.isError, progress.data]);
	const clearHold = useCallback(() => {
		movedBeforeLoadRef.current = null;
		setHeldResume(null);
	}, []);
	const isDone = Boolean(mediaId && (progress.data?.completed ?? completed.has(mediaId)));
	const overall = courseProgress(course, completed);
	// A position the server rejected or never received still beats an older saved one.
	const pending = useStore(progressOutbox);
	const queued = pending.find((entry) => entry.mediaId === mediaId) ?? null;
	const localPosition = queued && !checkingCache && !known?.completed &&
		queued.positionSeconds > (known?.recorded ? known.positionSeconds : 0)
		? queued.positionSeconds
		: null;
	// `?t=` (notes, cards, timestamps) starts there; otherwise the saved position is
	// applied automatically. A completed lesson starts from the beginning unless `?t=` says otherwise.
	const rawT = params.get('t');
	const queryTime = rawT === null ? Number.NaN : Number(rawT);
	const requestedPosition = Number.isFinite(queryTime) && queryTime >= 0 ? queryTime : null;
	const savedPosition = known?.recorded && !known.completed && known.positionSeconds > 0 ? known.positionSeconds : null;
	const resumeAt = requestedPosition ?? localPosition ?? savedPosition;
	const hidden = useStore(pendingDeletes);
	const bookmarks = useBookmarks(playableMedia ? mediaId : null);
	const visibleBookmarks = useMemo(() => (bookmarks.data ?? []).filter((item) => !hidden.has(item.bookmarkId)), [bookmarks.data, hidden]);
	// The transcript is the lesson's own subtitle file (.vtt or .srt), or the track the server generated, chosen the way
	// the player chooses its track. Turning captions off in the player hides the overlay; it still leaves the transcript readable here.
	const lessonWithTrack = lesson && mediaId ? withGeneratedTrack(lesson, mediaId, transcription.data?.track ?? null) : lesson;
	const shownSubtitles = (file: FileEntry) => ['vtt', 'srt'].includes(subtitleFormat(file.path)) && file.availability?.trim().toLowerCase() !== 'missing';
	const transcriptSubtitles = lessonWithTrack ? lessonWithTrack.subtitles.filter(shownSubtitles) : [];
	const sidecarSubtitles = lesson ? lesson.subtitles.filter(shownSubtitles) : [];
	const transcriptPreference = preferences.lessons[lessonPreferenceKey(courseId, lessonPath)]?.subtitleId;
	const transcriptFile = selectPlayableSubtitle(transcriptSubtitles, transcriptPreference === null ? undefined : transcriptPreference, preferences.subtitleLanguage);
	const sidecarFile = selectPlayableSubtitle(sidecarSubtitles, transcriptPreference === null ? undefined : transcriptPreference, preferences.subtitleLanguage);
	const chooseTranscript = (subtitleMediaId: string) => {
		const chosen = transcriptSubtitles.find((file) => file.mediaId === subtitleMediaId);
		if (!chosen) return;
		const next = updateLessonPreference(preferences, courseId, lessonPath, { subtitleId: chosen.mediaId ?? null });
		savePreferences({ ...next, subtitleLanguage: subtitleLanguage(chosen.name) ?? preferences.subtitleLanguage });
	};

	// One saver keeps writes ordered per lesson; every successful save updates the cache even
	// after navigating away, and a failed or coalesced position stays in the durable outbox.
	const saver = useMemo(() => createLessonPositionSaver(client), [client]);
	const recordPosition = async (id: string, seconds: number, unread = checkingCache) => {
		if (!studySyncSupported) return;
		const state = client.getQueryState<StudyProgress>(['progress', id]);
		// Never overwrite an unread server position (pending, failed, or retrying); keep it in the outbox instead.
		if (!state?.data || unread) {
			if (seconds > minMoved) movedBeforeLoadRef.current = id;
			const prev = currentPosRef.current.mediaId === id ? currentPosRef.current.value : 0;
			currentPosRef.current = { mediaId: id, value: Math.max(prev, seconds) };
			queuePosition({ mediaId: id, positionSeconds: seconds, at: nextAttemptAt() });
			return;
		}
		const saved = state.data;
		const alreadyHeld = heldResume?.mediaId === id;
		const shouldHold = saved.recorded && !saved.completed && requestedPosition === null && saved.positionSeconds > minSaved;
		if (shouldHold && (movedBeforeLoadRef.current === id || alreadyHeld)) {
			const targetSaved = alreadyHeld ? heldResume.savedAt : saved.positionSeconds;
			// Once held, any save below the saved position stays held (including 0-2 s or page 1).
			if (seconds < targetSaved) {
				setHeldResume((current) => (current?.mediaId === id && current.savedAt === targetSaved ? current : { mediaId: id, savedAt: targetSaved }));
				return;
			}
			clearHold();
		} else if (movedBeforeLoadRef.current === id || alreadyHeld) {
			clearHold();
		}
		// The last read failed, so another device may be ahead of the cache: read again before saving over it.
		if (state.status === 'error' || unconfirmedRef.current?.mediaId === id) {
			if (unconfirmedRef.current?.mediaId !== id) unconfirmedRef.current = saved;
			queuePosition({ mediaId: id, positionSeconds: seconds, at: nextAttemptAt() });
			retryRef.current();
			return;
		}
		await saver.request(id, seconds);
	};

	// When progress arrives late while the learner is already watching behind the saved position,
	// hold saves immediately so the banner appears before the next tick.
	useEffect(() => {
		if (!mediaId || !known || movedBeforeLoadRef.current !== mediaId) return;
		const saved = known;
		const currentPos = currentPosRef.current.mediaId === mediaId ? currentPosRef.current.value : 0;
		if (saved.recorded && !saved.completed && requestedPosition === null && saved.positionSeconds > minSaved && currentPos < saved.positionSeconds) {
			setHeldResume({ mediaId, savedAt: saved.positionSeconds });
		} else {
			clearHold();
		}
	}, [mediaId, known, minSaved, minMoved, requestedPosition, clearHold]);

	// Retry an unsaved position when the lesson opens and when the tab comes back. Refetch
	// progress first so a stale cache never replays an older position over another device.
	useEffect(() => {
		if (!mediaId || !studySyncSupported) return;
		let active = true;
		let checking = false;
		const flush = async () => {
			// A save in flight already carries a newer position; retrying now would only
			// queue an older one behind it and let it land last.
			if (checking || saver.saving) return;
			const entry = progressOutbox.get().find((item) => item.mediaId === mediaId);
			if (!entry) return;
			checking = true;
			let remote: StudyProgress;
			try {
				remote = await client.fetchQuery({
					queryKey: ['progress', mediaId],
					queryFn: () => transport.studyProgress(mediaId),
					retry: false, // the next save, tab return or visit tries again
					staleTime: 0
				});
			} catch {
				// Refetch failed: keep the entry for the next retry.
				return;
			} finally {
				checking = false;
			}
			if (!active || saver.saving) return;
			const latest = progressOutbox.get().find((item) => item.mediaId === mediaId);
			const cached = unconfirmedRef.current;
			unconfirmedRef.current = null;
			if (!latest) return;
			// Nobody moved it since the cached read (or `?t=` asked for this spot), so even a rewind is deliberate.
			if (cached && !remote.completed && (requestedPosition !== null || remote.positionSeconds === cached.positionSeconds)) {
				void saver.request(mediaId, latest.positionSeconds);
				return;
			}
			if (remote.completed || (remote.recorded && remote.positionSeconds >= latest.positionSeconds)) {
				clearPosition(mediaId, latest.at);
				// Another device is ahead of what is on screen: hold, or the next tick would overwrite it.
				const here = currentPosRef.current.mediaId === mediaId ? currentPosRef.current.value : 0;
				if (!remote.completed && requestedPosition === null && remote.positionSeconds > minSaved && underWayRef.current && here < remote.positionSeconds) {
					movedBeforeLoadRef.current = mediaId;
					setHeldResume({ mediaId, savedAt: remote.positionSeconds });
				}
				return;
			}
			void recordPosition(mediaId, latest.positionSeconds, false);
		};
		retryRef.current = () => void flush();
		void flush();
		// Without cached progress a refetch goes back to "loading", which would close an open PDF; "Try again" recovers that case.
		const onVisibility = () => { if (document.visibilityState === 'visible' && client.getQueryData(['progress', mediaId])) void flush(); };
		document.addEventListener('visibilitychange', onVisibility);
		return () => {
			active = false;
			document.removeEventListener('visibilitychange', onVisibility);
		};
	}, [mediaId, hasProgressData, requestedPosition]); // eslint-disable-line react-hooks/exhaustive-deps -- runs once per lesson or `?t=` change, when progress first loads, and on tab return; never loops on cache updates

	const lessonNotes = useLessonNotes(mediaId);
	const lessonCards = useQuery({ queryKey: ['flashcards', mediaId], enabled: Boolean(mediaId) && studySyncSupported, queryFn: () => transport.listFlashcards(mediaId!) });
	const allCourseCards = useQuery({ queryKey: ['flashcards', 'all'], enabled: studySyncSupported && !next, queryFn: () => transport.listFlashcards() });
	const noteCount = (lessonNotes.data ?? []).filter((item) => !hidden.has(item.noteId)).length;
	const cardCount = (lessonCards.data ?? []).filter((item) => !hidden.has(item.cardId)).length;
	const cardDraft = useCardDraft(mediaId ?? '');
	const goTo = (target: string) => navigate(path(href('course', courseId, target)));
	const complete = (id: string, done: boolean) => setCompleted.mutate({ mediaId: id, completed: done }, { onSuccess: (updated) => client.setQueryData(['progress', id], updated) });
	const finished = (id: string) => {
		setEndFocus(Boolean(playerArea.current?.contains(document.activeElement)));
		if (studySyncSupported) complete(id, true);
		setEndPanel(true);
		setEndAtSec(Math.floor(Date.now() / 1000));
		if (shouldAutoAdvance(preferences.autoNext, Boolean(next)) && !isWriting(id)) setCountdown(AUTO_NEXT_SECONDS);
		else setCountdown(null);
	};

	// Reset per-lesson state when the lesson changes.
	const [shownLesson, setShownLesson] = useState(requestedPath);
	if (shownLesson !== requestedPath) {
		setShownLesson(requestedPath);
		setHeldResume(null);
		setCountdown(null);
		setEndPanel(false);
		setEndFocus(false);
		setNoteRequest(0);
		setCardSeed(null);
		setTime(0);
		setDuration(0);
		setPdfAt(null);
		setSideMode('contents');
	}

	useEffect(() => {
		pausedForNoteRef.current = false;
	}, [mediaId]);

	const handleNoteTypingStart = useCallback(() => {
		if (!preferences.pauseWhileTypingNote || pausedForNoteRef.current) return;
		if (player.current?.isPlaying()) {
			pausedForNoteRef.current = true;
			player.current.pause();
		}
	}, [preferences.pauseWhileTypingNote]);

	const handleNoteTypingEnd = useCallback(() => {
		if (!pausedForNoteRef.current) return;
		pausedForNoteRef.current = false;
		if (preferences.pauseWhileTypingNote && !breakPhase && !endPanel) {
			player.current?.play();
		}
	}, [preferences.pauseWhileTypingNote, breakPhase, endPanel]);

	const previousPath = previous?.path ?? null;
	const nextPath = next?.path ?? null;
	useEffect(() => {
		if (!previousPath && !nextPath) return;
		const onKey = (event: globalThis.KeyboardEvent) => {
			if (event.defaultPrevented || !event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
			if (!canRunLessonShortcut(event.target)) return;
			const key = event.key.toLowerCase();
			if (key === 'n' && nextPath) {
				event.preventDefault();
				navigate(path(href('course', courseId, nextPath)));
			} else if (key === 'p' && previousPath) {
				event.preventDefault();
				navigate(path(href('course', courseId, previousPath)));
			}
		};
		document.addEventListener('keydown', onKey);
		return () => document.removeEventListener('keydown', onKey);
	}, [courseId, navigate, previousPath, nextPath]);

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
			<div className="space-y-4 px-5 py-6 sm:px-10">
				<BackLink course={course} courseId={courseId} />
				<h1 className="sr-only">{missingTitle}</h1>
				{catalog.isError && <QueryFailure message={tr('Could not load the course.', 'Não foi possível carregar o curso.')} retry={() => void catalog.refetch()} />}
				<EmptyState
					icon={FileQuestion}
					title={tr('This lesson is not here any more', 'Esta aula não está mais aqui')}
					actions={<Link to={path(href('course', courseId))} className={buttonVariants()}>{tr('Open the course', 'Abrir o curso')}</Link>}
				>
					{tr('It may have been renamed or removed.', 'Ela pode ter sido renomeada ou removida.')}
				</EmptyState>
			</div>
		);
	}

	const position = sequence.findIndex((item) => item.path === lessonPath);
	const hasCards = hasNotes;
	// Asking reads the transcript of a lesson that plays.
	const hasAi = Boolean(aiHost) && hasNotes && playableMedia;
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
	const activeTab = (
		(wide && (tab === 'contents' || tab === 'transcript')) ||
		(tab === 'notes' && !hasNotes) || (tab === 'cards' && !hasCards) ||
		((tab === 'marks' || tab === 'transcript') && !(hasNotes && playableMedia)) || (tab === 'ai' && !hasAi)
	) ? 'overview' : tab;
	const transcriptOpen = wide ? sidebarVisible && sideMode === 'transcript' : activeTab === 'transcript' && (!phoneSheet || sheetOpen);
	const openNotes = () => {
		if (hasNotes) {
			setTab('notes');
			setSheetOpen(true);
			setNoteRequest((value) => value + 1);
		}
	};
	const toggleTranscript = () => {
		if (!hasNotes || !playableMedia) return;
		if (!wide) {
			setTab(transcriptOpen ? 'notes' : 'transcript');
			setSheetOpen(true);
			if (!transcriptOpen) requestAnimationFrame(() => transcriptTab.current?.focus());
			return;
		}
		if (transcriptOpen) {
			setSideMode('contents');
			return;
		}
		if (cinemaActive) setCinema(false);
		setSideMode('transcript');
		setContentOpen(true);
	};
	const closeBreak = () => setBreakPhase(null);
	// The keyboard goes back to the tab, which is what stays of the sheet.
	const closeSheetOnEscape = (event: KeyboardEvent) => {
		if (event.key !== 'Escape' || event.defaultPrevented || !event.currentTarget.contains(event.target as Node)) return; // a dialog of the sheet keeps its own Escape
		setSheetOpen(false);
		tabStrip.current?.querySelector<HTMLElement>('[data-active]')?.focus();
	};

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
		{found.length === 0 ? <p role="status" className="py-3 text-sm text-muted-foreground">{tr('No lesson matches.', 'Nenhuma aula corresponde.')}</p> : <Curriculum key={needle} compact nodes={found} filteredFrom={needle ? course.children : undefined} courseId={courseId} completed={completed} favorites={favoriteMedia} activePath={lessonPath} />}

		</div>
	);
	const favoriteButton = studySyncSupported && mediaId && (
		<Button variant="ghost" size="icon-sm" aria-pressed={favoriteMedia.has(mediaId)} disabled={toggleFavorite.isPending || favoritesUnknown} onClick={() => toggleFavorite.mutate({ mediaId, favorite: !favoriteMedia.has(mediaId) })} aria-label={favoriteMedia.has(mediaId) ? tr('Remove lesson from favorites', 'Remover aula dos favoritos') : tr('Favorite lesson', 'Favoritar aula')} className={favoriteMedia.has(mediaId) ? 'text-due' : 'text-muted-foreground'}>
			<Star className={cn(favoriteMedia.has(mediaId) && 'fill-current')} aria-hidden="true" />
		</Button>
	);
	const markButton = studySyncSupported && mediaId && (
		<Button variant="outline" className="max-sm:flex-1" aria-pressed={isDone} disabled={setCompleted.isPending} title={tr('Mark or unmark this lesson completed regardless of playback position', 'Marcar ou desmarcar esta aula como concluída, independente da posição do vídeo')} onClick={() => complete(mediaId, !isDone)}>
			<CircleCheck aria-hidden="true" />{isDone ? tr('Completed', 'Concluída') : tr('Mark as completed', 'Marcar como concluída')}
		</Button>
	);
	const previousButton = previous && (
		<Button
			variant="outline"
			size="icon"
			className="shrink-0"
			title={previous.title}
			aria-keyshortcuts="Shift+P"
			aria-label={tr(`Previous: ${labels.get(previous.path) ?? previous.title}`, `Anterior: ${labels.get(previous.path) ?? previous.title}`)}
			onClick={() => goTo(previous.path)}
		>
			<ArrowLeft aria-hidden="true" />
		</Button>
	);
	const nextLabel = next ? labels.get(next.path) : undefined;
	const nextButton = next && (
		<Button
			className="min-w-0 max-w-full max-sm:flex-1 sm:max-w-[24rem]"
			title={nextLabel ? `${nextLabel} · ${next.title}` : next.title}
			aria-keyshortcuts="Shift+N"
			onClick={() => goTo(next.path)}
		>
			<span className="min-w-0 truncate">{tr('Next', 'Próxima')}: {nextLabel ? `${nextLabel} ` : ''}{next.title}</span>
			<ArrowRight className="shrink-0" aria-hidden="true" />
		</Button>
	);
	const makeCard = (content: string, at: number | null) => {
		pausedForNoteRef.current = false;
		player.current?.pause();
		setTab('cards');
		setSheetOpen(true);
		cardDraft.fromNote(content, at);
		setCardSeed((prev) => ({ key: (prev?.key ?? 0) + 1, back: content }));
		if (sheetBody.current) sheetBody.current.scrollTop = 0;
	};
	// Both buttons go back to the saved state when the server refuses, so the reason is said beside them.
	const { variables: mark, isError: markFailed } = setCompleted;
	const { variables: star, isError: starFailed } = toggleFavorite;
	const saveFailure = <>
		{mediaId && favoritesUnknown && <QueryFailure message={tr('Could not load your favorites.', 'Não foi possível carregar seus favoritos.')} retry={() => void favorites.refetch()} />}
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
			onTypingStart={!pdf && !text && playableMedia ? handleNoteTypingStart : undefined}
			onTypingEnd={!pdf && !text && playableMedia ? handleNoteTypingEnd : undefined}
			allNotesTo={`/notes?course=${encodeURIComponent(courseId)}`}
		/>
	) : null;
	let transcriptPanel = null;
	if (hasNotes && mediaId && playableMedia) {
		const controls = <TranscriptionSlot key="controls" status={transcription} mediaId={mediaId} courseId={courseId} sidecar={sidecarFile} />;
		const lines = <Transcript key="lines" file={transcriptFile} files={transcriptSubtitles} onSelectFile={chooseTranscript} courseId={courseId} mediaId={mediaId} time={time} onSeek={seekTranscript} onMakeCard={makeCard} />;
		// Without a generated track the offer follows the empty state it answers; with one it stays above the lines, which can be long.
		transcriptPanel = <div key={mediaId} className="flex flex-col gap-4">{transcription.data?.track ? [controls, lines] : [lines, controls]}</div>;
	}
	const cardsPanel = hasCards && mediaId ? (
		<Flashcards key={mediaId} mediaId={mediaId} courseId={courseId} currentTime={time} cardSeed={cardSeed} onSeek={!pdf && !text ? (seconds) => player.current?.seek(seconds) : undefined} />
	) : null;
	const header = (
		<header className="flex items-center justify-between gap-3 lg:sticky lg:top-0 lg:z-30 lg:h-[52px] lg:flex-nowrap lg:gap-2 lg:border-b lg:border-border lg:bg-card lg:px-3">
			{pdf && <Button variant="ghost" size="icon" className="hidden shrink-0 @min-[56rem]/lesson:inline-flex" aria-pressed={contentOpen} onClick={() => setContentOpen(!contentOpen)} aria-label={contentOpen ? tr('Hide contents', 'Ocultar conteúdo') : tr('Show contents', 'Mostrar conteúdo')}><PanelLeft strokeWidth={1.75} /></Button>}
			<nav aria-label={tr('Breadcrumb', 'Caminho')} className="flex min-w-0 flex-1 items-center gap-1.5 text-sm lg:text-xs">
				<Link to={path(href('course', courseId))} title={tr('Back to course', 'Voltar ao curso')} className="inline-flex min-h-11 min-w-0 items-center gap-1 rounded-md font-medium text-muted-foreground hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
					<ChevronLeft className="size-4 shrink-0" aria-hidden="true" /><span className="sr-only">{tr('Back to course', 'Voltar ao curso')} </span><span className="truncate">{course.title}</span>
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
						{pdfAt ? tr(`Read up to p. ${pdfAt.page} of ${pdfAt.pages}`, `Lido até a p. ${pdfAt.page} de ${pdfAt.pages}`) : pdf.pageCount === 1 ? tr('1 page', '1 página') : tr(`${pdf.pageCount} pages`, `${pdf.pageCount} páginas`)}
					</span>
				)}
				{pdf && <span className="hidden lg:inline-flex">{favoriteButton}</span>}
				{phone && <Button variant="ghost" size="icon" aria-label={tr('Search', 'Buscar')} onClick={(event) => { event.currentTarget.focus(); window.dispatchEvent(new Event('learnvault:search')); }}><Search strokeWidth={1.75} aria-hidden="true" /></Button>}
				<span className="hidden items-center gap-0.5 max-sm:flex lg:flex"><FocusMenu /><GlobalSearch collapsed shortcut={/Mac|iPhone|iPad|iPod/.test(navigator.userAgent) ? '⌘K' : 'Ctrl K'} /></span>
				{/* The PDF fills the page, so its actions stay in the bar; every other lesson has them beside the title. */}
				{pdf && !phone && <>{markButton}{previousButton}{nextButton}</>}
				{pdf ? (
					<Button variant="ghost" size="icon" className="hidden shrink-0 lg:inline-flex" aria-pressed={panelOpen} onClick={() => setPanelOpen(!panelOpen)} aria-label={panelOpen ? tr('Hide panel', 'Ocultar painel') : tr('Show panel', 'Mostrar painel')}><PanelRight strokeWidth={1.75} /></Button>
				) : !cinemaActive ? (
					<Button variant="ghost" size="icon" className="hidden shrink-0 lg:inline-flex" aria-pressed={contentOpen} onClick={() => setContentOpen(!contentOpen)} aria-label={contentOpen ? tr('Hide contents', 'Ocultar conteúdo') : tr('Show contents', 'Mostrar conteúdo')}><PanelRight strokeWidth={1.75} /></Button>
				) : null}
			</div>
		</header>
	);
	const progressErrorNotice = progressUnknown ? (
		<div className="space-y-1">
			<QueryFailure message={tr('Could not load your progress for this lesson.', 'Não foi possível carregar seu progresso nesta aula.')} retry={() => void progress.refetch()} />
			{!text && (
				<p role="status" className="text-sm text-muted-foreground">
					{pdf
						? tr('New pages are kept in this browser and will sync once progress loads, without overwriting a further page on the server.', 'As novas páginas ficam guardadas neste navegador e serão sincronizadas quando o progresso carregar, sem sobrescrever uma página mais adiante no servidor.')
						: tr('Your position is kept in this browser and will sync once progress loads, without overwriting a later saved position on the server.', 'Sua posição fica guardada neste navegador e será sincronizada quando o progresso carregar, sem sobrescrever uma posição mais adiante no servidor.')}
				</p>
			)}
		</div>
	) : null;
	const heldResumeNotice = heldResume?.mediaId === mediaId ? (
		<p role="status" aria-live="polite" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
			<span>
				{pdf
					? tr(`Progress loaded: previously saved at page ${heldResume.savedAt}. Saving is paused until you pass it.`, `Progresso carregado: salvo anteriormente na página ${heldResume.savedAt}. O salvamento está pausado até você passar desse ponto.`)
					: tr(`Progress loaded: previously saved at ${formatDuration(heldResume.savedAt)}. Saving is paused until you resume or pass it.`, `Progresso carregado: salvo anteriormente em ${formatDuration(heldResume.savedAt)}. O salvamento está pausado até você retomar ou passar desse ponto.`)}
			</span>
			<button
				type="button"
				onClick={() => {
					const currentPos = currentPosRef.current.mediaId === mediaId ? currentPosRef.current.value : 0;
					const at = pdf ? (pdfAt?.page ?? 0) : Math.floor(time || currentPos);
					if (!mediaId) return;
					if (at <= 0) {
						clearHold();
						return;
					}
					unconfirmedRef.current = null;
					void saver.request(mediaId, at).then((result) => {
						// A late answer must not release the hold of the lesson opened meanwhile.
						if (result.kind !== 'error' && currentPosRef.current.mediaId === mediaId) clearHold();
					});
				}}
				className="inline-flex min-h-8 items-center text-sm text-foreground underline decoration-[var(--border-strong)] underline-offset-4 hover:decoration-current touch:min-h-11 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
			>
				{tr('Save from here', 'Salvar daqui')}
			</button>
		</p>
	) : null;
	if (pdf) {
		return (
			<div className={cn('@container/lesson flex min-h-0 flex-col lg:h-dvh', phone && 'pb-[calc(1rem+env(safe-area-inset-bottom))]')}>
				{header}
				<h1 className="sr-only">{displayTitle}</h1>
				{phone && <div className="flex flex-wrap gap-2 px-3 pb-3 [&>[aria-pressed]]:basis-full">{markButton}{previousButton}{nextButton}</div>}
				{saveFailure}
				{progressErrorNotice && <div className="px-3">{progressErrorNotice}</div>}
				{heldResumeNotice && <div className="px-3 py-1">{heldResumeNotice}</div>}
				{localPosition !== null && !progressUnknown && <p role="status" aria-live="polite" className="px-3 py-1 text-sm text-muted-foreground">{tr('Progress is not saved yet. It will retry when the connection is back.', 'O progresso ainda não foi salvo. Vamos tentar de novo quando a conexão voltar.')}</p>}
				{studySyncSupported && pdf.mediaId && (progress.isPending || checkingCache) ? (
					<p role="status" className="p-4 text-muted-foreground">{tr('Loading…', 'Carregando…')}</p>
				) : !studySyncSupported || !pdf.mediaId || known || resumeAt !== null ? (
					<ErrorBoundary key={pdf.mediaId ?? pdf.path}>
						<PdfReader key={`${pdf.path}:${requestedPosition ?? ''}`} file={pdf} courseId={courseId} initialPage={resumeAt} onPage={(page, pages) => { setPdfAt({ page, pages }); if (pdf.mediaId) void recordPosition(pdf.mediaId, page); }} preferences={preferences} onPreferencesChange={savePreferences} course={outline} leftOpen={contentOpen} onLeftOpen={setContentOpen} rightOpen={panelOpen} onRightOpen={setPanelOpen} openTab={cardSeed ? { id: 'cards', key: cardSeed.key } : undefined} tabs={[
							{ id: 'contents', label: tr('Contents', 'Conteúdo'), content: outline },
							...(notesPanel ? [{ id: 'notes', label: tr('Notes', 'Notas'), count: noteCount, content: notesPanel }] : []),
							...(cardsPanel ? [{ id: 'cards', label: tr('Cards', 'Cartões'), count: cardCount, content: cardsPanel }] : [])
						]} />
					</ErrorBoundary>
				) : null}
			</div>
		);
	}
	const canResume = playableMedia && resumeAt !== null && time + 1 <= resumeAt;
	const facts = [
		text ? tr('Text', 'Texto') : audioLesson ? tr('Audio', 'Áudio') : null,
		// The audio card already says "Track 2 of 9".
		position >= 0 && !audioLesson ? tr(`Lesson ${position + 1} of ${sequence.length}`, `Aula ${position + 1} de ${sequence.length}`) : null,
		duration > 0 || (selectedMedia?.durationSeconds ?? 0) > 0 ? formatDuration(duration > 0 ? duration : selectedMedia!.durationSeconds!) : null,
		text ? formatFileSize(text.size) : null,
		subtitleLabel
	].filter(Boolean).join(', ');
	const titleBlock = (
		<div className="grid grid-cols-[minmax(0,1fr)] items-start gap-x-6 gap-y-3 sm:grid-cols-[minmax(0,1fr)_auto]">
			<div className={cn('flex min-w-0 items-start gap-1.5', audioLesson && 'sr-only')}>
				<h1 className="min-w-0 font-heading text-xl leading-tight font-medium tracking-[-0.015em] text-balance [overflow-wrap:anywhere] sm:pt-1 sm:text-2xl">{displayTitle}</h1>
				{!audioLesson && favoriteButton && <span className="-my-1.5 shrink-0 sm:my-0">{favoriteButton}</span>}
			</div>
			<p className="text-xs text-muted-foreground max-sm:-mt-2 sm:col-start-1 sm:row-start-2 sm:self-center">
				{facts}{materialCount > 0 && <>{facts && ', '}<button type="button" onClick={showMaterials} className="inline-flex min-h-6 touch:min-h-11 items-center underline decoration-[var(--border-strong)] underline-offset-4 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">{materialCount === 1 ? tr('1 material', '1 material') : tr(`${materialCount} materials`, `${materialCount} materiais`)}</button></>}
			</p>
			{markButton && <div className="flex sm:col-start-2 sm:row-span-2 sm:row-start-1">{markButton}</div>}
			{(previous || next || canResume) && (
				<div className="flex min-w-0 max-w-full flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-border pt-3 sm:col-span-2">
					{(previous || next) && (
						<div role="group" aria-label={tr('Lesson navigation', 'Navegação da aula')} className="flex min-w-0 max-w-full flex-wrap items-center gap-x-3 gap-y-2">
							<div className="flex min-w-0 max-w-full items-center gap-2">{previousButton}{nextButton}</div>
							{next && playableMedia && <>
								<label className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-md px-1 text-sm text-secondary-foreground hover:text-foreground has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ring">
									<input type="checkbox" className="size-4 shrink-0 accent-primary" checked={preferences.autoNext} aria-describedby="lesson-autoplay-help" onChange={(event) => {
										const autoNext = event.currentTarget.checked;
										savePreferences({ ...preferences, autoNext });
										if (!autoNext) setCountdown(null);
									}} />
									{tr('Autoplay next', 'Próxima automática')}
								</label>
								<span id="lesson-autoplay-help" className="sr-only">{tr('When enabled, advances five seconds after playback ends.', 'Quando ativada, avança cinco segundos após o fim da reprodução.')}</span>
							</>}
						</div>
					)}
					{canResume && <Button variant="ghost" size="sm" className="underline decoration-[var(--border-strong)] underline-offset-4 hover:decoration-current" onClick={() => { clearHold(); player.current?.seek(resumeAt); }}>{tr(`Resume from ${formatDuration(resumeAt)}`, `Retomar de ${formatDuration(resumeAt)}`)}</Button>}
				</div>
			)}
		</div>
	);
	return (
		<div className={cn('@container/lesson space-y-3.5 lg:space-y-0', phoneSheet && 'pb-[calc(6rem+env(safe-area-inset-bottom))]')}>
			{!pdf && !text && <ShortcutsDialog />}
			{header}

			{progressErrorNotice}
			{heldResumeNotice}

			<div className={cn('grid gap-x-0 gap-y-6 lg:gap-y-0 lg:items-start', sidebarVisible ? 'lg:grid-cols-[minmax(0,1fr)_340px] [:root[data-sidebar=left]_&]:lg:grid-cols-[340px_minmax(0,1fr)]' : 'lg:grid-cols-[minmax(0,1fr)]')}>
				{/* Udemy-inspired main stage: player on top, clean study tabs directly below it. */}
				<div className={cn('min-w-0 space-y-4 lg:col-start-1 lg:row-start-1 lg:px-6 lg:py-5', sidebarVisible && '[:root[data-sidebar=left]_&]:lg:col-start-2', phone && 'flex flex-col gap-3 space-y-0')}>
					{text && titleBlock}
					<div ref={playerArea} className={cn('relative', !pdf && !text && 'max-sm:order-first max-sm:-mx-5', !pdf && !text && playableMedia && !audioLesson && 'max-lg:sticky max-lg:top-0 max-lg:z-20 max-lg:bg-background', cinemaActive && 'lg:rounded-[var(--radius-lg)] lg:bg-[#141210] lg:p-5')}>
						{/* A screen that covers the player (the break, or the end of the lesson from 640px up) leaves it no focus or keys. */}
						<div inert={Boolean(breakPhase) || (endPanel && !phone)} className="[&[inert]_[data-paused-indicator]]:hidden">
						{text ? (
							<ErrorBoundary key={text.mediaId ?? text.path}>
								<TextReader file={text} courseId={courseId} mediaId={text.mediaId} />
							</ErrorBoundary>
						) : (
						<ErrorBoundary key={`${courseId}/${lessonPath}`}>
						<MediaPlayer
							lesson={lessonWithTrack ?? lesson}
							courseId={courseId}
							remote={course.remote}
							initialPosition={resumeAt}
							exactPosition={requestedPosition !== null}
							preferredMediaId={preferredMediaId}
							onSelectMedia={linkedMediaId ? () => navigate(path(href('course', courseId, lessonPath)), { replace: true }) : undefined}
							preferences={preferences}
							onPreferencesChange={savePreferences}
							onPosition={recordPosition}
							onEnded={finished}
							onActivity={() => { pausedForNoteRef.current = false; setEndPanel(false); setCountdown(null); }}
							onTime={setTime}
							onDuration={setDuration}
							onOpenNotes={openNotes}
							bookmarks={visibleBookmarks.map((bookmark) => ({ id: bookmark.bookmarkId, positionSeconds: bookmark.positionSeconds, label: bookmark.label }))}
							markers={hasNotes ? lessonNotes.data?.map((note) => note.positionSeconds) : undefined}
							cinema={cinemaActive}
							onCinema={() => setCinema(!cinema)}
							transcriptOpen={transcriptOpen}
							onTranscript={hasNotes && playableMedia ? toggleTranscript : undefined}
							handle={(value) => { player.current = value; }}
							audioHeading={audioLesson ? { title: displayTitle, context: [moduleTitle, position >= 0 ? tr(`Track ${position + 1} of ${sequence.length}`, `Faixa ${position + 1} de ${sequence.length}`) : null].filter(Boolean).join(' · '), action: favoriteButton } : undefined}
							mediaSession={{ title: displayTitle, artist: course.title, album: moduleTitle ?? undefined, artworkUrl: transport.coverUrl(courseId, course.coverVersion) }}
							onPrevious={previous ? () => goTo(previous.path) : undefined}
							onNext={next ? () => goTo(next.path) : undefined}
						/>
						</ErrorBoundary>
						)}
						</div>
						{endPanel && !breakPhase && (() => {
							const completionSaveFailed = Boolean(markFailed && mark.mediaId === mediaId && mark.completed);
							const saveError = completionSaveFailed && mediaId ? { onRetry: () => complete(mediaId, true) } : null;
							const doneText = tr(`${displayTitle} completed${location?.moduleTitle ? ` · ${location.moduleTitle}` : ''}`, `${displayTitle} concluída${location?.moduleTitle ? ` · ${location.moduleTitle}` : ''}`);
							const closeEnd = () => { setEndPanel(false); setCountdown(null); };
							const replay = () => { closeEnd(); player.current?.seek(0); player.current?.play(); };
							if (next) {
								const nextNode = sequence.find((item) => item.path === next.path);
								const nextDur = nextNode ? lessonDurationSeconds(nextNode) : null;
								return (
									<UpNextPanel
										seconds={countdown}
										total={AUTO_NEXT_SECONDS}
										done={doneText}
										eyebrow={tr('Up next', 'A seguir')}
										title={next.title}
										meta={nextDur ? formatDuration(nextDur) : null}
										primaryLabel={countdown !== null ? tr('Play now', 'Assistir agora') : tr('Next lesson', 'Próxima aula')}
										onPrimary={() => goTo(next.path)}
										onClose={closeEnd}
										onReplay={replay}
										saveError={saveError}
										autoFocusPrimary={endFocus}
									/>
								);
							}
							const openLessons = sequence.filter((item) => ![...item.files, ...item.looseFiles].some((file) => file.kind === 'media' && file.mediaId && (completed.has(file.mediaId) || (file.mediaId === mediaId && !completionSaveFailed))));
							if (openLessons.length > 0) {
								const openCount = openLessons.length;
								return (
									<UpNextPanel
										seconds={null}
										done={doneText}
										title={openCount === 1
											? tr('Last lesson done. 1 lesson is still open.', 'Última aula concluída. Falta 1 aula.')
											: tr(`Last lesson done. ${openCount} lessons are still open.`, `Última aula concluída. Faltam ${openCount} aulas.`)}
										primaryLabel={tr('Go to the next open one', 'Ir para a próxima em aberto')}
										onPrimary={() => goTo(openLessons[0].path)}
										onClose={closeEnd}
										onReplay={replay}
										saveError={saveError}
										autoFocusPrimary={endFocus}
									/>
								);
							}
							const dueCount = (allCourseCards.data ?? []).filter((card) => !hidden.has(card.cardId) && !card.suspended && card.nextDue <= endAtSec && findLessonLocation(catalog.data ?? null, card.mediaId)?.courseId === courseId).length;
							return (
								<UpNextPanel
									seconds={null}
									done={doneText}
									eyebrow={tr('Course complete', 'Curso concluído')}
									title={tr(`${overall.total} of ${overall.total} lessons`, `${overall.total} de ${overall.total} aulas`)}
									primaryLabel={dueCount > 0
										? (dueCount === 1 ? tr('Review 1 card', 'Revisar 1 cartão') : tr(`Review ${dueCount} cards`, `Revisar ${dueCount} cartões`))
										: tr('Back to the course', 'Voltar ao curso')}
									onPrimary={() => navigate(dueCount > 0 ? `/review?course=${encodeURIComponent(courseId)}&start=1` : path(href('course', courseId)))}
									onClose={closeEnd}
									onReplay={replay}
									saveError={saveError}
									autoFocusPrimary={endFocus}
								/>
							);
						})()}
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

					{localPosition !== null && !progressUnknown && (
						<p role="status" aria-live="polite" className="text-sm text-muted-foreground">
							{tr('Progress is not saved yet. It will retry when the connection is back.', 'O progresso ainda não foi salvo. Vamos tentar de novo quando a conexão voltar.')}
						</p>
					)}

					{!text && titleBlock}

					{saveFailure}

					{/* Below-the-video workspace: 4 clean tabs on desktop (Overview · Notes · Cards · Timestamps); bottom sheet with Contents & Transcript on phones (in-flow for audio lessons). */}
					<div className={cn(
						phoneSheet
							? ['fixed inset-x-0 bottom-0 z-40 flex flex-col rounded-t-[18px] border-t border-border bg-card pb-[env(safe-area-inset-bottom)]', sheetOpen && 'h-[min(65dvh,max(16rem,calc(100dvh-23rem)))]']
							: 'pt-1'
					)}>
						{phoneSheet && (
							<button type="button" aria-expanded={sheetOpen} aria-label={sheetOpen ? tr('Close study panel', 'Fechar painel de estudo') : tr('Open study panel', 'Abrir painel de estudo')} onClick={() => setSheetOpen(!sheetOpen)} className="relative flex min-h-11 w-full shrink-0 items-center justify-center rounded-t-[18px] focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
								<i aria-hidden="true" className="h-1 w-9 rounded-full bg-border-strong" />
							</button>
						)}
						<Tabs value={activeTab} onValueChange={(value) => { setTab(String(value)); setSheetOpen(true); }} onKeyDown={phoneSheet && sheetOpen ? closeSheetOnEscape : undefined} className={cn('gap-0', phoneSheet && 'min-h-0 flex-1')}>
							{/* One row that scrolls sideways when it does not fit; the tab in use is brought into view. */}
							<TabsList ref={tabStrip} variant="line" aria-label={tr('Lesson tools', 'Ferramentas da aula')} onClickCapture={(event) => { setSheetOpen(true); if (event.target instanceof Element) event.target.closest('[role=tab]')?.scrollIntoView?.({ inline: 'center', block: 'nearest' }); }} onKeyDownCapture={(event) => { if (event.key === 'Enter' || event.key === ' ') setSheetOpen(true); }} className={cn('w-full shrink-0 justify-start gap-5 overflow-x-auto border-b border-border p-0 [scrollbar-width:none] group-data-horizontal/tabs:h-11 [&>[role=tab]]:h-11 [&>[role=tab]]:flex-none [&>[role=tab]]:rounded-none [&>[role=tab]]:px-0 [&>[role=tab]]:after:inset-x-0', phoneSheet && 'px-5')}>
								{hasNotes && <TabsTrigger value="notes">{tr('Notes', 'Notas')}{' '}<span className={tabCount}>{noteCount}</span></TabsTrigger>}
								{hasCards && <TabsTrigger value="cards">{tr('Cards', 'Cartões')}{' '}<span className={tabCount}>{cardCount}</span></TabsTrigger>}
								<TabsTrigger value="contents" className="lg:hidden">{tr('Contents', 'Conteúdo')}</TabsTrigger>
								<TabsTrigger value="overview">{tr('Overview', 'Visão geral')}</TabsTrigger>
								{hasNotes && playableMedia && <TabsTrigger value="marks">{audioLesson ? tr('Chapters', 'Capítulos') : tr('Timestamps', 'Marcadores')}{' '}<span className={tabCount}>{visibleBookmarks.length}</span></TabsTrigger>}
								{hasNotes && playableMedia && <TabsTrigger ref={transcriptTab} value="transcript" className="lg:hidden">{tr('Transcript', 'Transcrição')}</TabsTrigger>}
								{hasAi && <TabsTrigger value="ai">{tr('AI', 'IA')}</TabsTrigger>}
							</TabsList>
							{/* At rest the sheet is only its handle and tabs, and what they open takes no focus. */}
							<div ref={sheetBody} hidden={phoneSheet && !sheetOpen} className={cn(phoneSheet && 'min-h-0 flex-1 overflow-y-auto overscroll-contain px-5')}>
								<TabsContent value="overview" className="space-y-5 py-5">
									{materialCount > 0 ? (
										<section data-lesson-materials tabIndex={-1} aria-labelledby="lesson-materials" className="space-y-2 outline-none">
											<h2 id="lesson-materials" className="text-base font-semibold">{tr('Materials', 'Materiais')}</h2>
											<Materials files={[...lesson.subtitles, ...lesson.materials]} courseId={courseId} />
										</section>
									) : <p className="text-sm text-muted-foreground">{tr('This lesson has no extra materials.', 'Esta aula não tem materiais extras.')}</p>}
									{!pdf && !text && playableMedia && (
										<p className="hidden flex-wrap gap-x-3.5 gap-y-1 border-t border-border pt-4 text-xs text-muted-foreground lg:flex">
											{[['K', tr('play/pause', 'pausar')], ['J L', '10 s'], ['[ ]', tr('speed', 'velocidade')], ['N', tr('new note', 'nova nota')], ['B', tr('timestamp', 'marcador')], ['?', tr('all shortcuts', 'todos os atalhos')]].map(([keys, label]) => {
												const chips = keys.split(' ').map((key) => <kbd key={key} className="mr-1 rounded border border-b-2 border-border-strong bg-card px-[5px] py-px font-mono text-2xs text-muted-foreground">{key}</kbd>);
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
								{hasAi && mediaId && <AiTabContent key={mediaId} active={activeTab === 'ai'} mediaId={mediaId} host={aiHost!} currentTime={time} duration={duration || selectedMedia?.durationSeconds || 0} onSeek={seekTranscript} />}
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
								<Button ref={sidebarBack} variant="ghost" size="xs" className="-ml-2 text-muted-foreground" onClick={() => { focusSidebarHeader.current = 'contents'; setSideMode('contents'); }}><ChevronLeft aria-hidden="true" />{tr('Contents', 'Conteúdo')}</Button>
								<span aria-hidden="true" className="text-border-strong">/</span>
								<span className="truncate text-sm font-medium text-foreground">{tr('Transcript', 'Transcrição')}</span>
							</div>
						) : (
							<div className="flex min-w-0 items-center gap-2">
								<span className="truncate text-sm font-semibold text-foreground">{tr('Contents', 'Conteúdo')}</span>
								<span className="shrink-0 text-xs text-muted-foreground">{tr(`${overall.done} of ${overall.total}`, `${overall.done} de ${overall.total}`)}</span>
							</div>
						)}
						<div className="flex shrink-0 items-center gap-1">
							{sideMode === 'contents' && transcriptPanel && (
								<Button ref={sidebarTranscript} variant="ghost" size="xs" className="text-muted-foreground" onClick={() => { focusSidebarHeader.current = 'transcript'; setSideMode('transcript'); }}>{tr('Transcript', 'Transcrição')}</Button>
							)}
							<Button variant="ghost" size="icon-xs" onClick={() => setContentOpen(false)} aria-label={tr('Close panel', 'Fechar painel')} className="shrink-0 text-muted-foreground hover:text-foreground">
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

/** Serializes position saves per lesson, updating caches for every response without seeding an unloaded history. */
function createLessonPositionSaver(client: ReturnType<typeof useQueryClient>) {
	let recentInvalidated = false;
	return createPositionSaver(async (id, seconds) => {
		const at = nextAttemptAt();
		try {
			const saved = await transport.recordPosition(id, seconds);
			clearPosition(id, at);
			const savedId = saved.mediaId;
			client.setQueryData(['progress', savedId], saved);
			let missingRecent = false;
			client.setQueryData<StudyProgress[]>(keys.recent, (items) => {
				if (items === undefined) {
					missingRecent = true;
					return undefined;
				}
				return [saved, ...items.filter((item) => item.mediaId !== savedId)];
			});
			if (missingRecent && !recentInvalidated) {
				recentInvalidated = true;
				void client.invalidateQueries({ queryKey: keys.recent });
			} else if (!missingRecent) {
				recentInvalidated = false;
			}
			return saved;
		} catch (cause) {
			queuePosition({ mediaId: id, positionSeconds: seconds, at });
			throw cause;
		}
	});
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

function BackLink({ course, courseId }: { course: CatalogNode; courseId: string }) {
	return (
		<Link to={path(href('course', courseId))} className="inline-flex min-h-11 min-w-0 items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
			<ChevronLeft className="size-4 shrink-0" aria-hidden="true" /><span className="truncate">{course.title}</span>
		</Link>
	);
}
