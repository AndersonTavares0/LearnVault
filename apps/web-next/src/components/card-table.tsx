import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { useCatalog } from '@/app/data';
import { routerPath } from '@/components/course-card';
import { ConfirmDelete } from '@/components/confirm-delete';
import { GONE } from '@/components/course-picker';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cardStage, hasCloze, ratingLabel } from '@/lib/cards';
import { getLocale, tr } from '@/lib/i18n';
import { href, indexLessonLocations, type LessonLocation } from '@/lib/router';
import { normalizeForSearch } from '@/lib/search';
import { transport, type Flashcard } from '@/lib/transport';
import { cn } from '@/lib/utils';

const CARDS = ['flashcards', 'all'] as const;
const PAGE = 8;
type Stage = ReturnType<typeof cardStage>;
type Filter = 'all' | Stage | 'suspended' | 'lapses' | 'hard';

export const STAGE_CHIP: Record<Stage, string> = {
	new: 'bg-ink-blue-soft text-ink-blue-text',
	learning: 'bg-due-soft text-due-text',
	due: 'bg-accent text-foreground',
	mastered: 'bg-muted text-secondary-foreground'
};

const stageName = (stage: Stage) => ({ new: tr('New', 'Novo'), learning: tr('Learning', 'Aprendendo'), due: tr('Due', 'Revisão'), mastered: tr('Mastered', 'Dominado') })[stage];

/** When the card comes back: a new card has no date yet, a due one is "now", the rest a coarse distance. */
function nextLabel(card: Flashcard, stage: Stage, now: number): string {
	if (stage === 'new') return '—';
	const seconds = card.nextDue - now;
	if (seconds <= 0) return tr('now', 'agora');
	if (seconds < 3600) return `${Math.max(1, Math.round(seconds / 60))} min`;
	if (seconds < 86400) return `${Math.round(seconds / 3600)} h`;
	return `${Math.round(seconds / 86400)} d`;
}

const isHardCard = (card: Flashcard) => !card.suspended && ((card.lapses ?? 0) > 0 || (card.intervalDays > 0 && card.intervalDays <= 1));

/**
 * Every card across decks as one searchable table, with the selected card editable beside it.
 * It reuses the flashcard queries and mutations the deck view uses, so edits and deletions stay in sync.
 */
