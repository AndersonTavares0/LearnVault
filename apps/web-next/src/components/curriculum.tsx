import { ArrowDown, ArrowUp, Bookmark, Check, ChevronDown, ChevronRight, Circle, CircleCheck, FileText, Headphones, Star, TriangleAlert, Video } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { Button } from '@/components/ui/button';
import { courseProgress, formatCount, isLessonMissing } from '@/lib/catalog';
import { lessonPdfId } from '@/lib/pdf';
import { tr } from '@/lib/i18n';
import { formatDuration, studySyncSupported } from '@/lib/player';
import { href } from '@/lib/router';
import type { CatalogNode } from '@/lib/transport';
import { cn } from '@/lib/utils';
import { useSetLessonCompleted, useToggleLessonFavorite } from '@/app/data';

type Props = {
	nodes: CatalogNode[];
	courseId: string;
	completed: ReadonlySet<string>;
	favorites: ReadonlySet<string>;
	/** Lessons that hold at least one note; they get a small marker in the course page list. */
	noted?: ReadonlyMap<string, number>;
	/** Lesson open in the player: highlighted, and its modules start expanded. */
	activePath?: string | null;
	/** Opens the starting lesson’s module without marking the lesson as active. */
	initialOpenPath?: string | null;
	/** Bumping `n` opens or closes every module at once (the Expand all / Collapse all buttons). */
	signal?: { open: boolean; n: number };
	/** Tighter rows for the player sidebar: shorter lessons and modules. */
	compact?: boolean;
	/** Saved position of the lesson to resume (the active row); shown as "Resume at m:ss" when set. */
	resumeSeconds?: number | null;
	/** Show Up/Down reorder buttons on siblings (must only be enabled when all siblings are visible). */
	reorderMode?: boolean;
	reordering?: boolean;
	onMove?: (parent: string, children: string[]) => void;
	/** Optional batch action for marking a module's lessons completed/uncompleted. */
	onBatchComplete?: (mediaIds: string[], completed: boolean) => void;
	batchPending?: boolean;
};

type NodeProps = Props & {
	numbers: ReadonlyMap<string, number>;
	/** Board numbering: "3.4" is the fourth lesson of module 3. */
	labels: ReadonlyMap<string, string>;
	parentPath: string;
	siblingPaths: string[];
	siblingIndex: number;
};

const AUDIO = /\.(mp3|m4a|aac|wav|flac|ogg|oga|opus)$/i;
/** A lesson's first media file decides between audio and video; a PDF or text lesson reads as a document. */
function lessonKind(node: CatalogNode): 'audio' | 'video' | 'document' {
	const media = [...node.files, ...node.looseFiles].find((file) => file.kind === 'media');
	if (!media) return 'document';
	return AUDIO.test(media.name) ? 'audio' : 'video';
}

