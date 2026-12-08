import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ArrowUpRight, ChevronLeft, CircleHelp, Download, Eye, Layers, MoreHorizontal, Pause, Pencil, Play, Plus, RotateCcw, Search, Trash2, Undo2, Upload } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import { CardFace } from '@/components/card-face';
import { CardTable, STAGE_CHIP } from '@/components/card-table';
import { CardImportButton, CardImportDialog, type CourseOption } from '@/components/card-import';
import { CardExportDialog } from '@/components/card-export-dialog';
import { ConfirmDelete } from '@/components/confirm-delete';
import { CoursePicker, GONE, nextLabel, type DeckStats } from '@/components/course-picker';
import { EmptyState, ResumeOrBrowse } from '@/components/empty-state';
import { Button, buttonVariants } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useLocale } from '@/hooks/use-locale';
import {
	REVIEW_RATINGS,
	cardStage,
	cardsToClozeTsv,
	cardsToMarkdown,
	cardsToTsv,
	extractClozeAnswers,
	hasCloze,
	insertCloze,
	previewIntervalLabel,
	ratingLabel
} from '@/lib/cards';
import { formatCount } from '@/lib/catalog';
import { getLocale, tr } from '@/lib/i18n';
import { formatDuration, studySyncSupported } from '@/lib/player';
import { findCourse, href, indexLessonLocations, type LessonLocation } from '@/lib/router';
import { normalizeForSearch } from '@/lib/search';
import { reviewSessionActive } from '@/lib/review-session';
import { transport, type CatalogNode, type Flashcard, type ReviewRating } from '@/lib/transport';
import { cn } from '@/lib/utils';
import { useCatalog, useNotes } from '@/app/data';
import { QueryFailure } from '@/components/query-failure';
import { PageHeader } from '@/app/shell';

/** A key cap, as in the Review board: a small bordered box with a thicker bottom edge. */
const KBD = 'inline-flex h-5 min-w-5 items-center justify-center rounded-[5px] border border-b-2 border-border-strong bg-card px-1.5 font-mono text-[11px] font-medium text-secondary-foreground';

const nowMs = () => Date.now();
const nowSeconds = () => Math.floor(Date.now() / 1000);
const CARDS = ['flashcards', 'all'] as const;
/** The review deck that queues every due card, across courses. */
const ALL = '__all';

type CardStage = ReturnType<typeof cardStage>;

function slugify(value: string): string {
	return value
		.normalize('NFD')
		.replace(/\p{M}/gu, '')
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '') || 'deck';
}

function stageLabel(stage: CardStage): string {
	switch (stage) {
		case 'new': return tr('New', 'Novo');
		case 'due': return tr('Due', 'A vencer');
		case 'learning': return tr('Learning', 'Aprendendo');
		case 'mastered': return tr('Mastered', 'Dominado');
	}
}

function summarizeStages(cards: Flashcard[], now: number): Record<CardStage, number> {
	const counts: Record<CardStage, number> = { new: 0, due: 0, learning: 0, mastered: 0 };
	for (const card of cards) counts[cardStage(card, now)] += 1;
	return counts;
}

function shouldShowBack(front: string, back: string, isReversed: boolean): boolean {
	const trimmed = back.trim();
	if (!trimmed) return false;
	if (isReversed) return trimmed !== front.trim();
	if (!hasCloze(front)) return true;
	const autoBack = extractClozeAnswers(front).map((item) => item.answer).join(' · ').trim();
	return trimmed !== autoBack;
}

function useBlobUrl(content: string | null, mime: string): string | null {
	const url = useMemo(
		() => (content !== null && typeof URL.createObjectURL === 'function' ? URL.createObjectURL(new Blob([content], { type: mime })) : null),
		[content, mime]
	);
	useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);
	return url;
}

/** Collects playable lesson `(mediaId, title)` options within a course for card import. */
function collectCourseLessons(nodes: CatalogNode[]): { mediaId: string; title: string }[] {
	const out: { mediaId: string; title: string }[] = [];
	for (const node of nodes) {
		if (node.role === 'lesson') {
			const media = [...node.files, ...node.looseFiles].find((file) => file.kind === 'media' && file.mediaId)?.mediaId;
			if (media) out.push({ mediaId: media, title: node.title });
		} else {
			out.push(...collectCourseLessons(node.children));
		}
	}
	return out;
}

function collectCoursesWithLessons(nodes: CatalogNode[]): CourseOption[] {
	const out: CourseOption[] = [];
	for (const node of nodes) {
		if (node.role === 'course' && node.courseId) {
			const lessons = collectCourseLessons(node.children);
			if (lessons.length > 0) out.push({ courseId: node.courseId, title: node.title, lessons });
		}
	}
	return out;
}

const STAGE_DOT_CLASS: Record<CardStage, string> = {
	new: 'bg-info',
	due: 'bg-warning',
	learning: 'bg-primary/65',
	mastered: 'bg-success'
};

function StageSummaryBar({ counts, className }: { counts: Record<CardStage, number>; className?: string }) {
	const total = counts.new + counts.due + counts.learning + counts.mastered;
	const entries: { key: CardStage; label: string; count: number; barClass: string }[] = [
		{ key: 'new', label: tr('New', 'Novos'), count: counts.new, barClass: 'bg-info' },
		{ key: 'due', label: tr('Due', 'A vencer'), count: counts.due, barClass: 'bg-warning' },
		{ key: 'learning', label: tr('Learning', 'Aprendendo'), count: counts.learning, barClass: 'bg-primary/70' },
		{ key: 'mastered', label: tr('Mastered', 'Dominados'), count: counts.mastered, barClass: 'bg-success' }
	];

	return (
		<div className={cn('space-y-2', className)}>
			<div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground tabular-nums">
				{entries.map((item) => (
					<span key={item.key} className="inline-flex items-center gap-1.5">
						<span aria-hidden="true" className={cn('size-2 rounded-full', STAGE_DOT_CLASS[item.key])} />
						<span>{item.label}</span>
						<span className="font-medium text-foreground">{item.count}</span>
					</span>
				))}
			</div>
			{total > 0 && (
				<div className="flex h-0.5 w-full max-w-md overflow-hidden rounded-full bg-border" aria-hidden="true">
					{entries.map((item) => (
						item.count > 0 ? (
							<div
								key={item.key}
								className={item.barClass}
								style={{ width: `${(item.count / total) * 100}%` }}
							/>
						) : null
					))}
				</div>
			)}
		</div>
	);
}

/**
 * Review: every card you made in your lessons, due when you are about to forget it. Pick a course
 * (one deck per course), then study its due cards one at a time. Cards are made in a lesson or
 * imported cleanly from Anki; this workspace handles study, browsing, editing, and exchange.
 */