export function CardTable({ cards, now, lessonLocations: externalLocations }: { cards: Flashcard[]; now: number; lessonLocations?: ReadonlyMap<string, LessonLocation> }) {
	const catalog = useCatalog(!externalLocations);
	const [text, setText] = useState('');
	const [filter, setFilter] = useState<Filter>('all');
	const [deck, setDeck] = useState('');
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

	const inDeck = useMemo(() => rows.filter((row) => !deck || row.deckId === deck), [rows, deck]);
	const counts = useMemo(() => {
		const totals = { 'due-now': 0, new: 0, learning: 0, due: 0, mastered: 0, suspended: 0, lapses: 0, hard: 0 };
		for (const row of inDeck) {
			const { card, stage } = row;
			if ((card.lapses ?? 0) > 0) totals.lapses += 1;
			if (card.suspended) {
				totals.suspended += 1;
			} else {
				totals[stage] += 1;
				if (card.nextDue <= now) totals['due-now'] += 1;
				if (isHardCard(card)) totals.hard += 1;
			}
		}
		return totals;
	}, [inDeck, now]);
	const needle = normalizeForSearch(text.trim());
	const shown = inDeck.filter((row) => {
		if (filter !== 'all') {
			if (filter === 'suspended' && !row.card.suspended) return false;
			else if (filter === 'lapses' && (row.card.lapses ?? 0) <= 0) return false;
			else if (filter === 'hard' && !isHardCard(row.card)) return false;
			else if (filter !== 'suspended' && filter !== 'lapses' && filter !== 'hard' && (row.card.suspended || row.stage !== filter)) return false;
		}
		return !needle || normalizeForSearch(`${row.card.front} ${row.card.back}`).includes(needle);
	});
	const pages = Math.max(1, Math.ceil(shown.length / PAGE));
	const current = Math.min(page, pages - 1);
	const visible = shown.slice(current * PAGE, (current + 1) * PAGE);
	const selected = shown.find((row) => row.card.cardId === selectedId) ?? visible[0] ?? null;
	// Filters change what is listed, so they all go back to the first page.
	const refilter = <T,>(set: (value: T) => void) => (value: T) => { set(value); setPage(0); };

	const filters: [Filter, string][] = [
		['all', tr('All', 'Todos')],
		['due', `${tr('Due', 'Devidos')} ${counts['due-now']}`],
		['new', `${tr('New', 'Novos')} ${counts.new}`],
		['learning', `${tr('Learning', 'Aprendendo')} ${counts.learning}`],
		['mastered', `${tr('Mastered', 'Dominados')} ${counts.mastered}`],
		['hard', `${tr('Hard', 'Difíceis')} ${counts.hard}`],
		['lapses', `${tr('Lapses', 'Lapsos')} ${counts.lapses}`],
		['suspended', `${tr('Suspended', 'Suspensos')} ${counts.suspended}`]
	];

	return (
		<section aria-labelledby="all-cards-heading" className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_380px]">
			<div className="overflow-hidden rounded-xl border border-border bg-card">
				<div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-[var(--study-rule)] px-5 py-3.5">
					<h2 id="all-cards-heading" className="font-sans text-[15px] font-semibold">{tr('All cards', 'Todos os cartões')}</h2>
					<span className="font-mono text-xs text-muted-foreground">{cards.length}</span>
					<Input type="search" value={text} onChange={(event) => refilter(setText)(event.target.value)} aria-label={tr('Search cards', 'Buscar cartões')} placeholder={tr('Search front or back', 'Buscar na frente ou no verso')} className="ml-auto h-9 w-full sm:w-64" />
				</div>
				<div className="flex flex-wrap items-center gap-1.5 border-b border-[var(--study-rule)] px-5 py-3">
					<div role="group" aria-label={tr('Card state', 'Estado do cartão')} className="flex flex-wrap gap-1.5">
						{filters.map(([id, label]) => (
							<button key={id} type="button" aria-pressed={filter === id} onClick={() => refilter(setFilter)(id)} className={cn('min-h-9 rounded-md border px-3 text-[13px] transition-colors', filter === id ? 'border-foreground bg-foreground text-background' : 'border-border bg-card text-foreground hover:bg-muted')}>{label}</button>
						))}
					</div>
					{decks.length > 1 && (
						<select value={deck} onChange={(event) => refilter(setDeck)(event.target.value)} aria-label={tr('Deck', 'Baralho')} className="ml-auto min-h-9 max-w-full rounded-md border border-border bg-card px-3 text-[13px] focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
							<option value="">{tr('All decks', 'Todos os baralhos')}</option>
							{decks.map(([id, title]) => <option key={id} value={id}>{title}</option>)}
						</select>
					)}
				</div>
				{visible.length === 0 ? (
					<p role="status" className="px-5 py-8 text-sm text-muted-foreground">{tr('No cards match.', 'Nenhum cartão encontrado.')}</p>
				) : (
					<table aria-labelledby="all-cards-heading" className="w-full border-collapse text-sm">
						<thead>
							<tr className="text-left text-xs text-muted-foreground">
								<th scope="col" className="py-2 pr-3 pl-5 font-normal">{tr('Front', 'Frente')}</th>
								<th scope="col" className="hidden w-24 px-3 py-2 font-normal sm:table-cell">{tr('Type', 'Tipo')}</th>
								<th scope="col" className="w-28 px-3 py-2 font-normal">{tr('State', 'Estado')}</th>
								<th scope="col" className="w-24 py-2 pr-5 pl-3 font-normal">{tr('Next', 'Próxima')}</th>
							</tr>
						</thead>
						<tbody>
							{visible.map(({ card, stage }) => {
								const active = card.cardId === selected?.card.cardId;
								return (
									<tr key={card.cardId} className={cn('border-t border-[var(--study-rule)]', active && 'bg-accent')}>
										<td className="max-w-0 py-0 pr-3 pl-5">
											<button type="button" aria-pressed={active} onClick={() => setSelectedId(card.cardId)} className="block min-h-12 w-full truncate text-left focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-foreground">{card.front}</button>
										</td>
										<td className="hidden px-3 text-[13px] text-secondary-foreground sm:table-cell">{hasCloze(card.front) ? tr('Cloze', 'Lacuna') : tr('Basic', 'Básico')}</td>
										<td className="px-3">
											<span className="inline-flex flex-wrap items-center gap-1">
												<span className={cn('inline-flex h-[22px] items-center rounded-md px-2 text-xs font-medium', card.suspended ? 'bg-muted text-muted-foreground' : STAGE_CHIP[stage])}>
													{card.suspended ? tr('Suspended', 'Suspenso') : stageName(stage)}
												</span>
												{(card.lapses ?? 0) > 0 && (
													<span className="inline-flex h-[22px] items-center rounded-md bg-destructive/10 px-1.5 text-[11px] font-medium text-destructive tabular-nums" title={tr('Lapses', 'Lapsos')}>
														{card.lapses}×
													</span>
												)}
											</span>
										</td>
										<td className="py-0 pr-5 pl-3 font-mono text-[13px] text-secondary-foreground">{card.suspended ? '—' : nextLabel(card, stage, now)}</td>
									</tr>
								);
							})}
						</tbody>
					</table>
				)}
				<div className="flex items-center gap-2 border-t border-[var(--study-rule)] px-5 py-3 text-[13px] text-muted-foreground">
					<span>{shown.length === 0 ? '0' : `${current * PAGE + 1}–${Math.min(shown.length, (current + 1) * PAGE)}`} {tr('of', 'de')} {shown.length}</span>
					<span className="ml-auto flex gap-1.5">
						<Button type="button" variant="outline" size="sm" disabled={current === 0} onClick={() => setPage(current - 1)}>{tr('Previous', 'Anterior')}</Button>
						<Button type="button" variant="outline" size="sm" disabled={current >= pages - 1} onClick={() => setPage(current + 1)}>{tr('Next', 'Próxima')}</Button>
					</span>
				</div>
			</div>
			{selected && <CardEditor key={selected.card.cardId} card={selected.card} location={selected.location} now={now} onGone={() => setSelectedId(null)} />}
		</section>
	);
}

