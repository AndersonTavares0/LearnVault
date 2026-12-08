import { cn } from '@/lib/utils';
import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { buttonVariants } from '@/components/ui/button';
import { formatCount } from '@/lib/catalog';
import { coverIndex } from '@/lib/cover';
import { getLocale, tr } from '@/lib/i18n';
import { buildLibrary } from '@/lib/library';
import { useCatalog, useFavorites, useRecent } from '@/app/data';

/** The id of the group of items whose lessons are no longer in the library. */
export const GONE = '__gone';

export type DeckStats = { due: number; total: number; next?: number | null; stages?: Record<'new' | 'due' | 'learning' | 'mastered', number> };

const STAGE_BAR = { new: 'bg-ink-blue', learning: 'bg-due', due: 'bg-foreground', mastered: 'bg-border-strong' } as const;

/** When a deck's next card comes back: "now" when something is due, "tomorrow 08:00" or a short date otherwise. */
export function nextLabel(deck: Pick<DeckStats, 'due' | 'next'>, now: number): string {
	if (deck.due > 0) return tr('now', 'agora');
	if (!deck.next) return '—';
	const at = new Date(deck.next * 1000);
	const time = at.toLocaleTimeString(getLocale(), { hour: '2-digit', minute: '2-digit' });
	if (at.toDateString() === new Date(now * 1000).toDateString()) return time;
	if (at.toDateString() === new Date((now + 86400) * 1000).toDateString()) return tr(`tomorrow ${time}`, `amanhã ${time}`);
	return at.toLocaleDateString(getLocale(), { day: '2-digit', month: 'short' });
}

/**
 * The review decks as a table (ReviewDecks board): courses that have cards first, most due on top,
 * each with its stage bar, what is due, when the next card returns, and its practice / review actions.
 * Courses without cards stay out of the way until asked for.
 */
