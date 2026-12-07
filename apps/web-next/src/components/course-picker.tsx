import { cn } from '@/lib/utils';
import { ChevronRight } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { formatCount } from '@/lib/catalog';
import { tr } from '@/lib/i18n';
import { buildLibrary } from '@/lib/library';
import { useCatalog, useFavorites, useRecent } from '@/app/data';

/** The id of the group of items whose lessons are no longer in the library. */
export const GONE = '__gone';

export type DeckStats = { due: number; total: number; stages?: Record<'new' | 'due' | 'learning' | 'mastered', number> };

const STAGE_BAR = { new: 'bg-ink-blue', due: 'bg-due', learning: 'bg-foreground', mastered: 'bg-border-strong' } as const;

/**
 * The review decks as a plain list: courses that have cards first, most due on top, each a single
 * link with what is waiting inside. Courses without cards stay out of the way until asked for.
 */
export function CoursePicker({ stats, to }: { stats: Map<string, DeckStats>; to: (courseId: string) => string }) {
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

	return (
		<>
			<section aria-labelledby="decks-heading" className="overflow-hidden rounded-xl border border-border bg-card">
				<div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-5 py-3.5">
					<h2 id="decks-heading" className="font-sans text-[15px] font-semibold">{tr('Decks', 'Baralhos')}</h2>
					<p className="text-xs text-muted-foreground">{tr('one per course, created with its first card', 'um por curso, criado sozinho com o primeiro cartão')}</p>
					<p aria-hidden="true" className="ml-auto flex gap-3 text-xs text-muted-foreground">
						{([['new', tr('New', 'Novo')], ['due', tr('Due', 'A vencer')], ['learning', tr('Learning', 'Aprendendo')], ['mastered', tr('Mastered', 'Dominado')]] as const).map(([key, label]) => <span key={key} className="inline-flex items-center gap-1.5"><span className={cn('size-2 rounded-sm', STAGE_BAR[key])} />{label}</span>)}
					</p>
				</div>
				<ul className="divide-y divide-[var(--study-rule)] border-t border-[var(--study-rule)]">
					{decks.map((deck) => (
						<li key={deck.id}>
							<Link to={to(deck.id)} className="group flex min-h-14 items-center gap-4 px-5 py-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foreground">
								<span className="min-w-0 flex-1">
									<span className="block truncate font-medium [overflow-wrap:anywhere]">{deck.title}</span>
									<span className="block text-sm text-muted-foreground">{formatCount(deck.total, tr('card', 'cartão'), tr('cards', 'cartões'))}</span>
								</span>
								{deck.stages && deck.total > 0 && (
									<span aria-hidden="true" className="hidden h-1.5 w-80 shrink-0 gap-px overflow-hidden rounded-full bg-border sm:flex">
										{(Object.keys(STAGE_BAR) as (keyof typeof STAGE_BAR)[]).map((key) => deck.stages![key] > 0 && <span key={key} className={STAGE_BAR[key]} style={{ width: `${(deck.stages![key] / deck.total) * 100}%` }} />)}
									</span>
								)}
								<span className={deck.due > 0 ? 'shrink-0 text-sm font-medium text-foreground' : 'shrink-0 text-sm text-muted-foreground'}>{deck.due > 0 ? tr(`${deck.due} due`, `${deck.due} ${deck.due === 1 ? 'vence' : 'vencem'}`) : tr('Nothing due', 'Nada vence')}</span>
								<ChevronRight className="size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" aria-hidden="true" />
							</Link>
						</li>
					))}
				</ul>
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