function CardEditor({ card, location, now, onGone }: { card: Flashcard; location: LessonLocation | null; now: number; onGone: () => void }) {
	const client = useQueryClient();
	const [front, setFront] = useState(card.front);
	const [back, setBack] = useState(card.back);
	const [confirmDelete, setConfirmDelete] = useState(false);
	const save = useMutation({
		mutationFn: () => transport.updateFlashcard(card.cardId, front.trim(), back.trim()),
		onSuccess: (updated) => client.setQueryData<Flashcard[]>(CARDS, (list = []) => list.map((item) => (item.cardId === updated.cardId ? updated : item)))
	});
	const remove = useMutation({
		mutationFn: () => transport.deleteFlashcard(card.cardId),
		onSuccess: () => {
			client.setQueryData<Flashcard[]>(CARDS, (list = []) => list.filter((item) => item.cardId !== card.cardId));
			void client.invalidateQueries({ queryKey: ['flashcards', 'due'] });
			setConfirmDelete(false);
			onGone();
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
	const dirty = front !== card.front || back !== card.back;
	const area = 'w-full resize-y rounded-lg border border-[var(--study-rule)] bg-card px-2.5 py-2 font-reading text-[15px] leading-[1.45] outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50';

	return (
		<aside aria-label={tr('Selected card', 'Cartão selecionado')} className="flex flex-col gap-3.5 rounded-xl border border-border bg-card p-5">
			<div className="flex items-center gap-2">
				<h3 className="font-sans text-[15px] font-semibold">{tr('Edit card', 'Editar cartão')}</h3>
				{location && <Link to={routerPath(href('course', location.courseId, location.lesson.path, card.positionSeconds))} className="ml-auto truncate rounded-md px-2 py-1 text-[13px] text-muted-foreground underline-offset-4 hover:text-foreground hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">{tr('Open in lesson', 'Abrir na aula')}</Link>}
			</div>
			<label className="flex flex-col gap-1.5 text-xs text-muted-foreground">{tr('Front', 'Frente')}<textarea rows={3} value={front} onChange={(event) => setFront(event.target.value)} className={area} /></label>
			<label className="flex flex-col gap-1.5 text-xs text-muted-foreground">{tr('Back', 'Verso')}<textarea rows={3} value={back} onChange={(event) => setBack(event.target.value)} className={area} /></label>
			<div className="border-t border-[var(--study-rule)] pt-3.5">
				<p className="mb-2.5 text-[13px] font-semibold">{tr('History', 'Histórico')}</p>
				{history.isPending ? (
					<p role="status" className="text-[13px] text-muted-foreground">{tr('Loading review history…', 'Carregando histórico de revisões…')}</p>
				) : (history.data?.items ?? []).length === 0 ? (
					<p className="text-[13px] text-muted-foreground">{card.nextDue <= now && card.intervalDays === 0 ? tr('This card has not been reviewed yet.', 'Este cartão ainda não foi revisado.') : tr('No reviews recorded.', 'Nenhuma revisão registrada.')}</p>
				) : (
					<>
					<div role="img" aria-label={tr('Intervals', 'Intervalos')} className="mb-2.5 flex h-12 items-end gap-1">
						{[...history.data!.items].reverse().map((review) => {
							const days = Math.max(0, (review.nextDue - review.reviewedAt) / 86400);
							return <i key={review.reviewId} className={cn('max-w-10 flex-1 rounded-[2px]', review.rating === 'again' ? 'bg-destructive' : days < 1 ? 'bg-due' : 'bg-foreground')} style={{ height: `${Math.max(4, (days / peak) * 48)}px` }} />;
						})}
					</div>
					<ol className="space-y-0.5">
						{history.data!.items.map((review) => (
							<li key={review.reviewId} className="flex min-h-[26px] items-center gap-2.5 text-[13px]">
								<time dateTime={new Date(review.reviewedAt * 1000).toISOString()} className="w-20 shrink-0 font-mono whitespace-nowrap text-muted-foreground">{date(review.reviewedAt)}</time>
								<span className="flex-1">{ratingLabel(review.rating)}</span>
								<span className="font-mono text-muted-foreground">{review.previousIntervalDays} d</span>
							</li>
						))}
					</ol>
					</>
				)}
			</div>
			{(save.isError || remove.isError || toggleSuspend.isError || resetSchedule.isError) && <p role="alert" className="text-sm text-destructive">{tr('Could not save the change. Try again.', 'Não foi possível salvar a alteração. Tente de novo.')}</p>}
			<div className="flex flex-wrap items-center gap-2 border-t border-[var(--study-rule)] pt-3.5">
				<Button type="button" variant="ghost" className="text-destructive hover:text-destructive" onClick={() => setConfirmDelete(true)}>{tr('Delete', 'Excluir')}</Button>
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
				<Button type="button" className="ml-auto" disabled={!dirty || !front.trim() || save.isPending} onClick={() => save.mutate()}>{tr('Save', 'Salvar')}</Button>
			</div>
			<ConfirmDelete open={confirmDelete} onOpenChange={setConfirmDelete} title={tr('Delete this card?', 'Excluir este cartão?')} description={tr('The card and its review history are removed. This cannot be undone.', 'O cartão e seu histórico de revisões serão removidos. Não dá para desfazer.')} label={tr('Delete card', 'Excluir cartão')} pending={remove.isPending} onConfirm={() => remove.mutate()} />
		</aside>
	);
}
