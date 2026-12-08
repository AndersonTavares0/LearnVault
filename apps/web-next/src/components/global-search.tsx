import { useQuery } from '@tanstack/react-query';
import { Bookmark, BookOpen, Layers, Play, Search, Zap, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { useNavigate } from 'react-router';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useCatalog, useRecent, useSearch } from '@/app/data';
import { safeStorage } from '@/app/preferences';
import { appearanceStore, resolveTheme, updateAppearance } from '@/lib/appearance';
import { highlightParts, matchActions, parseCues, searchCues, type Cue, type PaletteAction } from '@/lib/palette';
import { startTimer } from '@/lib/pomodoro-store';
import { subtitleFormat } from '@/lib/player';
import { decodeText } from '@/lib/text-lesson';
import { tr } from '@/lib/i18n';
import { formatNotePosition } from '@/lib/notes-export';
import { findLessonPdf } from '@/lib/pdf';
import { formatDuration } from '@/lib/player';
import { findLessonLocation, href } from '@/lib/router';
import { transport, type Catalog, type CatalogNode, type SearchBookmarkResult, SearchCourseResult, SearchFlashcardResult, SearchLessonResult, SearchNoteResult, SearchResults } from '@/lib/transport';
import { cn } from '@/lib/utils';

type Item =
	| { kind: 'note'; note: SearchNoteResult }
	| { kind: 'flashcard'; card: SearchFlashcardResult }
	| { kind: 'bookmark'; mark: SearchBookmarkResult }
	| { kind: 'course'; course: SearchCourseResult }
	| { kind: 'lesson'; lesson: SearchLessonResult }
	| { kind: 'cue'; hit: TranscriptHit }
	| { kind: 'action'; action: PaletteAction };

type Tab = 'all' | 'lessons' | 'notes' | 'cards' | 'marks' | 'transcripts';
type TranscriptHit = { courseId: string; courseTitle: string; lessonPath: string; lessonTitle: string; start: number; text: string };
type Transcript = { courseId: string; courseTitle: string; lessonPath: string; lessonTitle: string; cues: Cue[] };

const TRANSCRIPT_FILES = 60;
const TRANSCRIPT_BYTES = 1_000_000;
const TRANSCRIPT_CONCURRENCY = 4;
const SEARCH_DEBOUNCE_MS = 180;

function collectTranscriptTargets(catalog: Catalog) {
	const found: { courseId: string; courseTitle: string; lesson: CatalogNode; file: CatalogNode['files'][number] }[] = [];
	const walk = (course: CatalogNode, node: CatalogNode) => {
		if (found.length >= TRANSCRIPT_FILES) return;
		if (node.role === 'lesson') {
			const file = [...node.files, ...node.looseFiles].find((entry) => entry.kind === 'subtitle' && ['vtt', 'srt'].includes(subtitleFormat(entry.path)));
			if (file && course.courseId) found.push({ courseId: course.courseId, courseTitle: course.title, lesson: node, file });
		}
		for (const child of node.children) {
			if (found.length >= TRANSCRIPT_FILES) break;
			walk(course, child);
		}
	};
	for (const course of catalog.nodes) {
		if (found.length >= TRANSCRIPT_FILES) break;
		walk(course, course);
	}
	return found;
}

