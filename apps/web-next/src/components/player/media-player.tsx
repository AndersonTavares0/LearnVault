import { useQuery } from '@tanstack/react-query';
import { Bookmark, Captions, Check, Clapperboard, Download, ExternalLink, Gauge, Keyboard, Loader2, Maximize, Minimize, Pause, PictureInPicture2, Play, Repeat, Rewind, FastForward, RotateCcw, RotateCw, ScrollText, Settings, SkipForward, TriangleAlert, VideoOff, Volume2, VolumeX, Zap } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { Link } from 'react-router';
import { Button, buttonVariants } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { AudioStage } from '@/components/player/audio-stage';
import { PanelButton, PlayerPanel, panelText, panelTitle } from '@/components/player/player-panel';
import { useBookmarkMutations, useRescan, useSession } from '@/app/data';
import { usePhone } from '@/hooks/use-phone';
import { playerShortcuts } from '@/components/player/shortcuts-dialog';
import { getLocale, tr } from '@/lib/i18n';
import {
	formatDuration, mediaAvailability, mediaPlaybackKind, nextSpeed, PLAYBACK_SPEEDS, playerShortcutAction,
	resumeTarget, seekPercentPosition, selectPlayableMedia, selectPlayableSubtitle, shouldSavePosition, srtConversionSupported, srtToWebVtt, stepVolume, subtitleFormat, subtitleLanguage, type PlaybackSpeed
} from '@/lib/player';
import { lessonPreferenceKey, updateLessonPreference, type PlayerPreferences } from '@/lib/player-preferences';
import { decodeText } from '@/lib/text-lesson';
import { transport, type FileEntry, type Lesson } from '@/lib/transport';

export type PlayerHandle = { seek: (seconds: number) => void; pause: () => void; play: () => void; isPlaying: () => boolean };

type Props = {
	lesson: Lesson;
	courseId: string;
	/** Remote courses (SMB/WebDAV) do not support server transcoding. */
	remote?: boolean;
	initialPosition: number | null;
	/** The learner asked for this position (a link names it), so it is kept even at the end of the lesson. */
	exactPosition?: boolean;
	preferredMediaId?: string;
	onSelectMedia?: () => void;
	preferences: PlayerPreferences;
	onPreferencesChange: (next: PlayerPreferences) => void;
	/** Called every few seconds and on pause with the absolute position. */
	onPosition: (mediaId: string, seconds: number) => void;
	onEnded: (mediaId: string) => void;
	/** Called when playback starts or the learner seeks, so overlays like UpNextPanel close. */
	onActivity?: () => void;
	onTime: (seconds: number) => void;
	/** The media's length once the browser knows it, for the lesson's meta line. */
	onDuration?: (seconds: number) => void;
	onOpenNotes: () => void;
	/** Timestamp bookmarks drawn on the seek bar. */
	bookmarks?: { id: string; positionSeconds: number; label: string }[];
	/** Note times in seconds, drawn as thin decorative ticks on the seek bar. */
	markers?: number[];
	/** Cinema mode: the page gives the picture the whole width. The button shows only when the page offers it. */
	cinema?: boolean;
	onCinema?: () => void;
	/** Synchronized transcript side panel toggle (Udemy-style). */
	transcriptOpen?: boolean;
	onTranscript?: () => void;
	/** Lets the page seek the player (notes jump to their timestamp). */
	handle: (handle: PlayerHandle | null) => void;
	/** For audio, the lesson's title block moves into the stage beside the cover. */
	audioHeading?: { title: string; context?: string; action?: ReactNode };
	/** Metadata for the browser/lock-screen Media Session API. */
	mediaSession?: { title: string; artist: string; album?: string; artworkUrl?: string | null };
	onPrevious?: () => void;
	onNext?: () => void;
};

const SAVE_INTERVAL_MS = 5000;
const SUBTITLE_SLICE_LIMIT = 512 * 1024;
const IDLE_HIDE_MS = 3000;
const LOADING_DELAY_MS = 400;
const FEEDBACK_MS = 600;
const DOUBLE_TAP_MS = 300;
const SINGLE_TAP_DELAY_MS = 250;
const RAISED_CUE_LINE = -4;
const originalCueLines = new WeakMap<VTTCue, LineAndPositionSetting>();

function sameOriginArtwork(url: string | null | undefined): MediaImage[] {
	if (!url || typeof window === 'undefined') return [];
	try {
		const resolved = new URL(url, window.location.href);
		return resolved.origin === window.location.origin ? [{ src: resolved.href }] : [];
	} catch {
		return [];
	}
}

/** Raises bottom-aligned WebVTT cues while the overlay control bar is visible, and restores them when it hides. */
function syncCueLines(element: HTMLMediaElement | null, raise: boolean) {
	if (!element?.textTracks) return;
	for (const track of Array.from(element.textTracks)) {
		const cues = track.cues;
		if (!cues) continue;
		for (const raw of Array.from(cues)) {
			const cue = raw as VTTCue;
			if (cue.snapToLines === false) continue;
			if (!originalCueLines.has(cue)) originalCueLines.set(cue, cue.line);
			const orig = originalCueLines.get(cue)!;
			const atBottom = orig === 'auto' || (typeof orig === 'number' && orig < 0 && orig > RAISED_CUE_LINE);
			if (!atBottom) continue;
			try {
				cue.line = raise ? RAISED_CUE_LINE : orig;
			} catch {
				// Some browsers treat cues from cross-origin tracks as read-only.
			}
		}
	}
}

async function loadSrtAsVttText(subtitle: FileEntry, courseId: string): Promise<string> {
	const { bytes } = await transport.readMediaSlice(subtitle, courseId, SUBTITLE_SLICE_LIMIT);
	return srtToWebVtt(decodeText(bytes));
}

/** Turns a subtitle file into something `<track>` can play, or explains why it cannot. */
function useCaptions(subtitle: FileEntry | null, courseId: string) {
	const url = subtitle ? transport.mediaUrl(subtitle, courseId) : null;
	const format = subtitle ? subtitleFormat(subtitle.path) : null;
	const converted = useQuery({
		queryKey: ['captions', courseId, subtitle?.mediaId ?? subtitle?.path ?? url],
		enabled: Boolean(subtitle && url && format === 'srt' && srtConversionSupported),
		staleTime: Infinity,
		queryFn: () => loadSrtAsVttText(subtitle!, courseId)
	});
	const blobUrl = useMemo(() => {
		if (!converted.data || typeof URL.createObjectURL !== 'function') return null;
		return URL.createObjectURL(new Blob([converted.data], { type: 'text/vtt' }));
	}, [converted.data]);
	useEffect(() => () => { if (blobUrl) URL.revokeObjectURL(blobUrl); }, [blobUrl]);
	if (!subtitle || !url) return { src: null, message: '', download: null };
	if (format === 'vtt') return { src: url, message: '', download: url };
	if (format === 'srt' && srtConversionSupported) return { src: blobUrl, message: converted.isError ? tr('Could not convert the SRT subtitle.', 'Não foi possível converter a legenda SRT.') : '', download: url };
	const message = format === 'ass'
		? tr('ASS/SSA subtitles use styles the player cannot show. Download the file to use it in another player.', 'Legendas ASS/SSA usam estilos que o player não mostra. Baixe o arquivo para usar em outro player.')
		: format === 'sub'
			? tr('.sub subtitles are not supported by the player. Download the file to use it in another player.', 'Legendas .sub não são suportadas pelo player. Baixe o arquivo para usar em outro player.')
			: format === 'srt'
				? tr('SRT conversion needs the server app. Download the file to use it in another player.', 'A conversão de SRT exige o app do servidor. Baixe o arquivo para usar em outro player.')
				: tr('Unsupported subtitle format. Download the file to use it in another player.', 'Formato de legenda não suportado. Baixe o arquivo para usar em outro player.');
	return { src: null, message, download: url };
}

