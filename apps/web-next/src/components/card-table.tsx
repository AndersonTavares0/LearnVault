import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { useCatalog, useSession } from '@/app/data';
import { routerPath } from '@/components/course-card';
import { ConfirmDelete } from '@/components/confirm-delete';
import { GONE } from '@/components/course-picker';
import { OptionSelect } from '@/components/option-select';
import { CardFields } from '@/components/card-fields';
import { studyDrafts, useDraft } from '@/components/player/study-drafts';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { useStore } from '@/hooks/use-store';
import { cardStage, extractClozeAnswers, hasCloze, ratingLabel } from '@/lib/cards';
import { getLocale, tr } from '@/lib/i18n';
import { parseInline } from '@/lib/markdown';
import { href, indexLessonLocations, type LessonLocation } from '@/lib/router';
import { normalizeForSearch } from '@/lib/search';
import { transport, type Flashcard } from '@/lib/transport';
import { cn } from '@/lib/utils';

const CARDS = ['flashcards', 'all'] as const;
const PAGE = 20;
const NO_EDIT: { front: string; back: string } | null = null;
type Stage = ReturnType<typeof cardStage>;
type Filter = 'all' | 'due' | 'scheduled' | 'new' | 'learning' | 'mastered' | 'hard' | 'lapses' | 'suspended';

export const STAGE_CHIP: Record<Stage, string> = {
	new: 'bg-ink-blue-soft text-ink-blue-text',
	learning: 'bg-due-soft text-due-text',
	due: 'bg-accent text-foreground',
	mastered: 'bg-muted text-secondary-foreground'
};

export const stageName = (stage: Stage) => ({ new: tr('New', 'Novo'), learning: tr('Learning', 'Aprendendo'), due: tr('Due', 'Revisão'), mastered: tr('Mastered', 'Dominado') })[stage];