export const lessonMediaId = (node: CatalogNode) => [...node.files, ...node.looseFiles].find((file) => file.kind === 'media' && file.mediaId)?.mediaId ?? lessonPdfId(node);
const moduleMediaIds = (node: CatalogNode): string[] => {
	if (node.role === 'lesson') {
		if (isLessonMissing(node)) return [];
		const id = lessonMediaId(node);
		return id ? [id] : [];
	}
	return node.children.flatMap(moduleMediaIds);
};
function swapSiblings(paths: string[], index: number, delta: -1 | 1): string[] {
	const next = [...paths];
	const target = index + delta;
	if (target < 0 || target >= next.length) return next;
	[next[index], next[target]] = [next[target], next[index]];
	return next;
}
// Walks the children rather than trusting path prefixes: on a course picked inside an SMB or
// WebDAV source a module's path is relative to the course while its lessons keep the full path.
const contains = (node: CatalogNode, path: string | null | undefined): boolean => Boolean(path) && (node.path === path || path!.startsWith(`${node.path}/`) || node.children.some((child) => contains(child, path)));
/** Course-wide lesson numbers, so a module's lessons continue the count from the previous module. */
const lessonNumbers = (nodes: CatalogNode[], numbers = new Map<string, number>()): Map<string, number> => {
	for (const node of nodes) {
		if (node.role === 'lesson') numbers.set(node.path, numbers.size + 1);
		else lessonNumbers(node.children, numbers);
	}
	return numbers;
};
/** Module-dot-lesson labels for the course page ("3.4"); a lesson outside any module keeps its plain count. */
const lessonLabels = (nodes: CatalogNode[]): Map<string, string> => {
	const labels = new Map<string, string>();
	const walk = (node: CatalogNode, prefix: string, counter: { n: number }) => {
		if (node.role === 'lesson') labels.set(node.path, prefix ? `${prefix}.${++counter.n}` : String(++counter.n));
		else node.children.forEach((child) => walk(child, prefix, counter));
	};
	const top = { n: 0 };
	nodes.forEach((node, index) => (node.role === 'lesson' ? walk(node, '', top) : walk(node, String(index + 1), { n: 0 })));
	return labels;
};
const countLessons = (node: CatalogNode): number => (node.role === 'lesson' ? 1 : node.children.reduce((sum, child) => sum + countLessons(child), 0));
const countMissing = (node: CatalogNode): number => (node.role === 'lesson' ? Number(isLessonMissing(node)) : node.children.reduce((sum, child) => sum + countMissing(child), 0));
const chevron = 'size-4 shrink-0 text-muted-foreground transition-transform duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] group-open:rotate-180';
const sheetChevron = 'size-4 shrink-0 text-muted-foreground transition-transform duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] group-open:rotate-90';

/**
 * Course curriculum as a tracklist: modules are native disclosures (keyboard and screen-reader
 * support for free, #321), lessons show their number, completion state and favourite. Shared by
 * the course page and the player sidebar.
 */
export function Curriculum(props: Props) {
	const numbers = lessonNumbers(props.nodes);
	const labels = lessonLabels(props.nodes);
	const rootSiblings = props.nodes.map((node) => node.path);
	return (
		<ul className={cn(props.compact ? 'space-y-2' : 'overflow-hidden rounded-xl border border-border bg-card')}>
			{props.nodes.map((node, index) => (
				<CurriculumNode
					key={node.path}
					node={node}
					index={index + 1}
					numbers={numbers}
					labels={labels}
					parentPath=""
					siblingPaths={rootSiblings}
					siblingIndex={index}
					{...props}
				/>
			))}
		</ul>
	);
}

function ReorderControls({ title, siblingIndex, siblingPaths, parentPath, disabled, onMove }: { title: string; siblingIndex: number; siblingPaths: string[]; parentPath: string; disabled?: boolean; onMove: (parent: string, children: string[]) => void }) {
	if (siblingPaths.length < 2) return null;
	return (
		<span className="inline-flex shrink-0 items-center gap-0.5">
			<Button
				type="button"
				variant="ghost"
				size="icon"
				className="size-9"
				disabled={disabled || siblingIndex === 0}
				aria-label={tr(`Move “${title}” up`, `Mover “${title}” para cima`)}
				onClick={(event) => { event.preventDefault(); event.stopPropagation(); onMove(parentPath, swapSiblings(siblingPaths, siblingIndex, -1)); }}
			>
				<ArrowUp className="size-3.5" aria-hidden="true" />
			</Button>
			<Button
				type="button"
				variant="ghost"
				size="icon"
				className="size-9"
				disabled={disabled || siblingIndex === siblingPaths.length - 1}
				aria-label={tr(`Move “${title}” down`, `Mover “${title}” para baixo`)}
				onClick={(event) => { event.preventDefault(); event.stopPropagation(); onMove(parentPath, swapSiblings(siblingPaths, siblingIndex, 1)); }}
			>
				<ArrowDown className="size-3.5" aria-hidden="true" />
			</Button>
		</span>
	);
}

