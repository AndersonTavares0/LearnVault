import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { tr } from '@/lib/i18n';
import { activeOutlineIndex, type OutlineItem } from '@/lib/pdf';
import { cn } from '@/lib/utils';

const THUMB_WIDTH = 104;

type Props = {
	doc: PDFDocumentProxy | null;
	page: number;
	pages: number;
	/** The table of contents, or `null` while it is being read. */
	outline: OutlineItem[] | null;
	onGo: (page: number) => void;
	/** The course outline, kept one tab away so every lesson stays reachable from the reader. */
	course?: ReactNode;
};

/**
 * The reader's left panel: the table of contents with the heading of the current page marked,
 * a list of page thumbnails, and the course outline. A document without a table of contents opens on its pages.
 */
export function PdfContents({ doc, page, pages, outline, onGo, course }: Props) {
	const hasOutline = (outline?.length ?? 0) > 0;
	const [chosen, setChosen] = useState<'outline' | 'pages' | 'course' | null>(null);
	const tabs: ['outline' | 'pages' | 'course', string][] = [
		...(doc ? [['outline', tr('Outline', 'Sumário')], ['pages', tr('Pages', 'Páginas')]] as ['outline' | 'pages', string][] : []),
		...(course ? [['course', tr('Course', 'Curso')] as ['course', string]] : [])
	];
	const fallback = !doc ? 'course' : outline !== null && !hasOutline ? 'pages' : 'outline';
	const shown = chosen && tabs.some(([value]) => value === chosen) ? chosen : fallback;
	const active = hasOutline ? activeOutlineIndex(outline!, page) : -1;
	const list = useRef<HTMLOListElement>(null);

	// The thumbnails follow the current page by moving themselves, never the page around them.
	useEffect(() => {
		const element = list.current;
		const current = element?.querySelector<HTMLElement>('[aria-current="page"]');
		if (element && current) element.scrollTop = current.offsetTop - (element.clientHeight - current.offsetHeight) / 2;
	}, [page, shown]);

	return (
		<section aria-label={tr('Contents', 'Conteúdo')} className="flex min-h-0 flex-1 flex-col">
			<div role="tablist" aria-label={tr('Contents', 'Conteúdo')} className="mb-2 flex border-b border-border px-2">
				{tabs.map(([value, label]) => (
					<button key={value} type="button" role="tab" id={`pdf-left-${value}`} aria-selected={shown === value} aria-controls="pdf-left-panel" onClick={() => setChosen(value)}
						className={cn('-mb-px mr-4 inline-flex h-10 items-center border-b-2 touch:h-11 px-0.5 text-xs font-medium focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none', shown === value ? 'border-foreground text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground')}>{label}</button>
				))}
			</div>
			<div id="pdf-left-panel" role="tabpanel" aria-labelledby={`pdf-left-${shown}`} className="min-h-0 flex-1 overflow-y-auto px-1 pb-3">
				{shown === 'course' && course}
				{shown === 'outline' && outline === null && <p role="status" className="px-2 py-2 text-sm text-muted-foreground">{tr('Reading the contents…', 'Lendo o conteúdo…')}</p>}
				{shown === 'outline' && outline !== null && !hasOutline && <p className="px-2 py-2 text-sm text-muted-foreground">{tr('This document has no table of contents. Use the Pages tab.', 'Este documento não tem sumário. Use a aba Páginas.')}</p>}
				{shown === 'outline' && hasOutline && (
					<ol className="space-y-px">
						{outline!.map((item, index) => (
							<li key={`${index}-${item.title}`} style={{ paddingInlineStart: `${item.depth * 0.9}rem` }}>
								{item.page === null ? (
									<span className="block px-2.5 py-2 text-xs text-muted-foreground">{item.title}</span>
								) : (
									<button type="button" aria-current={index === active ? 'location' : undefined} onClick={() => onGo(item.page!)}
										className={cn('flex min-h-8 w-full touch:min-h-11 items-center justify-between gap-3 rounded-md px-2.5 py-1.5 text-left text-xs hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none', index === active && 'bg-accent font-medium text-ink-blue-text')}>
										<span className="min-w-0 flex-1 truncate">{item.title}</span>
										<span className="shrink-0 text-2xs text-muted-foreground">{item.page}</span>
									</button>
								)}
							</li>
						))}
					</ol>
				)}
				{shown === 'pages' && doc && outline !== null && (
					<ol ref={list} aria-label={tr('Pages', 'Páginas')} className="grid max-h-full grid-cols-2 gap-2 overflow-y-auto">
						{Array.from({ length: pages }, (_, index) => index + 1).map((number) => (
							<li key={number}>
								<Thumbnail doc={doc} page={number} current={number === page} onGo={onGo} />
							</li>
						))}
					</ol>
				)}
			</div>
		</section>
	);
}

/** One page, drawn small only once it scrolls into view, so a long document costs nothing until it is looked at. */
function Thumbnail({ doc, page, current, onGo }: { doc: PDFDocumentProxy; page: number; current: boolean; onGo: (page: number) => void }) {
	const holder = useRef<HTMLButtonElement>(null);
	const canvas = useRef<HTMLCanvasElement>(null);
	const [visible, setVisible] = useState(typeof IntersectionObserver === 'undefined');

	useEffect(() => {
		const element = holder.current;
		if (!element || typeof IntersectionObserver === 'undefined') return;
		const observer = new IntersectionObserver((entries) => { if (entries.some((entry) => entry.isIntersecting)) { setVisible(true); observer.disconnect(); } }, { rootMargin: '200px' });
		observer.observe(element);
		return () => observer.disconnect();
	}, []);

	useEffect(() => {
		if (!visible) return;
		let cancelled = false;
		let task: RenderTask | null = null;
		void (async () => {
			const proxy = await doc.getPage(page);
			const viewport = proxy.getViewport({ scale: THUMB_WIDTH / proxy.getViewport({ scale: 1 }).width });
			const target = canvas.current;
			if (cancelled || !target) return;
			target.width = Math.floor(viewport.width);
			target.height = Math.floor(viewport.height);
			task = proxy.render({ canvas: target, viewport });
			await task.promise;
		})().catch(() => undefined); // a cancelled render rejects; a thumbnail that fails stays blank
		return () => {
			cancelled = true;
			task?.cancel();
		};
	}, [visible, doc, page]);

	return (
		<button ref={holder} type="button" aria-label={tr(`Go to page ${page}`, `Ir para a página ${page}`)} aria-current={current ? 'page' : undefined} onClick={() => onGo(page)}
			className={cn('flex min-h-11 w-full flex-col items-center gap-1 rounded-lg border border-transparent p-1.5 text-2xs text-muted-foreground hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none', current && 'border-ink-blue bg-ink-blue-soft text-ink-blue-text')}>
			<canvas ref={canvas} aria-hidden="true" className="block h-auto bg-white shadow-xs" style={{ width: THUMB_WIDTH, minHeight: 40 }} />
			<span className="tabular-nums">{page}</span>
		</button>
	);
}
