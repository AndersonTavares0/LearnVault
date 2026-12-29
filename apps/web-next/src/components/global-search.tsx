import { useQuery } from '@tanstack/react-query';
import { Bookmark, BookOpen, Clock, FileText, Layers, Play, Search, Zap, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { useNavigate } from 'react-router';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useCatalog, useDueFlashcardCount, useRecent, useSearch, useSession } from '@/app/data';
import { recentSearchesKey, safeStorage } from '@/app/preferences';
import { appearanceStore, resolveTheme, updateAppearance } from '@/lib/appearance';
import { highlightParts, matchActions, parseCues, searchCues, type Cue, type PaletteAction } from '@/lib/palette';
import { startTimer } from '@/lib/pomodoro-store';
import { formatDuration, subtitleFormat, subtitleLanguage } from '@/lib/player';
import { decodeText, isTextFile } from '@/lib/text-lesson';
import { tr } from '@/lib/i18n';
import { formatNotePosition } from '@/lib/notes-export';
import { findLessonPdf, isPdf } from '@/lib/pdf';
import { cleanMediaTitle, findLessonLocation, href } from '@/lib/router';
import { normalizeForSearch } from '@/lib/search';
import { courseIdOf, transport, type Catalog, type CatalogNode, type SearchBookmarkResult, SearchCourseResult, SearchFlashcardResult, SearchLessonResult, SearchNoteResult, SearchResults } from '@/lib/transport';
import { cn } from '@/lib/utils';

type RecentLesson = { courseId: string; courseTitle: string; mediaId: string; path: string; title: string; position: number; pdf: boolean };

type Item =
	| { kind: 'note'; note: SearchNoteResult }
	| { kind: 'flashcard'; card: SearchFlashcardResult }
	| { kind: 'bookmark'; mark: SearchBookmarkResult }
	| { kind: 'course'; course: SearchCourseResult }
	| { kind: 'lesson'; lesson: SearchLessonResult }
	| { kind: 'cue'; hit: TranscriptHit }
	| { kind: 'action'; action: PaletteAction }
	| { kind: 'recent_lesson'; lesson: RecentLesson; isContinue?: boolean }
	| { kind: 'recent_query'; query: string }
	| { kind: 'goto'; id: string; label: string; route: string; meta?: string };

type Tab = 'all' | 'lessons' | 'notes' | 'cards' | 'marks' | 'transcripts';
type TranscriptHit = { courseId: string; courseTitle: string; lessonPath: string; lessonTitle: string; trackPath: string; trackLabel?: string; start: number; text: string };
type Transcript = { courseId: string; courseTitle: string; lessonPath: string; lessonTitle: string; trackPath: string; trackLabel?: string; cues: Cue[] };

const TRANSCRIPT_FILES = 60;
const TRANSCRIPT_BYTES = 1_000_000;
const TRANSCRIPT_CONCURRENCY = 4;
const SEARCH_DEBOUNCE_MS = 180;
const MAX_RECENT_SEARCHES = 5;
const MAX_DOC_HITS = 12;

type IndexedDocument = { courseId: string; courseTitle: string; mediaId: string; path: string; title: string; norm: string; docKind: 'pdf' | 'text' };

const documentIndexes = new WeakMap<Catalog, IndexedDocument[]>();

/** Pre-normalized index of readable documents (PDFs and text lessons) for cheap client-side filename search. */
function indexDocuments(catalog: Catalog): IndexedDocument[] {
	const cached = documentIndexes.get(catalog);
	if (cached) return cached;
	const entries: IndexedDocument[] = [];
	const seen = new Set<string>();
	const add = (courseId: string, courseTitle: string, path: string, title: string, fileName: string, mediaId: string, docKind: 'pdf' | 'text') => {
		const key = `${courseId}\0${path}`;
		if (seen.has(key)) return;
		seen.add(key);
		entries.push({ courseId, courseTitle, mediaId, path, title, norm: normalizeForSearch(`${title} ${fileName}`), docKind });
	};
	const walk = (courseId: string, courseTitle: string, node: CatalogNode) => {
		if (node.role === 'lesson') {
			for (const file of [...node.files, ...node.looseFiles]) {
				if (file.availability?.trim().toLowerCase() === 'missing') continue;
				if (isPdf(file) || isTextFile(file)) {
					add(courseId, courseTitle, node.path, node.title || cleanMediaTitle(file.name), file.name, file.mediaId ?? file.path, isPdf(file) ? 'pdf' : 'text');
				}
			}
		} else {
			for (const file of node.looseFiles) {
				if (file.availability?.trim().toLowerCase() === 'missing' || !file.mediaId) continue;
				if (isPdf(file)) add(courseId, courseTitle, file.path, cleanMediaTitle(file.name), file.name, file.mediaId, 'pdf');
			}
		}
		for (const child of node.children) walk(courseId, courseTitle, child);
	};
	for (const course of catalog.nodes) {
		const id = courseIdOf(course);
		if (id) walk(id, course.title, course);
	}
	documentIndexes.set(catalog, entries);
	return entries;
}

function readRecentSearches(key: string): string[] {
	try {
		const raw = safeStorage()?.getItem(key);
		if (!raw) return [];
		const parsed: unknown = JSON.parse(raw);
		return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string' && item.trim().length > 0).slice(0, MAX_RECENT_SEARCHES) : [];
	} catch {
		return [];
	}
}

function writeRecentSearches(key: string, items: string[]): void {
	try {
		if (items.length === 0) safeStorage()?.removeItem(key);
		else safeStorage()?.setItem(key, JSON.stringify(items.slice(0, MAX_RECENT_SEARCHES)));
	} catch {
		// Storage is optional.
	}
}

function collectTranscriptTargets(catalog: Catalog) {
	const found: { courseId: string; courseTitle: string; lesson: CatalogNode; file: CatalogNode['files'][number]; trackLabel?: string }[] = [];
	let total = 0;
	const walk = (course: CatalogNode, node: CatalogNode) => {
		if (node.role === 'lesson' && course.courseId) {
			const seen = new Set<string>();
			const tracks = [...node.files, ...node.looseFiles].filter((entry) => {
				if (entry.availability?.trim().toLowerCase() === 'missing') return false;
				if (entry.kind !== 'subtitle' || !['vtt', 'srt'].includes(subtitleFormat(entry.path))) return false;
				if (seen.has(entry.path)) return false;
				seen.add(entry.path);
				return true;
			});
			const multiTrack = tracks.length > 1;
			for (const file of tracks) {
				total += 1;
				if (found.length < TRANSCRIPT_FILES) {
					found.push({
						courseId: course.courseId,
						courseTitle: course.title,
						lesson: node,
						file,
						trackLabel: multiTrack ? subtitleLanguage(file.name) ?? file.name : undefined
					});
				}
			}
		}
		for (const child of node.children) walk(course, child);
	};
	for (const course of catalog.nodes) walk(course, course);
	return { targets: found, total };
}

