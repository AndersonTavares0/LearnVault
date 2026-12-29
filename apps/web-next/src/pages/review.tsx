import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ChevronLeft, CircleHelp, Layers, MoreHorizontal, Play, Undo2 } from 'lucide-react';
import { useEffect, useMemo, useReducer, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router';
import { useCatalog, useDueFlashcardCount, useFlashcards, useNotes } from '@/app/data';
import { PageHeader } from '@/app/shell';
import { CardExportDialog } from '@/components/card-export-dialog';
import { CardFace } from '@/components/card-face';
import { CardFields } from '@/components/card-fields';
import { CardImportButton, CardImportDialog, type CourseOption } from '@/components/card-import';
import { CardTable, STAGE_CHIP, stageName } from '@/components/card-table';
import { CoursePicker, GONE, nextLabel, type DeckStats } from '@/components/course-picker';
import { EmptyState, ResumeOrBrowse } from '@/components/empty-state';
import { Markdown } from '@/components/markdown';
import { OptionSelect } from '@/components/option-select';
import { useDraft } from '@/components/player/study-drafts';
import { QueryFailure } from '@/components/query-failure';
import { Button, buttonVariants } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Label } from '@/components/ui/label';
import { showToast } from '@/components/ui/toaster';
import { useLocale } from '@/hooks/use-locale';
import { REVIEW_BATCH_SIZE, REVIEW_RATINGS, aboutReviewTime, cardStage, extractClozeAnswers, hasCloze, previewIntervalLabel, ratingLabel, upcomingDueByDay } from '@/lib/cards';
import { formatCount } from '@/lib/catalog';
import { getLocale, tr } from '@/lib/i18n';
import { formatDuration, studySyncSupported } from '@/lib/player';
import { reviewSessionActive } from '@/lib/review-session';
import { findCourse, href, indexLessonLocations, type LessonLocation } from '@/lib/router';
import { transport, type CatalogNode, type Flashcard, type ReviewRating } from '@/lib/transport';
import { deleteWithUndo } from '@/lib/undo';
import { cn } from '@/lib/utils';

/** A key cap: a small bordered box with a thicker bottom edge. */
const KBD = 'inline-flex h-5 min-w-5 items-center justify-center rounded-sm border border-b-2 border-border-strong bg-card px-1.5 font-mono text-2xs font-medium text-secondary-foreground';

const nowMs = () => Date.now();
const nowSeconds = () => Math.floor(Date.now() / 1000);
const CARDS = ['flashcards', 'all'] as const;
/** The review deck that queues every due card, across courses. */
const ALL = '__all';
const NO_CARD_EDIT: { front: string; back: string } | null = null;
type NewCardDraft = { mediaId: string; front: string; back: string };
const NO_NEW_CARD: NewCardDraft | null = null;

type CardStage = ReturnType<typeof cardStage>;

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
	const cards = useFlashcards('all');
	const [rawNow, setNow] = useState(nowSeconds);
	const [clockFloor, setClockFloor] = useState(0);
	const [importOpen, setImportOpen] = useState(false);
	const [hubExportOpen, setHubExportOpen] = useState(false);

	const all = useMemo(() => cards.data ?? [], [cards.data]);
	const now = useMemo(() => {
		let max = Math.max(rawNow, clockFloor);
		for (const card of all) if (card.createdAt > max) max = card.createdAt;
		return max;
	}, [rawNow, clockFloor, all]);
	const dueCount = useDueFlashcardCount(true, now);
	const syncNow = (minSeconds?: number) => {
		setNow(nowSeconds());
		if (minSeconds !== undefined) setClockFloor((prev) => Math.max(prev, minSeconds));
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
			deck.next = soonestDue(list, now);
		}
		return map;
	}, [all, lessonLocations, now]);

	// The shell keeps the scroll while only the query changes; a deck starts at its top.
	useEffect(() => { document.getElementById('main')?.scrollTo?.(0, 0); }, [courseId]);

	const coursesWithLessons = useMemo(() => collectCoursesWithLessons(catalog.data?.nodes ?? []), [catalog.data]);

	if (!studySyncSupported) return <PageHeader title={tr('Review', 'Revisão')} description={tr('Study tracking is off on this server.', 'O acompanhamento de estudo está desligado neste servidor.')} />;
	if (cards.isPending || catalog.isPending) return <ReviewSkeleton />;
	if ((cards.isError && !cards.data) || (catalog.isError && !catalog.data)) {
		const failed = cards.isError && !cards.data ? cards : catalog;
		return <QueryFailure page message={tr('Could not load your review cards.', 'Não foi possível carregar seus cartões de revisão.')} retry={() => void failed.refetch()} />;
	}
	const fetching = cards.fetchStatus === 'fetching';
	const importDialog = coursesWithLessons.length > 0 && <CardImportDialog open={importOpen} onOpenChange={setImportOpen} courses={coursesWithLessons} existingCards={all} onImported={syncNow} />;
	if (courseId === ALL) return <Deck key={ALL} allCards={all} courseId={ALL} title={tr('All courses', 'Todos os cursos')} cards={all} now={now} fetching={fetching} lessonLocations={lessonLocations} onSyncNow={syncNow} />;
	if (courseId) {
		const title = courseId === GONE ? tr('Lessons no longer in the library', 'Aulas que não estão mais na biblioteca') : (catalog.data?.nodes ?? []).find((node) => node.courseId === courseId)?.title ?? courseId;
		return <Deck key={courseId} allCards={all} courseId={courseId} title={title} cards={all.filter((card) => courseOf(card) === courseId)} now={now} fetching={fetching} lessonLocations={lessonLocations} onSyncNow={syncNow} />;
	}
	if (all.length === 0) {
		// The import dialog keeps its place in both returns: the first imported card must not close it.
		return (
			<>
				<div>
				<PageHeader title={tr('Review', 'Revisão')} />
				<EmptyState
					icon={Layers}
					title={tr('No cards yet', 'Nenhum cartão ainda')}
					actions={
						<>
							<ResumeOrBrowse />
							{coursesWithLessons.length > 0 && <Button variant="outline" aria-haspopup="dialog" onClick={() => setImportOpen(true)}>{tr('Import from Anki', 'Importar do Anki')}</Button>}
						</>
					}
				>
					{tr('Create a card in any lesson’s Cards tab. When a card is due, you can review it here.', 'Crie um cartão na aba Cartões de qualquer aula. Quando chegar a hora de revisar, ele aparecerá aqui.')}
				</EmptyState>
				</div>
				{importDialog}
			</>
		);
	}
	// The server count matches the queue; the deck sum is the offline/failed fallback.
	const due = dueCount.data !== undefined ? dueCount.data : [...decks.values()].reduce((sum, deck) => sum + deck.due, 0);
	const dueDecks = [...decks.values()].filter((deck) => deck.due > 0).length || 1;
	const nextDue = soonestDue(all, now);
	return (
		<>
		<div className="flex flex-col gap-8">
			<div className="flex flex-col gap-5">
				<PageHeader
					className="mb-0"
					title={tr('Review', 'Revisão')}
					actions={(
						<>
							{coursesWithLessons.length > 0 && <Button type="button" variant="outline" size="sm" aria-haspopup="dialog" onClick={() => setImportOpen(true)}>{tr('Import', 'Importar')}</Button>}
							<Button type="button" variant="outline" size="sm" aria-haspopup="dialog" onClick={() => setHubExportOpen(true)}>{tr('Export', 'Exportar')}</Button>
						</>
					)}
				/>
				{due > 0 ? (
					due > REVIEW_BATCH_SIZE ? (
						<DuePanel due={due} detail={`${formatCount(dueDecks, tr('deck', 'baralho'), tr('decks', 'baralhos'))}, ${aboutReviewTime(REVIEW_BATCH_SIZE)}, ${tr('oldest first', 'os mais antigos primeiro')}`}>
							<Link to={`/review?course=${ALL}&start=1&limit=${REVIEW_BATCH_SIZE}`} className={buttonVariants({ size: 'lg' })}>{tr(`Review ${REVIEW_BATCH_SIZE} cards`, `Revisar ${REVIEW_BATCH_SIZE} cartões`)}</Link>
							<Link to={`/review?course=${ALL}&start=1`} className={buttonVariants({ variant: 'outline', size: 'lg' })}>{tr(`All ${due}`, `Todos os ${due}`)}</Link>
						</DuePanel>
					) : (
						<DuePanel due={due} detail={`${formatCount(dueDecks, tr('deck', 'baralho'), tr('decks', 'baralhos'))}, ${aboutReviewTime(due)}`}>
							<Link to={`/review?course=${ALL}&start=1`} className={buttonVariants({ size: 'lg' })}>{tr(`Review all ${due}`, due === 1 ? 'Revisar agora' : `Revisar os ${due}`)}</Link>
						</DuePanel>
					)
				) : (
					<DuePanel due={0} detail={`${nextDue ? tr(`The next one is due ${nextLabel({ due: 0, next: nextDue }, now)}. `, `O próximo vence ${nextLabel({ due: 0, next: nextDue }, now)}. `) : ''}${tr('You can practice without affecting the intervals.', 'Você pode praticar sem afetar os intervalos.')}`}>
						<ResumeOrBrowse />
						<Link to={`/review?course=${ALL}&practice=1`} className={buttonVariants({ variant: 'outline' })}>{tr('Practice all decks', 'Praticar todos os baralhos')}</Link>
					</DuePanel>
				)}
			</div>
			<CardExportDialog open={hubExportOpen} onOpenChange={setHubExportOpen} cards={all} catalog={catalog.data ?? null} now={now} />
			<CoursePicker stats={decks} now={now} to={(id, mode) => `/review?course=${encodeURIComponent(id)}${mode ? `&${mode}=1` : ''}`} />
			<ComingUp cards={all} now={now} />
			<CardTable cards={all} now={now} lessonLocations={lessonLocations} />
		</div>
		{importDialog}
		</>
	);
}