function CurriculumNode({ node, index, moduleTitle, ...props }: NodeProps & { node: CatalogNode; index?: number; moduleTitle?: string }) {
	const [open, setOpen] = useState(() => contains(node, props.activePath ?? props.initialOpenPath));
	const [seen, setSeen] = useState(props.signal?.n ?? 0);
	if (props.signal && props.signal.n !== seen) {
		setSeen(props.signal.n);
		setOpen(props.signal.open);
	}
	// The open lesson can arrive after the first render, or change to one in another module:
	// open the module that holds it.
	const [seenActive, setSeenActive] = useState(props.activePath);
	if (props.activePath !== seenActive) {
		setSeenActive(props.activePath);
		if (contains(node, props.activePath)) setOpen(true);
	}
	if (node.role === 'lesson') return <LessonRow node={node} moduleTitle={moduleTitle} {...props} />;
	const { done, total } = courseProgress(node, props.completed);
	const current = contains(node, props.activePath);
	const childSiblings = node.children.map((child) => child.path);
	const mediaIds = !props.compact && props.onBatchComplete ? moduleMediaIds(node) : [];
	const allModuleDone = mediaIds.length > 0 && mediaIds.every((id) => props.completed.has(id));
	const lessonsInside = node.children.length;
	const missingInside = props.compact ? 0 : countMissing(node);
	const moduleCount = countLessons(node);
	return (
		<li className={cn(!props.compact && 'border-t border-[var(--study-rule)] first:border-t-0')}>
			<details open={open} onToggle={(event) => setOpen(event.currentTarget.open)} className="group">
				{props.compact ? (
				<summary className={cn('flex min-h-11 cursor-pointer list-none items-center gap-3 border-b border-[var(--study-rule)] py-2 transition-colors duration-150 hover:text-foreground [&::-webkit-details-marker]:hidden', current && 'text-foreground')}>
					{index !== undefined && <span className="w-6 shrink-0 text-right text-[12.5px] tabular-nums text-muted-foreground" aria-hidden="true">{index}</span>}
					<span className="min-w-0 flex-1 text-sm leading-snug font-semibold">{node.title}{current && <span className="sr-only">{tr(' (current module)', ' (módulo atual)')}</span>}</span>
					{total > 0 && <span className="shrink-0 text-[12.5px] tabular-nums text-muted-foreground">{tr(`${done} of ${total} done`, `${done} de ${total} concluídas`)}</span>}
					<ChevronDown className={chevron} aria-hidden="true" />
				</summary>
				) : (
				<summary className="flex min-h-[52px] cursor-pointer list-none items-center gap-3 py-0 pr-3 pl-4 transition-colors duration-150 group-open:bg-[var(--sheet-soft)] hover:text-foreground [&::-webkit-details-marker]:hidden">
					<ChevronRight className={sheetChevron} aria-hidden="true" />
					{index !== undefined && <span className="w-[18px] shrink-0 font-mono text-sm tabular-nums text-muted-foreground" aria-hidden="true">{index}</span>}
					<span className="min-w-0 flex-1 truncate font-semibold">{node.title}</span>
					<span className="hidden shrink-0 text-[13px] text-muted-foreground sm:inline">
						{lessonsInside > 0 && moduleCount > 0 ? formatCount(moduleCount, tr('lesson', 'aula'), tr('lessons', 'aulas')) : ''}
						{missingInside > 0 && ` · ${tr(`${missingInside} without media`, `${missingInside} sem mídia`)}`}
					</span>
					{total > 0 && (
						<span className="flex w-[92px] shrink-0 items-center gap-2">
							<span aria-hidden="true" className="h-[3px] flex-1 overflow-hidden rounded-full bg-[var(--study-rule)]"><span className="block h-full bg-primary" style={{ width: `${(done / total) * 100}%` }} /></span>
							<span className="font-mono text-xs tabular-nums text-muted-foreground"><span className="sr-only">{tr(`${done} of ${total} done`, `${done} de ${total} concluídas`)}</span><span aria-hidden="true">{done}/{total}</span></span>
						</span>
					)}
					{props.reorderMode && props.onMove && (
						<ReorderControls title={node.title} siblingIndex={props.siblingIndex} siblingPaths={props.siblingPaths} parentPath={props.parentPath} disabled={props.reordering} onMove={props.onMove} />
					)}
				</summary>
				)}
				{!props.compact && studySyncSupported && props.onBatchComplete && mediaIds.length > 0 && (
					<div className="flex justify-end border-t border-[var(--study-rule)] px-3 py-1">
						<Button
							type="button"
							variant="ghost"
							size="sm"
							disabled={props.batchPending}
							onClick={() => props.onBatchComplete!(mediaIds, !allModuleDone)}
						>
							{allModuleDone ? tr('Mark module incomplete', 'Desmarcar módulo') : tr('Mark module complete', 'Marcar módulo como concluído')}
						</Button>
					</div>
				)}
				{node.children.length > 0 && (
					<ul className={cn(!props.compact && 'pt-1 pb-2')}>
						{node.children.map((child, childIndex) => (
							<CurriculumNode
								key={child.path}
								node={child}
								moduleTitle={node.children.length === 1 ? node.title : undefined}
								{...props}
								parentPath={node.path}
								siblingPaths={childSiblings}
								siblingIndex={childIndex}
							/>
						))}
					</ul>
				)}
			</details>
		</li>
	);
}