export function CoursePicker({ stats, to, now }: { stats: Map<string, DeckStats>; to: (courseId: string, mode?: 'start' | 'practice') => string; now: number }) {
	const catalog = useCatalog();
	const recent = useRecent();
	const favorites = useFavorites();
	const [showEmpty, setShowEmpty] = useState(false);
	const favoriteIds = useMemo(() => new Set(favorites.data?.courseIds ?? []), [favorites.data]);
	const entries = useMemo(() => buildLibrary({ catalog: catalog.data, recent: recent.data ?? [], favoriteCourseIds: favoriteIds, query: '', filter: 'all', category: null }).entries, [catalog.data, recent.data, favoriteIds]);
	const decks = useMemo(() => {
		const rows = entries.filter((entry) => stats.has(entry.courseId)).map((entry) => ({ id: entry.courseId, title: entry.course.title, favorite: entry.favorite, ...stats.get(entry.courseId)! }));
		if (stats.has(GONE)) rows.push({ id: GONE, title: tr('Lessons no longer in the library', 'Aulas que não estão mais na biblioteca'), favorite: false, ...stats.get(GONE)! });
		return rows.sort((a, b) => b.due - a.due || Number(b.favorite) - Number(a.favorite) || a.title.localeCompare(b.title));
	}, [entries, stats]);
	const without = entries.filter((entry) => !stats.has(entry.courseId));
	const stageNames = { new: tr('new', 'novos'), learning: tr('learning', 'aprendendo'), due: tr('in review', 'em revisão'), mastered: tr('mastered', 'dominados') };

	return (
		<>
			<section aria-labelledby="decks-heading" className="overflow-hidden rounded-[14px] border border-border bg-card">
				<div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 px-4 py-3.5 sm:px-5">
					<h2 id="decks-heading" className="font-sans text-[15px] font-semibold">{tr('Decks', 'Baralhos')}</h2>
					<p className="text-xs text-muted-foreground">{tr('one per course, created with its first card', 'um por curso, criado sozinho com o primeiro cartão')}</p>
					<p aria-hidden="true" className="ml-auto flex flex-wrap gap-x-3.5 gap-y-1 text-xs text-muted-foreground">
						{([['new', tr('New', 'Novo')], ['learning', tr('Learning', 'Aprendendo')], ['due', tr('Review', 'Revisão')], ['mastered', tr('Mastered', 'Dominado')]] as const).map(([key, label]) => <span key={key} className="inline-flex items-center gap-1.5"><span className={cn('size-2.5 rounded-[3px]', STAGE_BAR[key])} />{label}</span>)}
					</p>
				</div>
				<div className="overflow-x-auto">
					<table aria-labelledby="decks-heading" className="w-full border-collapse">
						<thead>
							<tr className="border-t border-border text-left text-xs font-medium text-muted-foreground">
								<th scope="col" className="py-2.5 pr-2 pl-4 font-medium sm:pr-3 sm:pl-5">{tr('Deck', 'Baralho')}</th>
								<th scope="col" className="hidden w-80 px-3 py-2.5 font-medium md:table-cell">{tr('Stages', 'Estágios')}</th>
								<th scope="col" className="px-2 py-2.5 text-right font-medium sm:w-[90px] sm:px-3">{tr('Due', 'Devidos')}</th>
								<th scope="col" className="hidden w-[120px] px-3 py-2.5 font-medium sm:table-cell">{tr('Next', 'Próximo')}</th>
								<th scope="col" className="py-2.5 pr-3 pl-2 sm:w-[210px] sm:pr-5 sm:pl-3"><span className="sr-only">{tr('Actions', 'Ações')}</span></th>
							</tr>
						</thead>
						<tbody>
							{decks.map((deck) => (
								<tr key={deck.id} className="border-t border-[var(--study-rule)]">
									<td className="h-12 py-1.5 pr-2 pl-4 sm:pr-3 sm:pl-5">
										<span className="flex min-w-0 items-center gap-2.5 sm:gap-3">
											{deck.id !== GONE && <span aria-hidden="true" className={`cover-plate cover-g${coverIndex(deck.id, deck.title)} h-7 w-2 shrink-0 rounded-[2px] shadow-none`} />}
											<span className="min-w-0">
												<Link to={to(deck.id)} className="block max-w-[140px] truncate font-medium [overflow-wrap:anywhere] hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foreground sm:max-w-72">{deck.title}</Link>
												<span className="block text-xs text-muted-foreground">{formatCount(deck.total, tr('card', 'cartão'), tr('cards', 'cartões'))}</span>
											</span>
										</span>
									</td>
									<td className="hidden px-3 md:table-cell">
										{deck.stages && deck.total > 0 && (
											<span role="img" aria-label={(Object.keys(STAGE_BAR) as (keyof typeof STAGE_BAR)[]).map((key) => `${deck.stages![key]} ${stageNames[key]}`).join(', ')} className="flex h-2 gap-0.5 overflow-hidden rounded">
												{(Object.keys(STAGE_BAR) as (keyof typeof STAGE_BAR)[]).map((key) => deck.stages![key] > 0 && <span key={key} className={STAGE_BAR[key]} style={{ flex: deck.stages![key] }} />)}
											</span>
										)}
									</td>
									<td className={cn('px-2 text-right font-mono text-sm font-medium sm:px-3', deck.due === 0 && 'text-muted-foreground')}>{deck.due}</td>
									<td className="hidden px-3 text-[13px] text-muted-foreground sm:table-cell">{nextLabel(deck, now)}</td>
									<td className="py-1 pr-3 pl-2 text-right sm:pr-5 sm:pl-3">
										<span className="inline-flex gap-1">
											{deck.total > 0 && <Link to={to(deck.id, 'practice')} aria-label={tr(`Practice ${deck.title}`, `Praticar ${deck.title}`)} className={cn(buttonVariants({ variant: 'ghost', size: 'sm' }), 'max-sm:hidden')}>{tr('Practice', 'Praticar')}</Link>}
											<Link to={to(deck.id, deck.due > 0 ? 'start' : undefined)} aria-label={deck.due > 0 ? tr(`Review ${deck.due} from ${deck.title}`, `Revisar ${deck.due} de ${deck.title}`) : tr(`View cards in ${deck.title}`, `Ver cartões de ${deck.title}`)} className={cn(buttonVariants({ variant: 'outline', size: 'sm' }), 'whitespace-nowrap px-2.5 sm:px-3')}>{deck.due > 0 ? tr(`Review ${deck.due}`, `Revisar ${deck.due}`) : tr('View cards', 'Ver cartões')}</Link>
										</span>
									</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			</section>
			{without.length > 0 && (
				<div className="text-sm text-muted-foreground">
					<button type="button" aria-expanded={showEmpty} onClick={() => setShowEmpty((value) => !value)} className="min-h-11 rounded-md underline-offset-4 hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foreground">
						{showEmpty ? tr('Hide courses without cards', 'Ocultar cursos sem cartões') : tr(`Show ${formatCount(without.length, 'course', 'courses')} without cards`, `Mostrar ${formatCount(without.length, 'curso', 'cursos')} sem cartões`)}
					</button>
					{showEmpty && (
						<ul className="mt-1 divide-y divide-[var(--study-rule)]">
							{without.map((entry) => (
								<li key={entry.courseId}><Link to={`/course/${encodeURIComponent(entry.courseId)}`} className="flex min-h-11 items-center truncate hover:text-foreground hover:underline">{entry.course.title}</Link></li>
							))}
						</ul>
					)}
				</div>
			)}
		</>
	);
}