const soonestDue = (cards: Flashcard[], now: number) => cards.reduce<number | null>((soonest, card) => (!card.suspended && card.nextDue > now && (soonest === null || card.nextDue < soonest) ? card.nextDue : soonest), null);

/** Seven-day forecast under Decks; hidden when nothing is due over the coming week. */
function ComingUp({ cards, now }: { cards: Flashcard[]; now: number }) {
	const days = useMemo(() => upcomingDueByDay(cards, now, getLocale()), [cards, now]);
	const total = days.reduce((sum, day) => sum + day.count, 0);
	if (total === 0) return null;
	const peak = Math.max(1, ...days.map((day) => day.count));
	const summary = days.map((day) => `${day.label}: ${day.count}`).join(', ');
	return (
		<section aria-labelledby="coming-up-heading" className="flex flex-col gap-3">
			<h2 id="coming-up-heading" className="text-base font-semibold">{tr('Coming up', 'Próximos dias')}</h2>
			<p className="sr-only">{tr(`Cards due in the next 7 days: ${summary}.`, `Cartões previstos nos próximos 7 dias: ${summary}.`)}</p>
			<div aria-hidden="true" className="grid grid-cols-7 gap-2 border-y border-[var(--study-rule)] py-4">
				{days.map((day) => (
					<div key={day.key} className="flex flex-col items-center gap-1.5">
						<span className={cn('text-sm font-medium', day.count === 0 ? 'text-muted-foreground' : day.isToday ? 'text-due-text' : 'text-foreground')}>{day.count}</span>
						<div className="flex h-10 items-end">
							<span
								className={cn('w-1 rounded-full', day.count === 0 ? 'bg-[var(--segment)]' : day.isToday ? 'bg-due' : 'bg-foreground')}
								style={{ height: `${day.count === 0 ? 4 : Math.max(6, Math.round((day.count / peak) * 40))}px` }}
							/>
						</div>
						<span className="text-xs text-muted-foreground">{day.label}</span>
					</div>
				))}
			</div>
		</section>
	);
}

/** What is waiting today and the one button that starts it; calm when nothing is. */
function DuePanel({ due, detail, children }: { due: number; detail: string; children: ReactNode }) {
	return (
		<section aria-labelledby="due-heading" className={cn('flex flex-wrap items-center justify-between gap-x-6 gap-y-4 rounded-[var(--radius-xl)] p-5', due > 0 ? 'bg-due-soft text-due-text' : 'bg-[var(--sheet-soft)]')}>
			<div className="min-w-0">
				<h2 id="due-heading" className="text-xl font-semibold">{due > 0 ? formatCount(due, tr('card due', 'cartão para hoje'), tr('cards due', 'cartões para hoje')) : tr('Nothing due right now', 'Nada para revisar agora')}</h2>
				<p className={cn('mt-0.5 text-sm', due === 0 && 'text-muted-foreground')}>{detail}</p>
			</div>
			<div className="flex flex-wrap gap-2 max-sm:w-full max-sm:flex-col">{children}</div>
		</section>
	);
}

/** The shape of the hub: title, due panel, decks. */
function ReviewSkeleton() {
	const bar = 'rounded-md bg-[var(--segment)]';
	return (
		<div role="status">
			<span className="sr-only">{tr('Loading cards…', 'Carregando cartões…')}</span>
			<div aria-hidden="true" className="flex flex-col gap-6 motion-safe:animate-pulse">
				<div className={cn(bar, 'h-9 w-40')} />
				<div className={cn(bar, 'h-24 rounded-[var(--radius-xl)]')} />
				{Array.from({ length: 5 }, (_, index) => <div key={index} className={cn(bar, 'h-9 w-2/3')} />)}
			</div>
		</div>
	);
}

