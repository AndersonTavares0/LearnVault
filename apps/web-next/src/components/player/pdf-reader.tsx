import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Copy, ExternalLink, FileWarning, Highlighter, Keyboard, Minus, MoreHorizontal, PanelLeft, PanelRight, Plus, Quote, Search, StickyNote, Underline, Undo2 } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist';
import { usePdfAnnotationMutations, usePdfAnnotations } from '@/app/data';
import { EmptyState } from '@/components/empty-state';
import { PdfContents } from '@/components/player/pdf-contents';
import { colorName, MARK_COLORS, PdfMarks } from '@/components/player/pdf-marks';
import { useDraft } from '@/components/player/study-drafts';
import { lessonNotesKey } from '@/components/player/study-notes';
import { Button, buttonVariants } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { studySyncSupported } from '@/lib/player';
import { tr } from '@/lib/i18n';
import { clampPage, formatFileSize, exportAnnotatedPdf, loadPdfJs, nextPage, pageAt, pageScroll, pagesMatching, pageWindow, markHits, pdfCommand, readOutline, type OutlineItem, type OutlineSource, PDF_MARK_COLORS, PDF_PAGE_GAP, quoteWithPage, sanitizeQuote, selectionBoxes, stepZoom, type PdfTheme, type PdfView } from '@/lib/pdf';
import { transport, type FileEntry, type PdfAnnotation, type PdfAnnotationColor, type PdfRect } from '@/lib/transport';
import { cn } from '@/lib/utils';
import type { PlayerPreferences } from '@/lib/player-preferences';

type Props = {
	file: FileEntry;
	courseId: string;
	/** 1-based page to open on, from `?t=` or the saved position. */
	initialPage: number | null;
	/** Called with the page whenever it changes, so reading progress can be saved. */
	onPage: (page: number, pages: number) => void;
	preferences: PlayerPreferences;
	onPreferencesChange: (next: PlayerPreferences) => void;
	/** The course outline, shown as the third tab of the left panel. */
	course?: ReactNode;
	/** More tabs for the right panel, after the marks (the lesson's notes and cards). */
	tabs?: { id: string; label: string; count?: number; content: ReactNode }[];
	/** A new key brings this tab to the front, as when a note becomes a card. */
	openTab?: { id: string; key: number };
	/** The two side panels; without a controlling parent they open and close on their own. */
	leftOpen?: boolean;
	onLeftOpen?: (open: boolean) => void;
	rightOpen?: boolean;
	onRightOpen?: (open: boolean) => void;
};

/** The selected range when it sits inside one page's text layer; a selection across pages is not markable. */
function selectionIn(root: HTMLElement | null): { range: Range; layer: HTMLElement; page: number } | null {
	const selection = window.getSelection();
	const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
	if (!range || range.collapsed) return null;
	const node = range.commonAncestorContainer;
	const element = node instanceof Element ? node : node.parentElement;
	const layer = element?.closest<HTMLElement>('.pdf-text-layer');
	if (!layer || !root?.contains(layer)) return null;
	return { range, layer, page: Number(layer.closest<HTMLElement>('[data-page]')?.dataset.page) || 1 };
}

type Load = { state: 'loading' } | { state: 'ready'; doc: PDFDocumentProxy } | { state: 'error'; message: string };

/** A fallback page shape until the first page is measured; A4 is the common case. */
const DEFAULT_RATIO = 1.414;

/** Paper, sepia and night surfaces; the night one is a warm near-black, never pure black. */
const PAGE_SURFACES: Record<PdfTheme, string> = {
	paper: '#fff',
	sepia: 'color-mix(in oklch, var(--brand-tone) 8%, #FFFDF9)',
	night: 'color-mix(in oklch, var(--brand-tone) 22%, black)'
};

/** Night dims and re-hues the page instead of a plain invert, so ink stays readable and photos keep their hue. */
const PAGE_FILTER: Record<PdfTheme, string | undefined> = {
	paper: undefined,
	sepia: 'sepia(0.45) saturate(0.9)',
	night: 'invert(0.92) hue-rotate(180deg)'
};

/**
 * A toolbar is one tab stop: arrow keys move between its buttons and only the focused one is
 * tabbable. Form fields stay out of the roving set.
 */
function useRovingToolbar(initial: string) {
	const [at, setAt] = useState(initial);
	const tab = (id: string) => ({ tabIndex: at === id ? 0 : -1, onFocus: () => setAt(id) });
	const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
		if (event.ctrlKey || event.metaKey || event.altKey) return;
		if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)) return;
		if ((event.target as HTMLElement).closest('input, select, textarea')) return;
		const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('button:not([disabled])')).filter((item) => item.offsetParent !== null);
		const from = items.findIndex((item) => item === document.activeElement);
		if (from === -1) return;
		event.preventDefault();
		const to = event.key === 'Home' ? 0
			: event.key === 'End' ? items.length - 1
				: (from + (event.key === 'ArrowRight' ? 1 : -1) + items.length) % items.length;
		items[to].focus();
	};
	return { tab, onKeyDown };
}

/** True while the viewport matches `query` (defaults to `true` in non-browser tests without `matchMedia`). */
function useMedia(query: string) {
	const [matches, setMatches] = useState(() => window.matchMedia?.(query)?.matches ?? true);
	useEffect(() => {
		const media = window.matchMedia?.(query);
		if (!media) return;
		const update = () => setMatches(media.matches);
		update();
		media.addEventListener('change', update);
		window.addEventListener('resize', update);
		return () => {
			media.removeEventListener('change', update);
			window.removeEventListener('resize', update);
		};
	}, [query]);
	return matches;
}

/**
 * Reads a PDF from the course, read-only. Pages render to a canvas with a selectable text
 * layer on top, so text can be copied and read by screen readers. The whole document can sit
 * in one scrollable column (pages painted only near the viewport) or one page at a time.
 * The original file is never written. Without pdf.js (the desktop build) the file opens in
 * the system viewer instead.
 */