export function ReviewPage() {
	useLocale();
	const catalog = useCatalog();
	const [params] = useSearchParams();
	const courseId = params.get('course');
	const cards = useQuery({ queryKey: CARDS, enabled: studySyncSupported, queryFn: () => transport.listFlashcards() });
	const dueCount = useQuery({ queryKey: ['flashcards', 'due'], enabled: studySyncSupported, queryFn: () => transport.dueFlashcardCount() });
	const [rawNow, setNow] = useState(nowSeconds);
	const [emptyImportOpen, setEmptyImportOpen] = useState(false);
	const [hubImportOpen, setHubImportOpen] = useState(false);
	const [hubExportOpen, setHubExportOpen] = useState(false);

	const all = useMemo(() => cards.data ?? [], [cards.data]);
	const now = useMemo(() => {
		let max = rawNow;
		for (const card of all) if (card.createdAt > max) max = card.createdAt;
		return max;
	}, [rawNow, all]);
	const syncNow = () => {
		setNow(nowSeconds());
	};

	useEffect(() => {
		const timer = setInterval(() => setNow(nowSeconds()), 15_000);
		return () => clearInterval(timer);
	}, []);

	const lessonLocations = useMemo(() => indexLessonLocations(catalog.data ?? null), [catalog.data]);
	const courseOf = (card: Flashcard) => lessonLocations.get(card.mediaId)?.courseId ?? GONE;
	const decks = useMemo(() => {
		const map = new Map<string, DeckStats>();
		const byDeck = new Map<string, Flashcard[]>();
		for (const card of all) {
			const id = lessonLocations.get(card.mediaId)?.courseId ?? GONE;
			const deck: DeckStats = map.get(id) ?? { due: 0, total: 0 };
			deck.total += 1;
			if (!card.suspended && card.nextDue <= now) deck.due += 1;
			map.set(id, deck);
			const existing = byDeck.get(id);
			if (existing) existing.push(card);
			else byDeck.set(id, [card]);
		}
		for (const [id, deck] of map) {
			const list = byDeck.get(id) ?? [];
			deck.stages = summarizeStages(list, now);
			deck.next = list.reduce<number | null>((soonest, card) => (!card.suspended && card.nextDue > now && (soonest === null || card.nextDue < soonest) ? card.nextDue : soonest), null);
		}
		return map;
	}, [all, lessonLocations, now]);

	const coursesWithLessons = useMemo(() => collectCoursesWithLessons(catalog.data?.nodes ?? []), [catalog.data]);

	if (!studySyncSupported) return <PageHeader icon={Layers} title={tr('Review', 'Revisão')} description={tr('Study tracking is off on this server.', 'O acompanhamento de estudo está desligado neste servidor.')} />;
	if (cards.isPending || catalog.isPending) return <p role="status" className="text-muted-foreground">{tr('Loading cards…', 'Carregando cartões…')}</p>;
	if ((cards.isError && !cards.data) || (catalog.isError && !catalog.data)) {
		const failed = cards.isError && !cards.data ? cards : catalog;
		return <QueryFailure page message={tr('Could not load your review cards.', 'Não foi possível carregar seus cartões de revisão.')} retry={() => void failed.refetch()} />;
	}
	if (courseId === ALL) return <Deck courseId={ALL} title={tr('All courses', 'Todos os cursos')} cards={all} now={now} lessonLocations={lessonLocations} onSyncNow={syncNow} />;
	if (courseId) {
		const title = courseId === GONE ? tr('Lessons no longer in the library', 'Aulas que não estão mais na biblioteca') : (catalog.data?.nodes ?? []).find((node) => node.courseId === courseId)?.title ?? courseId;
		return <Deck courseId={courseId} title={title} cards={all.filter((card) => courseOf(card) === courseId)} now={now} lessonLocations={lessonLocations} onSyncNow={syncNow} />;
	}
	if (all.length === 0 || emptyImportOpen) {
		return (
			<div className="space-y-8">
				<PageHeader icon={Layers} title={tr('Cards to review', 'Cartões para revisar')} actions={all.length > 0 && (
					<Button variant="outline" aria-haspopup="dialog" onClick={() => setEmptyImportOpen((open) => !open)}>
						<Upload aria-hidden="true" />
						{tr('Import from Anki', 'Importar do Anki')}
					</Button>
				)} />
				{all.length === 0 && (
					<EmptyState
						icon={Layers}
						title={tr('No cards yet', 'Nenhum cartão ainda')}
						actions={
							<>
								<ResumeOrBrowse />
								{coursesWithLessons.length > 0 && (
									<Button variant="outline" aria-haspopup="dialog" onClick={() => setEmptyImportOpen((open) => !open)}>
										<Upload aria-hidden="true" />
										{tr('Import from Anki', 'Importar do Anki')}
									</Button>
								)}
							</>
						}
					>
						{tr('Create a card in any lesson’s Cards tab. When a card is due, you can review it here.', 'Crie um cartão na aba Cartões de qualquer aula. Quando chegar a hora de revisar, ele aparecerá aqui.')}
					</EmptyState>
				)}
				{coursesWithLessons.length > 0 && <CardImportDialog open={emptyImportOpen} onOpenChange={setEmptyImportOpen} courses={coursesWithLessons} existingCards={all} onImported={syncNow} />}
			</div>
		);
	}
	// The server count matches the queue; the deck sum is the offline/failed fallback.
	const due = dueCount.data ?? [...decks.values()].reduce((sum, deck) => sum + deck.due, 0);
	const deckCount = [...decks.keys()].filter((id) => id !== GONE).length || decks.size;
	const nextDue = all.reduce<number | null>((soonest, card) => (!card.suspended && card.nextDue > now && (soonest === null || card.nextDue < soonest) ? card.nextDue : soonest), null);
	return (
		<div className="space-y-6">
			<PageHeader
				title={tr('Review', 'Revisão')}
				description={`${tr(`${formatCount(due, 'card', 'cards')} for today in ${formatCount(deckCount, 'deck', 'decks')}`, `${formatCount(due, 'cartão', 'cartões')} para hoje em ${formatCount(deckCount, 'baralho', 'baralhos')}`)}${due > 0 ? ` · ${tr(`about ${Math.max(1, Math.round(due / 3))} min`, `cerca de ${Math.max(1, Math.round(due / 3))} min`)}` : ''}`}
				actions={(
					<div className="flex flex-wrap items-center gap-2">
						{coursesWithLessons.length > 0 && (
							<Button type="button" variant="outline" size="lg" aria-haspopup="dialog" onClick={() => setHubImportOpen((open) => !open)}>
								{tr('Import', 'Importar')}
							</Button>
						)}
						{all.length > 0 && (
							<Button type="button" variant="outline" size="lg" aria-haspopup="dialog" onClick={() => setHubExportOpen(true)}>
								{tr('Export', 'Exportar')}
							</Button>
						)}
						{due > 0 && <Link to={`/review?course=${ALL}&start=1`} className={cn(buttonVariants({ size: 'lg' }), 'px-5')}>{tr(`Review all ${due}`, `Revisar os ${due}`)}</Link>}
					</div>
				)}
			/>
			{coursesWithLessons.length > 0 && <CardImportDialog open={hubImportOpen} onOpenChange={setHubImportOpen} courses={coursesWithLessons} existingCards={all} onImported={syncNow} />}
			<CardExportDialog open={hubExportOpen} onOpenChange={setHubExportOpen} cards={all} catalog={catalog.data ?? null} now={now} />
			{due === 0 && <NothingDue next={nextDue ? nextLabel({ due: 0, next: nextDue }, now) : null} />}
			<CoursePicker stats={decks} now={now} to={(id, mode) => `/review?course=${encodeURIComponent(id)}${mode ? `&${mode}=1` : ''}`} />
			<CardTable cards={all} now={now} lessonLocations={lessonLocations} />
		</div>
	);
}

/** Empty state of the queue (Review board, "Nada para hoje"): when the next card returns and where to go from here. */
function NothingDue({ next }: { next: string | null }) {
	return (
		<section aria-labelledby="nothing-due-heading" className="flex max-w-md flex-col gap-3 rounded-[14px] border border-border bg-card p-7">
			<h2 id="nothing-due-heading" className="font-reading text-[22px] font-medium">{tr('No card is due right now', 'Nenhum cartão devido agora')}</h2>
			<p className="text-[13px] text-secondary-foreground">{next ? tr(`The next one is due ${next}. `, `O próximo vence ${next}. `) : ''}{tr('You can practice without affecting the intervals.', 'Você pode praticar sem afetar os intervalos.')}</p>
			<div className="mt-3 flex flex-col gap-2">
				<Link to={`/review?course=${ALL}&practice=1`} className={buttonVariants({ variant: 'outline' })}>{tr('Practice all decks', 'Praticar todos os baralhos')}</Link>
				<Link to="/notes" className={buttonVariants({ variant: 'ghost' })}>{tr('Create cards from your notes', 'Criar cartões a partir das notas')}</Link>
			</div>
		</section>
	);
}