function KindIcon({ node }: { node: CatalogNode }) {
	const kind = lessonKind(node);
	const className = 'size-4 shrink-0 text-muted-foreground';
	if (kind === 'audio') return <Headphones className={className} aria-hidden="true" />;
	if (kind === 'video') return <Video className={className} aria-hidden="true" />;
	return <FileText className={className} aria-hidden="true" />;
}

function LessonRow({ node, moduleTitle, courseId, completed, favorites, noted, activePath, compact, resumeSeconds, numbers, labels, reorderMode, reordering, onMove, parentPath, siblingPaths, siblingIndex }: NodeProps & { node: CatalogNode; moduleTitle?: string }) {
	const setCompleted = useSetLessonCompleted();
	const toggleFavorite = useToggleLessonFavorite();
	const mediaId = lessonMediaId(node);
	const missing = isLessonMissing(node);
	const isDone = Boolean(mediaId && completed.has(mediaId));
	const isFavorite = Boolean(mediaId && favorites.has(mediaId));
	const active = activePath === node.path;
	// Only a lesson still to study carries the amber marker; a finished one never does.
	const current = active && !isDone;
	const label = /^(lesson|aula)(\s+\d+)?$/i.test(node.title.trim()) && moduleTitle ? moduleTitle : node.title;
	const singleInModule = !compact && moduleTitle === label;
	const row = useRef<HTMLLIElement>(null);
	// In the player sidebar, bring the open lesson into view inside the outline column (never the page).
	useEffect(() => {
		const element = row.current;
		const box = compact && active ? element?.closest('[data-outline-scroll]') : null;
		if (!element || !box || box.scrollHeight <= box.clientHeight) return;
		box.scrollTop += element.getBoundingClientRect().top - box.getBoundingClientRect().top - box.clientHeight / 2 + element.clientHeight / 2;
	}, [active, compact]);

	// Solid means completed; an outline marks the next or open lesson without implying completion.
	const mark = isDone ? (
		<span className="grid size-3.5 place-items-center rounded-full bg-primary"><Check className="size-2.5 text-primary-foreground" strokeWidth={3} aria-hidden="true" /></span>
	) : current ? (
		<span className="size-3.5 rounded-full border-2 border-primary" />
	) : (
		<span className="size-3.5 rounded-full border-[1.5px] border-border" />
	);
	const status = isDone ? tr('Done', 'Concluída') : current && !missing
		? resumeSeconds ? tr(`Resume at ${formatDuration(resumeSeconds)}`, `Retomar em ${formatDuration(resumeSeconds)}`)
			: compact ? null : tr('Up next', 'A seguir')
		: null;

	if (!compact) {
		const noteCount = mediaId ? noted?.get(mediaId) ?? 0 : 0;
		const sub = missing ? tr('Missing media: the file is no longer in the folder', 'Mídia ausente: o arquivo não está mais na pasta') : current ? (resumeSeconds ? tr(`You stopped at ${formatDuration(resumeSeconds)}`, `Você parou em ${formatDuration(resumeSeconds)}`) : tr('Up next', 'A seguir')) : null;
		const KindGlyph = lessonKind(node) === 'audio' ? Headphones : lessonKind(node) === 'video' ? Video : FileText;
		const markIcon = missing ? <TriangleAlert className="size-4 text-due" aria-hidden="true" />
			: isDone ? <CircleCheck className="size-4 text-foreground" aria-hidden="true" />
			: current ? <Bookmark className="size-4 fill-ink-blue text-ink-blue" aria-hidden="true" />
			: <Circle className="size-4 text-border-strong" aria-hidden="true" />;
		return (
			<li ref={row} className={cn('relative flex min-h-[46px] items-center gap-3 py-1.5 pr-4 pl-10 transition-colors duration-150', current && 'bg-ink-blue-soft/60', missing && 'opacity-75')}>
				{studySyncSupported && mediaId && !missing ? (
					<Button variant="ghost" size="icon" className="size-8 shrink-0" aria-pressed={isDone} disabled={setCompleted.isPending} onClick={() => setCompleted.mutate({ mediaId, completed: !isDone })}
						aria-label={isDone ? tr(`Mark “${node.title}” as not completed`, `Marcar “${node.title}” como não concluída`) : tr(`Mark “${node.title}” as completed`, `Marcar “${node.title}” como concluída`)}>
						{markIcon}
					</Button>
				) : (
					<span className="grid size-8 shrink-0 place-items-center" aria-hidden="true">{markIcon}</span>
				)}
				<span className="w-[30px] shrink-0 font-mono text-[13px] tabular-nums text-muted-foreground" aria-hidden="true">{labels.get(node.path)}</span>
				{missing ? (
					<span className="flex min-w-0 flex-col">
						<span className="truncate">{label}</span>
						<span className="text-xs text-due-text">{sub}</span>
					</span>
				) : (
					<Link to={href('course', courseId, node.path).replace(/^#/, '')} className={cn('flex min-h-9 min-w-0 flex-col justify-center rounded-md hover:underline', current && 'font-semibold')}>
						{singleInModule && <span className="sr-only">{tr('Open lesson ', 'Abrir aula ')}</span>}
						<span className="truncate">{label}</span>
						{sub && <span className="text-xs font-normal text-ink-blue-text">{sub}</span>}
					</Link>
				)}
				<span aria-hidden="true" className="dot-leader hidden !self-center sm:block" />
				<span className="ml-auto flex shrink-0 items-center gap-3 text-xs text-muted-foreground sm:ml-0">
					{noteCount > 0 && <span>{noteCount === 1 ? tr('1 note', '1 nota') : tr(`${noteCount} notes`, `${noteCount} notas`)}</span>}
					{studySyncSupported && mediaId && !missing && (
						<Button variant="ghost" size="icon" className="size-7" aria-pressed={isFavorite} disabled={toggleFavorite.isPending} onClick={() => toggleFavorite.mutate({ mediaId, favorite: !isFavorite })}
							aria-label={isFavorite ? tr(`Remove “${node.title}” from favorites`, `Remover “${node.title}” dos favoritos`) : tr(`Add “${node.title}” to favorites`, `Adicionar “${node.title}” aos favoritos`)}>
							<Star className={cn('size-4', isFavorite ? 'fill-due text-due' : 'text-muted-foreground')} />
						</Button>
					)}
					<KindGlyph className="size-4" aria-hidden="true" />
				</span>
				{reorderMode && onMove && (
					<ReorderControls title={label} siblingIndex={siblingIndex} siblingPaths={siblingPaths} parentPath={parentPath} disabled={reordering} onMove={onMove} />
				)}
			</li>
		);
	}
	const leader = !compact && !missing && Boolean(status);
	return (
		<li ref={row} className={cn('relative flex min-h-11 items-center gap-1 border-b border-[var(--study-rule)] pr-1 transition-colors duration-150', current && !compact && 'bg-muted/60')}>
			<span className="w-7 shrink-0 text-right text-[12.5px] tabular-nums text-muted-foreground" aria-hidden="true">{numbers.get(node.path)}</span>
			{studySyncSupported && mediaId && !missing ? (
				<Button variant="ghost" size="icon" className="shrink-0" aria-pressed={isDone} disabled={setCompleted.isPending} onClick={() => setCompleted.mutate({ mediaId, completed: !isDone })}
					aria-label={isDone ? tr(`Mark “${node.title}” as not completed`, `Marcar “${node.title}” como não concluída`) : tr(`Mark “${node.title}” as completed`, `Marcar “${node.title}” como concluída`)}>
					{mark}
				</Button>
			) : (
				<span className="grid size-11 shrink-0 place-items-center" aria-hidden="true">{missing ? <TriangleAlert className="size-4 text-muted-foreground" /> : mark}</span>
			)}
			{!compact && !missing && <KindIcon node={node} />}
			{missing ? (
				<div className="flex min-h-11 min-w-0 flex-1 items-center gap-3 py-2 text-muted-foreground">
					<span className="min-w-0 flex-1">{label}</span>
					<span className="shrink-0 text-xs">{tr('Missing media', 'Mídia ausente')}</span>
				</div>
			) : (
				<>
					<Link to={href('course', courseId, node.path).replace(/^#/, '')} aria-current={compact && active ? 'page' : undefined} className={cn('flex min-h-11 min-w-0 items-center rounded-md py-2 text-sm hover:underline', leader ? 'flex-[0_1_auto]' : 'flex-1', isDone ? 'text-muted-foreground' : current ? 'font-semibold text-foreground' : 'text-foreground/85')}>
						{singleInModule && <span className="sr-only">{tr('Open lesson ', 'Abrir aula ')}</span>}
						<span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{label}</span>
					</Link>
					{leader && <span aria-hidden="true" className="mx-1 hidden h-px min-w-6 flex-1 self-center border-b border-dotted border-border-strong sm:block" />}
					{!compact && mediaId && noted?.has(mediaId) && <span className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md bg-ink-blue-soft px-2 text-xs text-ink-blue-text">{tr('Note', 'Nota')}</span>}
					{status && <span className={cn('shrink-0 font-mono text-[12.5px] tabular-nums', isDone ? 'text-muted-foreground' : 'text-primary')}>{status}</span>}
				</>
			)}
			{studySyncSupported && mediaId && !missing && !compact && (
				<Button variant="ghost" size="icon" className="shrink-0" aria-pressed={isFavorite} disabled={toggleFavorite.isPending} onClick={() => toggleFavorite.mutate({ mediaId, favorite: !isFavorite })}
					aria-label={isFavorite ? tr(`Remove “${node.title}” from favorites`, `Remover “${node.title}” dos favoritos`) : tr(`Add “${node.title}” to favorites`, `Adicionar “${node.title}” aos favoritos`)}>
					<Star className={cn(isFavorite ? 'fill-primary text-primary' : 'text-muted-foreground')} />
				</Button>
			)}
			{reorderMode && onMove && (
				<ReorderControls title={label} siblingIndex={siblingIndex} siblingPaths={siblingPaths} parentPath={parentPath} disabled={reordering} onMove={onMove} />
			)}
		</li>
	);
}