/** One deck: due SRS review, cram/practice mode, and card browser/editor. */
function Deck({ allCards, courseId, title, cards, now, fetching = false, lessonLocations, onSyncNow }: { allCards: Flashcard[]; courseId: string; title: string; cards: Flashcard[]; now: number; fetching?: boolean; lessonLocations: ReadonlyMap<string, LessonLocation>; onSyncNow?: (minSeconds?: number) => void }) {
	const client = useQueryClient();
	const catalog = useCatalog();
	const navigate = useNavigate();
	const active = useMemo(() => cards.filter((card) => !card.suspended), [cards]);
	const due = useMemo(() => cards.filter((card) => !card.suspended && card.nextDue <= now).sort((a, b) => a.nextDue - b.nextDue || a.createdAt - b.createdAt), [cards, now]);
	// The session works through the queued cards when it started, so its count stays put.
	const [params] = useSearchParams();
	const wantsAutoStart = Boolean(params.get('start') || params.get('practice'));
	const limitParam = Number(params.get('limit'));
	const batchLimit = Number.isFinite(limitParam) && limitParam > 0 ? limitParam : null;
	// `?start=1` queues what is due (oldest first, optionally capped by `limit`); `?practice=1` queues every active card without touching the schedule.
	const autoStart = params.get('start') && due.length > 0 ? 'review' : params.get('practice') && active.length > 0 ? 'practice' : null;
	const autoList = autoStart === 'review' ? (batchLimit ? due.slice(0, batchLimit) : due) : active;
	const [autoStarted, setAutoStarted] = useState(() => !wantsAutoStart || !fetching);
	const [queue, setQueue] = useState<string[] | null>(() => (!fetching && autoStart ? autoList.map((card) => card.cardId) : null));
	const [initialCount, setInitialCount] = useState<number>(() => (!fetching && autoStart ? autoList.length : 0));
	const [tally, setTally] = useState<Partial<Record<ReviewRating, number>>>({});
	const [missedIds, setMissedIds] = useState<string[]>([]);
	const [undoStack, setUndoStack] = useState<{ card: Flashcard; rating: ReviewRating; previousDone: number; queuedAgain: boolean; sentToServer: boolean }[]>([]);
	const [practice, setPractice] = useState(!fetching && autoStart === 'practice');
	const [reverse, setReverse] = useState(false);
	const [done, setDone] = useState(0);
	const [startedAt, setStartedAt] = useState(nowMs);
	// Hold auto-start while cached cards are refreshing, but never block when offline (paused) or on error (idle).
	if (!autoStarted && !fetching) {
		setAutoStarted(true);
		if (autoStart) {
			setPractice(autoStart === 'practice');
			setQueue(autoList.map((card) => card.cardId));
			setInitialCount(autoList.length);
		}
	}
	const [endedAt, setEndedAt] = useState<number | null>(null);
	const notes = useNotes();
	const [revealed, setRevealed] = useState(false);
	const [showShortcuts, setShowShortcuts] = useState(false);
	const [editingCardId, setEditingCardId] = useState<string | null>(null);
	const [newCardLesson, setNewCardLesson] = useState<string | null>(null);
	const [newCardDraft, setNewCardDraft] = useDraft<NewCardDraft | null>(`new-card:${courseId}`, NO_NEW_CARD);
	const [localGradeNotice, setLocalGradeNotice] = useState('');
	const [exporting, setExporting] = useState(false);
	const courseLessons = useMemo(() => {
		if (courseId === ALL || courseId === GONE) return [];
		const course = findCourse(catalog.data ?? null, courseId);
		return course ? collectCourseLessons(course.children) : [];
	}, [catalog.data, courseId]);

	// A card deleted elsewhere while the session runs is skipped instead of ending the session early.
	const live = useMemo(() => (queue ?? []).filter((id) => cards.some((card) => card.cardId === id)), [queue, cards]);
	const current = queue && done < live.length ? cards.find((card) => card.cardId === live[done]) ?? null : null;
	const [editDraft, setEditDraft] = useDraft<{ front: string; back: string } | null>(current ? `card-edit:${current.cardId}` : 'card-edit:__none', NO_CARD_EDIT);
	const sessionEditing = current && (editingCardId === current.cardId || editDraft !== null)
		? { cardId: current.cardId, front: editDraft?.front ?? current.front, back: editDraft?.back ?? current.back }
		: null;
	const updateSessionEdit = (text: { front: string; back: string }) => {
		if (!current) return;
		setEditDraft(text.front === current.front && text.back === current.back ? NO_CARD_EDIT : { front: text.front, back: text.back });
	};

	const wrapper = useRef<HTMLDivElement>(null);
	// Focus moves once the change is on screen: Show answer takes the focus as it appears, so an earlier call would lose it.
	const [focusRequest, focusSession] = useReducer((count: number) => count + 1, 0);
	useEffect(() => {
		if (focusRequest === 0) return;
		const frame = requestAnimationFrame(() => wrapper.current?.focus());
		return () => cancelAnimationFrame(frame);
	}, [focusRequest]);
	const startEditing = () => { if (current) setEditingCardId(current.cardId); };
	const stopEditing = () => { setEditDraft(NO_CARD_EDIT); setEditingCardId(null); focusSession(); };
	/** Takes a card out of the queue. A practiced card can also sit behind, so the position moves back with it. */
	const dropFromSession = (cardId: string) => {
		const behind = (queue ?? []).slice(0, done).filter((id) => id === cardId).length;
		const beforeInitial = (queue ?? []).slice(0, initialCount).filter((id) => id === cardId).length;
		setQueue((q) => (q ? q.filter((id) => id !== cardId) : q));
		if (behind > 0) {
			setDone((value) => Math.max(0, value - behind));
			setUndoStack([]);
		} else {
			setUndoStack((stack) => stack.filter((entry) => entry.card.cardId !== cardId));
		}
		if (beforeInitial > 0) setInitialCount((value) => Math.max(0, value - beforeInitial));
		setMissedIds((ids) => ids.filter((id) => id !== cardId));
		setRevealed(false);
		setEditDraft(NO_CARD_EDIT);
		setEditingCardId(null);
		focusSession();
	};
	const retryRef = useRef<HTMLButtonElement>(null);
	const review = useMutation({
		mutationFn: ({ card, rating }: { card: Flashcard; rating: ReviewRating; prevDone: number }) => transport.reviewFlashcard(card.cardId, rating),
		onSuccess: (card, { card: prevCard, rating, prevDone }) => {
			setTally((value) => ({ ...value, [rating]: (value[rating] ?? 0) + 1 }));
			const queuedAgain = rating === 'again';
			if (queuedAgain) {
				setMissedIds((ids) => (ids.includes(card.cardId) ? ids : [...ids, card.cardId]));
				setQueue((q) => (q ? [...q, card.cardId] : q));
			} else {
				setMissedIds((ids) => ids.filter((id) => id !== card.cardId));
			}
			setUndoStack((stack) => [...stack, { card: prevCard, rating, previousDone: prevDone, queuedAgain, sentToServer: true }]);
			client.setQueryData<Flashcard[]>(CARDS, (list = []) => list.map((item) => (item.cardId === card.cardId ? card : item)));
			void client.invalidateQueries({ queryKey: ['flashcards', 'due'] });
			void client.invalidateQueries({ queryKey: ['flashcard-reviews', card.cardId] });
			void client.invalidateQueries({ queryKey: ['flashcards', 'stats'] });
			setRevealed(false);
			setEditDraft(NO_CARD_EDIT);
			setEditingCardId(null);
			setDone((value) => value + 1);
			setEndedAt(nowMs());
		}
	});
	// An effect, because the retry button exists only once the failure is on screen.
	useEffect(() => { if (review.isError) retryRef.current?.focus(); }, [review.isError]);
	const undoReview = useMutation({
		mutationFn: async (entry: { card: Flashcard; rating: ReviewRating; previousDone: number; queuedAgain: boolean; sentToServer: boolean }) => {
			if (!entry.sentToServer || !transport.undoFlashcardReview) return entry.card;
			return transport.undoFlashcardReview(entry.card.cardId);
		},
		onSuccess: (restored, entry) => {
			if (entry.sentToServer) {
				client.setQueryData<Flashcard[]>(CARDS, (list = []) => list.map((item) => (item.cardId === restored.cardId ? restored : item)));
				void client.invalidateQueries({ queryKey: ['flashcards', 'due'] });
				void client.invalidateQueries({ queryKey: ['flashcard-reviews', restored.cardId] });
				void client.invalidateQueries({ queryKey: ['flashcards', 'stats'] });
			}
			if (entry.queuedAgain) {
				setQueue((q) => (q && q.length > 0 ? q.slice(0, -1) : q));
			}
			setUndoStack((stack) => stack.slice(0, -1));
			if (practice || entry.sentToServer) {
				setTally((value) => {
					const next = { ...value };
					const count = next[entry.rating] ?? 0;
					if (count <= 1) delete next[entry.rating];
					else next[entry.rating] = count - 1;
					return next;
				});
			}
			if (entry.rating === 'again' && entry.sentToServer) {
				setMissedIds((ids) => ids.filter((id) => id !== entry.card.cardId));
			}
			setEditDraft(NO_CARD_EDIT);
			setEditingCardId(null);
			setRevealed(false);
			setDone(entry.previousDone);
			setLocalGradeNotice('');
			focusSession();
		}
	});
	const resetCard = useMutation({
		mutationFn: (cardId: string) => transport.resetFlashcard!(cardId),
		onSuccess: (updated) => {
			client.setQueryData<Flashcard[]>(CARDS, (list = []) => list.map((item) => (item.cardId === updated.cardId ? updated : item)));
			onSyncNow?.(updated.nextDue);
			void client.invalidateQueries({ queryKey: ['flashcards', 'due'] });
			void client.invalidateQueries({ queryKey: ['flashcard-reviews', updated.cardId] });
			void client.invalidateQueries({ queryKey: ['flashcards', 'stats'] });
		}
	});
	const saveEdit = useMutation({
		mutationFn: ({ cardId, front, back }: { cardId: string; front: string; back: string }) => transport.updateFlashcard(cardId, front, back),
		onSuccess: (updated) => {
			client.setQueryData<Flashcard[]>(CARDS, (list = []) => list.map((item) => (item.cardId === updated.cardId ? updated : item)));
			stopEditing();
		}
	});
	const deleteSessionCard = (card: Flashcard) => {
		const { cardId, mediaId } = card;
		dropFromSession(cardId);
		deleteWithUndo({
			ids: [cardId],
			text: tr('Card deleted', 'Cartão excluído'),
			failureText: tr('Could not delete the card. It is back in the list.', 'Não foi possível excluir o cartão. Ele voltou para a lista.'),
			commit: async (options) => {
				await (options?.unloading ? transport.deleteFlashcard(cardId, { keepalive: true }) : transport.deleteFlashcard(cardId));
				client.setQueryData<Flashcard[]>(CARDS, (list = []) => list.filter((item) => item.cardId !== cardId));
				client.setQueryData<Flashcard[]>(['flashcards', mediaId], (list) => list?.filter((item) => item.cardId !== cardId));
				if (!card.suspended && card.nextDue <= now) {
					client.setQueryData<number>(['flashcards', 'due'], (prev) => (prev === undefined ? prev : Math.max(0, prev - 1)));
				}
				void client.invalidateQueries({ queryKey: ['flashcards', 'due'] });
				void client.invalidateQueries({ queryKey: ['search'] });
			}
		});
	};
	const suspendSessionCard = useMutation({
		mutationFn: (cardId: string) => transport.suspendFlashcard!(cardId, true),
		onSuccess: (updated) => {
			client.setQueryData<Flashcard[]>(CARDS, (list = []) => list.map((item) => (item.cardId === updated.cardId ? updated : item)));
			dropFromSession(updated.cardId);
			void client.invalidateQueries({ queryKey: ['flashcards', 'due'] });
		}
	});

	// The button that was focused disappears when the answer shows or the last card is graded, so focus moves to the session itself and 1-4 keep working.
	const finished = !current;
	useEffect(() => { if (revealed || finished) wrapper.current?.focus(); }, [revealed, finished]);
	// While a session runs the shell hides the rail and the top bar (Review board).
	const inSession = queue !== null;
	useEffect(() => {
		reviewSessionActive.set(inSession);
		return () => reviewSessionActive.set(false);
	}, [inSession]);
	const location = current ? (lessonLocations.get(current.mediaId) ?? null) : null;
	const leave = () => {
		const savedCount = Object.values(tally).reduce((sum, n) => sum + (n ?? 0), 0);
		const remaining = Math.max(0, live.length - done);
		if (!practice && current && savedCount > 0 && remaining > 0) {
			showToast({
				text: tr(
					`${formatCount(savedCount, 'card', 'cards')} saved. ${remaining} left for later.`,
					`${formatCount(savedCount, 'cartão salvo', 'cartões salvos')}. ${remaining === 1 ? '1 ficou para depois.' : `${remaining} ficaram para depois.`}`
				)
			});
		}
		review.reset();
		undoReview.reset();
		setQueue(null);
		setInitialCount(0);
		setPractice(false);
		setDone(0);
		setRevealed(false);
		setTally({});
		setMissedIds([]);
		setUndoStack([]);
		setLocalGradeNotice('');
		setEditDraft(NO_CARD_EDIT);
		setEditingCardId(null);
		// Drops start/practice from the address, so a reload does not start the session again.
		void navigate(courseId === ALL ? '/review' : `/review?course=${encodeURIComponent(courseId)}`, { replace: true });
	};
	const startSession = (list: Flashcard[], isPractice: boolean) => {
		onSyncNow?.();
		review.reset();
		undoReview.reset();
		setPractice(isPractice);
		setQueue(list.map((card) => card.cardId));
		setInitialCount(list.length);
		setStartedAt(nowMs());
		setEndedAt(null);
		setDone(0);
		setRevealed(false);
		setTally({});
		setMissedIds([]);
		setUndoStack([]);
		setLocalGradeNotice('');
		setEditDraft(NO_CARD_EDIT);
		setEditingCardId(null);
	};
	const lastUndo = undoStack.at(-1) ?? null;
	const canUndo = Boolean(lastUndo) && !review.isPending && !undoReview.isPending && (!lastUndo!.sentToServer || typeof transport.undoFlashcardReview === 'function');
	const handleUndo = () => {
		if (!lastUndo || review.isPending || undoReview.isPending) return;
		if (lastUndo.sentToServer && typeof transport.undoFlashcardReview !== 'function') return;
		undoReview.mutate(lastUndo);
	};
	const rate = (rating: ReviewRating) => {
		if (!current || review.isPending || undoReview.isPending || sessionEditing) return;
		undoReview.reset();
		suspendSessionCard.reset();
		resetCard.reset();
		setLocalGradeNotice('');
		if (practice) {
			const queuedAgain = rating === 'again';
			if (queuedAgain) setQueue((q) => (q ? [...q, current.cardId] : q));
			setUndoStack((stack) => [...stack, { card: current, rating, previousDone: done, queuedAgain, sentToServer: false }]);
			setTally((value) => ({ ...value, [rating]: (value[rating] ?? 0) + 1 }));
			setRevealed(false);
			setDone((value) => value + 1);
			setEndedAt(nowMs());
			return;
		}
		// Core ignores Good/Hard/Easy before nextDue (and would double-increment lapses on Again), so re-review before nextDue stays local practice.
		if (current.nextDue > now) {
			const queuedAgain = rating === 'again';
			if (queuedAgain) setQueue((q) => (q ? [...q, current.cardId] : q));
			setUndoStack((stack) => [...stack, { card: current, rating, previousDone: done, queuedAgain, sentToServer: false }]);
			setLocalGradeNotice(tr('Practiced locally — this grade was not sent because the card is not due yet.', 'Praticado localmente — esta avaliação não foi enviada porque o cartão ainda não venceu.'));
			setRevealed(false);
			setDone((value) => value + 1);
			setEndedAt(nowMs());
			return;
		}
		review.mutate({ card: current, rating, prevDone: done });
	};
	const onKeyDown = (event: KeyboardEvent) => {
		const targetEl = event.target as HTMLElement | null;
		// Portal menus and dialogs bubble through React; ignore keys pressed outside the session DOM.
		if (!targetEl || !wrapper.current?.contains(targetEl)) return;
		const inField = Boolean(targetEl.closest('input, textarea, select'));
		if (sessionEditing) {
			if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
				event.preventDefault();
				if (sessionEditing.front.trim() && sessionEditing.back.trim() && !saveEdit.isPending) {
					saveEdit.mutate({ cardId: sessionEditing.cardId, front: sessionEditing.front.trim(), back: sessionEditing.back.trim() });
				}
				return;
			}
			if (event.key === 'Escape') {
				event.preventDefault();
				stopEditing();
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
			startEditing();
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
		const showBack = current ? shouldShowBack(current.front, current.back, effectiveReverse) : false;
		// The counters are what is still ahead. shortcut: there is no learning-step data, so a due card with an interval under a week counts as "learning".
		const ahead = live.slice(done).map((id) => cards.find((card) => card.cardId === id)).filter((card): card is Flashcard => Boolean(card));
		const aheadNew = ahead.filter((card) => cardStage(card, now) === 'new').length;
		const aheadLearning = ahead.filter((card) => cardStage(card, now) !== 'new' && card.intervalDays < 7).length;
		const deckTitle = courseId === ALL ? tr('All decks', 'Todos os baralhos') : title;
		const rawNote = current ? (notes.data ?? []).filter((note) => note.mediaId === current.mediaId && note.content.trim()).sort((a, b) => Math.abs(a.positionSeconds - (current.positionSeconds ?? 0)) - Math.abs(b.positionSeconds - (current.positionSeconds ?? 0)) || b.updatedAt - a.updatedAt)[0] : undefined;
		const lessonNote = rawNote && current && rawNote.content.trim() !== current.back.trim() && rawNote.content.trim() !== current.front.trim() ? rawNote : undefined;
		const lastCard = cards.find((card) => card.cardId === live[live.length - 1]);
		const lastLocation = lastCard ? (lessonLocations.get(lastCard.mediaId) ?? null) : null;
		const reviewedCount = practice ? done : Object.values(tally).reduce((sum, n) => sum + (n ?? 0), 0);
		const missed = tally.again ?? 0;
		const inAgainPass = !practice && Boolean(current) && initialCount > 0 && done >= initialCount;
		const againLeft = Math.max(0, total - done);
		const minutes = Math.max(1, Math.round(((endedAt ?? startedAt) - startedAt) / 60_000));
		const tomorrow = cards.filter((card) => !card.suspended && card.nextDue <= now + 86_400).length;
		const actionFailed = undoReview.isError || suspendSessionCard.isError || resetCard.isError;

		return (
			// eslint-disable-next-line jsx-a11y/no-static-element-interactions -- keyboard shortcuts for the review controls inside
			<div ref={wrapper} tabIndex={-1} className="flex min-h-full flex-col outline-none" onKeyDown={onKeyDown}>
				<header className="flex h-14 shrink-0 items-center gap-2 px-2 sm:gap-3 sm:px-6">
					<Button variant="ghost" onClick={leave}><ChevronLeft aria-hidden="true" />{tr('Leave review', 'Sair da revisão')}</Button>
					<p className="hidden min-w-0 truncate text-sm sm:block"><span className="font-medium">{deckTitle}</span><span className="text-muted-foreground"> · {practice ? tr('practice, schedule unchanged', 'prática, agenda mantida') : tr('due today', 'para hoje')}</span></p>
					<div className="ml-auto flex shrink-0 items-center gap-1 sm:gap-3">
						{current && !inAgainPass && (
							<span className="hidden gap-2.5 text-xs whitespace-nowrap text-muted-foreground md:flex">
								<span>{aheadNew} {tr('new', 'novos')}</span>
								<span>{aheadLearning} {tr('learning', 'aprendendo')}</span>
								<span>{ahead.length - aheadNew - aheadLearning} {tr('to review', 'a revisar')}</span>
							</span>
						)}
						{total > 0 && (
							<span className="text-sm font-medium whitespace-nowrap">
								{inAgainPass
									? tr(`Again: ${againLeft} left`, againLeft === 1 ? 'De novo: falta 1' : `De novo: faltam ${againLeft}`)
									: tr(`${current ? done + 1 : total} of ${total}`, `${current ? done + 1 : total} de ${total}`)}
							</span>
						)}
						{canUndo && (
							<Button type="button" variant="ghost" size="sm" disabled={undoReview.isPending} aria-label={tr('Undo last review', 'Desfazer última revisão')} aria-keyshortcuts="Z" title={tr('Undo last review (Z)', 'Desfazer última revisão (Z)')} onClick={handleUndo}>
								<Undo2 aria-hidden="true" /><span className="hidden sm:inline">{tr('Undo', 'Desfazer')}</span>
							</Button>
						)}
						<Button type="button" variant={showShortcuts ? 'secondary' : 'ghost'} size="icon" className="hidden pointer-fine:inline-flex" aria-label={tr('Keyboard shortcuts', 'Atalhos de teclado')} aria-expanded={showShortcuts} title={tr('Keyboard shortcuts (?)', 'Atalhos de teclado (?)')} onClick={() => setShowShortcuts((value) => !value)}>
							<CircleHelp aria-hidden="true" />
						</Button>
					</div>
				</header>
				<div role="progressbar" aria-label={tr(`${done} of ${total} cards reviewed`, `${done} de ${total} cartões revisados`)} aria-valuemin={0} aria-valuemax={total} aria-valuenow={done} className="h-1 shrink-0 bg-[var(--segment)]">
					<div className="h-full bg-ink-blue transition-[width] duration-200 ease-[cubic-bezier(0.23,1,0.32,1)]" style={{ width: `${total ? (done / total) * 100 : 0}%` }} />
				</div>
				<div className="flex flex-1 flex-col items-center px-4 pt-4 sm:px-6 sm:pt-8">
					<div className="flex w-full max-w-[45rem] flex-1 flex-col gap-3">
						{showShortcuts && (
							<div role="region" aria-label={tr('Keyboard shortcuts', 'Atalhos de teclado')} className="rounded-lg bg-[var(--sheet-soft)] px-4 py-3 text-xs text-muted-foreground">
								<ul className="flex flex-wrap gap-x-5 gap-y-2">
									<li className="inline-flex items-center gap-1.5"><kbd className={KBD}>{tr('Space', 'Espaço')}</kbd> {tr('Show answer, then Good', 'Mostrar resposta, depois Bom')}</li>
									<li className="inline-flex items-center gap-1.5"><kbd className={KBD}>1–4</kbd> {tr('Rate Again / Hard / Good / Easy', 'Avaliar De novo / Difícil / Bom / Fácil')}</li>
									<li className="inline-flex items-center gap-1.5"><kbd className={KBD}>E</kbd> {tr('Edit card', 'Editar cartão')}</li>
									<li className="inline-flex items-center gap-1.5"><kbd className={KBD}>Z</kbd> {tr('Undo last review', 'Desfazer última revisão')}</li>
									<li className="inline-flex items-center gap-1.5"><kbd className={KBD}>?</kbd> {tr('Toggle shortcuts', 'Mostrar/ocultar atalhos')}</li>
								</ul>
							</div>
						)}
						{localGradeNotice && <p role="status" className="text-xs text-muted-foreground">{localGradeNotice}</p>}
						{current ? (
							<>
								<div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground sm:flex-nowrap">
									<span className={cn('inline-flex h-6 shrink-0 items-center rounded-md px-2 text-xs font-medium', STAGE_CHIP[currentStage])}>{stageName(currentStage)}</span>
									{effectiveReverse && <span className="inline-flex h-6 shrink-0 items-center rounded-md bg-[var(--segment)] px-2 text-xs font-medium text-foreground">{tr('Reversed', 'Invertido')}</span>}
									{location && (
										<Link to={href('course', location.courseId, location.lesson.path, current.positionSeconds).replace(/^#/, '')} className="inline-flex min-h-8 min-w-0 max-sm:flex-1 items-center gap-1.5 rounded-sm touch:min-h-11 hover:text-foreground hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
											<Play className="size-3.5 shrink-0" aria-hidden="true" />
											<span className="min-w-0 wrap-anywhere">
												{courseId === ALL && `${location.courseTitle} · `}{location.lesson.title}
												{current.positionSeconds != null && <> <span className="whitespace-nowrap">{tr(`at ${formatDuration(current.positionSeconds)}`, `em ${formatDuration(current.positionSeconds)}`)}</span></>}
											</span>
										</Link>
									)}
									<div className="ml-auto flex shrink-0 items-center">
										<Button type="button" variant="ghost" size="sm" className="max-sm:hidden underline decoration-[var(--border-strong)] underline-offset-4 hover:decoration-current" aria-expanded={Boolean(sessionEditing)} aria-keyshortcuts="E" title={tr('Edit card (E)', 'Editar cartão (E)')} onClick={() => (sessionEditing ? stopEditing() : startEditing())}>{tr('Edit', 'Editar')}</Button>
										<DropdownMenu>
											<DropdownMenuTrigger render={<Button type="button" variant="ghost" size="icon-sm" aria-label={tr('More card actions', 'Mais ações do cartão')} />}><MoreHorizontal aria-hidden="true" /></DropdownMenuTrigger>
											<DropdownMenuContent align="end" className="min-w-56">
												<DropdownMenuItem className="sm:hidden" onClick={startEditing}>{tr('Edit card', 'Editar cartão')}</DropdownMenuItem>
												<DropdownMenuCheckboxItem checked={reverse} onCheckedChange={setReverse}>{tr('Show the back first', 'Mostrar o verso primeiro')}</DropdownMenuCheckboxItem>
												<DropdownMenuSeparator />
												{typeof transport.suspendFlashcard === 'function' && <DropdownMenuItem disabled={suspendSessionCard.isPending || review.isPending || undoReview.isPending} onClick={() => suspendSessionCard.mutate(current.cardId)}>{tr('Suspend', 'Suspender')}</DropdownMenuItem>}
												{typeof transport.resetFlashcard === 'function' && <DropdownMenuItem disabled={resetCard.isPending || review.isPending || undoReview.isPending} onClick={() => resetCard.mutate(current.cardId)}>{tr('Start this card over', 'Recomeçar este cartão')}</DropdownMenuItem>}
												<DropdownMenuItem variant="destructive" disabled={review.isPending || undoReview.isPending} onClick={() => deleteSessionCard(current)}>{tr('Delete', 'Excluir')}</DropdownMenuItem>
											</DropdownMenuContent>
										</DropdownMenu>
									</div>
								</div>
								{actionFailed && <p role="alert" className="text-sm text-destructive">{tr('That did not work and nothing changed. Try again.', 'Isso não funcionou e nada mudou. Tente de novo.')}</p>}
								<article className="flex min-h-[max(16rem,46dvh)] flex-1 flex-col rounded-[var(--radius-xl)] border border-border bg-card p-5 sm:px-12 sm:py-10" aria-live="polite">
									{sessionEditing && sessionEditing.cardId === current.cardId ? (
										<form onSubmit={submitSessionEdit} className="my-auto space-y-3" aria-label={tr('Edit card', 'Editar cartão')}>
											<CardFields id="session-edit" focusOnOpen value={sessionEditing} onChange={updateSessionEdit} />
											{saveEdit.error && <p role="alert" className="text-sm text-destructive">{tr('Could not save the card. Your text is still here; try again.', 'Não foi possível salvar o cartão. O texto continua aqui; tente de novo.')}</p>}
											<div className="flex items-center justify-between gap-2">
												<span className="hidden text-xs text-muted-foreground sm:inline">{tr('Ctrl+Enter saves · Esc cancels', 'Ctrl+Enter salva · Esc cancela')}</span>
												<div className="ml-auto flex gap-2">
													<Button type="button" variant="outline" size="sm" onClick={stopEditing}>{tr('Cancel', 'Cancelar')}</Button>
													<Button type="submit" size="sm" disabled={saveEdit.isPending || !sessionEditing.front.trim() || !sessionEditing.back.trim()}>{saveEdit.isPending ? tr('Saving…', 'Salvando…') : tr('Save card', 'Salvar cartão')}</Button>
												</div>
											</div>
										</form>
									) : (
										<>
											<h1 className="font-sans text-xl leading-[1.45] font-medium text-pretty sm:text-2xl [&_pre]:text-sm [&_pre]:font-normal">
												<CardFace text={displayedFront} revealed={revealed || effectiveReverse} />
											</h1>
											{revealed && (
												<>
													{showBack && (
														<div className="mt-6 max-w-prose border-t border-[var(--study-rule)] pt-6 text-lg leading-relaxed">
															<CardFace text={displayedBack} revealed />
														</div>
													)}
													{lessonNote && (
														<div className="mt-6 border-t border-[var(--study-rule)] pt-5">
															<p className="mb-1.5 text-xs text-muted-foreground">{tr('Your note on this lesson', 'Sua nota nesta aula')}</p>
															<Markdown text={lessonNote.content} />
														</div>
													)}
												</>
											)}
											{!practice && <div className="mt-auto pt-6"><SeenFooter cardId={current.cardId} nextDue={current.nextDue} now={now} /></div>}
										</>
									)}
								</article>
								{!sessionEditing && (
									// The answer button and the grades share one place at the bottom, so neither the eye nor the thumb has to travel.
									<div className="sticky bottom-0 -mx-4 mt-auto flex flex-col gap-2 bg-background px-4 pt-2 pb-[max(1rem,env(safe-area-inset-bottom))] sm:mx-0 sm:px-0 sm:pb-6">
										{review.error && (
											<div role="alert" className="flex flex-col gap-2 rounded-lg border border-destructive/40 bg-card px-4 py-2.5 text-sm sm:flex-row sm:items-center sm:justify-between">
												<p className="min-w-0 flex-1 text-destructive">{tr('Could not save the rating. This card is still in the session; try again or pick another rating.', 'Não foi possível salvar a avaliação. O cartão ainda está nesta sessão; tente novamente ou escolha outra avaliação.')}</p>
												{review.variables && review.variables.card.cardId === current.cardId && (
													<Button ref={retryRef} type="button" variant="outline" size="sm" className="shrink-0 self-start sm:self-center" disabled={review.isPending} onClick={() => rate(review.variables!.rating)}>{tr('Try again', 'Tentar novamente')}</Button>
												)}
											</div>
										)}
										{!revealed ? (
											/* eslint-disable-next-line jsx-a11y/no-autofocus -- the session is keyboard-first; focus starts on its one action */
											<Button key={`${current.cardId}-${done}`} size="lg" className="min-h-16 w-full text-base sm:min-h-14" autoFocus onClick={() => setRevealed(true)} aria-keyshortcuts="Space Enter">{tr('Show answer', 'Mostrar resposta')} <kbd aria-hidden="true" className="ml-1 hidden h-5 items-center rounded-sm border border-current/35 px-1.5 font-mono text-2xs font-medium pointer-fine:inline-flex">{tr('Space', 'Espaço')}</kbd></Button>
										) : practice ? (
											<div className="grid grid-cols-2 gap-2">
												<Button variant="outline" size="lg" className="min-h-16 transition-none sm:min-h-14" onClick={() => rate('again')} aria-keyshortcuts="1">{tr('Review again', 'Revisar de novo')}</Button>
												<Button size="lg" className="min-h-16 transition-none sm:min-h-14" onClick={() => rate('good')} aria-keyshortcuts="3">{tr('Got it', 'Acertei')}</Button>
											</div>
										) : (
											<div role="group" aria-label={tr('How well did you remember?', 'Como foi lembrar?')} className="grid grid-cols-4 gap-1.5 sm:gap-2">
												{REVIEW_RATINGS.map((rating, index) => (
													<Button key={rating} variant={rating === 'good' ? 'default' : 'outline'} size="lg" className="h-auto min-h-16 min-w-0 flex-col gap-0.5 px-1 py-2 whitespace-normal transition-none sm:min-h-14" disabled={review.isPending} onClick={() => rate(rating)} aria-keyshortcuts={String(index + 1)}>
														<span className="leading-tight">{ratingLabel(rating)}<kbd aria-hidden="true" className="ml-2 hidden h-5 items-center rounded-sm border border-current/35 px-1.5 font-mono text-2xs font-medium lg:pointer-fine:inline-flex">{index + 1}</kbd></span>
														<span className="text-xs font-normal opacity-80">{previewIntervalLabel(current.intervalDays, rating)}</span>
													</Button>
												))}
											</div>
										)}
									</div>
								)}
							</>
						) : (
							<div className="flex flex-col gap-5 py-6 sm:py-10">
								<h1 className="font-heading text-[1.625rem] leading-tight font-medium">{practice ? tr('Session done', 'Sessão concluída') : tr('Session done', 'Revisão de hoje feita')}</h1>
								{reviewedCount > 0 ? (
									<>
										<div className="grid grid-cols-3 gap-3 border-y border-[var(--study-rule)] py-4">
											<div><p className="text-xl font-semibold">{reviewedCount}</p><p className="text-xs text-muted-foreground">{reviewedCount === 1 ? tr('card reviewed', 'cartão revisado') : tr('cards reviewed', 'cartões revisados')}</p></div>
											<div><p className="text-xl font-semibold">{Math.round(((reviewedCount - missed) / reviewedCount) * 100)}%</p><p className="text-xs text-muted-foreground">{tr('correct', 'acertos')}</p></div>
											<div><p className="text-xl font-semibold">{minutes} min</p><p className="text-xs text-muted-foreground">{tr('time', 'tempo')}</p></div>
										</div>
										<ul className="flex flex-wrap gap-x-5 gap-y-1 text-sm text-muted-foreground">
											{REVIEW_RATINGS.filter((rating) => tally[rating]).map((rating) => <li key={rating}>{ratingLabel(rating)} <span className="font-medium text-foreground">{tally[rating]}</span></li>)}
										</ul>
									</>
								) : <p className="text-sm text-muted-foreground">{tr('No cards were left to review in this session.', 'Não sobrou nenhum cartão para revisar nesta sessão.')}</p>}
								{!practice && missedCards.length > 0 && (
									<p className="text-sm text-muted-foreground">
										{tr(
											missedCards.length === 1 ? '1 card comes back in 10 min' : `${missedCards.length} cards come back in 10 min`,
											missedCards.length === 1 ? '1 cartão volta em 10 min' : `${missedCards.length} cartões voltam em 10 min`
										)}
									</p>
								)}
								{!practice && tomorrow > 0 && <p className="text-sm">{tr(`Tomorrow: ${formatCount(tomorrow, 'card', 'cards')}.`, `Amanhã: ${formatCount(tomorrow, 'cartão', 'cartões')}.`)}</p>}
								<div className="flex flex-wrap gap-2 max-sm:flex-col">
									{!practice && due.length > 0 ? (
										<>
											<Button size="lg" onClick={() => startSession(due.slice(0, REVIEW_BATCH_SIZE), false)}>
												{tr(`Review ${Math.min(REVIEW_BATCH_SIZE, due.length)} more`, `Revisar mais ${Math.min(REVIEW_BATCH_SIZE, due.length)}`)}
											</Button>
											<Button size="lg" variant="outline" onClick={leave}>{courseId === ALL ? tr('Back to Review', 'Voltar à Revisão') : tr('Back to the deck', 'Voltar ao baralho')}</Button>
										</>
									) : (
										<Button size="lg" onClick={leave}>{courseId === ALL ? tr('Back to Review', 'Voltar à Revisão') : tr('Back to the deck', 'Voltar ao baralho')}</Button>
									)}
									{!practice && missedCards.length > 0 && <Button size="lg" variant="outline" onClick={() => startSession(missedCards, true)}>{tr(`Practice the ${missedCards.length} I missed`, `Praticar os ${missedCards.length} que errei`)}</Button>}
									{active.length > 0 && <Button size="lg" variant="outline" onClick={() => startSession(active, true)}>{tr('Practice all cards', 'Praticar todos')}</Button>}
									{lastLocation && <Link to={href('course', lastLocation.courseId, lastLocation.lesson.path, null).replace(/^#/, '')} className={cn(buttonVariants({ size: 'lg', variant: 'ghost' }), 'max-w-full')}><span className="truncate">{tr(`Back to ${lastLocation.lesson.title}`, `Voltar para ${lastLocation.lesson.title}`)}</span></Link>}
								</div>
							</div>
						)}
					</div>
				</div>
			</div>
		);
	}

	if (!autoStarted && fetching) return <ReviewSkeleton />;

	// Every deck together has no page of its own: the hub is that page.
	if (courseId === ALL) return <Navigate to="/review" replace />;

	const stages = summarizeStages(cards, now);
	const nextDue = soonestDue(cards, now);
	const hasReversible = cards.some((card) => !hasCloze(card.front));
	return (
		<div className="flex flex-col gap-6">
			<div className="flex flex-wrap items-center justify-between gap-x-4">
				<Link to="/review" className="inline-flex min-h-9 items-center gap-1.5 rounded-sm text-sm text-muted-foreground touch:min-h-11 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"><ArrowLeft className="size-4" aria-hidden="true" />{tr('All decks', 'Todos os baralhos')}</Link>
				{courseId !== GONE && <Link to={`/course/${encodeURIComponent(courseId)}`} className="inline-flex min-h-9 items-center rounded-sm text-sm text-muted-foreground underline decoration-[var(--border-strong)] underline-offset-4 touch:min-h-11 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">{tr('Open the course', 'Abrir o curso')}</Link>}
			</div>
			<PageHeader
				className="mb-0"
				title={title}
				description={(['new', 'learning', 'due', 'mastered'] as const).filter((stage) => stages[stage] > 0).map((stage) => `${stages[stage]} ${{ new: tr('new', 'novos'), learning: tr('learning', 'aprendendo'), due: tr('to review', 'a revisar'), mastered: tr('mastered', 'dominados') }[stage]}`).join(' · ')}
				actions={
					<>
						{courseLessons.length > 0 && <Button type="button" variant="outline" size="sm" aria-haspopup="dialog" onClick={() => setNewCardLesson(courseLessons[0].mediaId)}>{tr('New card', 'Novo cartão')}</Button>}
						{courseLessons.length > 0 && <CardImportButton fixedCourse={{ title, lessons: courseLessons }} existingCards={cards} onImported={onSyncNow} />}
						{cards.length > 0 && <Button type="button" variant="outline" size="sm" aria-haspopup="dialog" onClick={() => setExporting(true)}>{tr('Export', 'Exportar')}</Button>}
					</>
				}
			/>
			{cards.length === 0 ? (
				<EmptyState icon={Layers} title={tr('No cards in this deck', 'Nenhum cartão neste baralho')} actions={courseId !== GONE && <Link to={`/course/${encodeURIComponent(courseId)}`} className={buttonVariants()}>{tr('Open the course', 'Abrir o curso')}</Link>}>
					{tr('Write one here, import a file, or make cards while you watch a lesson.', 'Escreva um aqui, importe um arquivo ou crie cartões enquanto assiste a uma aula.')}
				</EmptyState>
			) : (
				<>
					<div className="flex flex-col gap-2">
						<DuePanel
							due={due.length}
							detail={due.length > REVIEW_BATCH_SIZE
								? `${aboutReviewTime(REVIEW_BATCH_SIZE)}, ${tr('oldest first', 'os mais antigos primeiro')}`
								: due.length > 0 ? aboutReviewTime(due.length) : nextDue ? tr(`The next one is due ${nextLabel({ due: 0, next: nextDue }, now)}.`, `O próximo vence ${nextLabel({ due: 0, next: nextDue }, now)}.`) : tr('Every card here is suspended.', 'Todos os cartões daqui estão suspensos.')}
						>
							{due.length > REVIEW_BATCH_SIZE ? (
								<>
									<Button size="lg" onClick={() => startSession(due.slice(0, REVIEW_BATCH_SIZE), false)}>{tr(`Review ${REVIEW_BATCH_SIZE} cards`, `Revisar ${REVIEW_BATCH_SIZE} cartões`)}</Button>
									<Button size="lg" variant="outline" onClick={() => startSession(due, false)}>{tr(`All ${due.length}`, `Todos os ${due.length}`)}</Button>
								</>
							) : due.length > 0 && <Button size="lg" onClick={() => startSession(due, false)}>{tr('Start review', 'Começar revisão')}</Button>}
							{active.length > 0 && <Button size="lg" variant="outline" onClick={() => startSession(active, true)}>{tr(`Practice all (${active.length})`, `Praticar todos (${active.length})`)}</Button>}
						</DuePanel>
						{hasReversible && (
							<label className="inline-flex min-h-9 cursor-pointer items-center gap-2.5 self-start text-sm touch:min-h-11">
								<input type="checkbox" role="switch" aria-checked={reverse} checked={reverse} onChange={(event) => setReverse(event.target.checked)} className="peer sr-only" />
								<span aria-hidden="true" className="relative inline-flex h-5 w-9 shrink-0 items-center rounded-full bg-input transition-colors duration-150 peer-checked:bg-primary peer-focus-visible:ring-3 peer-focus-visible:ring-ring/50">
									<span className={cn('size-3.5 translate-x-0.5 rounded-full bg-card shadow-xs transition-transform duration-150', reverse && 'translate-x-[1.125rem]')} />
								</span>
								{tr('Show the back first', 'Mostrar o verso primeiro')}
							</label>
						)}
					</div>
					<CardTable cards={cards} now={now} lessonLocations={lessonLocations} />
				</>
			)}
			{(newCardLesson !== null || newCardDraft !== null) && courseLessons.length > 0 && (
				<NewCardDialog
					lessons={courseLessons}
					draft={newCardDraft ?? { mediaId: newCardLesson ?? courseLessons[0].mediaId, front: '', back: '' }}
					onDraftChange={(next) => {
						setNewCardLesson(next.mediaId);
						setNewCardDraft(next.front || next.back ? next : NO_NEW_CARD);
					}}
					onClose={() => { setNewCardLesson(null); setNewCardDraft(NO_NEW_CARD); }}
					onCreated={onSyncNow}
				/>
			)}
			<CardExportDialog open={exporting} onOpenChange={setExporting} cards={allCards} catalog={catalog.data ?? null} now={now} initialDeckId={courseId} />
		</div>
	);
}

/** Writes a card straight into a deck; it belongs to the lesson picked here. */
function NewCardDialog({ lessons, draft, onDraftChange, onClose, onCreated }: { lessons: { mediaId: string; title: string }[]; draft: NewCardDraft; onDraftChange: (next: NewCardDraft) => void; onClose: () => void; onCreated?: () => void }) {
	const client = useQueryClient();
	const mediaId = lessons.some((lesson) => lesson.mediaId === draft.mediaId) ? draft.mediaId : lessons[0].mediaId;
	const text = { front: draft.front, back: draft.back };
	const [answer, setAnswer] = useState(false);
	// The answers of the blanks are the back when none is written.
	const back = text.back.trim() || extractClozeAnswers(text.front).map((item) => item.answer).join(' · ').trim();
	const create = useMutation({
		mutationFn: () => transport.createFlashcard(mediaId, text.front.trim(), back, null),
		onSuccess: (created) => {
			client.setQueryData<Flashcard[]>(CARDS, (list = []) => [created, ...list]);
			client.setQueryData<number>(['flashcards', 'due'], (prev) => (prev ?? 0) + 1);
			void client.invalidateQueries({ queryKey: ['flashcards', 'due'] });
			onCreated?.();
			onClose();
		}
	});
	return (
		<Dialog open onOpenChange={(open) => { if (!open) onClose(); }} disablePointerDismissal={Boolean(text.front || text.back)}>
			<DialogContent className="sm:max-w-lg">
				<DialogTitle className="pr-8 text-base font-semibold">{tr('New card', 'Novo cartão')}</DialogTitle>
				<form onSubmit={(event) => { event.preventDefault(); if (text.front.trim() && back && !create.isPending) create.mutate(); }} className="flex flex-col gap-3.5">
					{lessons.length > 1 && (
						<div className="space-y-1.5">
							<Label htmlFor="new-card-lesson">{tr('Lesson', 'Aula')}</Label>
							<OptionSelect id="new-card-lesson" aria-label={tr('Lesson', 'Aula')} className="w-full" value={mediaId} onChange={(nextMediaId) => onDraftChange({ ...draft, mediaId: nextMediaId })} items={lessons.map((lesson) => ({ value: lesson.mediaId, label: lesson.title }))} />
						</div>
					)}
					<CardFields id="new-card" focusOnOpen value={text} onChange={(nextText) => onDraftChange({ ...draft, mediaId, ...nextText })} />
					{text.front.trim() && (hasCloze(text.front) || /[*_`]/.test(text.front)) && (
						<div className="space-y-1.5 rounded-lg bg-[var(--sheet-soft)] p-3 text-sm">
							<div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
								<span>{tr('Live preview', 'Pré-visualização')}</span>
								<Button type="button" variant="ghost" size="xs" className="underline decoration-[var(--border-strong)] underline-offset-4 hover:decoration-current" onClick={() => setAnswer((value) => !value)}>{answer ? tr('Question view', 'Ver pergunta') : tr('Answer view', 'Ver resposta')}</Button>
							</div>
							<CardFace text={text.front} revealed={answer} className="font-medium" />
						</div>
					)}
					{create.isError && <p role="alert" className="text-sm text-destructive">{tr('Could not save the card. Your text is still here; try again.', 'Não foi possível salvar o cartão. O texto continua aqui; tente de novo.')}</p>}
					<div className="flex justify-end gap-2">
						<Button type="button" variant="outline" onClick={onClose}>{tr('Cancel', 'Cancelar')}</Button>
						<Button type="submit" disabled={create.isPending || !text.front.trim() || !back}>{create.isPending ? tr('Saving…', 'Salvando…') : tr('Save card', 'Salvar cartão')}</Button>
					</div>
				</form>
			</DialogContent>
		</Dialog>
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