/** The front as one line of text for lists: blanks filled in, no Markdown marks. */
export const plainCardText = (text: string) => parseInline(text.replace(/\{\{c\d+::([\s\S]*?)(?:::[\s\S]*?)?\}\}/g, '$1').replace(/^(#{1,6}|[-*]|\d+\.)\s+/gm, '')).map((part) => part.text).join('').replace(/\s+/g, ' ').trim();

/** When the card comes back: a new card has no date yet, a due one is "now", the rest a coarse distance. */
function nextLabel(card: Flashcard, stage: Stage, now: number): string {
	if (stage === 'new') return '—';
	const seconds = card.nextDue - now;
	if (seconds <= 0) return tr('now', 'agora');
	if (seconds < 3600) return `${Math.max(1, Math.round(seconds / 60))} min`;
	if (seconds < 86400) return `${Math.round(seconds / 3600)} h`;
	return `${Math.round(seconds / 86400)} d`;
}

// Hard means forgotten at least once, or still in the 12h hard step (intervalDays === 0 and scheduled ahead).
const isHardCard = (card: Flashcard, now: number) => !card.suspended && ((card.lapses ?? 0) > 0 || (card.intervalDays === 0 && card.nextDue > now));

const FILTERS: Record<Exclude<Filter, 'all'>, (card: Flashcard, now: number) => boolean> = {
	// "Due" is what a review would queue, so a new card counts here and in "New".
	due: (card, now) => !card.suspended && card.nextDue <= now,
	scheduled: (card, now) => !card.suspended && card.nextDue > now,
	new: (card, now) => !card.suspended && cardStage(card, now) === 'new',
	learning: (card, now) => !card.suspended && cardStage(card, now) === 'learning',
	mastered: (card, now) => !card.suspended && cardStage(card, now) === 'mastered',
	hard: isHardCard,
	lapses: (card) => (card.lapses ?? 0) > 0,
	suspended: (card) => Boolean(card.suspended)
};

/**
 * The cards of every deck, or of one, as a searchable table; a card opens in a dialog to be edited.
 * It reuses the flashcard queries and mutations the session uses, so edits and deletions stay in sync.
 */
export function CardTable({ cards, now, lessonLocations: externalLocations }: { cards: Flashcard[]; now: number; lessonLocations?: ReadonlyMap<string, LessonLocation> }) {
	const catalog = useCatalog(!externalLocations);
	const user = useSession().data?.user?.userId;
	const drafts = useStore(studyDrafts);
	const [text, setText] = useState('');
	const [filter, setFilter] = useState<Filter>('all');
	const [deck, setDeck] = useState('all');
	const [page, setPage] = useState(0);
	const [selectedId, setSelectedId] = useState<string | null>(null);

	const fallbackLocations = useMemo(
		() => (externalLocations ? null : indexLessonLocations(catalog.data ?? null)),
		[externalLocations, catalog.data]
	);
	const lessonLocations = externalLocations ?? fallbackLocations!;
	const rows = useMemo(() => cards.map((card) => {
		const location = lessonLocations.get(card.mediaId) ?? null;
		return { card, location, deckId: location?.courseId ?? GONE, stage: cardStage(card, now) };
	}), [cards, lessonLocations, now]);
	const decks = useMemo(() => {
		const map = new Map<string, string>();
		for (const row of rows) if (!map.has(row.deckId)) map.set(row.deckId, row.location?.courseTitle ?? tr('Lessons no longer in the library', 'Aulas que não estão mais na biblioteca'));
		return [...map].sort((a, b) => a[1].localeCompare(b[1]));
	}, [rows]);

	const inDeck = useMemo(() => rows.filter((row) => deck === 'all' || row.deckId === deck), [rows, deck]);
	const counts = useMemo(() => {
		const totals = Object.fromEntries(Object.entries(FILTERS).map(([id, matches]) => [id, inDeck.filter((row) => matches(row.card, now)).length]));
		return { all: inDeck.length, ...totals } as Record<Filter, number>;
	}, [inDeck, now]);
	const needle = normalizeForSearch(text.trim());
	const shown = inDeck.filter((row) => (filter === 'all' || FILTERS[filter](row.card, now)) && (!needle || normalizeForSearch(`${row.card.front} ${row.card.back}`).includes(needle)));
	const pages = Math.max(1, Math.ceil(shown.length / PAGE));
	const current = Math.min(page, pages - 1);
	const visible = shown.slice(current * PAGE, (current + 1) * PAGE);
	const restoredId = selectedId === null && user && drafts.owner === user
		? rows.find((row) => drafts.values[`card-edit:${row.card.cardId}`] != null)?.card.cardId ?? null
		: null;
	const selected = rows.find((row) => row.card.cardId === (selectedId ?? restoredId)) ?? null;
	// Filters change what is listed, so they all go back to the first page.
	const refilter = <T,>(set: (value: T) => void) => (value: T) => { set(value); setPage(0); };

	const filters = ([
		['all', tr('All', 'Todos')],
		['due', tr('Due', 'Para hoje')],
		['scheduled', tr('Scheduled', 'Agendados')],
		['new', tr('New', 'Novos')],
		['learning', tr('Learning', 'Aprendendo')],
		['mastered', tr('Mastered', 'Dominados')],
		['hard', tr('Hard', 'Difíceis')],
		['lapses', tr('Forgotten before', 'Já esquecidos')],
		['suspended', tr('Suspended', 'Suspensos')]
	] satisfies [Filter, string][]).filter(([id]) => id === 'all' || id === filter || counts[id] > 0);

	return (
		<section aria-labelledby="all-cards-heading" className="flex flex-col gap-3">
			<h2 id="all-cards-heading" className="flex items-baseline gap-2 text-base font-semibold">{tr('All cards', 'Todos os cartões')}</h2>
			<div className="flex flex-wrap items-center gap-2">
				<div role="search" className="relative min-w-0 basis-full sm:max-w-88 sm:flex-1 sm:basis-0">
					<Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
					<Input type="search" value={text} onChange={(event) => refilter(setText)(event.target.value)} aria-label={tr('Search cards', 'Buscar cartões')} placeholder={tr('Search front or back', 'Buscar na frente ou no verso')} className="pl-9" />
				</div>
				{decks.length > 1 && <OptionSelect aria-label={tr('Deck', 'Baralho')} className="max-w-full min-w-0 max-sm:flex-1 sm:max-w-72" value={deck} onChange={refilter(setDeck)} items={[{ value: 'all', label: tr('All decks', 'Todos os baralhos') }, ...decks.map(([value, label]) => ({ value, label }))]} />}
			</div>
			<div role="group" aria-label={tr('Card state', 'Estado do cartão')} className="-mx-2.5 flex flex-wrap gap-0.5">
				{filters.map(([id, label]) => (
					<button key={id} type="button" aria-pressed={filter === id} onClick={() => refilter(setFilter)(id)} className={cn('inline-flex h-9 touch:h-11 touch:min-w-11 items-center justify-center gap-1.5 rounded-lg px-2.5 text-sm font-medium whitespace-nowrap transition-colors duration-150 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none', filter === id ? 'bg-[var(--segment)] text-foreground' : 'text-muted-foreground hover:bg-[var(--segment)]/60 hover:text-foreground')}>
						{label}<span className="text-xs font-normal text-muted-foreground">{counts[id]}</span>
					</button>
				))}
			</div>
			{visible.length === 0 ? (
				<p role="status" className="py-6 text-sm text-muted-foreground">{tr('No cards match.', 'Nenhum cartão encontrado.')}</p>
			) : (
				<table aria-labelledby="all-cards-heading" className="w-full border-collapse border-y border-[var(--study-rule)] text-sm">
					<thead>
						<tr className="text-left text-xs text-muted-foreground">
							<th scope="col" className="py-2 pr-3 pl-2 font-normal">{tr('Front', 'Frente')}</th>
							<th scope="col" className="hidden w-24 px-3 py-2 font-normal sm:table-cell">{tr('Type', 'Tipo')}</th>
							<th scope="col" className="w-28 px-2 py-2 font-normal sm:w-36 sm:px-3">{tr('State', 'Estado')}</th>
							<th scope="col" className="hidden w-24 py-2 pr-2 pl-3 font-normal sm:table-cell">{tr('Next', 'Próxima')}</th>
						</tr>
					</thead>
					<tbody>
						{visible.map(({ card, stage }) => (
							<tr key={card.cardId} className="relative border-t border-[var(--study-rule)] transition-colors hover:bg-[var(--sheet-soft)]">
								<td className="max-w-0 pr-3 pl-2">
									<button type="button" aria-haspopup="dialog" onClick={() => setSelectedId(card.cardId)} className="block min-h-11 w-full truncate rounded-sm text-left after:absolute after:inset-0 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">{plainCardText(card.front) || card.front}</button>
								</td>
								<td className="hidden px-3 text-muted-foreground sm:table-cell">{hasCloze(card.front) ? tr('Cloze', 'Lacuna') : tr('Basic', 'Básico')}</td>
								<td className="px-2 sm:px-3">
									<span className="inline-flex flex-wrap items-center gap-1">
										<span className={cn('inline-flex h-6 items-center rounded-md px-2 text-xs font-medium', card.suspended ? 'bg-muted text-muted-foreground' : STAGE_CHIP[stage])}>{card.suspended ? tr('Suspended', 'Suspenso') : stageName(stage)}</span>
										{(card.lapses ?? 0) > 0 && <span className="text-xs text-destructive" title={tr('Times forgotten', 'Vezes esquecido')}><span className="sr-only">{tr('Times forgotten: ', 'Vezes esquecido: ')}</span>{card.lapses}×</span>}
									</span>
								</td>
								<td className="hidden pr-2 pl-3 text-muted-foreground sm:table-cell">{card.suspended ? '—' : nextLabel(card, stage, now)}</td>
							</tr>
						))}
					</tbody>
				</table>
			)}
			{pages > 1 && (
				<div className="flex items-center gap-2 text-sm text-muted-foreground">
					<span role="status">{current * PAGE + 1}–{Math.min(shown.length, (current + 1) * PAGE)} {tr('of', 'de')} {shown.length}</span>
					<span className="ml-auto flex gap-1.5">
						<Button type="button" variant="outline" size="sm" disabled={current === 0} onClick={() => setPage(current - 1)}>{tr('Previous', 'Anterior')}</Button>
						<Button type="button" variant="outline" size="sm" disabled={current >= pages - 1} onClick={() => setPage(current + 1)}>{tr('Next', 'Próxima')}</Button>
					</span>
				</div>
			)}
			{selected && <CardEditor key={selected.card.cardId} card={selected.card} location={selected.location} now={now} onClose={() => setSelectedId(null)} />}
		</section>
	);
}

function CardEditor({ card, location, now, onClose }: { card: Flashcard; location: LessonLocation | null; now: number; onClose: () => void }) {
	const client = useQueryClient();
	const [draft, setDraft] = useDraft<{ front: string; back: string } | null>(`card-edit:${card.cardId}`, NO_EDIT);
	const text = draft ?? { front: card.front, back: card.back };
	const setText = (next: { front: string; back: string }) => setDraft(next.front === card.front && next.back === card.back ? NO_EDIT : next);
	const close = () => { setDraft(NO_EDIT); onClose(); };
	const [confirmDelete, setConfirmDelete] = useState(false);
	// The answers of the blanks are the back when none is written.
	const back = text.back.trim() || extractClozeAnswers(text.front).map((item) => item.answer).join(' · ').trim();
	const save = useMutation({
		mutationFn: () => transport.updateFlashcard(card.cardId, text.front.trim(), back),
		onSuccess: (updated) => {
			client.setQueryData<Flashcard[]>(CARDS, (list = []) => list.map((item) => (item.cardId === updated.cardId ? updated : item)));
			close();
		}
	});
	const remove = useMutation({
		mutationFn: () => transport.deleteFlashcard(card.cardId),
		onSuccess: () => {
			client.setQueryData<Flashcard[]>(CARDS, (list = []) => list.filter((item) => item.cardId !== card.cardId));
			void client.invalidateQueries({ queryKey: ['flashcards', 'due'] });
			setConfirmDelete(false);
			close();
		}
	});
	const toggleSuspend = useMutation({
		mutationFn: () => transport.suspendFlashcard!(card.cardId, !card.suspended),
		onSuccess: (updated) => {
			client.setQueryData<Flashcard[]>(CARDS, (list = []) => list.map((item) => (item.cardId === updated.cardId ? updated : item)));
			void client.invalidateQueries({ queryKey: ['flashcards', 'due'] });
			void client.invalidateQueries({ queryKey: ['flashcards', 'stats'] });
		}
	});
	const resetSchedule = useMutation({
		mutationFn: () => transport.resetFlashcard!(card.cardId),
		onSuccess: (updated) => {
			client.setQueryData<Flashcard[]>(CARDS, (list = []) => list.map((item) => (item.cardId === updated.cardId ? updated : item)));
			void client.invalidateQueries({ queryKey: ['flashcards', 'due'] });
			void client.invalidateQueries({ queryKey: ['flashcard-reviews', updated.cardId] });
			void client.invalidateQueries({ queryKey: ['flashcards', 'stats'] });
		}
	});
	const history = useQuery({ queryKey: ['flashcard-reviews', card.cardId], queryFn: () => transport.listFlashcardReviews(card.cardId, 8) });
	const date = (seconds: number) => new Date(seconds * 1000).toLocaleDateString(getLocale(), { day: '2-digit', month: 'short' });
	const peak = Math.max(1, ...(history.data?.items ?? []).map((review) => (review.nextDue - review.reviewedAt) / 86400));
	const dirty = text.front !== card.front || text.back !== card.back;

	return (
		// With text changed, a click outside does not throw it away.
		<Dialog open onOpenChange={(open) => { if (!open) close(); }} disablePointerDismissal={dirty}>
			<DialogContent className="sm:max-w-lg">
			<div className="flex min-w-0 flex-wrap items-baseline gap-x-3 pr-8">
				<DialogTitle className="text-base font-semibold">{tr('Edit card', 'Editar cartão')}</DialogTitle>
				{location && <Link to={routerPath(href('course', location.courseId, location.lesson.path, card.positionSeconds))} className="inline-flex min-h-8 max-w-full items-center truncate rounded-sm text-sm text-muted-foreground underline decoration-[var(--border-strong)] underline-offset-4 touch:min-h-11 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">{tr('Open in lesson', 'Abrir na aula')}</Link>}
			</div>
			<form className="flex flex-col gap-3.5" onSubmit={(event) => { event.preventDefault(); if (dirty && text.front.trim() && back && !save.isPending) save.mutate(); }}>
			<CardFields id="card-edit" value={text} onChange={setText} />
			<div className="border-t border-[var(--study-rule)] pt-3.5">
				<p className="mb-2.5 text-sm font-semibold">{tr('History', 'Histórico')}</p>
				{history.isPending ? (
					<p role="status" className="text-sm text-muted-foreground">{tr('Loading review history…', 'Carregando histórico de revisões…')}</p>
				) : (history.data?.items ?? []).length === 0 ? (
					<p className="text-sm text-muted-foreground">{card.nextDue <= now && card.intervalDays === 0 ? tr('This card has not been reviewed yet.', 'Este cartão ainda não foi revisado.') : tr('No reviews recorded.', 'Nenhuma revisão registrada.')}</p>
				) : (
					<>
					<div role="img" aria-label={tr('Intervals', 'Intervalos')} className="mb-2.5 flex h-12 items-end gap-1">
						{[...history.data!.items].reverse().map((review) => {
							const days = Math.max(0, (review.nextDue - review.reviewedAt) / 86400);
							return <i key={review.reviewId} className={cn('max-w-10 flex-1 rounded-sm', review.rating === 'again' ? 'bg-destructive' : days < 1 ? 'bg-due' : 'bg-foreground')} style={{ height: `${Math.max(4, (days / peak) * 48)}px` }} />;
						})}
					</div>
					<ol className="space-y-0.5">
						{history.data!.items.map((review) => (
							<li key={review.reviewId} className="flex min-h-7 items-center gap-2.5 text-sm">
								<time dateTime={new Date(review.reviewedAt * 1000).toISOString()} className="w-20 shrink-0 whitespace-nowrap text-muted-foreground">{date(review.reviewedAt)}</time>
								<span className="flex-1">{ratingLabel(review.rating)}</span>
								<span className="text-muted-foreground">{review.previousIntervalDays} d</span>
							</li>
						))}
					</ol>
					</>
				)}
			</div>
			{(save.isError || remove.isError || toggleSuspend.isError || resetSchedule.isError) && <p role="alert" className="text-sm text-destructive">{tr('Could not save the change. Try again.', 'Não foi possível salvar a alteração. Tente de novo.')}</p>}
			<div className="flex flex-wrap items-center gap-2 border-t border-[var(--study-rule)] pt-3.5">
				<Button type="button" variant="ghost" size="sm" className="text-destructive hover:text-destructive" onClick={() => setConfirmDelete(true)}>{tr('Delete', 'Excluir')}</Button>
				{typeof transport.suspendFlashcard === 'function' && (
					<Button type="button" variant="outline" size="sm" disabled={toggleSuspend.isPending} onClick={() => toggleSuspend.mutate()}>
						{card.suspended ? tr('Unsuspend', 'Reativar') : tr('Suspend', 'Suspender')}
					</Button>
				)}
				{typeof transport.resetFlashcard === 'function' && (card.intervalDays > 0 || (card.lapses ?? 0) > 0) && (
					<Button type="button" variant="outline" size="sm" disabled={resetSchedule.isPending} onClick={() => resetSchedule.mutate()}>
						{tr('Reset', 'Zerar')}
					</Button>
				)}
				<Button type="submit" className="ml-auto" disabled={!dirty || !text.front.trim() || !back || save.isPending}>{tr('Save', 'Salvar')}</Button>
			</div>
			</form>
			<ConfirmDelete open={confirmDelete} onOpenChange={setConfirmDelete} title={tr('Delete this card?', 'Excluir este cartão?')} description={tr('The card and its review history are removed. This cannot be undone.', 'O cartão e seu histórico de revisões serão removidos. Não dá para desfazer.')} label={tr('Delete card', 'Excluir cartão')} pending={remove.isPending} onConfirm={() => remove.mutate()} />
			</DialogContent>
		</Dialog>
	);
}