/** One deck: due SRS review, cram/practice mode, and card browser/editor. */
function Deck({ courseId, title, cards, now, lessonLocations, onSyncNow }: { courseId: string; title: string; cards: Flashcard[]; now: number; lessonLocations: ReadonlyMap<string, LessonLocation>; onSyncNow?: () => void }) {
	const client = useQueryClient();
	const catalog = useCatalog();
	const due = useMemo(() => cards.filter((card) => !card.suspended && card.nextDue <= now), [cards, now]);
	// The session works through the queued cards when it started, so its count stays put.
	const [params] = useSearchParams();
	// `?start=1` queues what is due; `?practice=1` (a deck's "Praticar") queues every card without touching the schedule.
	const autoStart = params.get('start') && due.length > 0 ? 'review' : params.get('practice') && cards.length > 0 ? 'practice' : null;
	const [queue, setQueue] = useState<string[] | null>(() => (autoStart ? (autoStart === 'review' ? due : cards).map((card) => card.cardId) : null));
	const [tally, setTally] = useState<Partial<Record<ReviewRating, number>>>({});
	const [missedIds, setMissedIds] = useState<string[]>([]);
	const [undoStack, setUndoStack] = useState<{ card: Flashcard; rating: ReviewRating; previousDone: number; queuedAgain: boolean }[]>([]);
	const [practice, setPractice] = useState(autoStart === 'practice');
	const [reverse, setReverse] = useState(false);
	const [done, setDone] = useState(0);
	const [startedAt, setStartedAt] = useState(nowMs);
	const [endedAt, setEndedAt] = useState<number | null>(null);
	const notes = useNotes();
	const [revealed, setRevealed] = useState(false);
	const [showShortcuts, setShowShortcuts] = useState(false);
	const [sessionEditing, setSessionEditing] = useState<{ cardId: string; front: string; back: string } | null>(null);
	const [filter, setFilter] = useState<'all' | 'due' | 'scheduled' | 'new' | 'mastered' | 'suspended' | 'lapses'>('all');
	const [query, setQuery] = useState('');
	const [creating, setCreating] = useState<{ mediaId: string; front: string; back: string } | null>(null);
	const [createPreviewRevealed, setCreatePreviewRevealed] = useState(false);
	const [editing, setEditing] = useState<{ cardId: string; front: string; back: string } | null>(null);
	const [deleting, setDeleting] = useState<Flashcard | null>(null);
	const sessionFrontRef = useRef<HTMLTextAreaElement>(null);
	const createFrontRef = useRef<HTMLTextAreaElement>(null);
	const browseFrontRef = useRef<HTMLTextAreaElement>(null);
	const courseLessons = useMemo(() => {
		if (courseId === ALL || courseId === GONE) return [];
		const course = findCourse(catalog.data ?? null, courseId);
		return course ? collectCourseLessons(course.children) : [];
	}, [catalog.data, courseId]);

	const stageCounts = useMemo(() => summarizeStages(cards, now), [cards, now]);
	const allClozeOnly = cards.length > 0 && cards.every((card) => hasCloze(card.front));
	const slug = useMemo(() => slugify(courseId === ALL ? 'all-courses' : title), [courseId, title]);

	const enrichedCards = useMemo(() => cards.map((card) => {
		const loc = lessonLocations.get(card.mediaId) ?? null;
		return {
			front: card.front,
			back: card.back,
			tags: loc ? (courseId === ALL ? [loc.courseTitle, loc.lesson.title] : [loc.lesson.title]) : undefined,
			deckName: courseId === ALL ? (loc?.courseTitle ?? title) : title,
			lessonTitle: loc?.lesson.title
		};
	}), [cards, lessonLocations, courseId, title]);
	const clozeCards = useMemo(() => enrichedCards.filter((card) => hasCloze(card.front)), [enrichedCards]);

	const deckAnkiUrl = useBlobUrl(cards.length > 0 ? cardsToTsv(enrichedCards, { deckName: title, includeTags: true }) : null, 'text/tab-separated-values');
	const deckClozeUrl = useBlobUrl(clozeCards.length > 0 ? cardsToClozeTsv(clozeCards, { deckName: title, includeTags: true }) : null, 'text/tab-separated-values');
	const deckMdUrl = useBlobUrl(cards.length > 0 ? cardsToMarkdown(enrichedCards, title) : null, 'text/markdown');

	const retryRef = useRef<HTMLButtonElement>(null);
	const review = useMutation({
		mutationFn: ({ card, rating }: { card: Flashcard; rating: ReviewRating; prevDone: number }) => transport.reviewFlashcard(card.cardId, rating),
		onSuccess: (card, { card: prevCard, rating, prevDone }) => {
			setTally((value) => ({ ...value, [rating]: (value[rating] ?? 0) + 1 }));
			if (rating === 'again') {
				setMissedIds((ids) => (ids.includes(card.cardId) ? ids : [...ids, card.cardId]));
			}
			setUndoStack((stack) => [...stack, { card: prevCard, rating, previousDone: prevDone, queuedAgain: false }]);
			client.setQueryData<Flashcard[]>(CARDS, (list = []) => list.map((item) => (item.cardId === card.cardId ? card : item)));
			void client.invalidateQueries({ queryKey: ['flashcards', 'due'] });
			void client.invalidateQueries({ queryKey: ['flashcard-reviews', card.cardId] });
			void client.invalidateQueries({ queryKey: ['flashcards', 'stats'] });
			setRevealed(false);
			setSessionEditing(null);
			setDone((value) => value + 1);
			setEndedAt(nowMs());
		},
		onError: () => {
			requestAnimationFrame(() => retryRef.current?.focus());
		}
	});
	const undoReview = useMutation({
		mutationFn: async (entry: { card: Flashcard; rating: ReviewRating; previousDone: number; queuedAgain: boolean }) => {
			if (practice || !transport.undoFlashcardReview) return entry.card;
			return transport.undoFlashcardReview(entry.card.cardId);
		},
		onSuccess: (restored, entry) => {
			if (!practice) {
				client.setQueryData<Flashcard[]>(CARDS, (list = []) => list.map((item) => (item.cardId === restored.cardId ? restored : item)));
				void client.invalidateQueries({ queryKey: ['flashcards', 'due'] });
				void client.invalidateQueries({ queryKey: ['flashcard-reviews', restored.cardId] });
				void client.invalidateQueries({ queryKey: ['flashcards', 'stats'] });
			} else if (entry.queuedAgain) {
				setQueue((q) => (q && q.length > 0 ? q.slice(0, -1) : q));
			}
			setUndoStack((stack) => stack.slice(0, -1));
			setTally((value) => {
				const next = { ...value };
				const count = next[entry.rating] ?? 0;
				if (count <= 1) delete next[entry.rating];
				else next[entry.rating] = count - 1;
				return next;
			});
			if (entry.rating === 'again' && !practice) {
				setMissedIds((ids) => ids.filter((id) => id !== entry.card.cardId));
			}
			setSessionEditing(null);
			setRevealed(false);
			setDone(entry.previousDone);
		}
	});
	const toggleSuspend = useMutation({
		mutationFn: ({ cardId, suspended }: { cardId: string; suspended: boolean }) => transport.suspendFlashcard!(cardId, suspended),
		onSuccess: (updated) => {
			client.setQueryData<Flashcard[]>(CARDS, (list = []) => list.map((item) => (item.cardId === updated.cardId ? updated : item)));
			void client.invalidateQueries({ queryKey: ['flashcards', 'due'] });
			void client.invalidateQueries({ queryKey: ['flashcards', 'stats'] });
		}
	});
	const resetCard = useMutation({
		mutationFn: (cardId: string) => transport.resetFlashcard!(cardId),
		onSuccess: (updated) => {
			client.setQueryData<Flashcard[]>(CARDS, (list = []) => list.map((item) => (item.cardId === updated.cardId ? updated : item)));
			void client.invalidateQueries({ queryKey: ['flashcards', 'due'] });
			void client.invalidateQueries({ queryKey: ['flashcard-reviews', updated.cardId] });
			void client.invalidateQueries({ queryKey: ['flashcards', 'stats'] });
		}
	});
	const createCard = useMutation({
		mutationFn: ({ mediaId, front, back }: { mediaId: string; front: string; back: string }) => transport.createFlashcard(mediaId, front, back, null),
		onSuccess: (created) => {
			client.setQueryData<Flashcard[]>(CARDS, (list = []) => [created, ...list]);
			client.setQueryData<number>(['flashcards', 'due'], (prev) => (prev ?? 0) + 1);
			void client.invalidateQueries({ queryKey: ['flashcards', 'due'] });
			onSyncNow?.();
			setCreating(null);
			setCreatePreviewRevealed(false);
		}
	});
	const saveEdit = useMutation({
		mutationFn: ({ cardId, front, back }: { cardId: string; front: string; back: string }) => transport.updateFlashcard(cardId, front, back),
		onSuccess: (updated) => {
			client.setQueryData<Flashcard[]>(CARDS, (list = []) => list.map((item) => (item.cardId === updated.cardId ? updated : item)));
			setEditing(null);
			setSessionEditing(null);
		}
	});
	const remove = useMutation({
		mutationFn: (cardId: string) => transport.deleteFlashcard(cardId),
		onSuccess: (_, cardId) => {
			client.setQueryData<Flashcard[]>(CARDS, (list = []) => list.filter((item) => item.cardId !== cardId));
			void client.invalidateQueries({ queryKey: ['flashcards', 'due'] });
			setDeleting(null);
		}
	});
	const suspendSessionCard = useMutation({
		mutationFn: (cardId: string) => transport.suspendFlashcard!(cardId, true),
		onSuccess: (updated) => {
			client.setQueryData<Flashcard[]>(CARDS, (list = []) => list.map((item) => (item.cardId === updated.cardId ? updated : item)));
			setQueue((q) => (q ? q.filter((id) => id !== updated.cardId) : q));
			setRevealed(false);
			setSessionEditing(null);
			void client.invalidateQueries({ queryKey: ['flashcards', 'due'] });
		}
	});

	// A card deleted elsewhere while the session runs is skipped instead of ending the session early.
	const live = useMemo(() => (queue ?? []).filter((id) => cards.some((card) => card.cardId === id)), [queue, cards]);
	const current = queue && done < live.length ? cards.find((card) => card.cardId === live[done]) ?? null : null;
	const wrapper = useRef<HTMLDivElement>(null);
	// The button that was focused disappears when the answer shows, so focus moves to the session itself and 1-4 keep working.
	useEffect(() => { if (revealed) wrapper.current?.focus(); }, [revealed]);
	// While a session runs the shell hides the rail and the top bar (Review board).
	const inSession = queue !== null;
	useEffect(() => {
		reviewSessionActive.set(inSession);
		return () => reviewSessionActive.set(false);
	}, [inSession]);
	const location = current ? (lessonLocations.get(current.mediaId) ?? null) : null;
	const leave = () => {
		review.reset();
		undoReview.reset();
		setQueue(null);
		setPractice(false);
		setDone(0);
		setRevealed(false);
		setTally({});
		setMissedIds([]);
		setUndoStack([]);
		setSessionEditing(null);
	};
	const startSession = (list: Flashcard[], isPractice: boolean) => {
		onSyncNow?.();
		review.reset();
		undoReview.reset();
		setPractice(isPractice);
		setQueue(list.map((card) => card.cardId));
		setStartedAt(nowMs());
		setEndedAt(null);
		setDone(0);
		setRevealed(false);
		setTally({});
		setMissedIds([]);
		setUndoStack([]);
		setSessionEditing(null);
	};
	const lastUndo = undoStack.at(-1) ?? null;
	const canUndo = Boolean(lastUndo) && !review.isPending && !undoReview.isPending && (practice || typeof transport.undoFlashcardReview === 'function');
	const handleUndo = () => {
		if (!lastUndo || review.isPending || undoReview.isPending) return;
		if (!practice && typeof transport.undoFlashcardReview !== 'function') return;
		undoReview.mutate(lastUndo);
	};
	const rate = (rating: ReviewRating) => {
		if (!current || review.isPending || undoReview.isPending || sessionEditing) return;
		if (practice) {
			const queuedAgain = rating === 'again';
			if (queuedAgain) setQueue((q) => (q ? [...q, current.cardId] : q));
			setUndoStack((stack) => [...stack, { card: current, rating, previousDone: done, queuedAgain }]);
			setTally((value) => ({ ...value, [rating]: (value[rating] ?? 0) + 1 }));
			setRevealed(false);
			setDone((value) => value + 1);
			setEndedAt(nowMs());
			return;
		}
		review.mutate({ card: current, rating, prevDone: done });
	};
	const applyClozeToField = (
		ref: { current: HTMLTextAreaElement | null },
		value: string,
		onChange: (nextValue: string) => void
	) => {
		const el = ref.current;
		const start = el ? el.selectionStart : value.length;
		const end = el ? el.selectionEnd : value.length;
		const next = insertCloze(value, start, end);
		onChange(next.value);
		requestAnimationFrame(() => {
			ref.current?.focus();
			ref.current?.setSelectionRange(next.start, next.end);
		});
	};
	const onKeyDown = (event: KeyboardEvent) => {
		const targetEl = event.target as HTMLElement | null;
		const inField = Boolean(targetEl?.closest('input, textarea, select'));
		if (sessionEditing) {
			if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === 'c') {
				event.preventDefault();
				applyClozeToField(sessionFrontRef, sessionEditing.front, (nextFront) => setSessionEditing({ ...sessionEditing, front: nextFront }));
				return;
			}
			if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
				event.preventDefault();
				if (sessionEditing.front.trim() && sessionEditing.back.trim() && !saveEdit.isPending) {
					saveEdit.mutate({ cardId: sessionEditing.cardId, front: sessionEditing.front.trim(), back: sessionEditing.back.trim() });
				}
				return;
			}
			if (event.key === 'Escape') {
				event.preventDefault();
				setSessionEditing(null);
			}
			return;
		}
		if (inField) return;
		if (event.key === '?' && !event.ctrlKey && !event.metaKey && !event.altKey) {
			event.preventDefault();
			setShowShortcuts((value) => !value);
			return;
		}
		if (((event.key === 'z' || event.key === 'Z') && !event.altKey && (!event.shiftKey || event.ctrlKey || event.metaKey)) && canUndo) {
			event.preventDefault();
			handleUndo();
			return;
		}
		if (!current || review.isPending || undoReview.isPending) return;
		if ((event.key === 'e' || event.key === 'E') && !event.ctrlKey && !event.metaKey && !event.altKey) {
			event.preventDefault();
			setSessionEditing({ cardId: current.cardId, front: current.front, back: current.back });
			return;
		}
		if (!revealed && !targetEl?.closest('button, a') && (event.key === ' ' || event.key === 'Enter')) {
			event.preventDefault();
			setRevealed(true);
		}
		else if (revealed && event.key === ' ' && !targetEl?.closest('button, a')) { event.preventDefault(); rate('good'); }
		else if (revealed && event.key === '1') { event.preventDefault(); rate('again'); }
		else if (revealed && event.key === '2') { event.preventDefault(); rate('hard'); }
		else if (revealed && event.key === '3') { event.preventDefault(); rate('good'); }
		else if (revealed && event.key === '4') { event.preventDefault(); rate('easy'); }
	};

	const needle = normalizeForSearch(query);
	const visibleCards = useMemo(() => cards.filter((card) => {
		if (filter === 'due' && (card.suspended || card.nextDue > now)) return false;
		if (filter === 'scheduled' && (card.suspended || card.nextDue <= now)) return false;
		if (filter === 'new' && (card.suspended || cardStage(card, now) !== 'new')) return false;
		if (filter === 'mastered' && (card.suspended || cardStage(card, now) !== 'mastered')) return false;
		if (filter === 'suspended' && !card.suspended) return false;
		if (filter === 'lapses' && (card.lapses ?? 0) <= 0) return false;
		if (needle && !normalizeForSearch(`${card.front} ${card.back}`).includes(needle)) return false;
		return true;
	}), [cards, filter, needle, now]);

	const resolvedCreateBack = creating
		? (creating.back.trim() || (hasCloze(creating.front) ? extractClozeAnswers(creating.front).map((item) => item.answer).join(' · ').trim() : ''))
		: '';

	const submitCreate = (event: FormEvent) => {
		event.preventDefault();
		if (creating && creating.mediaId && creating.front.trim() && resolvedCreateBack && !createCard.isPending) {
			createCard.mutate({ mediaId: creating.mediaId, front: creating.front.trim(), back: resolvedCreateBack });
		}
	};

	const submitEdit = (event: FormEvent) => {
		event.preventDefault();
		if (editing && editing.front.trim() && editing.back.trim() && !saveEdit.isPending) {
			saveEdit.mutate({ cardId: editing.cardId, front: editing.front.trim(), back: editing.back.trim() });
		}
	};

	const submitSessionEdit = (event: FormEvent) => {
		event.preventDefault();
		if (sessionEditing && sessionEditing.front.trim() && sessionEditing.back.trim() && !saveEdit.isPending) {
			saveEdit.mutate({ cardId: sessionEditing.cardId, front: sessionEditing.front.trim(), back: sessionEditing.back.trim() });
		}
	};

	if (queue) {
		const total = live.length;
		const missedCards = missedIds.map((id) => cards.find((card) => card.cardId === id)).filter((card): card is Flashcard => Boolean(card));
		const isCloze = current ? hasCloze(current.front) : false;
		const currentStage = current ? cardStage(current, now) : 'new';
		const effectiveReverse = reverse && !isCloze;
		const displayedFront = current ? (effectiveReverse ? current.back : current.front) : '';
		const displayedBack = current ? (effectiveReverse ? current.front : current.back) : '';
		// The counters are what is still ahead. shortcut: there is no learning-step data, so a due card with an interval under a week counts as "learning".
		const ahead = live.slice(done).map((id) => cards.find((card) => card.cardId === id)).filter((card): card is Flashcard => Boolean(card));
		const aheadNew = ahead.filter((card) => cardStage(card, now) === 'new').length;
		const aheadLearning = ahead.filter((card) => cardStage(card, now) !== 'new' && card.intervalDays < 7).length;
		const deckTitle = courseId === ALL ? tr('All decks', 'Todos os baralhos') : title;
		const lessonNote = current ? (notes.data ?? []).filter((note) => note.mediaId === current.mediaId && note.content.trim()).sort((a, b) => Math.abs(a.positionSeconds - (current.positionSeconds ?? 0)) - Math.abs(b.positionSeconds - (current.positionSeconds ?? 0)) || b.updatedAt - a.updatedAt)[0] : undefined;
		const lastCard = cards.find((card) => card.cardId === live[live.length - 1]);
		const lastLocation = lastCard ? (lessonLocations.get(lastCard.mediaId) ?? null) : null;
		const missed = tally.again ?? 0;
		const minutes = Math.max(1, Math.round(((endedAt ?? startedAt) - startedAt) / 60_000));
		const tomorrow = cards.filter((card) => !card.suspended && card.nextDue <= now + 86_400).length;

		return (
			// eslint-disable-next-line jsx-a11y/no-static-element-interactions -- keyboard shortcuts for the review controls inside
			<div ref={wrapper} tabIndex={-1} className="flex min-h-full flex-col outline-none" onKeyDown={onKeyDown}>
				<header className="flex h-14 shrink-0 items-center gap-3 border-b border-border bg-card px-3 sm:px-6">
					<Button variant="ghost" onClick={leave}><ChevronLeft aria-hidden="true" />{tr('Leave review', 'Sair da revisão')}</Button>
					<span aria-hidden="true" className="hidden h-5 w-px bg-border sm:block" />
					<p className="hidden min-w-0 truncate text-sm sm:block"><span className="font-medium">{deckTitle}</span><span className="text-muted-foreground"> · {practice ? tr('practice, schedule unchanged', 'prática, agenda mantida') : tr('due today', 'devidos hoje')}</span></p>
					<div className="ml-auto flex items-center gap-3.5">
						<span className="font-mono text-[13px] whitespace-nowrap text-secondary-foreground">{current ? tr(`${done + 1} of ${total}`, `${done + 1} de ${total}`) : tr(`${total} of ${total}`, `${total} de ${total}`)}</span>
						{current && (
							<span className="hidden gap-2.5 text-xs whitespace-nowrap text-muted-foreground md:flex">
								<span><b className="font-mono font-medium text-ink-blue-text">{aheadNew}</b> {tr('new', 'novos')}</span>
								<span><b className="font-mono font-medium text-due-text">{aheadLearning}</b> {tr('learning', 'aprendendo')}</span>
								<span><b className="font-mono font-medium text-foreground">{ahead.length - aheadNew - aheadLearning}</b> {tr('to review', 'a revisar')}</span>
							</span>
						)}
						{canUndo && (
							<Button
								type="button"
								variant="ghost"
								size="sm"
								className="h-9 gap-1.5"
								disabled={undoReview.isPending}
								aria-label={tr('Undo last review', 'Desfazer última revisão')}
								aria-keyshortcuts="Z"
								title={tr('Undo last review (Z)', 'Desfazer última revisão (Z)')}
								onClick={handleUndo}
							>
								<Undo2 className="size-4" aria-hidden="true" />
								<span className="hidden sm:inline">{tr('Undo', 'Desfazer')}</span>
							</Button>
						)}
						<Button
							type="button"
							variant={showShortcuts ? 'secondary' : 'ghost'}
							size="icon"
							className="size-11 shrink-0"
							aria-label={tr('Keyboard shortcuts', 'Atalhos de teclado')}
							aria-expanded={showShortcuts}
							title={tr('Keyboard shortcuts (?)', 'Atalhos de teclado (?)')}
							onClick={() => setShowShortcuts((value) => !value)}
						>
							<CircleHelp className="size-4" aria-hidden="true" />
						</Button>
					</div>
				</header>
				<div role="progressbar" aria-label={tr(`${done} of ${total} cards reviewed`, `${done} de ${total} cartões revisados`)} aria-valuemin={0} aria-valuemax={total} aria-valuenow={done} className="h-0.5 shrink-0 bg-border">
					<div className="h-full bg-primary transition-[width] duration-200 ease-[cubic-bezier(0.23,1,0.32,1)]" style={{ width: `${total ? (done / total) * 100 : 0}%` }} />
				</div>
				<div className="flex flex-1 flex-col items-center px-4 pt-6 pb-6 sm:px-6 sm:pt-10 sm:pb-7">
					<div className="flex w-full max-w-[720px] flex-1 flex-col gap-4">
						{showShortcuts && (
							<div role="region" aria-label={tr('Keyboard shortcuts', 'Atalhos de teclado')} className="rounded-lg border border-[var(--study-rule)] bg-panel/70 px-4 py-3 text-xs text-muted-foreground">
								<ul className="flex flex-wrap gap-x-5 gap-y-2">
									<li className="inline-flex items-center gap-1.5"><kbd className={KBD}>Space</kbd> {tr('Show answer', 'Mostrar resposta')}</li>
									<li className="inline-flex items-center gap-1.5"><kbd className={KBD}>1–4</kbd> {tr('Rate Again / Hard / Good / Easy', 'Avaliar De novo / Difícil / Bom / Fácil')}</li>
									<li className="inline-flex items-center gap-1.5"><kbd className={KBD}>E</kbd> {tr('Edit card', 'Editar cartão')}</li>
									<li className="inline-flex items-center gap-1.5"><kbd className={KBD}>Z</kbd> {tr('Undo last review', 'Desfazer última revisão')}</li>
									<li className="inline-flex items-center gap-1.5"><kbd className={KBD}>?</kbd> {tr('Toggle shortcuts', 'Mostrar/ocultar atalhos')}</li>
								</ul>
							</div>
						)}
						{current ? (
							<>
								<div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[13px] text-muted-foreground">
									<span className={cn('inline-flex h-6 items-center rounded-md px-2 text-xs font-medium', STAGE_CHIP[currentStage])}>{stageLabel(currentStage)}</span>
									{isCloze && <span className="inline-flex h-6 items-center rounded-md bg-ink-blue-soft px-2 text-xs font-medium text-ink-blue-text">{tr('Cloze', 'Lacuna')}</span>}
									{effectiveReverse && <span className="inline-flex h-6 items-center rounded-md bg-panel px-2 text-xs font-medium text-foreground">{tr('Reversed', 'Invertido')}</span>}
									{location && (
										<Link to={href('course', location.courseId, location.lesson.path, current.positionSeconds).replace(/^#/, '')} className="inline-flex min-h-6 min-w-0 items-center gap-1.5 rounded text-secondary-foreground hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
											<Play className="size-[15px] shrink-0" aria-hidden="true" />
											<span className="truncate">{courseId === ALL && `${location.courseTitle} · `}{location.lesson.title}{current.positionSeconds == null ? '' : <> {tr('at', 'em')} <span className="font-mono">{formatDuration(current.positionSeconds)}</span></>}</span>
										</Link>
									)}
									<div className="ml-auto flex items-center gap-1">
										<Button
											type="button"
											variant="ghost"
											size="sm"
											aria-expanded={Boolean(sessionEditing)}
											aria-keyshortcuts="E"
											title={tr('Edit card (E)', 'Editar cartão (E)')}
											onClick={() => setSessionEditing((prev) => (prev ? null : { cardId: current.cardId, front: current.front, back: current.back }))}
										>
											{tr('Edit', 'Editar')} <kbd aria-hidden="true" className={KBD}>E</kbd>
										</Button>
										{typeof transport.suspendFlashcard === 'function' && (
											<Button
												type="button"
												variant="ghost"
												size="sm"
												disabled={suspendSessionCard.isPending}
												onClick={() => suspendSessionCard.mutate(current.cardId)}
											>
												{tr('Suspend', 'Suspender')}
											</Button>
										)}
										<DropdownMenu>
											<DropdownMenuTrigger render={<Button type="button" variant="ghost" size="icon-sm" aria-label={tr('More card actions', 'Mais ações do cartão')} />}><MoreHorizontal className="size-4" aria-hidden="true" /></DropdownMenuTrigger>
											<DropdownMenuContent align="end">
												{typeof transport.resetFlashcard === 'function' && (
													<DropdownMenuItem disabled={resetCard.isPending} onClick={() => resetCard.mutate(current.cardId)}>
														<RotateCcw className="size-4" aria-hidden="true" />{tr('Reset', 'Zerar')}
													</DropdownMenuItem>
												)}
												<DropdownMenuItem className="text-destructive focus:text-destructive" onClick={() => setDeleting(current)}>
													<Trash2 className="size-4" aria-hidden="true" />{tr('Delete', 'Excluir')}
												</DropdownMenuItem>
											</DropdownMenuContent>
										</DropdownMenu>
									</div>
								</div>
								<article className="flex min-h-[max(18rem,48dvh)] flex-1 flex-col rounded-[14px] border border-border bg-card p-5 shadow-[0_1px_0_var(--border),0_18px_36px_-28px_rgba(25,29,26,.35)] sm:px-14 sm:py-12" aria-live="polite">
									{sessionEditing && sessionEditing.cardId === current.cardId ? (
										<form onSubmit={submitSessionEdit} className="my-auto space-y-3" aria-label={tr('Edit card', 'Editar cartão')}>
											<div className="space-y-1.5">
												<div className="flex flex-wrap items-center justify-between gap-2">
													<Label htmlFor="session-edit-front">{tr('Front', 'Frente')}</Label>
													<Button
														type="button"
														variant="outline"
														size="xs"
														onClick={() => applyClozeToField(sessionFrontRef, sessionEditing.front, (nextFront) => setSessionEditing({ ...sessionEditing, front: nextFront }))}
														aria-keyshortcuts="Control+Shift+C"
														title={tr('Wrap selected text as Cloze (Ctrl+Shift+C)', 'Transformar seleção em Cloze (Ctrl+Shift+C)')}
													>
														{tr('Cloze', 'Cloze')} <span className="font-mono text-xs opacity-75">{'{{c1::…}}'}</span>
													</Button>
												</div>
												{/* eslint-disable-next-line jsx-a11y/no-autofocus -- quick edit requested by the learner */}
												<textarea ref={sessionFrontRef} id="session-edit-front" autoFocus rows={2} maxLength={4000} required value={sessionEditing.front} onChange={(event) => setSessionEditing({ ...sessionEditing, front: event.target.value })} className="w-full rounded-lg border border-input bg-background p-2.5 text-sm leading-relaxed" />
											</div>
											<div className="space-y-1.5">
												<Label htmlFor="session-edit-back">{tr('Back', 'Verso')}</Label>
												<textarea id="session-edit-back" rows={3} maxLength={4000} required value={sessionEditing.back} onChange={(event) => setSessionEditing({ ...sessionEditing, back: event.target.value })} className="w-full rounded-lg border border-input bg-background p-2.5 text-sm leading-relaxed" />
											</div>
											{saveEdit.error && <p role="alert" className="text-sm text-destructive">{saveEdit.error.message}</p>}
											<div className="flex items-center justify-between gap-2">
												<span className="hidden text-xs text-muted-foreground sm:inline">{tr('Ctrl+Enter saves · Esc cancels', 'Ctrl+Enter salva · Esc cancela')}</span>
												<div className="ml-auto flex gap-2">
													<Button type="button" variant="outline" size="sm" onClick={() => setSessionEditing(null)}>{tr('Cancel', 'Cancelar')}</Button>
													<Button type="submit" size="sm" disabled={saveEdit.isPending || !sessionEditing.front.trim() || !sessionEditing.back.trim()}>{saveEdit.isPending ? tr('Saving…', 'Salvando…') : tr('Save card', 'Salvar cartão')}</Button>
												</div>
											</div>
										</form>
									) : (
										<>
											<h1 className="font-reading text-2xl leading-[1.4] font-normal text-pretty sm:text-[30px] [&_pre]:text-sm [&_pre]:font-normal">
												<CardFace text={displayedFront} revealed={revealed || effectiveReverse} />
											</h1>
											{revealed && (
												<>
													{shouldShowBack(current.front, current.back, effectiveReverse) && (
														<div className="mt-8 max-w-prose border-t border-[var(--study-rule)] pt-8 text-lg leading-relaxed">
															<CardFace text={displayedBack} revealed />
														</div>
													)}
													{lessonNote && (
														<div className={cn('border-t border-[var(--study-rule)] pt-6', shouldShowBack(current.front, current.back, effectiveReverse) ? 'mt-6' : 'mt-8')}>
															<p className="mb-2.5 text-xs text-muted-foreground">{tr('Your note on this lesson', 'Sua nota nesta aula')}</p>
															<p className="font-reading text-[17px] leading-[1.65] text-ink-blue-text">{lessonNote.content}</p>
														</div>
													)}
												</>
											)}
											<div className="mt-auto flex flex-col gap-4 pt-8">
												{!revealed && (
													/* eslint-disable-next-line jsx-a11y/no-autofocus -- the session is keyboard-first; focus starts on its one action */
													<Button size="lg" className="h-11 w-full" autoFocus onClick={() => setRevealed(true)} aria-keyshortcuts="Space Enter">{tr('Show answer', 'Mostrar resposta')} <kbd aria-hidden="true" className="inline-flex h-5 items-center rounded-[5px] border border-current/35 px-1.5 font-mono text-[11px] font-medium">{tr('Space', 'Espaço')}</kbd></Button>
												)}
												{!practice && <SeenFooter cardId={current.cardId} nextDue={current.nextDue} now={now} />}
											</div>
										</>
									)}
								</article>
								{!sessionEditing && revealed && (
									practice ? (
										<div className="mx-auto grid w-full max-w-md grid-cols-2 gap-3">
											<Button variant="outline" size="lg" className="min-h-12 transition-none active:scale-[0.98]" onClick={() => rate('again')} aria-keyshortcuts="1">{tr('Review again', 'Revisar de novo')}</Button>
											<Button size="lg" className="min-h-12 transition-none active:scale-[0.98]" onClick={() => rate('good')} aria-keyshortcuts="3">{tr('Got it', 'Acertei')}</Button>
										</div>
									) : (
										<div className="space-y-3">
											<div role="group" aria-label={tr('How well did you remember?', 'Como foi lembrar?')} className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
												{REVIEW_RATINGS.map((rating, index) => (
													<Button
														key={rating}
														variant="outline"
														size="lg"
														className={cn('h-auto min-h-16 flex-col gap-0.5 rounded-[10px] py-2 transition-none active:scale-[0.98]', rating === 'good' && 'border-foreground ring-1 ring-foreground')}
														disabled={review.isPending}
														onClick={() => rate(rating)}
														aria-keyshortcuts={String(index + 1)}
													>
														<span>{ratingLabel(rating)}<kbd aria-hidden="true" className={cn(KBD, 'ml-2 hidden sm:inline-flex')}>{index + 1}</kbd></span>
														<span className="font-mono text-xs font-normal text-muted-foreground">{previewIntervalLabel(current.intervalDays, rating)}</span>
													</Button>
												))}
											</div>
											<p className="hidden text-center text-xs text-muted-foreground sm:block">{tr('Space or 3 for Good · the interval shows before you choose', 'Espaço ou 3 para Bom · o intervalo aparece antes de você escolher')}</p>
											{review.error && (
												<div role="alert" className="flex flex-col gap-3 rounded-lg border border-destructive/40 bg-card px-4 py-2.5 text-sm sm:flex-row sm:items-center sm:justify-between">
													<p className="min-w-0 flex-1 text-destructive">{tr('Could not save the rating. This card is still in the session; try again or pick another rating.', 'Não foi possível salvar a avaliação. O cartão ainda está nesta sessão; tente novamente ou escolha outra avaliação.')}</p>
													{review.variables && review.variables.card.cardId === current.cardId && (
														<Button ref={retryRef} type="button" variant="outline" size="sm" className="shrink-0 self-start sm:self-center" disabled={review.isPending} onClick={() => rate(review.variables!.rating)}>
															{tr('Try again', 'Tentar novamente')}
														</Button>
													)}
												</div>
											)}
										</div>
									)
								)}
							</>
						) : (
							<div className="flex flex-col gap-3.5 rounded-[14px] border border-border bg-card p-6 sm:p-8">
								<h1 className="font-reading text-[22px] font-medium">{practice ? tr('Session done', 'Sessão concluída') : tr('Session done', 'Revisão de hoje feita')}</h1>
								<div className="grid grid-cols-3 gap-3">
									<div><p className="font-mono text-[22px]">{done}</p><p className="text-xs text-muted-foreground">{done === 1 ? tr('card reviewed', 'cartão revisado') : tr('cards reviewed', 'cartões revisados')}</p></div>
									<div><p className="font-mono text-[22px]">{done > 0 ? Math.round(((done - missed) / done) * 100) : 0}%</p><p className="text-xs text-muted-foreground">{tr('correct', 'acertos')}</p></div>
									<div><p className="font-mono text-[22px]">{minutes} min</p><p className="text-xs text-muted-foreground">{tr('time', 'tempo')}</p></div>
								</div>
								{done > 0 && (
									<ul className="flex flex-wrap gap-x-5 gap-y-1 text-sm text-muted-foreground">
										{REVIEW_RATINGS.filter((rating) => tally[rating]).map((rating) => <li key={rating}>{ratingLabel(rating)} <span className="font-medium text-foreground tabular-nums">{tally[rating]}</span></li>)}
									</ul>
								)}
								{!practice && tomorrow > 0 && <p className="text-[13px] text-secondary-foreground">{tr('Tomorrow: ', 'Amanhã: ')}<span className="font-mono">{tomorrow}</span> {tomorrow === 1 ? tr('card.', 'cartão.') : tr('cards.', 'cartões.')}</p>}
								<div className="mt-3 flex flex-wrap gap-2">
									{lastLocation ? (
										<Link to={href('course', lastLocation.courseId, lastLocation.lesson.path, null).replace(/^#/, '')} className={cn(buttonVariants({ size: 'lg' }), 'max-w-full')}><span className="truncate">{tr(`Back to ${lastLocation.lesson.title}`, `Voltar para ${lastLocation.lesson.title}`)}</span></Link>
									) : (
										<Button size="lg" onClick={leave}>{tr('Back to the deck', 'Voltar ao baralho')}</Button>
									)}
									{!practice && missedCards.length > 0 && (
										<Button size="lg" variant="outline" onClick={() => startSession(missedCards, true)}>
											{tr(`Practice the ${missedCards.length} I missed`, `Praticar os ${missedCards.length} que errei`)}
										</Button>
									)}
									{cards.length > 0 && <Button size="lg" variant="outline" onClick={() => startSession(cards, true)}>{tr('Practice all cards', 'Praticar todos')}</Button>}
									{lastLocation && <Button size="lg" variant="ghost" onClick={leave}>{tr('Back to the deck', 'Voltar ao baralho')}</Button>}
								</div>
							</div>
						)}
					</div>
				</div>
			</div>
		);
	}

	return (
		<div className="space-y-8">
			<Link to="/review" className="inline-flex min-h-11 items-center gap-1.5 text-sm font-medium text-muted-foreground hover:text-foreground"><ArrowLeft className="size-4" aria-hidden="true" />{tr('All decks', 'Todos os baralhos')}</Link>
			<PageHeader icon={Layers} title={courseId === ALL ? tr('All due cards', 'Todos os cartões a vencer') : tr(`${title} cards`, `Cartões de ${title}`)} description={formatCount(cards.length, courseId === ALL ? tr('card across all courses.', 'cartão em todos os cursos.') : tr('card in this deck.', 'cartão neste baralho.'), courseId === ALL ? tr('cards across all courses.', 'cartões em todos os cursos.') : tr('cards in this deck.', 'cartões neste baralho.'))} />

			<Tabs defaultValue="study">
				<TabsList aria-label={tr('Deck sections', 'Seções do baralho')}>
					<TabsTrigger value="study">{tr('Study', 'Estudar')}</TabsTrigger>
					<TabsTrigger value="browse">{tr('Browse cards', 'Gerenciar cartões')} ({cards.length})</TabsTrigger>
				</TabsList>
				<TabsContent value="study" className="space-y-6 pt-5">
					{cards.length > 0 && <StageSummaryBar counts={stageCounts} />}
					<section aria-labelledby="due-heading" className="space-y-5 rounded-xl border border-[var(--study-rule)] bg-card p-5 sm:p-6">
						<div className="flex flex-wrap items-center justify-between gap-6">
							<div>
								<h2 id="due-heading" className="text-base font-semibold">{due.length === 0 ? tr('Nothing is due right now', 'Nada vence agora') : formatCount(due.length, tr('card is due', 'cartão vence agora'), tr('cards are due', 'cartões vencem agora'))}</h2>
								<p className="mt-1 text-sm text-muted-foreground">{due.length === 0 ? tr('Cards come back when they are due, or practice the whole deck anytime.', 'Os cartões voltam quando vencerem, ou pratique o baralho todo a qualquer hora.') : tr(`About ${Math.max(1, Math.round(due.length / 3))} min.`, `Cerca de ${Math.max(1, Math.round(due.length / 3))} min.`)}</p>
							</div>
							<div className="flex flex-wrap gap-2">
								{due.length > 0 && <Button size="lg" className="px-8" onClick={() => startSession(due, false)}>{tr('Start review', 'Começar revisão')}</Button>}
								{cards.length > 0 && <Button size="lg" variant={due.length === 0 ? 'default' : 'outline'} onClick={() => startSession(cards, true)}>{tr(`Practice all (${cards.length})`, `Praticar todos (${cards.length})`)}</Button>}
							</div>
						</div>
						{cards.length > 0 && (!allClozeOnly || clozeCards.length > 0) && (
							<div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--study-rule)] pt-4">
								{!allClozeOnly ? (
									<label className="inline-flex min-h-11 cursor-pointer items-center gap-2.5 text-sm font-medium text-foreground">
										<input
											type="checkbox"
											role="switch"
											aria-checked={reverse}
											checked={reverse}
											onChange={(event) => setReverse(event.target.checked)}
											className="peer sr-only"
										/>
										<span aria-hidden="true" className="relative inline-flex h-5 w-9 shrink-0 items-center rounded-full bg-border-strong/45 transition-colors duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] peer-checked:bg-primary">
											<span className={cn('size-3.5 translate-x-0.5 rounded-full bg-card shadow-xs transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)]', reverse && 'translate-x-[1.125rem]')} />
										</span>
										{tr('Reverse cards (Back → Front)', 'Inverter cartões (Verso → Frente)')}
									</label>
								) : <span />}
								{clozeCards.length > 0 && (
									<span className="text-xs text-muted-foreground tabular-nums">
										{formatCount(clozeCards.length, tr('Cloze card in deck', 'cartão Cloze neste baralho'), tr('Cloze cards in deck', 'cartões Cloze neste baralho'))}
									</span>
								)}
							</div>
						)}
					</section>
					<div className="flex flex-wrap items-center gap-2 border-t border-[var(--study-rule)] pt-4">
						{courseId !== GONE && courseId !== ALL && <Link to={`/course/${encodeURIComponent(courseId)}`} className={buttonVariants({ variant: 'outline', size: 'sm' })}>{tr('Open the course', 'Abrir o curso')}<ArrowUpRight aria-hidden="true" /></Link>}
						{deckAnkiUrl && (
							<a href={deckAnkiUrl} download={`${slug}-anki.tsv`} className={buttonVariants({ variant: 'outline', size: 'sm' })}>
								<Download className="size-4" aria-hidden="true" />{tr('Export Anki (.tsv)', 'Exportar Anki (.tsv)')}
							</a>
						)}
						{deckClozeUrl && (
							<a href={deckClozeUrl} download={`${slug}-cloze-anki.tsv`} className={buttonVariants({ variant: 'outline', size: 'sm' })}>
								<Download className="size-4" aria-hidden="true" />{tr('Export Anki Cloze (.tsv)', 'Exportar Anki Cloze (.tsv)')}
							</a>
						)}
						{deckMdUrl && (
							<a href={deckMdUrl} download={`${slug}.md`} className={buttonVariants({ variant: 'outline', size: 'sm' })}>
								<Download className="size-4" aria-hidden="true" />{tr('Export Markdown (.md)', 'Exportar Markdown (.md)')}
							</a>
						)}
					</div>
				</TabsContent>
				<TabsContent value="browse" className="space-y-4 pt-5">
					<div className="flex flex-wrap items-center justify-between gap-3">
						<div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
							<div role="search" className="relative min-w-0 basis-full sm:max-w-xs sm:flex-1">
								<Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
								<Input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder={tr('Search cards', 'Buscar cartões')} aria-label={tr('Search cards', 'Buscar cartões')} className="pl-9" />
							</div>
							<div role="group" aria-label={tr('Card filter', 'Filtro de cartões')} className="inline-flex max-w-full flex-wrap rounded-[var(--radius)] border border-[var(--study-rule)] bg-panel p-0.5">
								{([
									['all', tr('All', 'Todos')],
									['due', tr('Due', 'A vencer')],
									['scheduled', tr('Scheduled', 'Agendados')],
									['new', tr('New', 'Novos')],
									['mastered', tr('Mastered', 'Dominados')],
									['suspended', tr('Suspended', 'Suspensos')],
									['lapses', tr('Lapses', 'Lapsos')]
								] as const).map(([value, label]) => (
									<button key={value} type="button" aria-pressed={filter === value} onClick={() => setFilter(value)} className={cn('min-h-11 min-w-11 rounded-[calc(var(--radius)-2px)] px-2.5 text-xs font-medium transition-colors', filter === value ? 'bg-card font-semibold text-foreground shadow-2xs' : 'text-muted-foreground hover:text-foreground')}>{label}</button>
								))}
							</div>
						</div>
						{courseLessons.length > 0 && !creating && (
							<Button type="button" size="sm" onClick={() => { setEditing(null); setCreatePreviewRevealed(false); setCreating({ mediaId: courseLessons[0].mediaId, front: '', back: '' }); }}>
								<Plus className="size-4" aria-hidden="true" />{tr('New card', 'Novo cartão')}
							</Button>
						)}
					</div>
					{creating && courseLessons.length > 0 && (
						<form onSubmit={submitCreate} className="space-y-3 rounded-xl border border-[var(--study-rule)] bg-card p-4" aria-label={tr('New card', 'Novo cartão')}>
							{courseLessons.length > 1 && (
								<div className="space-y-1">
									<Label htmlFor="browse-create-lesson" className="text-xs text-muted-foreground">{tr('Lesson', 'Aula')}</Label>
									<select
										id="browse-create-lesson"
										value={creating.mediaId}
										onChange={(event) => setCreating({ ...creating, mediaId: event.target.value })}
										className="block h-11 max-w-xs truncate rounded-[var(--radius)] border border-input bg-background px-2.5 text-xs"
									>
										{courseLessons.map((lesson) => <option key={lesson.mediaId} value={lesson.mediaId}>{lesson.title}</option>)}
									</select>
								</div>
							)}
							<div className="space-y-1.5">
								<div className="flex flex-wrap items-center justify-between gap-2">
									<Label htmlFor="browse-create-front">{tr('Front', 'Frente')}</Label>
									<Button
										type="button"
										variant="outline"
										size="xs"
										onClick={() => applyClozeToField(createFrontRef, creating.front, (nextFront) => setCreating({ ...creating, front: nextFront }))}
										aria-keyshortcuts="Control+Shift+C"
									>
										{tr('Cloze', 'Cloze')} <span className="font-mono text-xs opacity-75">{'{{c1::…}}'}</span>
									</Button>
								</div>
								<textarea ref={createFrontRef} id="browse-create-front" rows={2} maxLength={4000} required value={creating.front} onChange={(event) => setCreating({ ...creating, front: event.target.value })} className="w-full rounded-lg border border-input bg-background p-2.5 text-sm" />
							</div>
							<div className="space-y-1.5">
								<Label htmlFor="browse-create-back">{tr('Back', 'Verso')}</Label>
								<textarea id="browse-create-back" rows={3} maxLength={4000} required={!hasCloze(creating.front)} value={creating.back} onChange={(event) => setCreating({ ...creating, back: event.target.value })} className="w-full rounded-lg border border-input bg-background p-2.5 text-sm" />
							</div>
							{creating.front.trim() && (hasCloze(creating.front) || /[*_`]/.test(creating.front)) && (
								<div className="space-y-1.5 rounded-lg border border-[var(--study-rule)] bg-panel/50 p-3 text-sm">
									<div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
										<span>{tr('Live preview', 'Pré-visualização')}</span>
										<Button type="button" variant="ghost" size="xs" onClick={() => setCreatePreviewRevealed((v) => !v)}>
											<Eye className="size-3.5" aria-hidden="true" />
											{createPreviewRevealed ? tr('Question view', 'Ver pergunta') : tr('Answer view', 'Ver resposta')}
										</Button>
									</div>
									<CardFace text={creating.front} revealed={createPreviewRevealed} className="font-medium" />
								</div>
							)}
							{createCard.error && <p role="alert" className="text-sm text-destructive">{createCard.error.message}</p>}
							<div className="flex justify-end gap-2">
								<Button type="button" variant="outline" size="sm" onClick={() => setCreating(null)}>{tr('Cancel', 'Cancelar')}</Button>
								<Button type="submit" size="sm" disabled={createCard.isPending || !creating.front.trim() || !resolvedCreateBack}>{createCard.isPending ? tr('Saving…', 'Salvando…') : tr('Save card', 'Salvar cartão')}</Button>
							</div>
						</form>
					)}
					{courseLessons.length > 0 && (
						<CardImportButton fixedCourse={{ title, lessons: courseLessons }} existingCards={cards} onImported={onSyncNow} />
					)}
					{(saveEdit.error || remove.error) && (
						<p role="alert" className="text-sm text-destructive">{saveEdit.error?.message || remove.error?.message}</p>
					)}
					{editing && (
						<form onSubmit={submitEdit} className="space-y-3 rounded-xl border bg-card p-4" aria-label={tr('Edit card', 'Editar cartão')}>
							<div className="space-y-1.5">
								<div className="flex flex-wrap items-center justify-between gap-2">
									<Label htmlFor="review-edit-front">{tr('Front', 'Frente')}</Label>
									<Button
										type="button"
										variant="outline"
										size="xs"
										onClick={() => applyClozeToField(browseFrontRef, editing.front, (nextFront) => setEditing({ ...editing, front: nextFront }))}
									>
										{tr('Cloze', 'Cloze')} <span className="font-mono text-xs opacity-75">{'{{c1::…}}'}</span>
									</Button>
								</div>
								<textarea ref={browseFrontRef} id="review-edit-front" rows={2} maxLength={4000} required value={editing.front} onChange={(event) => setEditing({ ...editing, front: event.target.value })} className="w-full rounded-lg border border-input bg-background p-2.5 text-sm" />
							</div>
							<div className="space-y-1.5">
								<Label htmlFor="review-edit-back">{tr('Back', 'Verso')}</Label>
								<textarea id="review-edit-back" rows={3} maxLength={4000} required value={editing.back} onChange={(event) => setEditing({ ...editing, back: event.target.value })} className="w-full rounded-lg border border-input bg-background p-2.5 text-sm" />
							</div>
							<div className="flex justify-end gap-2">
								<Button type="button" variant="outline" size="sm" onClick={() => setEditing(null)}>{tr('Cancel', 'Cancelar')}</Button>
								<Button type="submit" size="sm" disabled={saveEdit.isPending || !editing.front.trim() || !editing.back.trim()}>{saveEdit.isPending ? tr('Saving…', 'Salvando…') : tr('Save card', 'Salvar cartão')}</Button>
							</div>
						</form>
					)}
					{visibleCards.length === 0 ? (
						<p className="text-sm text-muted-foreground">{tr('No cards match this filter.', 'Nenhum cartão corresponde a este filtro.')}</p>
					) : (
						<ul className="divide-y divide-[var(--study-rule)] rounded-xl border border-[var(--study-rule)] bg-card">
							{visibleCards.map((card) => {
								const loc = lessonLocations.get(card.mediaId) ?? null;
								const isDue = card.nextDue <= now;
								const stage = cardStage(card, now);
								const isCloze = hasCloze(card.front);
								return (
									<li key={card.cardId} className="flex items-start gap-3 p-4">
										<div className="min-w-0 flex-1 space-y-2">
											<CardFace text={card.front} revealed className="font-medium text-foreground" />
											{shouldShowBack(card.front, card.back, false) && (
												<div className="border-l-2 border-[var(--study-rule)] pl-3">
													<CardFace text={card.back} revealed className="text-sm text-muted-foreground" />
												</div>
											)}
											<div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
												<span className="inline-flex items-center gap-1.5 font-medium text-foreground">
													<span aria-hidden="true" className={cn('size-2 rounded-full', STAGE_DOT_CLASS[stage])} />
													{stageLabel(stage)}
												</span>
												{card.suspended && (
													<span className="rounded bg-muted px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground">
														{tr('Suspended', 'Suspenso')}
													</span>
												)}
												{(card.lapses ?? 0) > 0 && (
													<span className="rounded bg-destructive/10 px-1.5 py-0.5 text-[11px] font-medium text-destructive tabular-nums">
														{tr(`${card.lapses} lapses`, `${card.lapses} lapsos`)}
													</span>
												)}
												{isCloze && (
													<span className="rounded bg-warning-tint px-1.5 py-0.5 text-[11px] font-medium text-warning">
														{tr('Cloze', 'Cloze')}
													</span>
												)}
												{card.intervalDays > 0 && (
													<span className="tabular-nums">{tr(`Interval: ${card.intervalDays}d`, `Intervalo: ${card.intervalDays}d`)}</span>
												)}
												{!card.suspended && (
													<span className={isDue ? 'font-medium text-primary' : undefined}>{isDue ? tr('Due now', 'Vence agora') : tr(`Due ${new Date(card.nextDue * 1000).toLocaleDateString(getLocale(), { dateStyle: 'medium' })}`, `Vence em ${new Date(card.nextDue * 1000).toLocaleDateString(getLocale(), { dateStyle: 'medium' })}`)}</span>
												)}
												{loc && <Link to={href('course', loc.courseId, loc.lesson.path, card.positionSeconds).replace(/^#/, '')} className="hover:text-foreground hover:underline">{loc.lesson.title}{card.positionSeconds !== null ? ` · ${formatDuration(card.positionSeconds)}` : ''}</Link>}
											</div>
										</div>
										{typeof transport.suspendFlashcard === 'function' && (
											<Button
												type="button"
												variant="ghost"
												size="icon"
												disabled={toggleSuspend.isPending}
												onClick={() => toggleSuspend.mutate({ cardId: card.cardId, suspended: !card.suspended })}
												title={card.suspended ? tr('Unsuspend card', 'Reativar cartão') : tr('Suspend card', 'Suspender cartão')}
												aria-label={card.suspended ? tr(`Unsuspend card: ${card.front}`, `Reativar cartão: ${card.front}`) : tr(`Suspend card: ${card.front}`, `Suspender cartão: ${card.front}`)}
											>
												{card.suspended ? <Play className="size-4" aria-hidden="true" /> : <Pause className="size-4" aria-hidden="true" />}
											</Button>
										)}
										{typeof transport.resetFlashcard === 'function' && (card.intervalDays > 0 || (card.lapses ?? 0) > 0) && (
											<Button
												type="button"
												variant="ghost"
												size="icon"
												disabled={resetCard.isPending}
												onClick={() => resetCard.mutate(card.cardId)}
												title={tr('Reset schedule', 'Resetar agenda')}
												aria-label={tr(`Reset schedule: ${card.front}`, `Resetar agenda: ${card.front}`)}
											>
												<RotateCcw className="size-4" aria-hidden="true" />
											</Button>
										)}
										<Button type="button" variant="ghost" size="icon" onClick={() => setEditing({ cardId: card.cardId, front: card.front, back: card.back })} aria-label={tr(`Edit card: ${card.front}`, `Editar cartão: ${card.front}`)}><Pencil className="size-4" aria-hidden="true" /></Button>
										<Button type="button" variant="ghost" size="icon" disabled={remove.isPending} onClick={() => setDeleting(card)} aria-label={tr(`Delete card: ${card.front}`, `Excluir cartão: ${card.front}`)}><Trash2 className="size-4" aria-hidden="true" /></Button>
									</li>
								);
							})}
						</ul>
					)}
				</TabsContent>
			</Tabs>
			<ConfirmDelete
				open={deleting !== null}
				onOpenChange={(open) => !open && setDeleting(null)}
				title={tr('Delete this card?', 'Excluir este cartão?')}
				description={tr('The card is removed for good. The lesson and your progress stay as they are.', 'O cartão será removido para sempre. A aula e o progresso continuam como estão.')}
				label={tr('Delete card', 'Excluir cartão')}
				pending={remove.isPending}
				onConfirm={() => { if (deleting) remove.mutate(deleting.cardId); }}
			/>
		</div>
	);
}

/** What the card has been through, as the sheet's footer: how many times it was seen and how the last review went. */
function SeenFooter({ cardId, nextDue, now }: { cardId: string; nextDue: number; now: number }) {
	const history = useQuery({ queryKey: ['flashcard-reviews', cardId], queryFn: () => transport.listFlashcardReviews(cardId, 8) });
	const date = (seconds: number) => new Date(seconds * 1000).toLocaleDateString(getLocale(), { dateStyle: 'medium' });

	if (history.isPending) return <p role="status" className="text-xs text-muted-foreground">{tr('Loading review history…', 'Carregando histórico de revisões…')}</p>;
	if (history.error) return <p role="alert" className="text-xs text-destructive">{history.error.message}</p>;
	const last = history.data?.items[0];
	const total = history.data?.total ?? 0;
	if (total === 0 || !last) return <p className="text-xs text-muted-foreground">{tr('This card has not been reviewed yet.', 'Este cartão ainda não foi revisado.')}</p>;

	return (
		<p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
			<span>{total === 1 ? tr('Seen 1 time', 'Visto 1 vez') : tr(`Seen ${total} times`, `Visto ${total} vezes`)}</span>
			<span aria-hidden="true">·</span>
			<span>{tr(`last time ${date(last.reviewedAt)}, rated ${ratingLabel(last.rating)}`, `última vez em ${date(last.reviewedAt)}, nota ${ratingLabel(last.rating)}`)}</span>
			<span aria-hidden="true">·</span>
			<span>{nextDue <= now ? tr('due now', 'vence agora') : tr(`next ${date(nextDue)}`, `próxima ${date(nextDue)}`)}</span>
		</p>
	);
}