/** Reads the subtitle files (.vtt/.srt) of the first lessons in the catalog; they are the only transcripts the app has. */
async function loadTranscripts(catalog: Catalog): Promise<Transcript[]> {
	const targets = collectTranscriptTargets(catalog);
	if (targets.length === 0) return [];
	const loaded: (Transcript | null)[] = new Array(targets.length).fill(null);
	let next = 0;
	const worker = async () => {
		while (next < targets.length) {
			const index = next++;
			const { courseId, courseTitle, lesson, file } = targets[index];
			try {
				const { bytes } = await transport.readMediaSlice(file, courseId, TRANSCRIPT_BYTES);
				loaded[index] = { courseId, courseTitle, lessonPath: lesson.path, lessonTitle: lesson.title, cues: parseCues(decodeText(bytes)) };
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
	// Suppresses immediate overlay re-open when Escape returns focus to the desktop topbar field.
	const suppressFocusOpen = useRef(false);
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
	const search = useSearch(searchQuery, open);
	const results = actionsOnly ? EMPTY : search.data ?? EMPTY;
	const { data: catalog } = useCatalog(open && ready);
	const transcriptFingerprint = useMemo(() => {
		if (!catalog) return '';
		return collectTranscriptTargets(catalog)
			.map(({ courseId, file }) => `${courseId}:${file.path}:${file.mtimeSeconds ?? file.size}`)
			.join('|');
	}, [catalog]);
	const transcripts = useQuery({ queryKey: ['transcripts', transcriptFingerprint], enabled: open && trimmed.length >= 2 && !actionsOnly && Boolean(catalog), staleTime: Infinity, retry: false, queryFn: () => loadTranscripts(catalog!) });
	const recent = useRecent(open && ready);
	const [tab, setTab] = useState<Tab>('all');
	const pdfNoteIds = useMemo(() => new Set(results.notes.flatMap((note) => {
		const lesson = findLessonLocation(catalog ?? null, note.mediaId)?.lesson;
		return lesson && findLessonPdf(lesson) ? [note.noteId] : [];
	})), [catalog, results.notes]);
	const flashcards = useMemo(() => results.flashcards ?? [], [results.flashcards]);
	const bookmarks = useMemo(() => results.bookmarks ?? [], [results.bookmarks]);
	const hits = useMemo<TranscriptHit[]>(() => (ready && !actionsOnly ? (transcripts.data ?? []).flatMap((entry) => searchCues(entry.cues, query, 2).map((cue) => ({ courseId: entry.courseId, courseTitle: entry.courseTitle, lessonPath: entry.lessonPath, lessonTitle: entry.lessonTitle, start: cue.start, text: cue.text }))).slice(0, 8) : []), [ready, actionsOnly, transcripts.data, query]);
	const resume = findResume(recent.data, catalog);
	const actions: PaletteAction[] = [
		...(resume ? [{ id: 'resume', label: tr(`Continue ${resume.title}`, `Continuar ${resume.title}`), keywords: 'continue resume continuar retomar aula lesson' }] : []),
		{ id: 'review', label: tr('Go to Review', 'Ir para Revisão'), keywords: 'review revisão cartões flashcards' },
		{ id: 'library', label: tr('Go to Library', 'Ir para Biblioteca'), keywords: 'library biblioteca cursos courses' },
		{ id: 'notes', label: tr('Go to Notes', 'Ir para Notas'), keywords: 'notes notas' },
		{ id: 'progress', label: tr('Go to Progress', 'Ir para Progresso'), keywords: 'progress progresso' },
		{ id: 'history', label: tr('Go to History', 'Ir para Histórico'), keywords: 'history histórico' },
		{ id: 'settings', label: tr('Go to Settings', 'Ir para Configurações'), keywords: 'settings configurações ajustes' },
		{ id: 'theme', label: tr('Switch light/dark theme', 'Alternar tema claro/escuro'), keywords: 'theme tema escuro claro dark light' },
		{ id: 'focus', label: tr('Start the focus timer', 'Iniciar o timer de foco'), keywords: 'focus timer pomodoro foco' }
	];
	const matched = ready ? matchActions(actions, query) : { only: false, actions: [] as PaletteAction[] };
	const sections = useMemo(() => {
		const all: { id: string; tab: Tab; label: string; hint?: string; fresh?: boolean; items: Item[] }[] = [
			{ id: 'lessons', tab: 'lessons', label: tr('Lessons', 'Aulas'), items: results.lessons.map((lesson) => ({ kind: 'lesson' as const, lesson })) },
			{ id: 'courses', tab: 'lessons', label: tr('Courses', 'Cursos'), items: results.courses.map((course) => ({ kind: 'course' as const, course })) },
			{ id: 'transcripts', tab: 'transcripts', label: tr('Transcripts', 'Transcrições'), fresh: true, hint: tr('jumps to the exact moment', 'pula para o momento exato'), items: hits.map((hit) => ({ kind: 'cue' as const, hit })) },
			{ id: 'notes', tab: 'notes', label: tr('Your notes', 'Suas notas'), items: results.notes.map((note) => ({ kind: 'note' as const, note })) },
			{ id: 'cards', tab: 'cards', label: tr('Flashcards', 'Cartões'), items: flashcards.map((card) => ({ kind: 'flashcard' as const, card })) },
			{ id: 'marks', tab: 'marks', label: tr('Marks', 'Marcadores'), items: bookmarks.map((mark) => ({ kind: 'bookmark' as const, mark })) },
			{ id: 'actions', tab: 'all', label: tr('Actions', 'Ações'), hint: tr('type > for actions only', 'digite > para só ações'), items: matched.actions.map((action) => ({ kind: 'action' as const, action })) }
		];
		return all.filter((section) => section.items.length > 0);
	}, [results.notes, results.courses, results.lessons, flashcards, bookmarks, hits, matched.actions]);
	const visible = useMemo(() => sections.filter((section) => (matched.only ? section.id === 'actions' : tab === 'all' || section.tab === tab)), [sections, tab, matched.only]);
	const items = useMemo<Item[]>(() => visible.flatMap((section) => section.items), [visible]);
	const count = (id: string) => sections.filter((section) => section.tab === id).reduce((sum, section) => sum + section.items.length, 0);
	const tabs: { id: Tab; label: string; count: number }[] = [
		{ id: 'all', label: tr('All', 'Tudo'), count: 0 },
		{ id: 'lessons', label: tr('Courses and lessons', 'Cursos e aulas'), count: count('lessons') },
		{ id: 'notes', label: tr('Notes', 'Notas'), count: count('notes') },
		{ id: 'cards', label: tr('Flashcards', 'Cartões'), count: count('cards') },
		{ id: 'marks', label: tr('Marks', 'Marcadores'), count: count('marks') },
		{ id: 'transcripts', label: tr('Transcripts', 'Transcrições'), count: count('transcripts') }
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
			if (isNarrow() || collapsed || input.current?.checkVisibility?.() === false) {
				openOverlay();
				return;
			}
			rememberOpener();
			setOpen(true);
			input.current?.focus();
		};
		window.addEventListener('keydown', onKey);
		return () => window.removeEventListener('keydown', onKey);
	}, [collapsed, openOverlay, rememberOpener]);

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
		const go: Record<string, string> = { review: '/review', library: '/library', notes: '/notes', progress: '/progress', history: '/history', settings: '/settings' };
		if (go[id]) navigate(go[id]);
		else if (id === 'resume' && resume) navigate(href('course', resume.courseId, resume.path, resume.position).replace(/^#/, ''));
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
		return null;
	};

	const openItem = (item: Item, newTab = false) => {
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
			suppressFocusOpen.current = true;
			input.current?.focus();
		} else if (wasOverlay) {
			input.current?.blur();
		} else if (document.activeElement === document.body) {
			input.current?.focus();
		}
		return true;
	};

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
		if (event.key === 'Enter' && open && items.length > 0) {
			event.preventDefault();
			openItem(items[Math.max(active, 0)], event.ctrlKey || event.metaKey);
		}
	};

	const showPanel = open && ready;
	const total = items.length;
	const settled = actionsOnly || (!search.isPending && !search.isError);
	const overlay = mobile;
	// Nothing chosen yet means the first row is the one Enter opens, so it is drawn as the active one.
	const cursor = showPanel && settled && total > 0 ? Math.max(active, 0) : -1;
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
				<div className={cn(overlay && 'w-full overflow-hidden rounded-[14px] bg-popover shadow-[0_30px_80px_-30px_rgba(0,0,0,.55)] lg:max-w-[720px]')}>
				<div className={cn('relative flex items-center', overlay && 'h-14 border-b border-border lg:h-[60px]')}>
					<Search className={cn('pointer-events-none absolute top-1/2 size-4 -translate-y-1/2 text-muted-foreground', overlay ? 'left-4 lg:left-[18px]' : 'left-3')} aria-hidden="true" />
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
						placeholder={overlay ? tr('Search courses, lessons and notes', 'Buscar cursos, aulas e notas') : tr('Search lessons, notes, cards…', 'Buscar aulas, notas, cartões…')}
						onFocus={() => {
							if (suppressFocusOpen.current) {
								suppressFocusOpen.current = false;
								return;
							}
							if (!overlay && !collapsed) openOverlay();
							else setOpen(true);
						}}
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
						<kbd aria-hidden="true" className="pointer-events-none absolute top-1/2 right-2 hidden -translate-y-1/2 rounded-[5px] border border-border-strong bg-card px-1.5 py-px font-mono text-[11px] font-medium text-secondary-foreground lg:block">{shortcut}</kbd>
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
							className="absolute top-1/2 right-1 inline-flex size-11 -translate-y-1/2 items-center justify-center rounded-lg text-muted-foreground hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none lg:right-[18px] lg:size-auto lg:min-h-6"
						>
							<span className="sr-only">{tr('Close search', 'Fechar busca')}</span>
							<X className="size-4 lg:hidden" aria-hidden="true" />
							<kbd aria-hidden="true" className="hidden rounded-[5px] border border-border-strong bg-card px-1.5 py-px font-mono text-[11px] font-medium text-secondary-foreground lg:inline-block">Esc</kbd>
						</button>
					)}
				</div>
				{overlay && !ready && (
					<div className="px-4 py-3 text-sm text-muted-foreground">
						{tr('Type at least 2 characters to search courses, lessons, and notes.', 'Digite ao menos 2 caracteres para buscar cursos, aulas e notas.')}
					</div>
				)}
				{showPanel && (
					<>
					<div role="tablist" aria-label={tr('Search scope', 'Escopo da busca')} className="flex flex-wrap items-center gap-0.5 border-b border-border/60 px-3 py-2">
						{tabs.map((entry) => (
							<button key={entry.id} type="button" role="tab" aria-selected={tab === entry.id} tabIndex={-1} onClick={() => { setTab(entry.id); setActive(-1); }} className={cn('inline-flex h-7 items-center gap-1.5 rounded-[7px] px-2.5 text-[13px] transition-colors pointer-coarse:h-11', tab === entry.id ? 'bg-[var(--segment)] font-medium text-foreground' : 'text-secondary-foreground hover:text-foreground')}>
								{entry.label}
								{entry.id === 'transcripts' && <span className="inline-flex h-[18px] items-center rounded-[5px] bg-ink-blue-soft px-1.5 text-[11px] font-semibold text-ink-blue-text">{tr('NEW', 'NOVO')}</span>}
								{entry.count > 0 && <span className="font-mono text-xs text-muted-foreground tabular-nums">{entry.count}</span>}
							</button>
						))}
						<span aria-hidden="true" className="ml-auto hidden items-center gap-1.5 text-xs text-muted-foreground lg:flex"><Kbd>Tab</Kbd>{tr('switch', 'troca')}</span>
					</div>
					<div id="global-search-results" role="listbox" aria-label={tr('Search results', 'Resultados da busca')} className={cn('overflow-y-auto bg-popover pb-1.5', overlay ? 'max-h-[calc(100dvh-12rem)] w-full lg:max-h-[560px]' : 'absolute top-[calc(100%+0.5rem)] right-0 z-50 max-h-[min(75vh,34rem)] w-[min(34rem,calc(100vw-17rem))] rounded-[var(--radius)] border border-[var(--study-rule)] p-2 shadow-xl')}>
					{search.isPending && !actionsOnly && <p role="status" className="px-4 py-4 text-sm text-muted-foreground">{tr('Searching…', 'Buscando…')}</p>}
					{search.isError && !actionsOnly && <p role="alert" className="px-4 py-4 text-sm text-destructive">{tr('Search is unavailable right now.', 'A busca não está disponível agora.')}</p>}
					{settled && total === 0 && <p role="status" className="px-4 py-4 text-sm text-muted-foreground">{tr(`No results for “${query.trim()}”.`, `Nenhum resultado para “${query.trim()}”.`)}</p>}
					{settled && tab === 'transcripts' && total === 0 && transcripts.data?.length === 0 && <p className="px-4 pb-3 text-xs text-muted-foreground">{tr('No lesson in this library has subtitle files (.vtt or .srt), so there is nothing to search here.', 'Nenhuma aula desta biblioteca tem legendas (.vtt ou .srt), então não há o que buscar aqui.')}</p>}
					{settled && total > 0 && (
						<p className="px-4 pt-2 text-xs text-muted-foreground tabular-nums">{total === 1 ? tr('1 result', '1 resultado') : tr(`${total} results`, `${total} resultados`)}</p>
					)}
					{settled && <Sections visible={visible} cursor={cursor} query={query} resume={resume} pdfNoteIds={pdfNoteIds} onPick={openItem} />}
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
	return <kbd className="inline-flex h-5 min-w-5 items-center justify-center rounded-[5px] border border-b-2 border-border-strong bg-card px-1.5 font-mono text-[11px] font-medium text-secondary-foreground">{children}</kbd>;
}

type Resume = ReturnType<typeof findResume>;

function ItemRow({ item, pdfNoteIds, query, resume }: { item: Item; pdfNoteIds: ReadonlySet<string>; query: string; resume: Resume }): ReactNode {
	const icon = (node: ReactNode) => <span className="shrink-0 text-muted-foreground group-aria-selected/option:text-primary" aria-hidden="true">{node}</span>;
	const body = (children: ReactNode) => <span className="min-w-0 flex-1">{children}</span>;
	const sub = (text: string) => <span className="block text-xs text-muted-foreground">{text}</span>;
	const time = (text: string, blue = false) => <span className={cn('w-12 shrink-0 font-mono text-xs tabular-nums', blue ? 'text-ink-blue-text' : 'text-secondary-foreground')}>{text}</span>;
	if (item.kind === 'note') {
		const { note } = item;
		const pdf = pdfNoteIds.has(note.noteId);
		return (<>
			{time(formatNotePosition(note.positionSeconds, pdf), true)}
			{body(<><Marked text={note.snippet} className="font-reading text-[15px] text-ink-blue-text" />{sub(`${note.lessonTitle} · ${note.courseTitle}`)}</>)}
		</>);
	}
	if (item.kind === 'flashcard') {
		const { card } = item;
		return (<>
			{icon(<Layers className="size-[18px]" />)}
			{body(<><Marked text={card.snippet} className="text-sm text-foreground" />{sub(`${card.lessonTitle} · ${card.courseTitle}${card.positionSeconds !== null ? ` · ${formatDuration(card.positionSeconds)}` : ''}`)}</>)}
		</>);
	}
	if (item.kind === 'bookmark') {
		const { mark } = item;
		return (<>
			{icon(<Bookmark className="size-[18px]" />)}
			{body(<><Marked text={mark.snippet} className="text-sm text-foreground" />{sub(`${mark.lessonTitle} · ${mark.courseTitle} · ${mark.kind === 'pdf' ? tr(`Page ${mark.positionSeconds}`, `Página ${mark.positionSeconds}`) : formatDuration(mark.positionSeconds)}`)}</>)}
		</>);
	}
	if (item.kind === 'course') return (<>{icon(<BookOpen className="size-[18px]" />)}{body(<><span className="block"><Highlight text={item.course.title} query={query} /></span>{sub(tr('Course', 'Curso'))}</>)}</>);
	if (item.kind === 'lesson') {
		const stopped = resume?.mediaId === item.lesson.mediaId ? tr(`stopped at ${formatDuration(resume.position)}`, `parou em ${formatDuration(resume.position)}`) : '';
		return (<>{icon(<Play className="size-[18px]" />)}{body(<><span className="block"><Highlight text={item.lesson.title} query={query} /></span>{sub([item.lesson.courseTitle, lessonModule(item.lesson.path, item.lesson.courseTitle), stopped].filter(Boolean).join(' · '))}</>)}</>);
	}
	if (item.kind === 'cue') return (<>{time(formatDuration(item.hit.start))}{body(<><Marked text={`“…${item.hit.text}…”`} query={query} className="font-reading text-[15px] text-foreground" />{sub(item.hit.lessonTitle)}</>)}</>);
	return (<>{icon(item.action.id === 'resume' ? <Play className="size-[18px]" /> : <Zap className="size-[18px]" />)}{body(<span className="block">{item.action.label}</span>)}</>);
};

/** The most recent unfinished lesson that is still in the catalog. */
function findResume(recent: readonly { mediaId: string; completed: boolean; positionSeconds: number }[] | undefined, catalog: Catalog | undefined) {
	for (const entry of recent ?? []) {
		if (entry.completed) continue;
		const place = findLessonLocation(catalog ?? null, entry.mediaId);
		if (place) return { courseId: place.courseId, mediaId: entry.mediaId, path: place.lesson.path, title: place.lesson.title, position: entry.positionSeconds };
	}
	return null;
}

function Sections({ visible, cursor, query, resume, pdfNoteIds, onPick }: { visible: { id: string; label: string; hint?: string; fresh?: boolean; items: Item[] }[]; cursor: number; query: string; resume: Resume; pdfNoteIds: ReadonlySet<string>; onPick: (item: Item) => void }) {
	let offset = 0;
	return visible.map((section) => {
		const start = offset;
		offset += section.items.length;
		return (
			<Group key={section.id} label={section.label} count={section.items.length} hint={section.hint} fresh={section.fresh}>
				{section.items.map((item, position) => (
					<Option key={itemKey(item)} id={`global-search-${start + position}`} active={cursor === start + position} hint={rowHint(item, resume)} onClick={() => onPick(item)}>
						<ItemRow item={item} pdfNoteIds={pdfNoteIds} query={query} resume={resume} />
					</Option>
				))}
			</Group>
		);
	});
}

/** What Enter does on the highlighted row. */
const rowHint = (item: Item, resume: Resume): string => item.kind === 'action' ? tr('Run', 'Executar') : item.kind === 'lesson' && resume?.mediaId === item.lesson.mediaId ? tr('Continue', 'Continuar') : tr('Open', 'Abrir');

const itemKey = (item: Item): string => item.kind === 'note' ? `n${item.note.noteId}` : item.kind === 'flashcard' ? `f${item.card.cardId}` : item.kind === 'bookmark' ? `b${item.mark.bookmarkId}` : item.kind === 'course' ? `c${item.course.courseId}` : item.kind === 'lesson' ? `l${item.lesson.mediaId}` : item.kind === 'cue' ? `t${item.hit.courseId}${item.hit.lessonPath}${item.hit.start}` : `a${item.action.id}`;

function Group({ label, count, hint, fresh, children }: { label: string; count: number; hint?: string; fresh?: boolean; children: ReactNode }) {
	return (
		<div role="group" aria-label={label}>
			<p className="flex items-center gap-2 px-4 pt-3 pb-1.5 text-xs font-medium text-muted-foreground">
				{label}
				{fresh && <span className="inline-flex h-[18px] items-center rounded-[5px] bg-ink-blue-soft px-1.5 text-[11px] font-semibold text-ink-blue-text">{tr('NEW', 'NOVO')}</span>}
				<span className="font-mono tabular-nums">{count}</span>
				{hint && <span className="font-normal">· {hint}</span>}
			</p>
			{children}
		</div>
	);
}

function Option({ id, active, hint, onClick, children }: { id: string; active: boolean; hint: string; onClick: () => void; children: ReactNode }) {
	return (
		<button id={id} type="button" role="option" aria-selected={active} tabIndex={-1} onClick={onClick} className={cn('group/option mx-1.5 flex min-h-11 w-[calc(100%-0.75rem)] items-center gap-3 rounded-lg px-4 py-1.5 text-left text-sm [overflow-wrap:anywhere] hover:bg-brand-tint focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none', active && 'bg-brand-tint outline-2 -outline-offset-2 outline-border')}>
			{children}
			{active && <span aria-hidden="true" className="ml-auto hidden shrink-0 items-center gap-1.5 pl-2 text-xs text-primary lg:flex">{hint}<Kbd>↵</Kbd></span>}
		</button>
	);
}

/** A plain title with the query words marked. */
function Highlight({ text, query }: { text: string; query: string }) {
	return <>{highlightParts(text, query).map((part, index) => part.marked ? <mark key={index} className={MARK}>{part.text}</mark> : <span key={index}>{part.text}</span>)}</>;
}

const MARK = 'rounded-[3px] bg-reward-tint px-0.5 text-inherit';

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
