import { cn } from '@/lib/utils';
import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { buttonVariants } from '@/components/ui/button';
import { formatCount } from '@/lib/catalog';
import { getLocale, tr } from '@/lib/i18n';
import { buildLibrary } from '@/lib/library';
import { useCatalog, useFavorites, useRecent, useSession } from '@/app/data';
import { CourseCover } from '@/components/course-cover';

/** The id of the group of items whose lessons are no longer in the library. */
export const GONE = '__gone';

export type DeckStats = { due: number; total: number; next?: number | null };

/** Enough decks to see what is due; the rest wait behind "Show all". */
const SHOWN = 12;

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
 * The review decks, most due first: cover, title, how much is due, one action.
 * Courses without cards stay out of the way until asked for.
 */
export function CoursePicker({ stats, to, now }: { stats: Map<string, DeckStats>; to: (courseId: string, mode?: 'start' | 'practice') => string; now: number }) {
	const catalog = useCatalog();
	const recent = useRecent();
	const favorites = useFavorites();
	const user = useSession().data?.user;
	const [showEmpty, setShowEmpty] = useState(false);
	const [showAll, setShowAll] = useState(false);
	const favoriteIds = useMemo(() => new Set(favorites.data?.courseIds ?? []), [favorites.data]);
	const entries = useMemo(() => buildLibrary({ catalog: catalog.data, recent: recent.data ?? [], favoriteCourseIds: favoriteIds, query: '', filter: 'all', category: null }).entries, [catalog.data, recent.data, favoriteIds]);
	const decks = useMemo(() => {
		const rows = entries.filter((entry) => stats.has(entry.courseId)).map((entry) => ({ id: entry.courseId, title: entry.course.title, course: entry.course as typeof entry.course | null, favorite: entry.favorite, ...stats.get(entry.courseId)! }));
		if (stats.has(GONE)) rows.push({ id: GONE, title: tr('Lessons no longer in the library', 'Aulas que não estão mais na biblioteca'), course: null, favorite: false, ...stats.get(GONE)! });
		return rows.sort((a, b) => b.due - a.due || Number(b.favorite) - Number(a.favorite) || a.title.localeCompare(b.title));
	}, [entries, stats]);
	const without = entries.filter((entry) => !stats.has(entry.courseId));
	const link = 'min-h-8 touch:min-h-11 rounded-sm underline decoration-[var(--border-strong)] underline-offset-4 hover:text-foreground hover:decoration-current focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none';

	return (
		<section aria-labelledby="decks-heading" className="flex flex-col gap-3">
			<h2 id="decks-heading" className="flex items-baseline gap-2 text-base font-semibold">{tr('Decks', 'Baralhos')}<span className="text-sm font-normal text-muted-foreground">{decks.length}</span></h2>
			<ul aria-labelledby="decks-heading" className="divide-y divide-[var(--study-rule)] border-y border-[var(--study-rule)]">
				{(showAll ? decks : decks.slice(0, SHOWN)).map((deck) => (
					<li key={deck.id} className="relative flex min-h-16 items-center gap-3 px-2 py-2.5 transition-colors hover:bg-[var(--sheet-soft)]">
						{deck.course ? <CourseCover course={deck.course} profile={user?.userId ?? ''} compact className="aspect-[3/4] w-9 shrink-0" /> : <span aria-hidden="true" className="w-9 shrink-0" />}
						<span className="min-w-0 flex-1">
							<Link to={to(deck.id)} className="line-clamp-2 rounded-sm text-sm font-medium wrap-anywhere after:absolute after:inset-0 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">{deck.title}</Link>
							<span className="block text-xs text-muted-foreground">
								{deck.due > 0
									? <><span className="font-medium text-due-text">{tr(`${deck.due} due`, `${deck.due} para hoje`)}</span> {tr(`of ${deck.total}`, `de ${deck.total}`)}</>
									: <>{formatCount(deck.total, tr('card', 'cartão'), tr('cards', 'cartões'))}{deck.next && ` · ${tr(`next ${nextLabel(deck, now)}`, `próximo ${nextLabel(deck, now)}`)}`}</>}
							</span>
						</span>
						<Link
							to={to(deck.id, deck.due > 0 ? 'start' : 'practice')}
							aria-label={deck.due > 0 ? tr(`Review ${deck.due} from ${deck.title}`, `Revisar ${deck.due} de ${deck.title}`) : tr(`Practice ${deck.title}`, `Praticar ${deck.title}`)}
							className={cn(buttonVariants({ variant: deck.due > 0 ? 'outline' : 'ghost', size: 'sm' }), 'relative shrink-0')}
						>
							{deck.due > 0 ? tr(`Review ${deck.due}`, `Revisar ${deck.due}`) : tr('Practice', 'Praticar')}
						</Link>
					</li>
				))}
			</ul>
			{(decks.length > SHOWN || without.length > 0) && (
				<div className="flex flex-wrap gap-x-5 text-sm text-muted-foreground">
					{decks.length > SHOWN && <button type="button" aria-expanded={showAll} onClick={() => setShowAll((value) => !value)} className={link}>{showAll ? tr('Show fewer decks', 'Mostrar menos baralhos') : tr(`Show all ${decks.length} decks`, `Mostrar os ${decks.length} baralhos`)}</button>}
					{without.length > 0 && (
						<button type="button" aria-expanded={showEmpty} onClick={() => setShowEmpty((value) => !value)} className={link}>
							{showEmpty ? tr('Hide courses without cards', 'Ocultar cursos sem cartões') : tr(`Show ${formatCount(without.length, 'course', 'courses')} without cards`, `Mostrar ${formatCount(without.length, 'curso', 'cursos')} sem cartões`)}
						</button>
					)}
				</div>
			)}
			{showEmpty && (
				<ul className="divide-y divide-[var(--study-rule)] text-sm text-muted-foreground">
					{without.map((entry) => (
						<li key={entry.courseId}><Link to={`/course/${encodeURIComponent(entry.courseId)}`} className="flex min-h-11 items-center rounded-sm px-2 wrap-anywhere hover:text-foreground hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">{entry.course.title}</Link></li>
					))}
				</ul>
			)}
		</section>
	);
}