/** Reads the subtitle files (.vtt/.srt) of the first tracks in the catalog; they are the only transcripts the app has. */
async function loadTranscripts(catalog: Catalog): Promise<Transcript[]> {
	const { targets } = collectTranscriptTargets(catalog);
	if (targets.length === 0) return [];
	const loaded: (Transcript | null)[] = new Array(targets.length).fill(null);
	let next = 0;
	const worker = async () => {
		while (next < targets.length) {
			const index = next++;
			const { courseId, courseTitle, lesson, file, trackLabel } = targets[index];
			try {
				const { bytes } = await transport.readMediaSlice(file, courseId, TRANSCRIPT_BYTES);
				loaded[index] = { courseId, courseTitle, lessonPath: lesson.path, lessonTitle: lesson.title, trackPath: file.path, trackLabel, cues: parseCues(decodeText(bytes)) };
			} catch {
				loaded[index] = null;
			}
		}
	};
	await Promise.all(Array.from({ length: Math.min(TRANSCRIPT_CONCURRENCY, targets.length) }, worker));
	return loaded.filter((entry): entry is Transcript => entry !== null);
}

const EMPTY: SearchResults = { notes: [], courses: [], lessons: [], flashcards: [], bookmarks: [] };

/** Below `lg` the rail field is display:none, so shortcuts must open the phone palette instead. */
const loose = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/** The folder that holds a lesson, so "M15A01" reads as part of "15 - Containers"; empty for a flat course. */
export function lessonModule(path: string, courseTitle: string): string {
	const folders = path.split('/').slice(0, -1);
	const parent = folders.at(-1) ?? '';
	return parent && loose(parent) !== loose(courseTitle) ? parent : '';
}

const isNarrow = () => window.matchMedia?.('(min-width: 1024px)')?.matches === false;

/**
 * Global search palette: the desktop rail field, or a full-screen sheet on phones. `/` and Ctrl/Cmd+K focus it, arrows move through
 * notes, courses and lessons, Enter opens the active result and Escape closes it.
 * Results render as text (snippets carry `<mark>` markers, never HTML).
 */