export function PdfReader({ file, courseId, initialPage, onPage, preferences, onPreferencesChange, course, tabs = [], openTab, leftOpen, onLeftOpen, rightOpen, onRightOpen }: Props) {
	const [load, setLoad] = useState<Load>({ state: 'loading' });
	const [retryKey, setRetryKey] = useState(0);
	const [page, setPage] = useState(() => Math.max(1, initialPage ?? 1));
	const [jumpBack, setJumpBack] = useState<{ from: number; to: number } | null>(null);
	const [zoom, setZoom] = useState<number | 'fit'>('fit');
	const [markColor, setMarkColor] = useState<PdfAnnotationColor>('yellow');
	const wide = useMedia('(min-width: 640px)');
	const desktop = useMedia('(min-width: 1024px)');
	const [leftLocal, setLeftLocal] = useState(true);
	const [rightLocal, setRightLocal] = useState(true);
	// Below lg the panels sit below the PDF; start both closed so they do not claim to be open off-screen.
	const [narrowLeft, setNarrowLeft] = useState(false);
	const [narrowRight, setNarrowRight] = useState(false);
	const leftPanelRef = useRef<HTMLElement>(null);
	const rightPanelRef = useRef<HTMLElement>(null);
	const left = desktop ? (leftOpen ?? leftLocal) : narrowLeft;
	const right = desktop ? (rightOpen ?? rightLocal) : narrowRight;
	const reveal = (panel: HTMLElement | null) => {
		if (!desktop) requestAnimationFrame(() => panel?.scrollIntoView?.({ behavior: 'smooth', block: 'start' }));
	};
	const setLeft = (open: boolean) => {
		if (desktop) (onLeftOpen ?? setLeftLocal)(open);
		else {
			setNarrowLeft(open);
			if (open) reveal(leftPanelRef.current);
		}
	};
	const setRight = (open: boolean) => {
		if (desktop) (onRightOpen ?? setRightLocal)(open);
		else {
			setNarrowRight(open);
			if (open) reveal(rightPanelRef.current);
		}
	};
	const [panelTab, setPanelTab] = useState('marks');
	const [opened, setOpened] = useState(openTab?.key);
	if (openTab && openTab.key !== opened) {
		setOpened(openTab.key);
		setPanelTab(openTab.id);
		if (!desktop) setNarrowRight(true);
	}
	// Where the action bar floats over the current selection, relative to the document area.
	const [selectionTop, setSelectionTop] = useState<number | null>(null);
	const [base, setBase] = useState<{ width: number; height: number } | null>(null);
	const [width, setWidth] = useState(0);
	const [scrollTop, setScrollTop] = useState(0);
	const [viewport, setViewport] = useState(0);
	const [help, setHelp] = useState(false);
	const [flash, setFlash] = useState<string | null>(null);
	const [outline, setOutline] = useState<{ docKey: string; items: OutlineItem[] } | null>(null);
	const [copied, setCopied] = useState<'text' | 'quote' | 'notes' | 'failed' | 'select' | null>(null);
	const client = useQueryClient();
	const findInput = useRef<HTMLInputElement>(null);
	const timers = useRef<number[]>([]);
	const mediaId = file.mediaId ?? null;
	const marks = usePdfAnnotations(mediaId);
	const { create, update, remove } = usePdfAnnotationMutations(mediaId);
	// A note needs text, so a selection waits here until its text is written.
	const [draft, setDraft] = useDraft<{ page: number; rects: PdfRect[]; quote: string; text: string } | null>(`mark:${mediaId}`, null);
	const [query, setQuery] = useState('');
	const [searchState, setSearch] = useState<{ url: string; query: string; pages: number[]; at: number } | null>(null);
	// Results belong to the document they were found in.
	const docKey = `${courseId}/${file.path}`;
	const search = searchState?.url === docKey ? searchState : null;
	const [searching, setSearching] = useState(false);
	const texts = useRef<{ url: string; list: string[] } | null>(null);
	const stage = useRef<HTMLDivElement>(null);
	const area = useRef<HTMLDivElement>(null);
	const viewportRef = useRef<HTMLDivElement>(null);
	const frame = useRef(0);
	const strideRef = useRef(0);
	const url = transport.mediaUrl(file, courseId);
	const mode = preferences.pdfView;
	const theme = preferences.pdfTheme;
	const bar = useRovingToolbar('mode');

	useEffect(() => {
		if (!loadPdfJs || !url) return;
		let active = true;
		let task: { promise: Promise<PDFDocumentProxy>; destroy: () => Promise<void> } | null = null;
		void loadPdfJs()
			.then((pdfjs) => {
				if (!active) return null;
				task = pdfjs.getDocument({ url, useWasm: false });
				return task.promise;
			})
			.then((doc) => {
				if (!doc) return;
				if (active) setLoad({ state: 'ready', doc });
				else void task?.destroy();
			})
			.catch(() => { if (active) setLoad({ state: 'error', message: tr(`“${file.name}” could not be opened. It may be damaged or password protected.`, `Não foi possível abrir “${file.name}”. Ele pode estar danificado ou protegido por senha.`) }); });
		return () => {
			active = false;
			void task?.destroy();
		};
	}, [url, file.name, retryKey]);

	const pages = load.state === 'ready' ? load.doc.numPages : 0;

	// The first page's shape sets the height of every placeholder, so the scrollbar stays still
	// while pages are painted and dropped.
	useEffect(() => {
		if (load.state !== 'ready') return;
		let active = true;
		void load.doc.getPage(1).then((first) => {
			const size = first.getViewport({ scale: 1 });
			if (active) setBase({ width: size.width, height: size.height });
		}).catch(() => undefined);
		return () => { active = false; };
	}, [load]);

	// Mark buttons enable only while a selection sits in one page's text.
	useEffect(() => {
		const update = () => {
			const selected = selectionIn(stage.current);
			const box = selected?.range.getClientRects()[0];
			const host = area.current?.getBoundingClientRect();
			setSelectionTop(box && host ? Math.max(8, box.top - host.top - 46) : null);
		};
		document.addEventListener('selectionchange', update);
		return () => document.removeEventListener('selectionchange', update);
	}, []);
	const current = pages ? clampPage(page, pages) : page;

	useEffect(() => {
		const element = stage.current;
		if (!element || typeof ResizeObserver === 'undefined') return;
		const scroller = viewportRef.current;
		const observer = new ResizeObserver((entries) => {
			for (const entry of entries) {
				if (entry.target === element) setWidth(Math.floor(entry.contentRect.width));
				if (entry.target === scroller) setViewport(scroller.clientHeight);
			}
		});
		observer.observe(element);
		if (scroller) observer.observe(scroller);
		return () => observer.disconnect();
	}, []);

	useEffect(() => {
		if (pages) onPage(current, pages);
	}, [current, pages]); // eslint-disable-line react-hooks/exhaustive-deps -- report the page, not the callback identity

	useEffect(() => () => {
		cancelAnimationFrame(frame.current);
		timers.current.forEach((timer) => window.clearTimeout(timer));
	}, []);
	// The table of contents is read the first time the panel is open, once per document.
	useEffect(() => {
		if (!left || load.state !== 'ready' || outline?.docKey === docKey) return;
		let active = true;
		void readOutline(load.doc as unknown as OutlineSource).catch(() => []).then((items) => { if (active) setOutline({ docKey, items }); });
		return () => { active = false; };
	}, [left, load, docKey, outline?.docKey]);

	const ratio = base && base.width > 0 ? base.height / base.width : DEFAULT_RATIO;
	const pageWidth = Math.max(0, zoom === 'fit' ? Math.floor(width) : Math.round((base?.width ?? 0) * zoom));
	const stride = Math.round(pageWidth * ratio) + PDF_PAGE_GAP;
	useEffect(() => { strideRef.current = stride; }, [stride]);
	const continuous = mode === 'continuous';
	const paint = continuous && pageWidth > 0 ? pageWindow(scrollTop, viewport, stride, pages) : { first: current - 1, last: current - 1 };

	/** Keeps the column on `target`, so a mode or zoom change does not lose the place. */
	const scrollTo = (target: number) => {
		const element = viewportRef.current;
		if (element && stride > 0) element.scrollTop = pageScroll(target, stride);
	};
	useEffect(() => {
		if (mode === 'continuous' && load.state === 'ready') scrollTo(current);
	}, [mode, zoom, base, width]); // eslint-disable-line react-hooks/exhaustive-deps -- re-anchor when the layout changes, not on every scroll-driven page change

	/** Reads the scroll position once per frame: the painted window, the anchor page, the viewport. */
	const trackScroll = (element: HTMLElement) => {
		if (frame.current !== 0) return;
		frame.current = requestAnimationFrame(() => {
			frame.current = 0;
			setScrollTop(element.scrollTop);
			setViewport(element.clientHeight);
			if (pages) {
				const scrolled = pageAt(element.scrollTop, element.clientHeight, strideRef.current, pages, element.scrollHeight - element.clientHeight);
				setPage(scrolled);
				setJumpBack((previous) => (previous && Math.abs(scrolled - previous.to) >= 2 ? null : previous));
			}
		});
	};

	if (!loadPdfJs) return <ViewerFallback file={file} />;

	const mark = (kind: 'highlight' | 'underline' | 'note', color: PdfAnnotationColor = markColor) => {
		const selected = selectionIn(stage.current);
		if (!mediaId) return;
		if (!selected) {
			flashNotice('select');
			return;
		}
		const canvas = selected.layer.closest<HTMLElement>('[data-page]')?.querySelector('canvas');
		if (!canvas) return;
		const rects = selectionBoxes(selected.range.getClientRects(), canvas.getBoundingClientRect());
		const quote = sanitizeQuote(selected.range.toString());
		if (rects.length > 0) {
			if (kind === 'note') setDraft({ page: selected.page, rects, quote, text: '' });
			else create.mutate({ page: selected.page, kind, color, rects, quote });
		}
		window.getSelection()?.removeAllRanges();
		setSelectionTop(null);
	};

	const go = (next: number, { recordReturn = true }: { recordReturn?: boolean } = {}) => {
		if (!pages) return;
		const target = clampPage(next, pages);
		if (recordReturn && Math.abs(target - current) > 1) setJumpBack({ from: current, to: target });
		else if (jumpBack && Math.abs(target - jumpBack.to) >= 2) setJumpBack(null);
		setPage(target);
		if (mode === 'continuous') scrollTo(target);
	};

	/** Reads every page's text once, then lists the pages that contain the query. */
	const runSearch = async (event: FormEvent) => {
		event.preventDefault();
		if (load.state !== 'ready' || !query.trim()) return;
		const { doc } = load;
		setSearching(true);
		try {
			if (texts.current?.url !== docKey) {
				const list = await Promise.all(Array.from({ length: doc.numPages }, async (_, index) => {
					const content = await (await doc.getPage(index + 1)).getTextContent();
					return content.items.map((item) => ('str' in item ? item.str : '')).join(' ');
				}));
				texts.current = { url: docKey, list };
			}
			const found = pagesMatching(texts.current.list, query);
			setSearch({ url: docKey, query: query.trim(), pages: found, at: 0 });
			if (found.length > 0) go(found[0]);
		} catch {
			setSearch({ url: docKey, query: query.trim(), pages: [], at: 0 });
		} finally {
			setSearching(false);
		}
	};
	/** Escape in the field: forget the search. */
	const closeFind = () => { setQuery(''); setSearch(null); };
	/** Flashes a mark on its page for a moment, so a jump from the panel shows where it landed. */
	const flashMark = (annotationId: string) => {
		setFlash(annotationId);
		timers.current.push(window.setTimeout(() => setFlash(null), 1600));
	};
	const copySelection = async (as: 'text' | 'quote') => {
		const selected = selectionIn(stage.current);
		const text = selected ? sanitizeQuote(selected.range.toString()) : '';
		if (!selected || !text || !navigator.clipboard) return;
		try {
			await navigator.clipboard.writeText(as === 'quote' ? quoteWithPage(text, file.name, selected.page) : text);
			setCopied(as);
			timers.current.push(window.setTimeout(() => setCopied(null), 2000));
		} catch {
			setCopied(null);
		}
	};
	const flashNotice = (kind: 'notes' | 'failed' | 'select') => {
		setCopied(kind);
		timers.current.push(window.setTimeout(() => setCopied(null), 2500));
	};
	const sendToNotes = async (item: PdfAnnotation) => {
		const quote = sanitizeQuote(item.quote);
		const text = [quote ? quoteWithPage(quote, file.name, item.page) : `${file.name.replace(/\.pdf$/i, '')}, p. ${item.page}`, item.content.trim()].filter(Boolean).join('\n\n');
		try {
			await transport.createNote(mediaId!, item.page, text);
			await Promise.all([
				client.invalidateQueries({ queryKey: lessonNotesKey(mediaId!) }),
				client.invalidateQueries({ queryKey: ['notes'], exact: true })
			]);
			flashNotice('notes');
		} catch {
			flashNotice('failed');
		}
	};
	const downloadAnnotated = async () => {
		if (load.state !== 'ready') return;
		try {
			const bytes = await exportAnnotatedPdf(load.doc as unknown as Parameters<typeof exportAnnotatedPdf>[0], marks.data ?? []);
			const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'application/pdf' }));
			const link = document.createElement('a');
			link.href = url;
			link.download = `${file.name.replace(/\.pdf$/i, '')}-annotated.pdf`;
			link.click();
			setTimeout(() => URL.revokeObjectURL(url), 1000);
		} catch {
			flashNotice('failed');
		}
	};
	const stepMatch = (direction: 1 | -1) => {
		if (!search || search.pages.length === 0) return;
		const at = (search.at + direction + search.pages.length) % search.pages.length;
		setSearch({ ...search, at });
		go(search.pages[at]);
	};
	/** `n`/`p`: the next search hit, or the next marked page when there is no search. */
	const stepStop = (direction: 1 | -1) => {
		if (search && search.pages.length > 0) return stepMatch(direction);
		const target = nextPage(current, (marks.data ?? []).map((item) => item.page), direction);
		if (target !== null) go(target);
	};
	const run = (command: ReturnType<typeof pdfCommand>) => {
		switch (command) {
			case 'pagePrevious': return go(current - 1);
			case 'pageNext': return go(current + 1);
			case 'pageFirst': return go(1);
			case 'pageLast': return go(pages);
			case 'zoomIn': return setZoom(stepZoom(zoom, 1));
			case 'zoomOut': return setZoom(stepZoom(zoom, -1));
			case 'stopNext': return stepStop(1);
			case 'stopPrevious': return stepStop(-1);
			case 'highlight': return mark('highlight');
			case 'underline': return mark('underline');
			case 'help': return setHelp(true);
		}
	};
	const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
		// Ctrl/Cmd+F finds inside the document while the reader has focus, and leaves the browser's own find alone elsewhere.
		if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'f' && load.state === 'ready') {
			event.preventDefault();
				findInput.current?.focus();
			findInput.current?.select();
			return;
		}
		// Typing in a field or the page search is never a shortcut.
		if ((event.target as HTMLElement).closest('input, select, textarea, [contenteditable="true"]')) return;
		// Browser shortcuts such as Ctrl+- and Ctrl+N are not ours to take.
		if (event.ctrlKey || event.metaKey || event.altKey) return;
		const command = pdfCommand(event.key);
		if (!command) return;
		event.preventDefault();
		run(command);
	};

	const save = (patch: Partial<PlayerPreferences>) => onPreferencesChange({ ...preferences, ...patch });
	// Fit shows the width it resolved to, once the page has been measured.
	const zoomLabel = zoom === 'fit' ? (base && pageWidth > 0 ? `${Math.round((pageWidth / base.width) * 100)}%` : tr('Fit', 'Ajustar')) : `${Math.round(zoom * 100)}%`;
	const canMark = studySyncSupported && Boolean(mediaId) && load.state === 'ready';
	const shortcuts = [
		{ keys: 'j / k', action: tr('Next / previous page', 'Próxima / página anterior') },
		{ keys: 'g / G', action: tr('First / last page', 'Primeira / última página') },
		{ keys: '+ / -', action: tr('Zoom in / out', 'Aumentar / diminuir zoom') },
		{ keys: 'n / p', action: tr('Next / previous search hit or mark', 'Próximo / anterior resultado ou marcação') },
		{ keys: 'h', action: tr('Highlight the selected text', 'Destacar o texto selecionado') },
		{ keys: 'u', action: tr('Underline the selected text', 'Sublinhar o texto selecionado') },
		{ keys: '?', action: tr('Open this shortcut sheet', 'Abrir esta lista de atalhos') }
	];
	const segment = (on: boolean) => cn('h-7 rounded-md px-2 touch:h-11 text-xs font-medium focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none', on ? 'bg-card text-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground');
	const separator = <span aria-hidden="true" className="mx-1 h-5 w-px bg-border" />;
	const panelTabs = [{ id: 'marks', label: tr('Marks', 'Marcas'), count: marks.data?.length ?? 0 }, ...tabs];
	const columns = left && right ? 'lg:grid-cols-[264px_minmax(0,1fr)_340px]' : left ? 'lg:grid-cols-[264px_minmax(0,1fr)]' : right ? 'lg:grid-cols-[minmax(0,1fr)_340px]' : 'lg:grid-cols-[minmax(0,1fr)]';
	const activePanel = panelTabs.some((tab) => tab.id === panelTab) ? panelTab : 'marks';

	return (
		<div className="@container flex min-h-0 flex-1 flex-col">
			<div role="toolbar" aria-label={tr('PDF controls', 'Controles do PDF')} onKeyDown={bar.onKeyDown} className="flex min-h-[46px] flex-none flex-wrap items-center gap-x-1 gap-y-1 border-b border-border bg-[var(--sheet-soft)] px-3 py-1">
				<Button {...bar.tab('left')} variant="ghost" size="icon-xs" className={cn(left && 'bg-muted')} aria-label={tr('Contents panel', 'Painel de sumário')} aria-pressed={left} onClick={() => setLeft(!left)}><PanelLeft strokeWidth={1.75} /></Button>
				{separator}
				<div className="flex items-center gap-1 text-xs text-muted-foreground">
					{wide && <Button {...bar.tab('previous')} variant="ghost" size="icon-xs" aria-label={tr('Previous page', 'Página anterior')} disabled={current <= 1} onClick={() => go(current - 1)}><ChevronLeft /></Button>}
					<Label htmlFor="pdf-page" className="text-xs font-normal text-muted-foreground">{tr('Page', 'Página')}</Label>
					<Input id="pdf-page" type="number" inputMode="numeric" min={1} max={pages || undefined} value={current} disabled={!pages} onChange={(event) => go(Number(event.target.value))} className="pdf-page-field h-8 w-12 touch:h-11 min-w-0 bg-card px-1 text-center text-xs font-medium text-foreground dark:bg-card" />
					<span className="whitespace-nowrap">{tr(`of ${pages || '…'}`, `de ${pages || '…'}`)}</span>
					{wide && <Button {...bar.tab('next')} variant="ghost" size="icon-xs" aria-label={tr('Next page', 'Próxima página')} disabled={!pages || current >= pages} onClick={() => go(current + 1)}><ChevronRight /></Button>}
				</div>
				{wide && (
					<>
						{separator}
						<Button {...bar.tab('zoomOut')} variant="ghost" size="icon-xs" aria-label={tr('Zoom out', 'Diminuir zoom')} onClick={() => setZoom(stepZoom(zoom, -1))}><Minus /></Button>
						<span className="w-11 text-center text-xs" aria-live="polite">{zoomLabel}</span>
						<Button {...bar.tab('zoomIn')} variant="ghost" size="icon-xs" aria-label={tr('Zoom in', 'Aumentar zoom')} onClick={() => setZoom(stepZoom(zoom, 1))}><Plus /></Button>
						<Button {...bar.tab('fit')} variant="ghost" size="xs" className={cn('text-foreground', zoom === 'fit' && 'bg-muted')} aria-pressed={zoom === 'fit'} onClick={() => setZoom('fit')}>{tr('Fit to width', 'Ajustar à largura')}</Button>
					</>
				)}
				{desktop && (
					<div role="radiogroup" aria-label={tr('Reading mode', 'Modo de leitura')} className="flex gap-0.5 rounded-lg bg-[var(--segment)] p-0.5">
						{([['continuous', tr('Continuous', 'Contínuo')], ['single', tr('Single page', 'Página')]] as const).map(([value, label]) => (
							<button key={value} {...bar.tab(`mode-${value}`)} type="button" role="radio" aria-checked={mode === value} onClick={() => save({ pdfView: value as PdfView })} className={segment(mode === value)}>{label}</button>
						))}
					</div>
				)}
				{desktop && canMark && (
					<>
						{separator}
						<div role="group" aria-label={tr('Mark tool', 'Ferramenta de marca')} className="flex h-8 items-center gap-0.5 rounded-lg border border-input bg-card px-1.5 touch:h-11">
							<Highlighter aria-hidden="true" className="mr-1 size-4 text-secondary-foreground" strokeWidth={1.75} />
							{MARK_COLORS.map((color) => (
								<button key={color} {...bar.tab(`ink-${color}`)} type="button" aria-label={colorName(color)} aria-pressed={markColor === color} onClick={() => setMarkColor(color)} className="grid size-6 place-items-center rounded-full touch:size-11 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
									<span className={cn('size-3.5 rounded-full border border-black/15', markColor === color && 'ring-2 ring-foreground ring-offset-1 ring-offset-card')} style={{ backgroundColor: PDF_MARK_COLORS[color] }} />
								</button>
							))}
						</div>
					</>
				)}
				<div className="ml-auto flex items-center gap-1 max-sm:w-full">
					{load.state === 'ready' && (
						<form role="search" aria-label={tr('Search in the document', 'Buscar no documento')} onSubmit={(event) => void runSearch(event)} className="flex h-8 w-44 items-center max-sm:flex-1 gap-1.5 rounded-lg border border-input touch:h-11 bg-card px-2 focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50 @min-[56rem]:w-[200px]">
							<Search aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
							<input ref={findInput} type="search" value={query} onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => { if (event.key === 'Escape') { event.preventDefault(); closeFind(); } }} aria-label={tr('Search in the document', 'Buscar no documento')} placeholder={tr('Search PDF', 'Buscar no PDF')} disabled={searching} className="h-full min-w-0 flex-1 bg-transparent text-xs outline-none placeholder:text-muted-foreground" />
							{search && <span aria-hidden="true" className="shrink-0 whitespace-nowrap text-2xs text-muted-foreground">{search.pages.length > 0 ? `${search.at + 1}/${search.pages.length}` : tr('No matches', 'Sem resultados')}</span>}
						</form>
					)}
					{search && search.pages.length > 0 && (
						<>
							<Button type="button" variant="ghost" size="icon-xs" aria-label={tr('Previous result', 'Resultado anterior')} onClick={() => stepMatch(-1)}><ChevronUp /></Button>
							<Button type="button" variant="ghost" size="icon-xs" aria-label={tr('Next result', 'Próximo resultado')} onClick={() => stepMatch(1)}><ChevronDown /></Button>
						</>
					)}
					{desktop && (
						<div role="radiogroup" aria-label={tr('Reading theme', 'Tema de leitura')} className="flex gap-0.5 rounded-lg bg-[var(--segment)] p-0.5">
							{([['paper', tr('Paper', 'Papel')], ['sepia', tr('Sepia', 'Sépia')], ['night', tr('Night', 'Noite')]] as const).map(([value, label]) => (
								<button key={value} {...bar.tab(`theme-${value}`)} type="button" role="radio" aria-checked={theme === value} onClick={() => save({ pdfTheme: value as PdfTheme })} className={segment(theme === value)}>{label}</button>
							))}
						</div>
					)}
					<DropdownMenu>
						<DropdownMenuTrigger render={<Button {...bar.tab('more')} variant="ghost" size="icon-xs" aria-label={tr('More reader options', 'Mais opções do leitor')} />}><MoreHorizontal /></DropdownMenuTrigger>
						<DropdownMenuContent align="end" className="max-h-80 w-64 overflow-y-auto">
							<DropdownMenuGroup>
							<DropdownMenuLabel className="space-y-0.5 whitespace-normal font-normal text-muted-foreground">
								<span className="block font-medium text-foreground">{tr('PDF document', 'Documento PDF')} · {formatFileSize(file.size)}</span>
								<span className="block">{tr('Read it here; the original file is never changed.', 'Leia aqui; o arquivo original nunca é alterado.')}</span>
							</DropdownMenuLabel>
							</DropdownMenuGroup>
							<DropdownMenuSeparator />
							{!wide && (
								<>
									<DropdownMenuItem disabled={current <= 1} onClick={() => go(current - 1)}><ChevronLeft />{tr('Previous page', 'Página anterior')}</DropdownMenuItem>
									<DropdownMenuItem disabled={!pages || current >= pages} onClick={() => go(current + 1)}><ChevronRight />{tr('Next page', 'Próxima página')}</DropdownMenuItem>
									<DropdownMenuItem onClick={() => setZoom(stepZoom(zoom, 1))}><Plus />{tr('Zoom in', 'Aumentar zoom')}</DropdownMenuItem>
									<DropdownMenuItem onClick={() => setZoom(stepZoom(zoom, -1))}><Minus />{tr('Zoom out', 'Diminuir zoom')}</DropdownMenuItem>
									<DropdownMenuItem onClick={() => setZoom('fit')}>{tr('Fit to width', 'Ajustar à largura')}</DropdownMenuItem>
								</>
							)}
							{!desktop && (
								<>
									<DropdownMenuRadioGroup aria-label={tr('Reading mode', 'Modo de leitura')} value={mode} onValueChange={(value) => save({ pdfView: value as PdfView })}>
										<DropdownMenuRadioItem value="continuous">{tr('Continuous scrolling', 'Rolagem contínua')}</DropdownMenuRadioItem>
										<DropdownMenuRadioItem value="single">{tr('One page at a time', 'Uma página por vez')}</DropdownMenuRadioItem>
									</DropdownMenuRadioGroup>
									<DropdownMenuRadioGroup aria-label={tr('Reading theme', 'Tema de leitura')} value={theme} onValueChange={(value) => save({ pdfTheme: value as PdfTheme })}>
										<DropdownMenuRadioItem value="paper">{tr('Paper theme', 'Tema papel')}</DropdownMenuRadioItem>
										<DropdownMenuRadioItem value="sepia">{tr('Sepia theme', 'Tema sépia')}</DropdownMenuRadioItem>
										<DropdownMenuRadioItem value="night">{tr('Night theme', 'Tema noturno')}</DropdownMenuRadioItem>
									</DropdownMenuRadioGroup>
									<DropdownMenuSeparator />
								</>
							)}
							<DropdownMenuItem onClick={() => setRight(!right)}><PanelRight />{tr('Marks panel', 'Painel de marcações')}</DropdownMenuItem>
							<DropdownMenuItem onClick={() => setHelp(true)}><Keyboard />{tr('Keyboard shortcuts', 'Atalhos de teclado')}</DropdownMenuItem>
						</DropdownMenuContent>
					</DropdownMenu>
				</div>
			</div>

			<p role="status" aria-live="polite" className="sr-only">
				{search && (search.pages.length > 0 ? tr(`Found on ${search.pages.length} ${search.pages.length === 1 ? 'page' : 'pages'}: now on page ${search.pages[search.at]}.`, `Encontrado em ${search.pages.length} ${search.pages.length === 1 ? 'página' : 'páginas'}: agora na página ${search.pages[search.at]}.`) : tr(`Nothing found for “${search.query}”.`, `Nada encontrado para “${search.query}”.`))}
			</p>

			{draft && (
				<form className="space-y-3 border-b border-border bg-card px-4 py-3" aria-label={tr('New note', 'Nova nota')} onSubmit={(event) => { event.preventDefault(); if (!draft.text.trim()) return; void create.mutateAsync({ page: draft.page, kind: 'note', color: markColor, rects: draft.rects, quote: draft.quote, content: draft.text.trim() }).then(() => setDraft((value) => (value?.text === draft.text ? null : value)), () => undefined); }}>
					{draft.quote && <blockquote className="border-l-4 pl-3 text-sm" style={{ borderColor: PDF_MARK_COLORS[markColor] }}>{draft.quote}</blockquote>}
					<Label htmlFor="pdf-note-text">{tr(`Note for page ${draft.page}`, `Nota da página ${draft.page}`)}</Label>
					<textarea id="pdf-note-text" value={draft.text} rows={3} maxLength={4000} onChange={(event) => setDraft({ ...draft, text: event.target.value })} className="min-h-11 w-full resize-y rounded-xl border border-input bg-background px-3 py-2 text-sm focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none" />
					<div className="flex gap-2">
						<Button type="submit" size="sm" disabled={!draft.text.trim() || create.isPending}>{tr('Save note', 'Salvar nota')}</Button>
						<Button type="button" variant="ghost" size="sm" onClick={() => setDraft(null)}>{tr('Cancel', 'Cancelar')}</Button>
					</div>
				</form>
			)}

			<div className={cn('grid min-h-0 flex-1 lg:grid-rows-[minmax(0,1fr)]', columns)}>
				<aside ref={leftPanelRef} aria-label={tr('Contents panel', 'Painel de sumário')} className={cn('flex min-h-0 flex-col border-border bg-[var(--sheet-soft)] px-2 max-lg:order-2 max-lg:max-h-96 max-lg:border-t lg:border-r', !left && 'hidden')}>
					{(load.state === 'ready' || Boolean(course)) && <PdfContents doc={load.state === 'ready' ? load.doc : null} page={current} pages={pages} outline={outline?.docKey === docKey ? outline.items : null} onGo={go} course={course} />}
				</aside>
				<div role="toolbar" aria-label={tr('Mobile reader actions', 'Ações rápidas do leitor')} className="fixed inset-x-0 bottom-0 z-30 flex items-center justify-around border-t border-border bg-card px-2 py-1.5 pb-[calc(0.375rem+env(safe-area-inset-bottom))] text-xs shadow-sm sm:hidden">
					<button type="button" onClick={() => setLeft(!left)} aria-pressed={left} className="inline-flex min-h-11 items-center gap-1.5 rounded-lg px-3 font-medium text-secondary-foreground hover:text-foreground aria-pressed:bg-[var(--segment)] aria-pressed:text-foreground">{tr('Contents', 'Sumário')}</button>
					{canMark && <button type="button" onClick={() => mark('highlight')} disabled={create.isPending} className="inline-flex min-h-11 items-center gap-1.5 rounded-lg px-3 font-medium text-secondary-foreground hover:text-foreground disabled:opacity-50">{tr('Highlight', 'Marcar')}</button>}
					<button type="button" onClick={() => setRight(!right)} aria-pressed={right} className="inline-flex min-h-11 items-center gap-1.5 rounded-lg px-3 font-medium text-secondary-foreground hover:text-foreground aria-pressed:bg-[var(--segment)] aria-pressed:text-foreground">{tr('Marks', 'Marcas')}</button>
					<button type="button" onClick={() => save({ pdfTheme: theme === 'paper' ? 'sepia' : theme === 'sepia' ? 'night' : 'paper' })} className="inline-flex min-h-11 items-center gap-1.5 rounded-lg px-3 font-medium text-secondary-foreground hover:text-foreground">{tr('Theme', 'Tema')}</button>
				</div>

				<div ref={area} className="relative min-h-0 min-w-0 bg-muted max-lg:order-1">
					{load.state === 'error' ? (
						<div className="px-5 py-6">
							<EmptyState
								icon={FileWarning}
								title={tr('This PDF did not open', 'Este PDF não abriu')}
								actions={
									<>
										<Button onClick={() => { setLoad({ state: 'loading' }); setRetryKey((value) => value + 1); }}>{tr('Try again', 'Tentar novamente')}</Button>
										{url && <a href={url} target="_blank" rel="noopener noreferrer" className={buttonVariants({ variant: 'outline' })}>{tr('Open the original file', 'Abrir o arquivo original')}</a>}
									</>
								}
							>
								{load.message}
							</EmptyState>
						</div>
					) : (
						// The group takes focus so single-key shortcuts only act on the reader (WCAG 2.1.4).
						// eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex, jsx-a11y/no-noninteractive-element-interactions
						<div ref={viewportRef} role="group" tabIndex={0} onKeyDown={onKeyDown} onScroll={mode === 'continuous' ? (event) => trackScroll(event.currentTarget) : undefined} aria-label={tr('PDF page', 'Página do PDF')} aria-keyshortcuts="ArrowLeft ArrowRight PageUp PageDown Home End j k g G + - n p h u" className="pdf-scroll h-[70vh] overflow-auto px-2 py-4 focus-visible:ring-3 focus-visible:ring-ring focus-visible:ring-inset sm:px-6 sm:py-7 lg:h-full">
							<div ref={stage} className="mx-auto w-full max-w-4xl">
								{load.state === 'loading' && (
									<div role="status" className="mx-auto w-full max-w-[42rem] rounded-sm border border-border bg-card p-8 shadow-xs" style={{ aspectRatio: `1 / ${DEFAULT_RATIO}` }}>
										<p className="mb-6 text-center text-sm text-muted-foreground">{tr(`Opening page ${current}…`, `Abrindo a página ${current}…`)}</p>
										<div aria-hidden="true" className="space-y-3">
											<div className="h-5 w-2/5 rounded bg-muted motion-safe:animate-pulse" />
											<div className="h-3.5 w-full rounded bg-muted motion-safe:animate-pulse" />
											<div className="h-3.5 w-11/12 rounded bg-muted motion-safe:animate-pulse" />
											<div className="h-3.5 w-4/5 rounded bg-muted motion-safe:animate-pulse" />
										</div>
									</div>
								)}
								{load.state === 'ready' && (
									<div className="space-y-4" style={continuous ? {
										// Each skipped page contributes its height plus the gap to the next page.
										paddingTop: paint.first * stride,
										paddingBottom: (pages - 1 - paint.last) * stride
									} : undefined}>
										{Array.from({ length: paint.last - paint.first + 1 }, (_, index) => paint.first + index + 1).map((number) => (
											<div key={number} className="mx-auto" style={{ width: pageWidth || undefined }}>
												<PdfPage doc={load.doc} page={number} pages={pages} width={width} zoom={zoom} ratio={ratio} pageTheme={theme} marks={(marks.data ?? []).filter((item) => item.page === number)} hits={search?.query ?? ''} flashId={flash} />
											</div>
										))}
									</div>
								)}
							</div>
						</div>
					)}
					{canMark && selectionTop !== null && (
						<div className="pointer-events-none absolute inset-x-2 z-10 flex justify-center" style={{ top: selectionTop }}>
							<div role="toolbar" aria-label={tr('Actions for the selection', 'Ações da seleção')}
								// Mouse-down is cancelled so pressing a button keeps the text selected.
								onMouseDown={(event: MouseEvent) => event.preventDefault()}
								className="pointer-events-auto flex w-fit max-w-full flex-wrap items-center justify-center gap-0.5 rounded-[9px] bg-[#1B1C1D] p-1 text-[#F4F4F5] shadow-[0_12px_28px_-10px_rgba(0,0,0,0.5)]">
								{MARK_COLORS.map((color) => (
									<button key={color} type="button" aria-label={tr(`Highlight in ${colorName(color).toLowerCase()}`, `Destacar em ${colorName(color).toLowerCase()}`)} aria-keyshortcuts={color === markColor ? 'h' : undefined} disabled={create.isPending} onClick={() => { setMarkColor(color); mark('highlight', color); }} className="grid size-7 place-items-center rounded-md touch:size-11 hover:bg-white/10 focus-visible:ring-2 focus-visible:ring-white/70 focus-visible:outline-none">
										<span className="size-3.5 rounded-full border border-white/30" style={{ backgroundColor: PDF_MARK_COLORS[color] }} />
									</button>
								))}
								<span aria-hidden="true" className="mx-1 h-4 w-px bg-white/20" />
								{([
									['underline', Underline, tr('Underline', 'Sublinhar')],
									['note', StickyNote, tr('Add note', 'Nota')]
								] as const).map(([kind, Icon, label]) => (
									<button key={kind} type="button" aria-keyshortcuts={kind === 'underline' ? 'u' : undefined} disabled={create.isPending} onClick={() => mark(kind)} className="inline-flex h-8 items-center gap-1.5 rounded-md px-2 text-xs touch:h-11 font-medium hover:bg-white/10 focus-visible:ring-2 focus-visible:ring-white/70 focus-visible:outline-none"><Icon className="size-3.5" aria-hidden="true" />{label}</button>
								))}
								{typeof navigator !== 'undefined' && navigator.clipboard && (
									<>
										<button type="button" onClick={() => void copySelection('text')} className="inline-flex h-8 items-center gap-1.5 rounded-md px-2 text-xs touch:h-11 font-medium hover:bg-white/10 focus-visible:ring-2 focus-visible:ring-white/70 focus-visible:outline-none"><Copy className="size-3.5" aria-hidden="true" />{tr('Copy', 'Copiar')}</button>
										<button type="button" onClick={() => void copySelection('quote')} className="inline-flex h-8 items-center gap-1.5 rounded-md px-2 text-xs touch:h-11 font-medium hover:bg-white/10 focus-visible:ring-2 focus-visible:ring-white/70 focus-visible:outline-none"><Quote className="size-3.5" aria-hidden="true" />{tr('Quote', 'Citar')}</button>
									</>
							)}
							</div>
						</div>
					)}
					{jumpBack && load.state === 'ready' && (
						<div className="pointer-events-none absolute inset-x-0 bottom-16 z-20 flex justify-center sm:bottom-4">
							<Button type="button" variant="secondary" size="sm" className="pointer-events-auto rounded-full border border-border bg-card shadow-sm" onClick={() => { const back = jumpBack.from; setJumpBack(null); go(back, { recordReturn: false }); }}>
								<Undo2 className="size-3.5" aria-hidden="true" />
								{tr(`Back to page ${jumpBack.from}`, `Voltar à página ${jumpBack.from}`)}
							</Button>
						</div>
					)}
					<div role="status" aria-live="polite" className="pointer-events-none absolute top-2 left-1/2 max-w-[calc(100%-2rem)] -translate-x-1/2 rounded-md bg-[#1B1C1D] px-2.5 py-1 text-center text-xs text-[#F4F4F5] empty:hidden">{copied === 'notes' ? tr('Saved to the lesson notes.', 'Salvo nas notas da aula.') : copied === 'failed' ? tr('That did not work. Try again.', 'Não funcionou. Tente de novo.') : copied === 'select' ? tr('Select text in the PDF first to mark it.', 'Selecione um texto no PDF primeiro para marcar.') : copied ? tr('Copied.', 'Copiado.') : ''}</div>
					{(create.error || update.error || remove.error) && <p role="alert" className="absolute inset-x-4 bottom-3 rounded-md bg-card px-3 py-2 text-sm text-destructive shadow-sm">{(create.error ?? update.error ?? remove.error)?.message}</p>}
				</div>
				<p role="status" aria-live="polite" className="sr-only">{pages ? tr(`Page ${current} of ${pages}`, `Página ${current} de ${pages}`) : ''}</p>

				{studySyncSupported && mediaId && (
					<aside ref={rightPanelRef} aria-label={tr('Marks panel', 'Painel de marcações')} className={cn('flex min-h-0 min-w-0 flex-col border-border bg-card px-5 max-lg:order-3 max-lg:border-t lg:border-l', !right && 'hidden')}>
						<div role="tablist" aria-label={tr('Lesson tools', 'Ferramentas da aula')} className="flex flex-none overflow-x-auto overflow-y-hidden border-b border-border">
							{panelTabs.map((tab) => (
								<button key={tab.id} type="button" role="tab" id={`pdf-tab-${tab.id}`} aria-selected={activePanel === tab.id} aria-controls={`pdf-panel-${tab.id}`} onClick={() => setPanelTab(tab.id)}
									className={cn('mr-4 inline-flex h-10 shrink-0 items-center gap-1.5 border-b-2 touch:h-11 px-0.5 text-xs font-medium focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none', activePanel === tab.id ? 'border-foreground text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground')}>
									{tab.label}{tab.count !== undefined && <span className="text-2xs text-muted-foreground">{tab.count}</span>}
								</button>
							))}
						</div>
						<div className="min-h-0 flex-1 overflow-y-auto py-4">
							<div role="tabpanel" id="pdf-panel-marks" aria-labelledby="pdf-tab-marks" hidden={activePanel !== 'marks'}>
								<h2 className="sr-only">{tr('Marks in this document', 'Marcações neste documento')}</h2>
								<PdfMarks title={file.name} items={marks.data ?? []} page={current} onGo={(target, annotationId) => { go(target); if (annotationId) flashMark(annotationId); }} onChange={(annotationId, change, onSuccess) => { void update.mutateAsync({ annotationId, ...change }).then(() => onSuccess?.(), () => undefined); }} onDelete={(annotationId) => remove.mutate(annotationId)} onExportPdf={() => void downloadAnnotated()} onSendToNotes={(item) => void sendToNotes(item)} onRestore={(item) => create.mutate({ page: item.page, kind: item.kind, color: item.color, rects: item.rects, quote: item.quote, ...(item.content ? { content: item.content } : {}) })} pending={remove.isPending || create.isPending} />
							</div>
							{tabs.map((tab) => (
								<div key={tab.id} role="tabpanel" id={`pdf-panel-${tab.id}`} aria-labelledby={`pdf-tab-${tab.id}`} hidden={activePanel !== tab.id}>{tab.content}</div>
							))}
						</div>
					</aside>
				)}
			</div>

			<Dialog open={help} onOpenChange={setHelp}>
				<DialogContent showCloseButton={false}>
					<DialogTitle>{tr('Keyboard shortcuts', 'Atalhos de teclado')}</DialogTitle>
					<DialogDescription>{tr('These keys work while the PDF page has focus.', 'Estas teclas funcionam enquanto a página do PDF está em foco.')}</DialogDescription>
					<ul className="space-y-2 text-sm">
						{shortcuts.map((item) => (
							<li key={item.keys} className="flex items-baseline gap-3">
								<kbd className="min-w-16 font-mono text-xs font-semibold">{item.keys}</kbd>
								<span className="text-muted-foreground">{item.action}</span>
							</li>
						))}
					</ul>
					<DialogClose render={<Button variant="outline" />}>{tr('Close', 'Fechar')}</DialogClose>
				</DialogContent>
			</Dialog>
		</div>
	);
}