export function MediaPlayer({ lesson, courseId, remote = false, initialPosition, exactPosition, preferredMediaId, onSelectMedia, preferences, onPreferencesChange, onPosition, onEnded, onActivity, onTime, onDuration, onOpenNotes, bookmarks = [], markers = [], cinema = false, onCinema, transcriptOpen = false, onTranscript, handle, audioHeading, mediaSession, onPrevious, onNext }: Props) {
	const lessonPreference = preferences.lessons[lessonPreferenceKey(courseId, lesson.path)] ?? {};
	const available = (files: FileEntry[]) => files.filter((file) => file.availability?.trim().toLowerCase() !== 'missing');
	const playable = selectPlayableMedia(lesson.media, preferredMediaId ?? lessonPreference.mediaId);
	const subtitle = selectPlayableSubtitle(lesson.subtitles, lessonPreference.subtitleId, preferences.subtitleLanguage);
	const captions = useCaptions(subtitle, courseId);
	const rescan = useRescan();
	const isAdmin = Boolean(useSession().data?.user?.isAdmin);
	const capabilities = useQuery({ queryKey: ['media-capabilities'], staleTime: Infinity, queryFn: () => transport.mediaCapabilities() });
	const canTranscode = Boolean(capabilities.data?.transcoding && !remote);
	const mediaId = playable?.mediaId ?? null;
	const addBookmark = useBookmarkMutations(mediaId).create;
	const source = playable ? transport.mediaUrl(playable, courseId) : null;
	const kind = playable ? mediaPlaybackKind(playable) : 'video';
	const speed = preferences.courseSpeeds[courseId] ?? (kind === 'audio' ? preferences.audioSpeed : preferences.videoSpeed);

	// Transcoded streams restart at `offset`, so the element's own clock is relative to it.
	const [transcode, setTranscode] = useState<{ offset: number; reencode: boolean } | null>(null);
	const [errorCode, setErrorCode] = useState<number | null>(null);
	// What the server answers for the file after an error: `null` while asking, 0 when it cannot be reached.
	const [answer, setAnswer] = useState<number | null>(null);
	// Bumping this remounts the media element, so a failed load is requested again.
	const [attempt, setAttempt] = useState(0);
	const [notice, setNotice] = useState('');
	const media = useRef<(HTMLVideoElement & HTMLAudioElement) | null>(null);
	const setMedia = useCallback((element: HTMLVideoElement & HTMLAudioElement) => {
		media.current = element;
		return () => {
			media.current = null;
			// Chromium keeps every loaded text track of the document, and through it the whole detached page:
			// about 1,300 nodes per visit. Taking the track out of the discarded element releases them.
			queueMicrotask(() => { if (!element.isConnected) element.querySelectorAll('track').forEach((track) => track.remove()); });
		};
	}, []);
	const container = useRef<HTMLDivElement>(null);
	const [stage, setStage] = useState<HTMLDivElement | null>(null);
	const setContainer = useCallback((element: HTMLDivElement | null) => { container.current = element; setStage(element); }, []);
	const lastSave = useRef(0);
	const lastKnown = useRef(0);
	// The position playback or seeking in this tab reached and nobody saved yet. A resumed position is not one:
	// writing it back from a tab left open would undo what another device did since.
	const unsaved = useRef<number | null>(null);
	const appliedStart = useRef<string | null>(null);
	const restartAt = useRef(0);
	// Chromium pauses the element when `src` changes; this remembers that playback was on
	// before a deliberate stream swap so the next source can start playing right away.
	const resumeAfterSourceChange = useRef(false);
	// Once playback got anywhere, a new saved position (often this tab's own) must not move it.
	const underWay = useRef(false);
	const markAt = (at: number) => {
		lastKnown.current = at;
		if (at > 2) underWay.current = true;
	};
	// The unmount/visibility flush must see the latest media id and callback without
	// re-registering its listeners on every render.
	const positionSink = useRef({ mediaId: null as string | null, save: onPosition });
	useEffect(() => {
		positionSink.current = { mediaId: playable?.mediaId ?? null, save: onPosition };
	});
	const [pip, setPip] = useState(false);
	// What the control bar shows; the element stays the source of truth.
	const [playing, setPlaying] = useState(false);
	const [loading, setLoading] = useState(false);
	const [showLoading, setShowLoading] = useState(false);
	const [now, setNow] = useState(0);
	const [bufferedPct, setBufferedPct] = useState(0);
	const [measured, setTotal] = useState(0);
	// A transcoded stream can report the duration received so far instead of the lesson length.
	const indexedDuration = playable?.durationSeconds ?? 0;
	const total = transcode && indexedDuration > 0 ? indexedDuration : measured || indexedDuration;
	const updateDuration = () => {
		if (transcode && indexedDuration > 0) return;
		const duration = media.current?.duration;
		if (duration && Number.isFinite(duration)) setTotal((transcode?.offset ?? 0) + duration);
	};
	useEffect(() => { if (total > 0) onDuration?.(total); }, [total]); // eslint-disable-line react-hooks/exhaustive-deps -- reports the length once it changes; the callback identity does not matter
	const phone = usePhone();
	const [idle, setIdle] = useState(false);
	const [menuOpen, setMenuOpen] = useState(false);
	const [barHovered, setBarHovered] = useState(false);
	const [barFocused, setBarFocused] = useState(false);
	const idleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
	const wasVisibleOnDown = useRef(true);
	const lastPointer = useRef<{ x: number; y: number } | null>(null);
	const [feedback, setFeedback] = useState<{ text: string; key: number } | null>(null);
	const feedbackTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
	const seekPointer = useRef<number | null>(null);
	const [dragPosition, setDragPosition] = useState<number | null>(null);
	const [seekPreview, setSeekPreview] = useState<{ pct: number; seconds: number } | null>(null);
	const lastTap = useRef<{ time: number; side: 'left' | 'right' | 'center'; count: number } | null>(null);
	const singleTapTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
	const lastTouchAt = useRef(0);
	const showFeedback = useCallback((text: string) => {
		if (feedbackTimer.current) clearTimeout(feedbackTimer.current);
		setFeedback((prev) => ({ text, key: (prev?.key ?? 0) + 1 }));
		feedbackTimer.current = setTimeout(() => setFeedback(null), FEEDBACK_MS);
	}, []);
	useEffect(() => () => {
		if (idleTimer.current) clearTimeout(idleTimer.current);
		if (feedbackTimer.current) clearTimeout(feedbackTimer.current);
		if (singleTapTimer.current) clearTimeout(singleTapTimer.current);
	}, []);
	if (!loading && showLoading) setShowLoading(false);
	useEffect(() => {
		if (!loading) return;
		const timer = setTimeout(() => setShowLoading(true), LOADING_DELAY_MS);
		return () => clearTimeout(timer);
	}, [loading]);
	const volume = preferences.volume;
	const muted = preferences.muted;
	const captionsOn = preferences.captionsOn;
	const captionSize = preferences.captionSize;
	// The button's choice also applies to a subtitle file picked later, so it stays in step with the tracks.
	useEffect(() => {
		for (const track of Array.from(media.current?.textTracks ?? [])) track.mode = captionsOn ? 'showing' : 'hidden';
	}, [captionsOn, captions.src]);
	const [fullscreen, setFullscreen] = useState(false);
	useEffect(() => {
		const change = () => setFullscreen(document.fullscreenElement === container.current);
		document.addEventListener('fullscreenchange', change);
		return () => document.removeEventListener('fullscreenchange', change);
	}, []);
	// React has no props for these two events, so the element is listened to directly.
	useEffect(() => {
		const element = media.current;
		if (!element) return;
		const enter = () => setPip(true);
		const leave = () => setPip(false);
		element.addEventListener('enterpictureinpicture', enter);
		element.addEventListener('leavepictureinpicture', leave);
		return () => {
			element.removeEventListener('enterpictureinpicture', enter);
			element.removeEventListener('leavepictureinpicture', leave);
		};
	}, [errorCode, kind, source]);
	// A–B loop: A then B are set from the current time; passing B jumps back to A.
	const [loop, setLoop] = useState<{ a: number; b: number | null } | null>(null);
	const supportsPip = typeof document !== 'undefined' && Boolean(document.pictureInPictureEnabled);

	const activeSource = playable && transcode ? transport.transcodeUrl(playable, courseId, transcode.offset, transcode.reencode) ?? source : source;
	const absoluteTime = () => (media.current?.currentTime ?? 0) + (transcode?.offset ?? 0);
	const changeTranscode = (next: { offset: number; reencode: boolean } | null) => {
		const element = media.current;
		resumeAfterSourceChange.current = playing || Boolean(element && !element.paused);
		if (next === null) restartAt.current = absoluteTime();
		setTranscode(next);
	};

	// Applies the start position once the element knows its duration. A saved one inside the
	// last two seconds means the lesson was finished, so playback starts from the beginning.
	const applyStart = (position: number) => {
		const element = media.current;
		if (!element || !Number.isFinite(position) || position < 0 || (!exactPosition && position <= 0)) return;
		const key = `${activeSource}@${position}`;
		if (appliedStart.current === key) return;
		const target = resumeTarget(position, element.duration, exactPosition);
		element.currentTime = target;
		appliedStart.current = key;
		markAt(target);
		setNow(target);
		onTime(target);
	};

	// A different file resets transcoding and errors.
	const [currentSource, setCurrentSource] = useState(source);
	if (source !== currentSource) {
		setCurrentSource(source);
		setLoop(null);
		setTranscode(null);
		setDragPosition(null);
		setErrorCode(null);
		setAnswer(null);
	}
	useEffect(() => {
		seekPointer.current = null;
		restartAt.current = 0;
		lastKnown.current = 0;
		underWay.current = false;
		lastSave.current = 0;
		unsaved.current = null;
		resumeAfterSourceChange.current = false;
	}, [source]);
	const lastActiveSource = useRef(activeSource);
	useEffect(() => {
		if (lastActiveSource.current === activeSource) return;
		lastActiveSource.current = activeSource;
		if (!resumeAfterSourceChange.current) return;
		resumeAfterSourceChange.current = false;
		const request = media.current?.play();
		if (request) void request.catch(() => undefined);
	}, [activeSource]);

	const seek = (seconds: number) => {
		const element = media.current;
		if (!element) return;
		const duration = transcode ? total : element.duration;
		const target = Math.max(0, duration > 0 ? Math.min(seconds, duration) : seconds);
		if (transcode) {
			if (transcode.offset !== target) changeTranscode({ ...transcode, offset: target });
			else element.currentTime = 0;
		} else {
			element.currentTime = target;
		}
		onActivity?.();
		const id = playable?.mediaId;
		if (id && target > 0) {
			markAt(target);
			lastSave.current = performance.now();
			unsaved.current = null;
			onPosition(id, Math.floor(target));
		}
	};
	const seekRef = useRef(seek);
	useEffect(() => { seekRef.current = seek; });
	const absoluteTimeRef = useRef(absoluteTime);
	useEffect(() => { absoluteTimeRef.current = absoluteTime; });
	const navRef = useRef({ onPrevious, onNext });
	useEffect(() => { navRef.current = { onPrevious, onNext }; });
	const handleRef = useRef(handle);
	useEffect(() => { handleRef.current = handle; });

	const hasPrevious = Boolean(onPrevious);
	const hasNext = Boolean(onNext);
	// Media Session API for lock-screen and hardware media controls (feature-detected).
	useEffect(() => {
		const session = typeof navigator !== 'undefined' ? navigator.mediaSession : undefined;
		if (!session || !activeSource) return;
		if (typeof MediaMetadata === 'function') {
			session.metadata = new MediaMetadata({
				title: mediaSession?.title ?? lesson.title,
				artist: mediaSession?.artist ?? '',
				album: mediaSession?.album ?? '',
				artwork: sameOriginArtwork(mediaSession?.artworkUrl)
			});
		}
		const setHandler = (action: MediaSessionAction, handler: MediaSessionActionHandler | null) => {
			if (typeof session.setActionHandler !== 'function') return;
			try { session.setActionHandler(action, handler); } catch { /* action not supported in this browser */ }
		};
		setHandler('previoustrack', hasPrevious ? () => navRef.current.onPrevious?.() : null);
		setHandler('nexttrack', hasNext ? () => navRef.current.onNext?.() : null);
		setHandler('seekbackward', (details) => seekRef.current(absoluteTimeRef.current() - (details.seekOffset ?? 10)));
		setHandler('seekforward', (details) => seekRef.current(absoluteTimeRef.current() + (details.seekOffset ?? 10)));
		setHandler('seekto', (details) => { if (typeof details.seekTime === 'number') seekRef.current(details.seekTime); });
		return () => {
			setHandler('previoustrack', null);
			setHandler('nexttrack', null);
			setHandler('seekbackward', null);
			setHandler('seekforward', null);
			setHandler('seekto', null);
			if ('metadata' in session) session.metadata = null;
			session.playbackState = 'none';
		};
	}, [activeSource, lesson.title, mediaSession?.title, mediaSession?.artist, mediaSession?.album, mediaSession?.artworkUrl, hasPrevious, hasNext]);
	useEffect(() => {
		const session = typeof navigator !== 'undefined' ? navigator.mediaSession : undefined;
		if (session && activeSource) session.playbackState = playing ? 'playing' : 'paused';
	}, [playing, activeSource]);
	useEffect(() => {
		const sink = handleRef.current;
		sink({
			seek: (seconds) => { seekRef.current(seconds); void media.current?.play().catch(() => undefined); },
			pause: () => media.current?.pause(),
			play: () => { void media.current?.play().catch(() => undefined); },
			isPlaying: () => Boolean(media.current && !media.current.paused)
		});
		return () => sink(null);
	}, []);

	// Resume can arrive after the first metadata event (the saved position is a query).
	// Only apply an automatic resume while the lesson is still at the beginning; an explicit `?t=` always seeks.
	useEffect(() => {
		const element = media.current;
		if (!element || initialPosition === null) return;
		if (transcode && !exactPosition) {
			// The start is part of the stream's address, so there is no metadata to wait for.
			const target = resumeTarget(initialPosition, playable?.durationSeconds ?? 0);
			if (underWay.current || target <= absoluteTime()) return;
			changeTranscode({ ...transcode, offset: target });
			markAt(target);
			setNow(target);
			onTime(target);
			return;
		}
		if (element.readyState < 1) return;
		if (exactPosition) {
			if (transcode) {
				const key = `${source}@${initialPosition}`;
				if (appliedStart.current !== key) {
					appliedStart.current = key;
					seek(initialPosition);
				}
			} else {
				applyStart(initialPosition);
			}
			return;
		}
		if (!initialPosition || underWay.current || element.currentTime > 2 || initialPosition <= element.currentTime) return;
		applyStart(initialPosition);
	}, [initialPosition, exactPosition, activeSource, transcode]); // eslint-disable-line react-hooks/exhaustive-deps -- runs when the start or the source changes, never on a tick

	/** Notes where the media is; only a change made here is worth saving. */
	const reached = (at: number) => {
		if (at !== lastKnown.current) unsaved.current = at;
		markAt(at);
	};
	const flush = useCallback(() => {
		const { mediaId: id, save } = positionSink.current;
		const at = unsaved.current;
		if (!id || !at) return;
		unsaved.current = null;
		lastSave.current = performance.now();
		save(id, Math.floor(at));
	}, []);
	// A hidden tab or a lesson change stops playback without a pause event; flush what is
	// not saved, so leaving the player never loses more than the current tick.
	useEffect(() => {
		const onVisibility = () => { if (document.visibilityState === 'hidden') flush(); };
		document.addEventListener('visibilitychange', onVisibility);
		window.addEventListener('pagehide', flush);
		return () => {
			document.removeEventListener('visibilitychange', onVisibility);
			window.removeEventListener('pagehide', flush);
			flush();
		};
	}, [flush]);

	useEffect(() => {
		if (media.current) media.current.playbackRate = speed;
	}, [speed, activeSource]);

	useEffect(() => {
		const element = media.current;
		if (!element) return;
		element.volume = volume;
		element.muted = muted;
	}, [volume, muted, activeSource, attempt]);

	const onMetadata = () => {
		const element = media.current!;
		element.playbackRate = speed;
		updateDuration();
		// Loading a new source leaves the element paused without a pause event, so the bar is told here.
		setPlaying(!element.paused);
		element.volume = volume;
		element.muted = muted;
		const start = restartAt.current || initialPosition;
		if (!transcode && start) applyStart(start);
	};
	const onMediaError = () => {
		setLoading(true); // until the server's answer says what to show
		const code = media.current?.error?.code ?? null;
		setErrorCode(code);
		// The element error carries no HTTP status, and Chromium reports an unreachable server as an unsupported
		// format; a HEAD probe tells those, a saturated server (503) and a missing file (404) apart.
		if (code === 3 || __LEARNVAULT_TRANSPORT__ !== 'http' || !source) { setAnswer(200); return; }
		setAnswer(null);
		void fetch(source, { method: 'HEAD', signal: AbortSignal.timeout(4000) }).then((response) => setAnswer(response.status), () => setAnswer(0));
	};
	// The page opens as a transition, which builds the element before React listens to it. A short file can fail
	// or load in that gap, and the event is gone, so its state is read once the element is on the page.
	useEffect(() => {
		if (media.current?.error) onMediaError();
		else if (media.current && media.current.readyState >= 1) onMetadata();
	}, [attempt, kind]); // eslint-disable-line react-hooks/exhaustive-deps -- once per element

	const changeSpeed = (next: PlaybackSpeed) => onPreferencesChange({ ...(kind === 'audio' ? { ...preferences, audioSpeed: next } : { ...preferences, videoSpeed: next }), courseSpeeds: { ...preferences.courseSpeeds, [courseId]: next } });
	const toggleFullscreen = () => {
		if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
		else void container.current?.requestFullscreen().catch(() => undefined);
	};
	const togglePip = async () => {
		const element = media.current;
		if (!(element instanceof HTMLVideoElement)) return;
		try {
			if (document.pictureInPictureElement === element) await document.exitPictureInPicture();
			else await element.requestPictureInPicture();
		} catch {
			// The browser may refuse picture-in-picture; nothing else depends on it.
		}
	};
	const openSystemPlayer = async () => {
		if (!playable || !transport.openInSystemPlayer) return;
		try {
			const opened = await transport.openInSystemPlayer(playable);
			setNotice(opened ? tr('Opened in your system media player.', 'Aberto no player de mídia do sistema.') : '');
		} catch (cause) {
			setNotice(cause instanceof Error ? cause.message : tr('Could not open the system player.', 'Não foi possível abrir o player do sistema.'));
		}
	};
	const retry = () => {
		// The new element starts at zero: go back to where this one stopped, or to the saved position.
		appliedStart.current = null;
		restartAt.current = lastKnown.current;
		setErrorCode(null);
		setAnswer(null);
		setAttempt((count) => count + 1);
	};
	const startTranscode = (reencode: boolean) => {
		changeTranscode({ offset: absoluteTime() || lastKnown.current || initialPosition || 0, reencode });
		setErrorCode(null);
		setAnswer(null);
	};

	const controlsVisible = kind !== 'video' || !playing || !idle || menuOpen || barHovered || barFocused;
	const barOverVideo = kind === 'video' && (!phone || fullscreen);
	const wakeControls = useCallback(() => {
		setIdle(false);
		if (idleTimer.current) clearTimeout(idleTimer.current);
		if (playing && !menuOpen && !barHovered && !barFocused) {
			idleTimer.current = setTimeout(() => setIdle(true), IDLE_HIDE_MS);
		}
	}, [playing, menuOpen, barHovered, barFocused]);
	const stayVisible = kind !== 'video' || !playing || menuOpen || barHovered || barFocused;
	if (stayVisible && idle) setIdle(false);
	useEffect(() => {
		if (stayVisible) {
			if (idleTimer.current) clearTimeout(idleTimer.current);
			return;
		}
		idleTimer.current = setTimeout(() => setIdle(true), IDLE_HIDE_MS);
		return () => { if (idleTimer.current) clearTimeout(idleTimer.current); };
	}, [stayVisible]);
	// Raise active subtitle cues while the overlay control bar is visible.
	useEffect(() => {
		const element = media.current;
		if (!element || kind !== 'video') return;
		const raise = barOverVideo && controlsVisible;
		syncCueLines(element, raise);
		const onCue = () => syncCueLines(element, raise);
		const tracks = Array.from(element.textTracks ?? []);
		for (const track of tracks) track.addEventListener?.('cuechange', onCue);
		const trackEl = element.querySelector('track');
		trackEl?.addEventListener('load', onCue);
		return () => {
			for (const track of tracks) track.removeEventListener?.('cuechange', onCue);
			trackEl?.removeEventListener('load', onCue);
		};
	}, [kind, barOverVideo, controlsVisible, captions.src, captionsOn, attempt]);

	const updateBuffered = () => {
		const element = media.current;
		if (!element || !element.buffered || element.buffered.length === 0) return;
		const len = total > 0 ? total : (Number.isFinite(element.duration) ? element.duration : 0);
		if (len <= 0) return;
		const offset = transcode?.offset ?? 0;
		let end = 0;
		for (let i = 0; i < element.buffered.length; i += 1) {
			const rangeEnd = element.buffered.end(i) + offset;
			if (rangeEnd > end) end = rangeEnd;
		}
		setBufferedPct(Math.max(0, Math.min(100, (end / len) * 100)));
	};

	const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
		wakeControls();
		if (event.ctrlKey || event.metaKey || event.altKey) return;
		const target = event.target as HTMLElement;
		if (target.closest('input, textarea, select, [contenteditable="true"], [role="menu"], [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"]')) return;
		const element = media.current;
		if (event.key === '[' || event.key === ']') {
			event.preventDefault();
			const next = nextSpeed(speed, event.key === '[' ? 'down' : 'up');
			changeSpeed(next);
			if (kind === 'video') showFeedback(`${next}×`);
			return;
		}
		if (event.shiftKey && (event.key.toLowerCase() === 'n' || event.key.toLowerCase() === 'p')) {
			if (event.key.toLowerCase() === 'n' && onNext) { event.preventDefault(); onNext(); }
			else if (event.key.toLowerCase() === 'p' && onPrevious) { event.preventDefault(); onPrevious(); }
			return;
		}
		if (event.key.toLowerCase() === 'f' && kind === 'video') { event.preventDefault(); toggleFullscreen(); return; }
		if (event.key.toLowerCase() === 't' && kind === 'video' && onCinema) { event.preventDefault(); onCinema(); return; }
		if (event.key.toLowerCase() === 'p' && kind === 'video' && supportsPip) { event.preventDefault(); void togglePip(); return; }
		if (event.key.toLowerCase() === 'c' && captions.src) {
			event.preventDefault();
			const nextOn = !captionsOn;
			toggleCaptions();
			if (kind === 'video') showFeedback(nextOn ? tr('Subtitles on', 'Legendas ativadas') : tr('Subtitles off', 'Legendas desativadas'));
			return;
		}
		if (event.key.toLowerCase() === 'b' && mediaId) {
			event.preventDefault();
			if (!addBookmark.isPending) {
				const at = Math.floor(absoluteTime());
				addBookmark.mutate({ positionSeconds: at, label: tr(`Marker at ${formatDuration(at)}`, `Marcador em ${formatDuration(at)}`) });
				if (kind === 'video') showFeedback(tr(`Marked ${formatDuration(at)}`, `Marcado ${formatDuration(at)}`));
			}
			return;
		}
		// Space on a focused button presses that button.
		if ((target.tagName === 'BUTTON' || target.closest('[role="button"]')) && event.key === ' ') return;
		const action = playerShortcutAction(event.key, true);
		if (!action || !element) return;
		event.preventDefault();
		if (action === 'toggle-playback') void (element.paused ? element.play().catch(() => undefined) : element.pause());
		else if (action === 'seek-backward') { seek(absoluteTime() - 10); if (kind === 'video') showFeedback('−10 s'); }
		else if (action === 'seek-forward') { seek(absoluteTime() + 10); if (kind === 'video') showFeedback('+10 s'); }
		else if (action === 'toggle-mute') {
			const nextMuted = !muted;
			toggleMute();
			if (kind === 'video') showFeedback(nextMuted ? tr('Muted', 'Sem som') : tr(`Volume ${Math.round(volume * 100)}%`, `Volume ${Math.round(volume * 100)}%`));
		} else if (action === 'volume-up') {
			const nextVol = stepVolume(volume, 'up');
			setPlayerVolume(nextVol);
			if (kind === 'video') showFeedback(tr(`Volume ${Math.round(nextVol * 100)}%`, `Volume ${Math.round(nextVol * 100)}%`));
		} else if (action === 'volume-down') {
			const nextVol = stepVolume(volume, 'down');
			setPlayerVolume(nextVol);
			if (kind === 'video') showFeedback(tr(`Volume ${Math.round(nextVol * 100)}%`, `Volume ${Math.round(nextVol * 100)}%`));
		} else if (action === 'open-notes') onOpenNotes();
		else if (typeof action === 'object' && total > 0) seek(seekPercentPosition(total, action.percent));
	};

	// The file did arrive, so the browser is what could not play it.
	const delivered = answer !== null && answer >= 200 && answer < 400;
	const errorMessage = useMemo(() => {
		if (answer === 0) return [tr('The server did not answer.', 'O servidor não respondeu.'), tr('Check that LearnVault is running and that this device is on the same network, then try again. Your place in the lesson is kept.', 'Verifique se o LearnVault está em execução e se este dispositivo está na mesma rede, depois tente de novo. Seu ponto na aula fica guardado.')];
		if (answer === 503) return [tr('The server is busy right now.', 'O servidor está ocupado agora.'), tr('Too many streams are open or the server is under load. Wait a moment and try again; nothing is lost.', 'Há muitas reproduções abertas ou o servidor está sobrecarregado. Espere um momento e tente de novo; nada foi perdido.')];
		if (errorCode === 4 && delivered) {
			const recovery = canTranscode
				? tr('Try compatibility mode.', 'Tente o modo de compatibilidade.')
				: capabilities.data?.systemPlayer
					? tr('Try opening the file in the system player.', 'Tente abrir o arquivo no reprodutor do sistema.')
					: tr('Try opening the file in another player.', 'Tente abrir o arquivo em outro reprodutor.');
			return [
				tr('This media format or codec is not supported here.', 'Este formato não pode ser reproduzido aqui.'),
				recovery
			];
		}
		if (errorCode === 3) return [tr('The media could not be decoded.', 'Não foi possível reproduzir o arquivo.'), tr('The file may be damaged or use a codec your hardware cannot decode.', 'O arquivo pode estar danificado ou usar um formato incompatível com este dispositivo.')];
		return [tr('Could not load this media.', 'Não foi possível carregar esta mídia.'), tr('The file may have moved or its drive may be disconnected. Reconnect it and use Refresh courses in My learning; your progress is kept.', 'O arquivo pode ter sido movido ou o disco desconectado. Reconecte e use Atualizar cursos no Início; seu progresso fica salvo.')];
	}, [capabilities.data?.systemPlayer, canTranscode, answer, delivered, errorCode]);

	if (!activeSource) {
		const missing = mediaAvailability(lesson.media) === 'missing';
		return (
			<PlayerPanel role="status" className="bg-[#16171A]">
				<TriangleAlert aria-hidden="true" className="size-7 text-[#E0AD4A]" strokeWidth={1.75} />
				<p className={panelTitle}>{missing ? tr(`The file for “${lesson.title}” is not in the folder`, `O arquivo de “${lesson.title}” não está na pasta`) : tr('This lesson has no media to play.', 'Esta aula não tem mídia para reproduzir.')}</p>
				{missing && <p className={panelText}>{tr('Your progress, notes and cards for this lesson are kept. Reconnect the drive or restore the file, then use Refresh courses.', 'Seu progresso, notas e cartões desta aula continuam guardados. Reconecte o disco ou devolva o arquivo e use Atualizar cursos.')}</p>}
				{missing && lesson.media[0]?.path && <p className="font-mono text-xs break-all text-[#CACCCE]">{lesson.media[0].path}</p>}
				<div className="flex flex-wrap justify-center gap-2 pt-1">
					{missing && isAdmin && <PanelButton primary disabled={rescan.isPending} onClick={() => rescan.mutate(undefined)}>{tr('Search again', 'Procurar de novo')}</PanelButton>}
				</div>
			</PlayerPanel>
		);
	}

	const mediaProps = {
		ref: setMedia,
		src: activeSource,
		// The browser's own controls are off: the bar below is the one set of controls.
		preload: 'metadata',
		'aria-label': tr(`Lesson player: ${lesson.title}`, `Player da aula: ${lesson.title}`),
		onLoadedMetadata: () => { onMetadata(); updateBuffered(); syncCueLines(media.current, barOverVideo && controlsVisible); },
		onProgress: updateBuffered,
		onTimeUpdate: () => {
			const at = absoluteTime();
			if (loop?.b != null && at >= loop.b) { seek(loop.a); return; }
			setNow(at);
			updateBuffered();
			// A source swap can leave the length event unseen; the element still knows it.
			updateDuration();
			reached(at);
			onTime(at);
			if (at >= 1 && shouldSavePosition(lastSave.current, performance.now(), SAVE_INTERVAL_MS)) flush();
		},
		onLoadStart: () => setLoading(true),
		onWaiting: () => setLoading(true),
		onCanPlay: () => setLoading(false),
		onLoadedData: () => setLoading(false),
		onPlaying: () => { setLoading(false); setPlaying(true); },
		onEmptied: () => { setLoading(false); setPlaying(false); },
		onDurationChange: updateDuration,
		onPlay: () => { setPlaying(true); onActivity?.(); },
		onPause: () => {
			setPlaying(false);
			syncCueLines(media.current, barOverVideo);
			reached(absoluteTime());
			flush();
		},
		onEnded: () => { setLoading(false); setPlaying(false); if (mediaId) onEnded(mediaId); },
		onError: onMediaError,
		className: 'w-full bg-black'
	} as const;

	const onVideo = kind === 'video';
	const hasChoices = available(lesson.media).length > 1;
	const chooseSubtitle = (value: string) => {
		const chosen = available(lesson.subtitles).find((file) => file.mediaId === value) ?? null;
		const next = updateLessonPreference(preferences, courseId, lesson.path, { subtitleId: chosen?.mediaId ?? null });
		// The language follows the chosen track, so another lesson prefers it too.
		onPreferencesChange({ ...next, subtitleLanguage: chosen ? subtitleLanguage(chosen.name) ?? preferences.subtitleLanguage : preferences.subtitleLanguage });
	};
	// On the picture the bar is white on a dark fade; under audio it is an ordinary card.
	const look = cn(onVideo && 'text-white hover:bg-white/20 hover:text-white aria-pressed:bg-white/25 focus-visible:border-white focus-visible:ring-white/80');
	const loopText = !loop ? null : loop.b === null ? tr(`Loop from ${formatDuration(loop.a)}: set end`, `Laço de ${formatDuration(loop.a)}: marcar fim`) : tr(`Looping ${formatDuration(loop.a)}–${formatDuration(loop.b)}: clear`, `Repetindo ${formatDuration(loop.a)}–${formatDuration(loop.b)}: limpar`);
	const cycleLoop = () => setLoop(!loop ? { a: absoluteTime(), b: null } : loop.b === null ? (absoluteTime() > loop.a + 1 ? { a: loop.a, b: absoluteTime() } : loop) : null);
	const onSpeedKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
		if (!['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
		event.preventDefault();
		event.stopPropagation();
		const options = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
		const currentIndex = options.findIndex((option) => option === document.activeElement);
		if (currentIndex < 0) return;
		const nextIndex = event.key === 'Home' ? 0
			: event.key === 'End' ? options.length - 1
				: (currentIndex + (event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length;
		const next = PLAYBACK_SPEEDS[nextIndex];
		if (next === undefined) return;
		options[nextIndex].focus();
		changeSpeed(next);
	};
	const togglePlay = () => { const element = media.current; if (element) void (element.paused ? element.play().catch(() => undefined) : element.pause()); };
	const setPlayerVolume = (next: number) => {
		const clamped = Math.max(0, Math.min(1, Number(next.toFixed(2))));
		if (media.current) { media.current.volume = clamped; media.current.muted = false; }
		onPreferencesChange({ ...preferences, volume: clamped, muted: false });
	};
	const toggleMute = () => {
		const nextMuted = !muted;
		if (media.current) media.current.muted = nextMuted;
		onPreferencesChange({ ...preferences, muted: nextMuted });
	};
	const toggleCaptions = () => {
		onPreferencesChange({ ...preferences, captionsOn: !captionsOn });
	};
	const span = Math.max(1, Math.floor(total));
	const timelineMarkers = bookmarks.filter((marker) => marker.positionSeconds > 0 && marker.positionSeconds < span);
	const noteTicks = markers.filter((at) => at > 0 && at < span);
	// Re-encoding is the fallback: it is offered only after on-demand transcoding failed.
	const showReencode = Boolean(transcode && !transcode.reencode);
	const updateSeekPreview = (event: PointerEvent<HTMLDivElement>) => {
		if (total <= 0) return;
		const rect = event.currentTarget.getBoundingClientRect();
		if (rect.width <= 0) return;
		const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
		setSeekPreview({ pct: ratio * 100, seconds: Math.round(ratio * span) });
	};
	const previewBookmark = seekPreview && span > 0
		? timelineMarkers.find((marker) => Math.abs(marker.positionSeconds - seekPreview.seconds) <= Math.max(1, span * 0.01))
		: null;
	const seekPosition = dragPosition ?? now;
	const clearSeekDrag = () => {
		seekPointer.current = null;
		setDragPosition(null);
	};
	const seekControl = (
		<div
			className="relative"
			onPointerMove={updateSeekPreview}
			onPointerDown={updateSeekPreview}
			onPointerLeave={() => setSeekPreview(null)}
			onPointerUp={() => setSeekPreview(null)}
			onPointerCancel={() => setSeekPreview(null)}
		>
			{seekPreview && total > 0 && (
				<div
					aria-hidden="true"
					className="pointer-events-none absolute bottom-full mb-1.5 -translate-x-1/2 rounded bg-black/85 px-2 py-1 text-xs whitespace-nowrap text-white tabular-nums"
					style={{ left: `${Math.max(8, Math.min(92, seekPreview.pct))}%` }}
				>
					{formatDuration(seekPreview.seconds)}{previewBookmark ? ` · ${previewBookmark.label}` : ''}
				</div>
			)}
			<input type="range" aria-label={tr('Seek', 'Posição')} min={0} max={span} step={1} disabled={total <= 0} value={total > 0 ? Math.min(Math.floor(seekPosition), span) : 0}
				aria-valuetext={total > 0 ? `${formatDuration(seekPosition)} / ${formatDuration(total)}` : tr('Duration unavailable', 'Duração indisponível')}
				onPointerDown={(event) => {
					if (!transcode || event.button !== 0 || seekPointer.current !== null) return;
					event.currentTarget.setPointerCapture(event.pointerId);
					seekPointer.current = event.pointerId;
				}}
				onPointerUp={(event) => {
					if (seekPointer.current !== event.pointerId) return;
					const position = dragPosition;
					clearSeekDrag();
					if (position !== null) seek(position);
				}}
				onLostPointerCapture={(event) => {
					if (seekPointer.current === event.pointerId) clearSeekDrag();
				}}
				onChange={(event) => {
					const position = Number(event.target.value);
					if (seekPointer.current === null) seek(position);
					else setDragPosition(position);
				}} className={cn('player-seek block h-11 min-h-11 w-full cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-default disabled:opacity-40 lg:h-5 lg:min-h-5', onVideo && 'player-seek-video focus-visible:outline-white')} style={{ '--p': `${total > 0 ? Math.min(100, (seekPosition / span) * 100) : 0}%`, '--buf': `${bufferedPct}%` } as React.CSSProperties} />
			{loop && loop.b !== null && span > 0 && (
				<span
					aria-hidden="true"
					className={cn(
						'pointer-events-none absolute top-1/2 h-5 -translate-y-1/2 rounded border border-dashed',
						onVideo ? 'border-sky-300/80 bg-sky-400/25' : 'border-ink-blue bg-ink-blue/15'
					)}
					style={{
						left: `${Math.min(100, (Math.min(loop.a, loop.b) / span) * 100)}%`,
						width: `${Math.max(1, (Math.abs(loop.b - loop.a) / span) * 100)}%`
					}}
				/>
			)}
			{noteTicks.map((at, index) => (
				<span key={`${at}-${index}`} aria-hidden="true" className="pointer-events-none absolute top-1/2 h-3 w-0.5 -translate-x-px -translate-y-1/2 rounded-full bg-current opacity-80" style={{ left: `${(at / span) * 100}%` }} />
			))}
			{timelineMarkers.length > 0 && (
				<div className="pointer-events-none absolute inset-0 flex items-center">
					{timelineMarkers.map((marker) => (
						<button key={marker.id} type="button" onClick={() => seek(marker.positionSeconds)} style={{ left: `${(marker.positionSeconds / span) * 100}%` }}
							className={cn('pointer-events-auto absolute grid size-6 touch:size-11 -translate-x-1/2 place-items-center rounded-full after:absolute after:-inset-1.5 touch:after:inset-0 after:content-[\'\'] hover:scale-125 focus-visible:ring-2', onVideo ? 'focus-visible:ring-white' : 'focus-visible:ring-ring')}
							aria-label={tr(`Jump to timestamp: ${marker.label}`, `Ir para o marcador: ${marker.label}`)} title={marker.label}>
							<i aria-hidden="true" className={cn('size-3 rounded-full border border-black/40', onVideo ? 'bg-[#E0AD4A]' : 'bg-[var(--reward-fill)]')} />
						</button>
					))}
				</div>
			)}
		</div>
	);
	const subtitleDownloadUrl = subtitle ? transport.mediaUrl(subtitle, courseId) : null;
	const subtitleDisplay = subtitle ? (subtitleLanguage(subtitle.name)?.toUpperCase() ?? subtitle.name) : tr('Off', 'Desligadas');
	const settingsMenu = (
		<DropdownMenu open={menuOpen} onOpenChange={(next) => { setMenuOpen(next); if (next) wakeControls(); }}>
			<DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" className={look} aria-label={tr('Player settings', 'Configurações do player')} title={tr('Player settings', 'Configurações do player')} />}><Settings /></DropdownMenuTrigger>
			<DropdownMenuContent align="end" side="top" container={stage} className="w-72 border-white/10 bg-[#16171A] text-[#E9EAEB]">
				<DropdownMenuSub>
					<DropdownMenuSubTrigger className="focus:bg-white/10 focus:text-white">
						<Gauge className="size-4" aria-hidden="true" />
						<span>{tr('Speed', 'Velocidade')}</span>
						<span aria-hidden="true" className="ml-auto text-xs text-[#A8AAAD]">{speed}×</span>
					</DropdownMenuSubTrigger>
					<DropdownMenuSubContent container={stage} className="w-36 border-white/10 bg-[#16171A] text-[#E9EAEB]">
						<DropdownMenuRadioGroup value={String(speed)} onValueChange={(value) => changeSpeed(Number(value) as PlaybackSpeed)}>
							{PLAYBACK_SPEEDS.map((value) => (
								<DropdownMenuRadioItem key={value} value={String(value)} className="focus:bg-white/10 focus:text-white">{value}×</DropdownMenuRadioItem>
							))}
						</DropdownMenuRadioGroup>
					</DropdownMenuSubContent>
				</DropdownMenuSub>
				{available(lesson.subtitles).length > 0 && (
					<DropdownMenuSub>
						<DropdownMenuSubTrigger className="focus:bg-white/10 focus:text-white">
							<Captions className="size-4" aria-hidden="true" />
							<span>{tr('Subtitles', 'Legendas')}</span>
							<span aria-hidden="true" className="ml-auto max-w-24 truncate text-xs text-[#A8AAAD]">{subtitleDisplay}</span>
						</DropdownMenuSubTrigger>
						<DropdownMenuSubContent container={stage} className="w-64 border-white/10 bg-[#16171A] text-[#E9EAEB]">
							<DropdownMenuRadioGroup value={lessonPreference.subtitleId === null ? '' : subtitle?.mediaId ?? ''} onValueChange={chooseSubtitle}>
								<DropdownMenuRadioItem value="" className="focus:bg-white/10 focus:text-white">{tr('Off', 'Desligadas')}</DropdownMenuRadioItem>
								{available(lesson.subtitles).map((file) => <DropdownMenuRadioItem key={file.mediaId} value={file.mediaId ?? ''} className="focus:bg-white/10 focus:text-white">{file.name}</DropdownMenuRadioItem>)}
							</DropdownMenuRadioGroup>
						</DropdownMenuSubContent>
					</DropdownMenuSub>
				)}
				{onVideo && (
					<DropdownMenuItem onClick={toggleMute} className="focus:bg-white/10 focus:text-white sm:hidden">
						{muted ? <VolumeX className="size-4" aria-hidden="true" /> : <Volume2 className="size-4" aria-hidden="true" />}
						<span>{muted ? tr('Unmute', 'Ativar o som') : tr('Mute', 'Silenciar')}</span>
					</DropdownMenuItem>
				)}
				{onNext && (
					<DropdownMenuCheckboxItem checked={preferences.autoNext} onCheckedChange={(autoNext) => onPreferencesChange({ ...preferences, autoNext })} className="focus:bg-white/10 focus:text-white">
						<SkipForward className="size-4" aria-hidden="true" />{tr('Autoplay next', 'Próxima automática')}
					</DropdownMenuCheckboxItem>
				)}
				<DropdownMenuItem onClick={cycleLoop} className="focus:bg-white/10 focus:text-white">
					<Repeat className="size-4" aria-hidden="true" />
					<span>{loop ? tr('Loop: next step', 'Repetir trecho A–B') : tr('Loop a section', 'Repetir trecho A–B')}</span>
					<span aria-hidden="true" className="ml-auto text-xs text-[#A8AAAD]">{loop ? (loop.b !== null ? `${formatDuration(loop.a)}–${formatDuration(loop.b)}` : tr('Start set', 'Início')) : tr('Off', 'Desligado')}</span>
				</DropdownMenuItem>
				{onVideo && supportsPip && (
					<DropdownMenuItem onClick={togglePip} className="focus:bg-white/10 focus:text-white">
						<PictureInPicture2 className="size-4" aria-hidden="true" />
						<span>{pip ? tr('Close picture-in-picture', 'Fechar picture-in-picture') : tr('Picture-in-picture', 'Picture-in-picture')}</span>
						<span aria-hidden="true" className="ml-auto font-mono text-xs text-[#A8AAAD]">P</span>
					</DropdownMenuItem>
				)}
				{subtitle && subtitleDownloadUrl && (
					// eslint-disable-next-line jsx-a11y/anchor-has-content -- the menu item renders its label into this anchor
					<DropdownMenuItem render={<a href={subtitleDownloadUrl} download={subtitle.name} />} className="focus:bg-white/10 focus:text-white">
						<Download className="size-4" aria-hidden="true" />
						<span>{tr('Download subtitle', 'Baixar legenda')}</span>
						<span aria-hidden="true" className="ml-auto font-mono text-xs text-[#A8AAAD]">.{subtitleFormat(subtitle.path) || 'vtt'}</span>
					</DropdownMenuItem>
				)}
				{canTranscode && (
					<DropdownMenuItem onClick={() => (transcode ? changeTranscode(null) : startTranscode(false))} className="focus:bg-white/10 focus:text-white">
						<Zap className="size-4" aria-hidden="true" />
						<span>{transcode ? tr('Stop transcoding', 'Sair do modo de compatibilidade') : tr('Play with transcoding', 'Usar modo de compatibilidade')}</span>
					</DropdownMenuItem>
				)}
				{capabilities.data?.systemPlayer && (
					<DropdownMenuItem onClick={openSystemPlayer} className="focus:bg-white/10 focus:text-white">
						<ExternalLink className="size-4" aria-hidden="true" />
						<span>{tr('Open in system player', 'Abrir no player do sistema')}</span>
					</DropdownMenuItem>
				)}
				<DropdownMenuItem disabled className="opacity-80">
					<Check className="size-4" aria-hidden="true" />
					<span>{tr('Remember for this course', 'Lembrar para este curso')}</span>
					<span aria-hidden="true" className="ml-auto text-xs text-[#A8AAAD]">{tr('On', 'Ligado')}</span>
				</DropdownMenuItem>
				<DropdownMenuSub>
					<DropdownMenuSubTrigger className="focus:bg-white/10 focus:text-white"><Keyboard className="size-4" aria-hidden="true" />{tr('Keyboard shortcuts', 'Atalhos de teclado')}</DropdownMenuSubTrigger>
					<DropdownMenuSubContent container={stage} className="w-72 border-white/10 bg-[#16171A] p-2 text-xs text-[#E9EAEB]">
						<dl className="space-y-1.5 px-1.5 py-1">
							{playerShortcuts().map(([label, keys]) => (
								<div key={label} className="flex items-center justify-between gap-3"><dt className="text-[#A8AAAD]">{label}</dt><dd className="font-mono font-semibold">{keys}</dd></div>
							))}
						</dl>
					</DropdownMenuSubContent>
				</DropdownMenuSub>
			</DropdownMenuContent>
		</DropdownMenu>
	);
	const remaining = Math.max(0, total - now);
	const audioButton = 'text-secondary-foreground';
	const audioBar = (
		<div className="space-y-2">
			{seekControl}
			<div className="flex items-center text-xs text-muted-foreground">
				<span><span className="sr-only">{tr('Time', 'Tempo')}: </span>{formatDuration(now)}</span>
				{loopText && <span className="mx-auto font-sans text-ink-blue-text">{loopText}</span>}
				<span className="ml-auto">-{formatDuration(remaining)}</span>
			</div>
			<div role="toolbar" aria-label={tr('Player controls', 'Controles do player')} className="flex flex-wrap items-center gap-x-2 gap-y-2 pt-1">
				<Button variant="ghost" size="icon-sm" className={audioButton} onClick={() => seek(absoluteTime() - 10)} aria-keyshortcuts="ArrowLeft j" title={tr('Back 10 s (J)', 'Voltar 10 s (J)')}><RotateCcw /><span className="sr-only">{tr('Back 10s', 'Voltar 10s')}</span></Button>
				<Button size="icon" className="size-12 rounded-full" onClick={togglePlay} aria-label={playing ? tr('Pause', 'Pausar') : tr('Play', 'Reproduzir')} title={playing ? tr('Pause (K)', 'Pausar (K)') : tr('Play (K)', 'Reproduzir (K)')} aria-keyshortcuts="k Space">{playing ? <Pause className="size-5 fill-current" /> : <Play className="size-5 fill-current" />}</Button>
				<Button variant="ghost" size="icon-sm" className={audioButton} onClick={() => seek(absoluteTime() + 10)} aria-keyshortcuts="ArrowRight l" title={tr('Forward 10 s (L)', 'Avançar 10 s (L)')}><RotateCw /><span className="sr-only">{tr('Forward 10s', 'Avançar 10s')}</span></Button>
				<div className="flex flex-wrap items-center gap-x-2 gap-y-1 max-sm:w-full sm:ml-2">
					<div role="radiogroup" aria-label={tr('Speed', 'Velocidade')} title={tr('Remembered for this course', 'Lembrada para este curso')} tabIndex={-1} onKeyDown={onSpeedKeyDown} className="flex gap-0.5 rounded-lg bg-[var(--segment)] p-0.5 max-sm:w-full">
						{PLAYBACK_SPEEDS.map((value) => (
							<button key={value} type="button" role="radio" aria-checked={speed === value} tabIndex={speed === value ? 0 : -1} onClick={() => changeSpeed(value)} className={cn('h-8 rounded-md px-2 text-xs max-sm:flex-1 max-sm:px-0 touch:h-11 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none', speed === value ? 'bg-card text-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground')}>{String(value).replace('.', getLocale().startsWith('pt') ? ',' : '.')}×</button>
						))}
					</div>
				</div>
				<div className="flex flex-wrap items-center gap-1 sm:ml-auto">
					<Button variant="outline" size="sm" aria-pressed={Boolean(loop)} onClick={cycleLoop}>{loop ? tr('Clear A–B', 'Limpar A–B') : tr('Loop A–B', 'Repetir A–B')}</Button>
					{mediaId && <Button variant="ghost" size="icon-sm" className={audioButton} disabled={addBookmark.isPending} onClick={() => addBookmark.mutate({ positionSeconds: Math.floor(now), label: tr(`Marker at ${formatDuration(now)}`, `Marcador em ${formatDuration(now)}`) })} aria-label={tr('Add timestamp here', 'Marcar este ponto')} title={tr('Add timestamp here (B)', 'Marcar este ponto (B)')} aria-keyshortcuts="b"><Bookmark /></Button>}
					<Button variant="ghost" size="icon-sm" className={audioButton} aria-pressed={muted} onClick={toggleMute} aria-label={muted ? tr('Unmute', 'Ativar o som') : tr('Mute', 'Silenciar')} title={muted ? tr('Unmute (M)', 'Ativar o som (M)') : tr('Mute (M)', 'Silenciar (M)')} aria-keyshortcuts="m">{muted || volume === 0 ? <VolumeX /> : <Volume2 />}</Button>
					{captions.src && <Button variant="ghost" size="icon-sm" className={audioButton} aria-pressed={captionsOn} onClick={toggleCaptions} aria-label={tr('Subtitles', 'Legendas')} title={tr('Subtitles (C)', 'Legendas (C)')} aria-keyshortcuts="c"><Captions /></Button>}
					{onTranscript && <Button variant="ghost" size="icon-sm" className={audioButton} aria-pressed={transcriptOpen} onClick={onTranscript} aria-label={tr('Transcript', 'Transcrição')} title={tr('Transcript', 'Transcrição')}><ScrollText /></Button>}
					{settingsMenu}
				</div>
			</div>
		</div>
	);
	const bar = (
		<div
			onPointerEnter={() => { setBarHovered(true); wakeControls(); }}
			onPointerLeave={() => setBarHovered(false)}
			onFocus={(event) => {
				try {
					setBarFocused(event.target.matches(':focus-visible'));
				} catch {
					setBarFocused(false);
				}
			}}
			onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setBarFocused(false); }}
			className={cn(
				'space-y-1',
				onVideo
					? cn(
						'px-3 pt-1 pb-2 text-white transition-opacity duration-200',
						fullscreen
							? 'absolute inset-x-0 bottom-0 z-10 bg-transparent bg-linear-to-t from-black/85 via-black/55 to-transparent pt-12'
							: 'relative bg-black sm:absolute sm:inset-x-0 sm:bottom-0 sm:z-10 sm:bg-transparent sm:bg-linear-to-t sm:from-black/85 sm:via-black/55 sm:to-transparent sm:pt-12',
						!controlsVisible && (fullscreen ? 'pointer-events-none opacity-0' : 'sm:pointer-events-none sm:opacity-0')
					)
					: 'rounded-[1.5rem] border bg-card p-3'
			)}
		>
			{seekControl}
			<div role="toolbar" aria-label={tr('Player controls', 'Controles do player')} className="flex flex-wrap items-center gap-x-0.5 max-sm:-mx-2">
				<Button variant="ghost" size="icon-sm" className={look} onClick={togglePlay} aria-label={playing ? tr('Pause', 'Pausar') : tr('Play', 'Reproduzir')} title={playing ? tr('Pause (K)', 'Pausar (K)') : tr('Play (K)', 'Reproduzir (K)')} aria-keyshortcuts="k Space">{playing ? <Pause /> : <Play />}</Button>
				<Button variant="ghost" size="icon-sm" className={look} onClick={() => seek(absoluteTime() - 10)} title={tr('Back 10 s (J)', 'Voltar 10 s (J)')} aria-keyshortcuts="ArrowLeft j"><Rewind /><span className="sr-only">{tr('Back 10s', 'Voltar 10s')}</span></Button>
				<Button variant="ghost" size="icon-sm" className={look} onClick={() => seek(absoluteTime() + 10)} title={tr('Forward 10 s (L)', 'Avançar 10 s (L)')} aria-keyshortcuts="ArrowRight l"><FastForward /><span className="sr-only">{tr('Forward 10s', 'Avançar 10s')}</span></Button>
				<Button variant="ghost" size="icon-sm" className={cn(look, 'max-sm:hidden')} aria-pressed={muted} onClick={toggleMute} aria-label={muted ? tr('Unmute', 'Ativar o som') : tr('Mute', 'Silenciar')} title={muted ? tr('Unmute (M)', 'Ativar o som (M)') : tr('Mute (M)', 'Silenciar (M)')} aria-keyshortcuts="m">{muted || volume === 0 ? <VolumeX /> : <Volume2 />}</Button>
				<input type="range" aria-label={tr('Volume', 'Volume')} min={0} max={1} step={0.05} value={muted ? 0 : volume} onChange={(event) => setPlayerVolume(Number(event.target.value))} style={{ '--p': `${muted ? 0 : volume * 100}%` } as React.CSSProperties} className={cn('player-seek hidden h-9 w-20 cursor-pointer touch:h-11 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring sm:block', onVideo && 'player-seek-video focus-visible:outline-white')} />
				<span className="mx-0.5 text-xs max-[359px]:hidden sm:mx-2"><span className="sr-only">{tr('Time', 'Tempo')}: </span>{formatDuration(now)}{total > 0 && <span className={onVideo ? 'text-white/70' : 'text-muted-foreground'}> / {formatDuration(total)}</span>}</span>
				<div className="ml-auto flex flex-wrap items-center justify-end">
					{captions.src && <Button variant="ghost" size="icon-sm" className={look} aria-pressed={captionsOn} onClick={toggleCaptions} aria-label={tr('Subtitles', 'Legendas')} title={tr('Subtitles (C)', 'Legendas (C)')} aria-keyshortcuts="c"><Captions /></Button>}
					{onTranscript && <Button variant="ghost" size="icon-sm" className={cn(look, 'max-sm:hidden')} aria-pressed={transcriptOpen} onClick={onTranscript} aria-label={tr('Transcript', 'Transcrição')} title={tr('Transcript', 'Transcrição')}><ScrollText /></Button>}
					{loopText && (
						<Button variant="ghost" size="sm" className={look} aria-pressed onClick={cycleLoop}><Repeat />{loopText}</Button>
					)}
					<Label htmlFor="player-speed" className="sr-only">{tr('Speed', 'Velocidade')}</Label>
					<select id="player-speed" value={speed} title={tr('Speed ([ / ])', 'Velocidade ([ / ])')} onChange={(event) => changeSpeed(Number(event.target.value) as PlaybackSpeed)} className={cn('hidden h-9 w-12 cursor-pointer appearance-none rounded-lg bg-transparent px-1 text-center text-sm font-medium focus-visible:ring-3 focus-visible:outline-none touch:h-11 sm:block sm:w-14', onVideo ? 'text-white hover:bg-white/20 focus-visible:ring-white/80 [&>option]:bg-card [&>option]:text-foreground' : 'hover:bg-muted focus-visible:ring-ring/50')} aria-keyshortcuts="[ ]">
						{PLAYBACK_SPEEDS.map((value) => <option key={value} value={value}>{value}×</option>)}
					</select>
					{settingsMenu}
					{onVideo && onCinema && <Button variant="ghost" size="icon-sm" className={cn(look, 'hidden lg:inline-flex')} aria-pressed={cinema} onClick={onCinema} aria-label={tr('Cinema mode', 'Modo cinema')} title={tr('Cinema mode (T)', 'Modo cinema (T)')} aria-keyshortcuts="t"><Clapperboard /></Button>}
					{onVideo && <Button variant="ghost" size="icon-sm" className={look} onClick={toggleFullscreen} aria-label={fullscreen ? tr('Exit fullscreen', 'Sair da tela cheia') : tr('Fullscreen', 'Tela cheia')} title={fullscreen ? tr('Exit fullscreen (F)', 'Sair da tela cheia (F)') : tr('Fullscreen (F)', 'Tela cheia (F)')} aria-keyshortcuts="f">{fullscreen ? <Minimize /> : <Maximize />}</Button>}
				</div>
			</div>
		</div>
	);

	const onPlayerPointerMove = (event: PointerEvent<HTMLDivElement>) => {
		if (!onVideo) return;
		const prev = lastPointer.current;
		if (!prev || Math.hypot(event.clientX - prev.x, event.clientY - prev.y) >= 10) {
			lastPointer.current = { x: event.clientX, y: event.clientY };
			wakeControls();
		}
	};
	const onVideoClick = () => {
		if (performance.now() - lastTouchAt.current < 500) return;
		togglePlay();
	};
	const onVideoPointerUp = (event: PointerEvent<HTMLVideoElement>) => {
		if (event.pointerType !== 'touch') return;
		lastTouchAt.current = performance.now();
		const rect = event.currentTarget.getBoundingClientRect();
		const ratio = rect.width > 0 ? (event.clientX - rect.left) / rect.width : 0.5;
		const side: 'left' | 'right' | 'center' = ratio < 1 / 3 ? 'left' : ratio > 2 / 3 ? 'right' : 'center';
		if (singleTapTimer.current) {
			clearTimeout(singleTapTimer.current);
			singleTapTimer.current = null;
		}
		const nowMs = performance.now();
		if (side !== 'center' && lastTap.current && lastTap.current.side === side && nowMs - lastTap.current.time <= DOUBLE_TAP_MS) {
			const count = lastTap.current.count + 1;
			lastTap.current = { time: nowMs, side, count };
			seek(absoluteTime() + (side === 'right' ? 10 : -10));
			showFeedback(side === 'right' ? `+${count * 10} s` : `−${count * 10} s`);
			return;
		}
		const wasVisible = wasVisibleOnDown.current;
		lastTap.current = { time: nowMs, side, count: 0 };
		singleTapTimer.current = setTimeout(() => {
			singleTapTimer.current = null;
			lastTap.current = null;
			if (fullscreen && !media.current?.paused) {
				if (wasVisible) {
					if (idleTimer.current) clearTimeout(idleTimer.current);
					setIdle(true);
				} else {
					wakeControls();
				}
			} else {
				togglePlay();
			}
		}, SINGLE_TAP_DELAY_MS);
	};
	const playerGroup = (
		// The group takes focus so single-key shortcuts only act on the player (WCAG 2.1.4).
		// eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
		<div
			ref={setContainer}
			role="group"
			// eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
			tabIndex={0}
			onKeyDown={onKeyDown}
			onPointerMove={onPlayerPointerMove}
			onPointerDown={() => {
				if (!onVideo) return;
				if (singleTapTimer.current === null) wasVisibleOnDown.current = controlsVisible;
				wakeControls();
			}}
			data-player
			data-caption-size={captionSize}
			data-controls-hidden={onVideo && !controlsVisible ? '' : undefined}
			aria-label={tr('Media player', 'Player de mídia')}
			aria-describedby="player-shortcuts"
			aria-keyshortcuts="Space ArrowLeft ArrowRight ArrowUp ArrowDown k j l [ ] f t p c m n b Shift+N Shift+P 0 1 2 3 4 5 6 7 8 9 ?"
			className={cn(
				'relative group/player focus-visible:ring-3 focus-visible:ring-ring',
				kind === 'audio' ? 'rounded-lg' : 'overflow-hidden bg-black max-sm:rounded-none sm:rounded-xl',
				onVideo && !controlsVisible && 'cursor-none'
			)}
		>
			{/* Captions come from the course's own subtitle files; many lessons have none (WCAG 1.2.2 depends on the content). */}
			{kind === 'audio' ? (
				// eslint-disable-next-line jsx-a11y/media-has-caption
				<audio key={attempt} {...mediaProps}>{captions.src && <track kind="captions" src={captions.src} label={tr('Subtitles', 'Legenda')} default={captionsOn} />}</audio>
			) : (
				// eslint-disable-next-line jsx-a11y/media-has-caption
				<video key={attempt} {...mediaProps} playsInline onClick={onVideoClick} onPointerUp={onVideoPointerUp} className={cn('aspect-video w-full bg-black sm:max-lg:max-h-[40svh] lg:max-h-[calc(100svh-14rem)]', controlsVisible ? 'cursor-pointer' : 'cursor-none')}>{captions.src && <track kind="captions" src={captions.src} label={tr('Subtitles', 'Legenda')} default={captionsOn} />}</video>
			)}
			{kind === 'video' && showLoading && (
				<div role="status" aria-live="polite" className="pointer-events-none absolute top-1/2 left-1/2 z-10 flex -translate-x-1/2 -translate-y-1/2 items-center gap-2 rounded-full bg-black/75 px-4 py-2 text-xs font-medium text-white">
					<Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
					<span>{tr('Loading…', 'Carregando…')}</span>
				</div>
			)}
			{kind === 'video' && !playing && !showLoading && (
				<div aria-hidden="true" data-paused-indicator className="pointer-events-none absolute top-1/2 left-1/2 z-10 grid size-16 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-black/60 text-white">
					<Play className="size-7 translate-x-0.5 fill-current" />
				</div>
			)}
			{kind === 'video' && feedback && (
				<div key={feedback.key} aria-hidden="true" data-player-feedback className="pointer-events-none absolute top-1/2 left-1/2 z-20 -translate-x-1/2 -translate-y-1/2 rounded-lg bg-black/80 px-4 py-2 text-sm font-medium text-white tabular-nums transition-opacity duration-150 motion-reduce:transition-none">
					{feedback.text}
				</div>
			)}
			{kind === 'audio' ? audioBar : bar}
		</div>
	);
	return (
		<div className="space-y-3">
			<p role="status" aria-live="polite" className="text-sm text-muted-foreground empty:hidden">{notice}</p>
			{errorCode !== null && answer !== null ? (
				<PlayerPanel role="alert">
					{errorCode === 4 && delivered ? <VideoOff aria-hidden="true" className="size-7 text-[#CACCCE]" strokeWidth={1.75} /> : <TriangleAlert aria-hidden="true" className="size-7 text-[#E0AD4A]" strokeWidth={1.75} />}
					<p className={panelTitle}>{errorMessage[0]}</p>
					<p className={panelText}>{errorMessage[1]}</p>
					<div className="flex flex-wrap justify-center gap-2 pt-1">
						{delivered && canTranscode && <PanelButton primary onClick={() => startTranscode(false)}><Zap />{tr('Play with on-demand transcoding', 'Usar modo de compatibilidade')}</PanelButton>}
						{!(errorCode === 4 && delivered) && <PanelButton primary={!(delivered && canTranscode)} onClick={retry}>{tr('Try again', 'Tentar de novo')}</PanelButton>}
						{delivered && canTranscode && showReencode && <PanelButton onClick={() => startTranscode(true)}>{tr('Re-encode video (H.264)', 'Tentar em outro formato')}</PanelButton>}
						{capabilities.data?.systemPlayer && <PanelButton onClick={openSystemPlayer}><ExternalLink />{tr('Open in system player', 'Abrir no reprodutor do sistema')}</PanelButton>}
						<Link to="/" className={cn(buttonVariants({ variant: 'outline' }), 'border-white/[0.18] bg-white/[0.08] text-xs text-[#F4F4F5] hover:bg-white/15 hover:text-white')}>{tr('Go to My learning', 'Ir para o Início')}</Link>
					</div>
				</PlayerPanel>
			) : (
				kind === 'audio' ? <AudioStage courseId={courseId} title={audioHeading?.title ?? lesson.title} context={audioHeading?.context} action={audioHeading?.action} chapters={bookmarks} now={now} onSeek={seek}>{playerGroup}</AudioStage> : playerGroup
			)}

			{hasChoices && (
				<div className={cn('flex flex-wrap items-center gap-2', onVideo && 'max-sm:px-5')}>
					{available(lesson.media).length > 1 && (
					<>
						<Label htmlFor="player-media">{tr('Version', 'Versão')}</Label>
						<Select items={available(lesson.media).map((file) => ({ value: file.mediaId, label: file.name }))} value={mediaId ?? ''} onValueChange={(value) => {
							if (!value) return;
							onPreferencesChange(updateLessonPreference(preferences, courseId, lesson.path, { mediaId: value }));
							onSelectMedia?.();
						}}>
							<SelectTrigger id="player-media" className="max-w-full"><SelectValue /></SelectTrigger>
							<SelectContent align="start" aria-label={tr('Version', 'Versão')}>
								{available(lesson.media).map((file) => <SelectItem key={file.mediaId} value={file.mediaId!}>{file.name}</SelectItem>)}
							</SelectContent>
						</Select>
					</>
				)}
				</div>
			)}
			{captions.message && (
				<p role="status" className="text-sm text-muted-foreground">
					{captions.message} {captions.download && <a href={captions.download} download className="font-medium text-primary underline-offset-4 hover:underline">{tr('Download subtitle', 'Baixar legenda')}</a>}
				</p>
			)}
			<p id="player-shortcuts" className="sr-only">{tr('Shortcuts while the player has focus: space or k plays and pauses, left and right arrows seek 10 seconds, up and down arrows change the volume, m mutes, f is fullscreen, p is picture-in-picture, brackets change speed, n adds a note, digits jump to that tenth of the lesson.', 'Atalhos com o player em foco: espaço ou k reproduz e pausa, setas esquerda e direita avançam 10 segundos, setas para cima e para baixo mudam o volume, m silencia, f é tela cheia, p é picture-in-picture, colchetes mudam a velocidade, n adiciona nota, dígitos saltam para aquele décimo da aula.')}</p>
		</div>
	);
}