export function GlobalSearch({ collapsed = false, shortcut }: { collapsed?: boolean; shortcut?: string } = {}) {
	const navigate = useNavigate();
	const input = useRef<HTMLInputElement>(null);
	const closeButton = useRef<HTMLButtonElement>(null);
	const box = useRef<HTMLDivElement>(null);
	const [query, setQuery] = useState('');
	const [debouncedQuery, setDebouncedQuery] = useState('');
	const [open, setOpen] = useState(false);
	// Phones (and collapsed desktop rail) open a full-viewport command palette sheet.
	const [mobile, setMobile] = useState(false);
	const [active, setActive] = useState(-1);
	// The control that opened the palette, so dismissal can hand focus back to it.
	const opener = useRef<HTMLElement | null>(null);
	const updateQuery = (next: string) => {
		setQuery(next);
		if (next.trim().length < 2 || next.trimStart().startsWith('>')) setDebouncedQuery('');
	};
	useEffect(() => {
		if (query.trim().length < 2 || query.trimStart().startsWith('>')) return;
		const timer = window.setTimeout(() => setDebouncedQuery(query), SEARCH_DEBOUNCE_MS);
		return () => window.clearTimeout(timer);
	}, [query]);
	const trimmed = query.trim();
	const actionsOnly = query.trimStart().startsWith('>');
	const ready = trimmed.length >= 2 || actionsOnly;
	const searchQuery = actionsOnly || trimmed.length < 2 ? '' : debouncedQuery;
	const session = useSession();
	const userId = session.data?.user?.userId;
	const isAdmin = Boolean(session.data?.user?.isAdmin);
	const recentSearchKey = recentSearchesKey(userId);
	const [recentState, setRecentState] = useState(() => ({ key: recentSearchKey, items: readRecentSearches(recentSearchKey) }));
	if (recentState.key !== recentSearchKey) {
		setRecentState({ key: recentSearchKey, items: readRecentSearches(recentSearchKey) });
	}
	const recentSearches = recentState.items;
	const rememberSearch = (text: string) => {
		const clean = text.trim();
		if (clean.length < 2 || clean.startsWith('>')) return;
		const next = [clean, ...recentSearches.filter((item) => item.toLowerCase() !== clean.toLowerCase())].slice(0, MAX_RECENT_SEARCHES);
		setRecentState({ key: recentSearchKey, items: next });
		writeRecentSearches(recentSearchKey, next);
	};
	const clearRecentSearches = () => {
		setRecentState({ key: recentSearchKey, items: [] });
		writeRecentSearches(recentSearchKey, []);
	};
	const search = useSearch(searchQuery, open);
	const results = actionsOnly ? EMPTY : search.data ?? EMPTY;
	const { data: catalog } = useCatalog(open);
	const dueQuery = useDueFlashcardCount(open && !ready);
	const transcriptInfo = useMemo(() => {
		if (!catalog) return { fingerprint: '', total: 0 };
		const { targets, total } = collectTranscriptTargets(catalog);
		return {
			fingerprint: targets.map(({ courseId, file }) => `${courseId}:${file.path}:${file.mtimeSeconds ?? file.size}`).join('|'),
			total
		};
	}, [catalog]);
	const transcripts = useQuery({ queryKey: ['transcripts', transcriptInfo.fingerprint], enabled: open && trimmed.length >= 2 && !actionsOnly && Boolean(catalog), staleTime: Infinity, retry: false, queryFn: () => loadTranscripts(catalog!) });
	const recent = useRecent(open);
	const [tab, setTab] = useState<Tab>('all');
	const pdfNoteIds = useMemo(() => new Set(results.notes.flatMap((note) => {
		const lesson = findLessonLocation(catalog ?? null, note.mediaId)?.lesson;
		return lesson && findLessonPdf(lesson) ? [note.noteId] : [];
	})), [catalog, results.notes]);
	const flashcards = useMemo(() => results.flashcards ?? [], [results.flashcards]);
	const bookmarks = useMemo(() => results.bookmarks ?? [], [results.bookmarks]);
	const documentMatches = useMemo<SearchLessonResult[]>(() => {
		if (!ready || actionsOnly || !catalog) return [];
		const needle = normalizeForSearch(trimmed);
		if (needle.length < 2) return [];
		const existing = new Set(results.lessons.map((lesson) => `${lesson.courseId}\0${lesson.path}`));
		const matchedDocs: SearchLessonResult[] = [];
		for (const doc of indexDocuments(catalog)) {
			if (!doc.norm.includes(needle)) continue;
			const key = `${doc.courseId}\0${doc.path}`;
			if (existing.has(key)) continue;
			existing.add(key);
			matchedDocs.push({ courseId: doc.courseId, courseTitle: doc.courseTitle, mediaId: doc.mediaId, path: doc.path, title: doc.title });
			if (matchedDocs.length >= MAX_DOC_HITS) break;
		}
		return matchedDocs;
	}, [ready, actionsOnly, catalog, trimmed, results.lessons]);
	const documentKinds = useMemo(() => {
		const map = new Map<string, 'pdf' | 'text'>();
		if (!catalog) return map;
		for (const doc of indexDocuments(catalog)) map.set(`${doc.courseId}\0${doc.path}`, doc.docKind);
		return map;
	}, [catalog]);
	const mergedLessons = useMemo(() => [...results.lessons, ...documentMatches], [results.lessons, documentMatches]);
	const allHits = useMemo<TranscriptHit[]>(() => (ready && !actionsOnly ? (transcripts.data ?? []).flatMap((entry) => searchCues(entry.cues, query, 3).map((cue) => ({ courseId: entry.courseId, courseTitle: entry.courseTitle, lessonPath: entry.lessonPath, lessonTitle: entry.lessonTitle, trackPath: entry.trackPath, trackLabel: entry.trackLabel, start: cue.start, text: cue.text }))).slice(0, 24) : []), [ready, actionsOnly, transcripts.data, query]);
	const hits = useMemo<TranscriptHit[]>(() => (tab === 'transcripts' ? allHits : allHits.slice(0, 8)), [tab, allHits]);
	const resume = findResume(recent.data, catalog);
	const recentLessons = useMemo<RecentLesson[]>(() => {
		if (!catalog || !recent.data?.length) return [];
		const list: RecentLesson[] = [];
		const seen = new Set<string>(resume ? [`${resume.courseId}\0${resume.path}`] : []);
		for (const entry of recent.data) {
			if (!entry.completed && entry.positionSeconds === 0) continue;
			const place = findLessonLocation(catalog, entry.mediaId);
			if (!place) continue;
			const key = `${place.courseId}\0${place.lesson.path}`;
			if (seen.has(key)) continue;
			seen.add(key);
			list.push({ courseId: place.courseId, courseTitle: place.courseTitle, mediaId: entry.mediaId, path: place.lesson.path, title: place.lesson.title, position: entry.completed ? 0 : entry.positionSeconds, pdf: Boolean(findLessonPdf(place.lesson)) });
			if (list.length >= 4) break;
		}
		return list;
	}, [catalog, recent.data, resume]);
	const actions: PaletteAction[] = [
		...(resume ? [{ id: 'resume', label: tr(`Continue ${resume.title}`, `Continuar ${resume.title}`), keywords: 'continue resume continuar retomar aula lesson' }] : []),
		{ id: 'review', label: tr('Go to Review', 'Ir para Revisão'), keywords: 'review revisão cartões flashcards' },
		{ id: 'library', label: tr('Go to Library', 'Ir para Biblioteca'), keywords: 'library biblioteca cursos courses' },
		...(isAdmin ? [{ id: 'import', label: tr('Import course', 'Importar curso'), keywords: 'import course folder importar curso pasta' }] : []),
		{ id: 'notes', label: tr('Go to Notes', 'Ir para Notas'), keywords: 'notes notas' },
		{ id: 'progress', label: tr('Go to Progress', 'Ir para Progresso'), keywords: 'progress progresso' },
		{ id: 'history', label: tr('Go to Watch history', 'Ir para Histórico de aulas'), keywords: 'history histórico aulas' },
		{ id: 'playback', label: tr('Playback settings', 'Ajustes de reprodução'), keywords: 'playback speed subtitles captions reprodução velocidade legendas' },
		{ id: 'settings', label: tr('Go to Settings', 'Ir para Configurações'), keywords: 'settings configurações ajustes' },
		{ id: 'theme', label: tr('Switch light/dark theme', 'Alternar tema claro/escuro'), keywords: 'theme tema escuro claro dark light' },
		{ id: 'focus', label: tr('Start the focus timer', 'Iniciar o timer de foco'), keywords: 'focus timer pomodoro foco' }
	];
	const matched = ready ? matchActions(actions, query) : { only: false, actions: [] as PaletteAction[] };
	const dueCount = dueQuery.data ?? 0;
	const homeSections = useMemo(() => {
		const list: { id: string; label: string; action?: { label: string; onClick: () => void }; items: Item[] }[] = [];
		if (resume) list.push({ id: 'continue', label: tr('Continue', 'Continuar'), items: [{ kind: 'recent_lesson', lesson: resume, isContinue: true }] });
		if (recentLessons.length > 0) list.push({ id: 'recent', label: tr('Recent', 'Recentes'), items: recentLessons.map((lesson) => ({ kind: 'recent_lesson' as const, lesson })) });
		if (recentSearches.length > 0) list.push({ id: 'recent-searches', label: tr('Recent searches', 'Buscas recentes'), action: { label: tr('Clear', 'Limpar'), onClick: clearRecentSearches }, items: recentSearches.map((text) => ({ kind: 'recent_query' as const, query: text })) });
		list.push({
			id: 'goto',
			label: tr('Go to', 'Ir para'),
			items: [
				{ kind: 'goto', id: 'review', label: tr('Review', 'Revisão'), route: '/review', meta: dueCount > 0 ? tr(`${dueCount} due`, `${dueCount} para hoje`) : undefined },
				{ kind: 'goto', id: 'notes', label: tr('Notes', 'Notas'), route: '/notes' },
				{ kind: 'goto', id: 'library', label: tr('Library', 'Biblioteca'), route: '/library' },
				{ kind: 'goto', id: 'settings', label: tr('Settings', 'Configurações'), route: '/settings' }
			]
		});
		return list;
	// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [resume, recentLessons, recentSearches, dueCount]);
	const sections = useMemo(() => {
		const all: { id: string; tab: Tab; label: string; hint?: string; items: Item[] }[] = [
			{ id: 'lessons', tab: 'lessons', label: tr('Lessons', 'Aulas'), items: mergedLessons.map((lesson) => ({ kind: 'lesson' as const, lesson })) },
			{ id: 'courses', tab: 'lessons', label: tr('Courses', 'Cursos'), items: results.courses.map((course) => ({ kind: 'course' as const, course })) },
			{ id: 'transcripts', tab: 'transcripts', label: tr('Transcripts', 'Transcrições'), hint: tr('jumps to the exact moment', 'pula para o momento exato'), items: hits.map((hit) => ({ kind: 'cue' as const, hit })) },
			{ id: 'notes', tab: 'notes', label: tr('Your notes', 'Suas notas'), items: results.notes.map((note) => ({ kind: 'note' as const, note })) },
			{ id: 'cards', tab: 'cards', label: tr('Flashcards', 'Cartões'), items: flashcards.map((card) => ({ kind: 'flashcard' as const, card })) },
			{ id: 'marks', tab: 'marks', label: tr('Marks', 'Marcadores'), items: bookmarks.map((mark) => ({ kind: 'bookmark' as const, mark })) },
			{ id: 'actions', tab: 'all', label: tr('Actions', 'Ações'), hint: tr('type > for actions only', 'digite > para só ações'), items: matched.actions.map((action) => ({ kind: 'action' as const, action })) }
		];
		return all.filter((section) => section.items.length > 0);
	}, [results.notes, results.courses, mergedLessons, flashcards, bookmarks, hits, matched.actions]);
	const visible = useMemo(() => (ready ? sections.filter((section) => (matched.only ? section.id === 'actions' : tab === 'all' || section.tab === tab)) : homeSections), [ready, sections, tab, matched.only, homeSections]);
	const items = useMemo<Item[]>(() => visible.flatMap((section) => section.items), [visible]);
	const count = (id: string) => sections.filter((section) => section.tab === id).reduce((sum, section) => sum + section.items.length, 0);
	const tabs: { id: Tab; label: string; count: number }[] = [
		{ id: 'all', label: tr('All', 'Tudo'), count: 0 },
		{ id: 'lessons', label: tr('Courses and lessons', 'Cursos e aulas'), count: count('lessons') },
		{ id: 'notes', label: tr('Notes', 'Notas'), count: count('notes') },
		{ id: 'cards', label: tr('Flashcards', 'Cartões'), count: count('cards') },
		{ id: 'marks', label: tr('Marks', 'Marcadores'), count: count('marks') },
		{ id: 'transcripts', label: tr('Transcripts', 'Transcrições'), count: allHits.length }
	];

	useEffect(() => {
		if (active < 0) return;
		document.getElementById(`global-search-${active}`)?.scrollIntoView?.({ block: 'nearest' });
	}, [active]);

	const rememberOpener = useCallback(() => {
		if (!box.current?.contains(document.activeElement)) opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
	}, []);
	const openOverlay = useCallback(() => {
		rememberOpener();
		// Keep focus inside the tap gesture, so mobile browsers can open the keyboard.
		flushSync(() => {
			setMobile(true);
			setOpen(true);
		});
		input.current?.focus();
	}, [rememberOpener]);

	useEffect(() => {
		const onKey = (event: globalThis.KeyboardEvent) => {
			if (box.current?.parentElement?.checkVisibility?.() === false) return;
			const target = event.target;
			const typing = target instanceof Element && Boolean(target.closest('input, textarea, select, [contenteditable="true"]'));
			const isShortcut = (event.key === 'k' || event.key === 'K') && (event.ctrlKey || event.metaKey);
			if (!isShortcut && (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey || typing)) return;
			event.preventDefault();
			openOverlay();
		};
		window.addEventListener('keydown', onKey);
		return () => window.removeEventListener('keydown', onKey);
	}, [openOverlay]);

	useEffect(() => {
		const onPointer = (event: PointerEvent) => {
			if (!mobile && !box.current?.contains(event.target as Node)) setOpen(false);
		};
		window.addEventListener('pointerdown', onPointer);
		return () => window.removeEventListener('pointerdown', onPointer);
	}, [mobile]);

	// The bottom tab bar asks for the palette; it is the only search entry on a phone.
	useEffect(() => {
		const onSearch = () => {
			if (box.current?.parentElement?.checkVisibility?.() === false) return;
			openOverlay();
		};
		window.addEventListener('learnvault:search', onSearch);
		return () => window.removeEventListener('learnvault:search', onSearch);
	}, [openOverlay]);

	const close = (restoreFocus = false) => {
		const back = opener.current;
		opener.current = null;
		setOpen(false);
		setMobile(false);
		setActive(-1);
		updateQuery('');
		if (restoreFocus) back?.focus();
	};

	const runAction = (id: string) => {
		const go: Record<string, string> = { review: '/review', library: '/library', notes: '/notes', progress: '/progress', history: '/history', playback: '/settings#playback', settings: '/settings' };
		if (id === 'import') navigate('/library', { state: { openImport: true } });
		else if (go[id]) navigate(go[id]);
		else if (id === 'resume' && resume) navigate(href('course', resume.courseId, resume.path).replace(/^#/, ''));
		else if (id === 'theme') updateAppearance({ theme: resolveTheme(appearanceStore.get().theme) === 'dark' ? 'light' : 'dark' }, safeStorage());
		else if (id === 'focus') startTimer();
	};

	/** The route an item opens, or null for actions (they run in place). */
	const itemRoute = (item: Item): string | null => {
		const route = (courseId: string, path?: string, position?: number | null) => href('course', courseId, path, position).replace(/^#/, '');
		if (item.kind === 'note') return route(item.note.courseId, item.note.lessonPath, pdfNoteIds.has(item.note.noteId) && item.note.positionSeconds === 0 ? null : item.note.positionSeconds);
		if (item.kind === 'flashcard') return route(item.card.courseId, item.card.lessonPath, item.card.positionSeconds);
		if (item.kind === 'bookmark') return route(item.mark.courseId, item.mark.lessonPath, item.mark.positionSeconds);
		if (item.kind === 'cue') return route(item.hit.courseId, item.hit.lessonPath, item.hit.start);
		if (item.kind === 'lesson') return route(item.lesson.courseId, item.lesson.path);
		if (item.kind === 'course') return route(item.course.courseId);
		if (item.kind === 'recent_lesson') return route(item.lesson.courseId, item.lesson.path);
		if (item.kind === 'goto') return item.route;
		return null;
	};

	const openItem = (item: Item, newTab = false) => {
		if (item.kind === 'recent_query') {
			updateQuery(item.query);
			setDebouncedQuery(item.query);
			setActive(-1);
			input.current?.focus();
			return;
		}
		if (ready && !actionsOnly) rememberSearch(trimmed);
		const target = itemRoute(item);
		if (newTab && target) {
			window.open(`${window.location.pathname}${window.location.search}#${target}`, '_blank', 'noopener');
			return;
		}
		if (target) navigate(target);
		else if (item.kind === 'action') runAction(item.action.id);
		close();
		input.current?.blur();
	};

	// The phone overlay's only tab stops are the field and the close button, so Tab wraps between them.
	const dismiss = (event: KeyboardEvent<HTMLElement>) => {
		if (event.key !== 'Escape') return false;
		event.preventDefault();
		const wasOverlay = mobile;
		const back = opener.current;
		close(true);
		// The phone sheet is gone, so focus goes back to its opener. On desktop, if no specific
		// opener was focused before, keep focus in the topbar field instead of dropping to body.
		if (wasOverlay && (!back || back === document.body) && !isNarrow() && !collapsed && input.current?.checkVisibility?.() !== false) {
			input.current?.focus();
		} else if (wasOverlay) {
			input.current?.blur();
		} else if (document.activeElement === document.body) {
			input.current?.focus();
		}
		return true;
	};

	const overlay = mobile;
	const settled = !ready || actionsOnly || (debouncedQuery === query && !search.isPending && !search.isError);
	const searchesTranscripts = tab === 'all' || tab === 'transcripts';
	const transcriptsLoading = ready && !actionsOnly && searchesTranscripts && transcripts.isFetching && items.length === 0;
	const showPanel = open && (ready || overlay);
	const total = items.length;
	// Nothing chosen yet means the first row is the one Enter opens, so it is drawn as the active one.
	const cursor = showPanel && settled && total > 0 ? Math.max(active, 0) : -1;
	const transcriptsCapped = ready && !actionsOnly && searchesTranscripts && transcriptInfo.total > TRANSCRIPT_FILES;
	const transcriptCoverage = tr(`Searched ${TRANSCRIPT_FILES} of ${transcriptInfo.total} subtitle files.`, `Busca feita em ${TRANSCRIPT_FILES} de ${transcriptInfo.total} legendas.`);

	const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
		if (dismiss(event)) return;
		if (event.key === 'Tab' && mobile) {
			// Desktop: Tab walks the scope tabs while results are showing. Phone: Tab and Shift+Tab wrap between the field and the close button.
			if (open && ready && !isNarrow()) {
				event.preventDefault();
				const at = tabs.findIndex((entry) => entry.id === tab);
				setTab(tabs[(at + (event.shiftKey ? -1 : 1) + tabs.length) % tabs.length].id);
				setActive(-1);
			} else if (event.shiftKey) {
				event.preventDefault();
				closeButton.current?.focus();
			}
			return;
		}
		if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
			if (!open) setOpen(true);
			if (items.length === 0) return;
			event.preventDefault();
			const forward = event.key === 'ArrowDown';
			// The first row is already highlighted while nothing is chosen, so the arrows move from it.
			setActive((current) => (Math.max(current, 0) + (forward ? 1 : -1) + items.length) % items.length);
			return;
		}
		if (event.key === 'Enter' && open && settled && items.length > 0) {
			event.preventDefault();
			openItem(items[Math.max(active, 0)], event.ctrlKey || event.metaKey);
		}
	};
	const modifier = /Mac|iPhone|iPad|iPod/.test(navigator.userAgent) ? '⌘' : 'Ctrl';
	return (
		<>
			{collapsed && !overlay && (
				<Button
					type="button"
					variant="ghost"
					size="icon"
					title={shortcut ? `${tr('Search', 'Buscar')} (${shortcut})` : tr('Search', 'Buscar')}
					aria-label={tr('Open search', 'Abrir busca')}
					onClick={openOverlay}
					className="hidden shrink-0 text-muted-foreground hover:text-foreground lg:inline-flex"
				>
					<Search />
				</Button>
			)}
			<div ref={box} onPointerDown={(event) => { if (overlay && event.target === box.current) close(true); }} role={overlay ? 'dialog' : undefined} aria-modal={overlay || undefined} aria-label={overlay ? tr('Search library and study tools', 'Buscar na biblioteca e nas ferramentas de estudo') : undefined} className={cn('relative', overlay
				? 'fixed inset-0 z-50 flex flex-col bg-[rgba(25,29,26,.38)] p-4 lg:items-center lg:pt-[88px]'
				: collapsed ? 'hidden' : 'hidden w-44 lg:block lg:w-full')}>
				<div className={cn(overlay && 'w-full overflow-hidden rounded-xl bg-popover shadow-[0_30px_80px_-30px_rgba(0,0,0,.55)] lg:max-w-[720px]')}>
				<div className={cn('relative flex items-center', overlay && 'h-14 border-b border-border lg:h-[60px]')}>
					<Search className={cn('pointer-events-none absolute top-1/2 size-4 -translate-y-1/2 text-muted-foreground', overlay ? 'left-4 lg:left-4.5' : 'left-3')} aria-hidden="true" />
					<Input
						ref={input}
						type="search"
						value={query}
						role="combobox"
						aria-expanded={showPanel}
						aria-controls="global-search-results"
						aria-autocomplete="list"
						aria-activedescendant={cursor >= 0 ? `global-search-${cursor}` : undefined}
						aria-label={tr('Search notes, courses and lessons', 'Buscar notas, cursos e aulas')}
						aria-keyshortcuts="/ Control+K Meta+K"
						placeholder={overlay ? tr('Search courses, lessons and notes', 'Buscar cursos, aulas e notas') : tr('Search everything', 'Buscar em tudo')}
						// Focus alone does not open the palette, so Tab can pass through the top bar.
						onClick={() => { if (!overlay && !collapsed) openOverlay(); }}
						onChange={(event) => {
							updateQuery(event.target.value);
							if (!overlay && !collapsed) openOverlay();
							else setOpen(true);
							setActive(-1);
						}}
						onKeyDown={onKeyDown}
						className={cn('pl-9 [&::-webkit-search-cancel-button]:hidden', overlay ? 'h-full rounded-none border-0 bg-transparent pr-14 pl-11 text-base shadow-none focus-visible:ring-0 lg:pr-20 lg:pl-12 lg:text-lg dark:bg-transparent' : query ? 'pr-10' : 'pr-16')}
					/>
					{!overlay && !query && shortcut && (
						<kbd aria-hidden="true" className="pointer-events-none absolute top-1/2 right-2 hidden -translate-y-1/2 rounded-[5px] border border-border-strong bg-card px-1.5 py-px font-mono text-2xs font-medium text-secondary-foreground lg:block">{shortcut}</kbd>
					)}
					{!overlay && query && (
						<Button type="button" variant="ghost" size="icon-xs" onClick={() => { updateQuery(''); setActive(-1); input.current?.focus(); }} aria-label={tr('Clear search', 'Limpar busca')} className="absolute top-1/2 right-1 hidden -translate-y-1/2 text-muted-foreground hover:text-foreground lg:inline-flex">
							<X />
						</Button>
					)}
					{overlay && (
						<button
							type="button"
							ref={closeButton}
							onKeyDown={(event) => { if (dismiss(event)) return; if (event.key === 'Tab' && !event.shiftKey) { event.preventDefault(); input.current?.focus(); } }}
							onClick={() => close(true)}
							title={tr('Close search (Esc)', 'Fechar busca (Esc)')}
							className="absolute top-1/2 right-1 inline-flex size-11 -translate-y-1/2 items-center justify-center rounded-lg text-muted-foreground hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none lg:right-4.5 lg:size-auto lg:min-h-6"
						>
							<span className="sr-only">{tr('Close search', 'Fechar busca')}</span>
							<X className="size-4 lg:hidden" aria-hidden="true" />
							<kbd aria-hidden="true" className="hidden rounded-[5px] border border-border-strong bg-card px-1.5 py-px font-mono text-2xs font-medium text-secondary-foreground lg:inline-block">Esc</kbd>
						</button>
					)}
				</div>
				{showPanel && (
					<>
					{ready && (
						<div role="tablist" aria-label={tr('Search scope', 'Escopo da busca')} className="flex items-center gap-0.5 overflow-x-auto border-b border-border/60 px-3 py-2 [scrollbar-width:none]">
							{tabs.map((entry) => (
								<button key={entry.id} type="button" role="tab" aria-selected={tab === entry.id} tabIndex={-1} onClick={() => { setTab(entry.id); setActive(-1); }} className={cn('inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-xs whitespace-nowrap transition-colors touch:h-11 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none', tab === entry.id ? 'bg-[var(--segment)] font-medium text-foreground' : 'text-secondary-foreground hover:text-foreground')}>
									{entry.label}
									{entry.count > 0 && <span className="text-xs text-muted-foreground tabular-nums">{entry.count}</span>}
								</button>
							))}
							<span aria-hidden="true" className="ml-auto hidden items-center gap-1.5 text-xs text-muted-foreground lg:flex"><Kbd>Tab</Kbd>{tr('switch', 'troca')}</span>
						</div>
					)}
					<div id="global-search-results" role="listbox" aria-label={tr('Search results', 'Resultados da busca')} className={cn('overflow-y-auto bg-popover pb-1.5', overlay ? 'max-h-[calc(100dvh-12rem)] w-full lg:max-h-[560px]' : 'absolute top-[calc(100%+0.5rem)] right-0 z-50 max-h-[min(75vh,34rem)] w-[min(34rem,calc(100vw-17rem))] rounded-[var(--radius)] border border-[var(--study-rule)] p-2 shadow-xl')}>
					{ready && search.isPending && !actionsOnly && <p role="status" className="px-4 py-4 text-sm text-muted-foreground">{tr('Searching…', 'Buscando…')}</p>}
					{transcriptsLoading && <p role="status" className="px-4 py-4 text-sm text-muted-foreground">{tr('Searching transcripts…', 'Buscando nas transcrições…')}</p>}
					{ready && search.isError && !actionsOnly && <p role="alert" className="px-4 py-4 text-sm text-destructive">{tr('Search is unavailable right now.', 'A busca não está disponível agora.')}</p>}
					{ready && settled && !transcriptsLoading && total === 0 && (
						<div role="status" className="space-y-3 px-4 py-5 text-sm">
							<div className="space-y-1">
								<p className="font-medium text-foreground">{transcriptsCapped ? tr(`No matches for “${trimmed}” in the content searched.`, `Nenhum resultado para “${trimmed}” no conteúdo consultado.`) : tr(`Nothing for “${trimmed}”.`, `Nada para “${trimmed}”.`)}</p>
								<p className="text-muted-foreground">{transcriptsCapped ? transcriptCoverage : tr('Check the spelling or try one word.', 'Confira a grafia ou tente uma só palavra.')}</p>
							</div>
							<div className="flex flex-wrap gap-2">
								{tab !== 'all' && <Button type="button" variant="outline" size="sm" onClick={() => { setTab('all'); setActive(-1); }}>{tr('Search everywhere', 'Buscar em tudo')}</Button>}
								<Button type="button" variant="outline" size="sm" onClick={() => { navigate('/library'); close(); }}>{tr('Open the library', 'Abrir a biblioteca')}</Button>
							</div>
						</div>
					)}
					{ready && settled && !transcriptsLoading && tab === 'transcripts' && total === 0 && transcripts.data?.length === 0 && <p className="px-4 pb-3 text-xs text-muted-foreground">{tr('No lesson in this library has subtitle files (.vtt or .srt), so there is nothing to search here.', 'Nenhuma aula desta biblioteca tem legendas (.vtt ou .srt), então não há o que buscar aqui.')}</p>}
					{ready && settled && total > 0 && (
						<p className="px-4 pt-2 text-xs text-muted-foreground tabular-nums">{total === 1 ? tr('1 result', '1 resultado') : tr(`${total} results`, `${total} resultados`)}</p>
					)}
					{settled && <Sections visible={visible} cursor={cursor} query={query} resume={resume} pdfNoteIds={pdfNoteIds} documentKinds={documentKinds} onPick={openItem} />}
					{transcriptsCapped && settled && total > 0 && (
						<p className="px-4 pt-2 pb-1 text-xs text-muted-foreground tabular-nums">{transcriptCoverage}</p>
					)}
				</div>
				</>
			)}
				{overlay && (
					<p aria-hidden="true" className="hidden items-center gap-3.5 border-t border-border bg-background px-4 py-2 text-xs text-muted-foreground lg:flex">
						<span className="flex items-center gap-1.5"><Kbd>↑</Kbd><Kbd>↓</Kbd>{tr('navigate', 'navegar')}</span>
						<span className="flex items-center gap-1.5"><Kbd>↵</Kbd>{tr('open', 'abrir')}</span>
						<span className="flex items-center gap-1.5"><Kbd>{modifier}</Kbd><Kbd>↵</Kbd>{tr('new tab', 'nova aba')}</span>
						<span className="ml-auto">{tr('Local search, nothing leaves the server', 'Busca local, nada sai do servidor')}</span>
					</p>
				)}
				</div>
			</div>
		</>
	);
}

/** A key cap, like the board's chips. */
function Kbd({ children }: { children: ReactNode }) {
	return <kbd className="inline-flex h-5 min-w-5 items-center justify-center rounded-[5px] border border-b-2 border-border-strong bg-card px-1.5 font-mono text-2xs font-medium text-secondary-foreground">{children}</kbd>;
}

type Resume = ReturnType<typeof findResume>;

function ItemRow({ item, pdfNoteIds, documentKinds, query, resume }: { item: Item; pdfNoteIds: ReadonlySet<string>; documentKinds: ReadonlyMap<string, 'pdf' | 'text'>; query: string; resume: Resume }): ReactNode {
	const icon = (node: ReactNode) => <span className="shrink-0 text-muted-foreground group-aria-selected/option:text-primary" aria-hidden="true">{node}</span>;
	const body = (children: ReactNode) => <span className="min-w-0 flex-1">{children}</span>;
	const sub = (text: string) => <span className="block text-xs text-muted-foreground">{text}</span>;
	const time = (text: string, blue = false) => <span className={cn('w-12 shrink-0 text-xs tabular-nums', blue ? 'text-ink-blue-text' : 'text-secondary-foreground')}>{text}</span>;
	if (item.kind === 'note') {
		const { note } = item;
		const pdf = pdfNoteIds.has(note.noteId);
		return (<>
			{time(formatNotePosition(note.positionSeconds, pdf), true)}
			{body(<><Marked text={note.snippet} className="text-sm text-foreground" />{sub(`${note.lessonTitle} · ${note.courseTitle}`)}</>)}
		</>);
	}
	if (item.kind === 'flashcard') {
		const { card } = item;
		return (<>
			{icon(<Layers className="size-4.5" />)}
			{body(<><Marked text={card.snippet} className="text-sm text-foreground" />{sub(`${card.lessonTitle} · ${card.courseTitle}${card.positionSeconds !== null ? ` · ${formatDuration(card.positionSeconds)}` : ''}`)}</>)}
		</>);
	}
	if (item.kind === 'bookmark') {
		const { mark } = item;
		return (<>
			{icon(<Bookmark className="size-4.5" />)}
			{body(<><Marked text={mark.snippet} className="text-sm text-foreground" />{sub(`${mark.lessonTitle} · ${mark.courseTitle} · ${mark.kind === 'pdf' ? tr(`Page ${mark.positionSeconds}`, `Página ${mark.positionSeconds}`) : formatDuration(mark.positionSeconds)}`)}</>)}
		</>);
	}
	if (item.kind === 'course') return (<>{icon(<BookOpen className="size-4.5" />)}{body(<><span className="block"><Highlight text={item.course.title} query={query} /></span>{sub(tr('Course', 'Curso'))}</>)}</>);
	if (item.kind === 'lesson') {
		const docKind = documentKinds.get(`${item.lesson.courseId}\0${item.lesson.path}`);
		const kindLabel = docKind === 'pdf' ? 'PDF' : docKind === 'text' ? tr('Reading', 'Leitura') : '';
		const stopped = resume?.mediaId === item.lesson.mediaId ? resume.pdf ? tr(`stopped on page ${resume.position}`, `parou na página ${resume.position}`) : tr(`stopped at ${formatDuration(resume.position)}`, `parou em ${formatDuration(resume.position)}`) : '';
		return (<>{icon(docKind ? <FileText className="size-4.5" /> : <Play className="size-4.5" />)}{body(<><span className="block"><Highlight text={item.lesson.title} query={query} /></span>{sub([item.lesson.courseTitle, lessonModule(item.lesson.path, item.lesson.courseTitle), kindLabel, stopped].filter(Boolean).join(' · '))}</>)}</>);
	}
	if (item.kind === 'cue') return (<>{time(formatDuration(item.hit.start))}{body(<><Marked text={`“…${item.hit.text}…”`} query={query} className="text-sm text-foreground" />{sub([item.hit.lessonTitle, item.hit.courseTitle, item.hit.trackLabel].filter(Boolean).join(' · '))}</>)}</>);
	if (item.kind === 'recent_lesson') {
		const { lesson } = item;
		const stopped = lesson.position > 0 ? lesson.pdf ? tr(`page ${lesson.position}`, `página ${lesson.position}`) : formatDuration(lesson.position) : '';
		return (<>{icon(lesson.pdf ? <FileText className="size-4.5" /> : <Play className="size-4.5" />)}{body(<><span className="block">{lesson.title}</span>{sub([lesson.courseTitle, stopped].filter(Boolean).join(' · '))}</>)}</>);
	}
	if (item.kind === 'recent_query') return (<>{icon(<Clock className="size-4.5" />)}{body(<span className="block">{item.query}</span>)}</>);
	if (item.kind === 'goto') return (<>{icon(<Zap className="size-4.5" />)}{body(<span className="flex items-center gap-2"><span>{item.label}</span>{item.meta && <span className="text-xs text-due-text tabular-nums">{item.meta}</span>}</span>)}</>);
	return (<>{icon(item.action.id === 'resume' ? <Play className="size-4.5" /> : <Zap className="size-4.5" />)}{body(<span className="block">{item.action.label}</span>)}</>);
};

/** The most recent unfinished lesson that is still in the catalog. */
function findResume(recent: readonly { mediaId: string; completed: boolean; positionSeconds: number }[] | undefined, catalog: Catalog | undefined): RecentLesson | null {
	for (const entry of recent ?? []) {
		if (entry.completed || entry.positionSeconds === 0) continue;
		const place = findLessonLocation(catalog ?? null, entry.mediaId);
		if (place) return { courseId: place.courseId, courseTitle: place.courseTitle, mediaId: entry.mediaId, path: place.lesson.path, title: place.lesson.title, position: entry.positionSeconds, pdf: Boolean(findLessonPdf(place.lesson)) };
	}
	return null;
}

function Sections({ visible, cursor, query, resume, pdfNoteIds, documentKinds, onPick }: { visible: { id: string; label: string; hint?: string; action?: { label: string; onClick: () => void }; items: Item[] }[]; cursor: number; query: string; resume: Resume; pdfNoteIds: ReadonlySet<string>; documentKinds: ReadonlyMap<string, 'pdf' | 'text'>; onPick: (item: Item) => void }) {
	let offset = 0;
	return visible.map((section) => {
		const start = offset;
		offset += section.items.length;
		return (
			<Group key={section.id} label={section.label} count={section.items.length} hint={section.hint} action={section.action}>
				{section.items.map((item, position) => (
					<Option key={itemKey(item)} id={`global-search-${start + position}`} active={cursor === start + position} hint={rowHint(item, resume)} onClick={() => onPick(item)}>
						<ItemRow item={item} pdfNoteIds={pdfNoteIds} documentKinds={documentKinds} query={query} resume={resume} />
					</Option>
				))}
			</Group>
		);
	});
}

/** What Enter does on the highlighted row. */
const rowHint = (item: Item, resume: Resume): string =>
	item.kind === 'action' ? tr('Run', 'Executar')
		: item.kind === 'recent_query' ? tr('Search', 'Buscar')
			: item.kind === 'recent_lesson' && item.isContinue ? tr('Continue', 'Continuar')
				: item.kind === 'lesson' && resume?.mediaId === item.lesson.mediaId ? tr('Continue', 'Continuar')
					: tr('Open', 'Abrir');

const itemKey = (item: Item): string =>
	item.kind === 'note' ? `n${item.note.noteId}`
		: item.kind === 'flashcard' ? `f${item.card.cardId}`
			: item.kind === 'bookmark' ? `b${item.mark.bookmarkId}`
				: item.kind === 'course' ? `c${item.course.courseId}`
					: item.kind === 'lesson' ? `l${item.lesson.mediaId}`
						: item.kind === 'cue' ? `t${item.hit.courseId}\0${item.hit.lessonPath}\0${item.hit.trackPath}\0${item.hit.start}`
							: item.kind === 'recent_lesson' ? `r${item.lesson.courseId}${item.lesson.path}`
								: item.kind === 'recent_query' ? `q${item.query}`
									: item.kind === 'goto' ? `g${item.id}`
										: `a${item.action.id}`;

function Group({ label, count, hint, action, children }: { label: string; count: number; hint?: string; action?: { label: string; onClick: () => void }; children: ReactNode }) {
	return (
		<div role="group" aria-label={label}>
			<div className="flex items-center gap-2 px-4 pt-3 pb-1.5 text-xs font-medium text-muted-foreground">
				<span>{label}</span>
				<span className="tabular-nums">{count}</span>
				{hint && <span className="font-normal">· {hint}</span>}
				{action && (
					<button type="button" onClick={action.onClick} className="ml-auto rounded-sm text-xs font-medium text-muted-foreground underline decoration-[var(--border-strong)] underline-offset-4 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
						{action.label}
					</button>
				)}
			</div>
			{children}
		</div>
	);
}

function Option({ id, active, hint, onClick, children }: { id: string; active: boolean; hint: string; onClick: () => void; children: ReactNode }) {
	return (
		<button id={id} type="button" role="option" aria-selected={active} tabIndex={-1} onClick={onClick} className={cn('group/option mx-1.5 flex min-h-12 w-[calc(100%-0.75rem)] items-center gap-3 rounded-lg px-4 py-1.5 text-left text-sm [overflow-wrap:anywhere] hover:bg-brand-tint focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none sm:min-h-11', active && 'bg-brand-tint outline-2 -outline-offset-2 outline-border')}>
			{children}
			{active && <span aria-hidden="true" className="ml-auto hidden shrink-0 items-center gap-1.5 pl-2 text-xs text-primary lg:flex">{hint}<Kbd>↵</Kbd></span>}
		</button>
	);
}

/** A plain title with the query words marked. */
function Highlight({ text, query }: { text: string; query: string }) {
	return <>{highlightParts(text, query).map((part, index) => part.marked ? <mark key={index} className={MARK}>{part.text}</mark> : <span key={index}>{part.text}</span>)}</>;
}

const MARK = 'rounded-[3px] bg-[var(--segment)] px-0.5 font-semibold text-inherit';

/** Splits an FTS5 snippet into plain and highlighted segments. */
function segments(text: string): { text: string; marked: boolean }[] {
	const result: { text: string; marked: boolean }[] = [];
	let marked = false;
	for (const part of text.split(/(<mark>|<\/mark>)/)) {
		if (part === '<mark>') marked = true;
		else if (part === '</mark>') marked = false;
		else if (part) result.push({ text: part, marked });
	}
	return result;
}

/** Renders FTS5 snippet markers as `<mark>` without injecting HTML; plain text (cues) is highlighted with the query words. */
function Marked({ text, query, className }: { text: string; query?: string; className?: string }) {
	const parts = text.includes('<mark>') || query === undefined ? segments(text) : highlightParts(text, query);
	return (
		<span className={cn('line-clamp-2 block', className)}>
			{parts.map((part, index) => part.marked
				? <mark key={index} className={MARK}>{part.text}</mark>
				: <span key={index}>{part.text}</span>)}
		</span>
	);
}