type PdfPageProps = {
	doc: PDFDocumentProxy;
	page: number;
	pages: number;
	width: number;
	zoom: number | 'fit';
	ratio: number;
	pageTheme: PdfTheme;
	marks: PdfAnnotation[];
	/** The active search, so its hits are marked in the page text. */
	hits: string;
	/** The mark to flash for a moment after a jump from the panel. */
	flashId: string | null;
};

/** One page: its canvas, its marks and its text layer. Mounted only while the page is on screen. */
function PdfPage({ doc, page, pages, width, zoom, ratio, pageTheme, marks, hits, flashId }: PdfPageProps) {
	const canvas = useRef<HTMLCanvasElement>(null);
	const textLayer = useRef<HTMLDivElement>(null);
	const [size, setSize] = useState<{ width: number; height: number } | null>(null);
	const hitsRef = useRef(hits);
	useEffect(() => { hitsRef.current = hits; }, [hits]);

	useEffect(() => {
		if (!width) return;
		let cancelled = false;
		let render: RenderTask | null = null;
		void (async () => {
			const [pdfjs, pageProxy] = await Promise.all([loadPdfJs!(), doc.getPage(page)]);
			if (cancelled || !canvas.current || !textLayer.current) return;
			const target = canvas.current;
			const textTarget = textLayer.current;
			const base = pageProxy.getViewport({ scale: 1 });
			const scale = zoom === 'fit' ? Math.max(0.25, width / base.width) : zoom;
			const viewport = pageProxy.getViewport({ scale });
			const pixelRatio = window.devicePixelRatio || 1;
			target.width = Math.floor(viewport.width * pixelRatio);
			target.height = Math.floor(viewport.height * pixelRatio);
			target.style.width = `${Math.floor(viewport.width)}px`;
			target.style.height = `${Math.floor(viewport.height)}px`;
			textTarget.replaceChildren();
			textTarget.style.width = target.style.width;
			textTarget.style.height = target.style.height;
			textTarget.style.setProperty('--total-scale-factor', String(viewport.scale));
			setSize({ width: Math.floor(viewport.width), height: Math.floor(viewport.height) });
			render = pageProxy.render({ canvas: target, viewport, transform: pixelRatio === 1 ? undefined : [pixelRatio, 0, 0, pixelRatio, 0, 0] });
			await render.promise;
			if (cancelled) return;
			await new pdfjs.TextLayer({ textContentSource: pageProxy.streamTextContent(), container: textTarget, viewport }).render();
			markHits(textTarget, hitsRef.current);
		})().catch(() => undefined); // a cancelled render rejects; a real failure leaves the page blank and the toolbar usable
		return () => {
			cancelled = true;
			render?.cancel();
		};
	}, [doc, page, width, zoom]);

	// A new search marks the text that is already on the page; the render marks the text it draws later.
	useEffect(() => { markHits(textLayer.current, hits); }, [hits]);

	return (
		<div data-page={page} className="relative w-full shadow-sm" style={{ backgroundColor: PAGE_SURFACES[pageTheme], ...(size ? {} : { aspectRatio: `1 / ${ratio}` }) }}>
			<canvas ref={canvas} role="img" aria-label={tr(`Page ${page} of ${pages}`, `Página ${page} de ${pages}`)} style={{ filter: PAGE_FILTER[pageTheme] }} className={cn('block', !size && 'hidden')} />
			{size && marks.flatMap((item) => item.rects.map((rect, index) => (
				<span key={`${item.annotationId}-${index}`} aria-hidden="true" className={cn('pointer-events-none absolute', item.kind === 'underline' ? 'border-b-2' : pageTheme === 'night' ? 'mix-blend-screen' : 'mix-blend-multiply', item.annotationId === flashId && 'ring-2 ring-foreground motion-safe:animate-pulse', item.kind === 'note' && 'outline-1 outline-dashed outline-foreground/40')}
					style={{ left: `${rect.x * 100}%`, top: `${rect.y * 100}%`, width: `${rect.width * 100}%`, height: `${rect.height * 100}%`, ...(item.kind === 'underline' ? { borderColor: PDF_MARK_COLORS[item.color] } : { backgroundColor: PDF_MARK_COLORS[item.color] }) }} />
			)))}
			<div ref={textLayer} className="pdf-text-layer" />
		</div>
	);
}

/** Desktop build: pdf.js is not bundled there, so hand the file to the system viewer. */
function ViewerFallback({ file }: { file: FileEntry }) {
	const open = transport.openInSystemPlayer?.bind(transport);
	return (
		<div role="status" className="space-y-3 rounded-xl border bg-card p-6">
			<p className="font-medium">{tr('This PDF opens in your system viewer.', 'Este PDF abre no seu leitor de PDF do sistema.')}</p>
			{open && <Button onClick={() => void open(file)}><ExternalLink />{tr('Open PDF', 'Abrir PDF')}</Button>}
		</div>
	);
}
