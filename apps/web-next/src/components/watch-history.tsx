import { Search } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Link, useLocation } from 'react-router';
import { ConfirmDelete } from '@/components/confirm-delete';
import { EmptyState } from '@/components/empty-state';
import { FilterGroup } from '@/components/filter-group';
import { QueryFailure } from '@/components/query-failure';
import { routerPath } from '@/components/course-card';
import { Button, buttonVariants } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { useCatalog, useRecent, useSession } from '@/app/data';
import { displayLessonTitle, formatCount, formatLocationContext, lessonPageCount } from '@/lib/catalog';
import { coverIndex } from '@/lib/cover';
import { getLocale, tr } from '@/lib/i18n';
import { useLocale } from '@/hooks/use-locale';
import { formatDuration, mediaPlaybackKind } from '@/lib/player';
import { findLessonPdf } from '@/lib/pdf';
import { normalizeForSearch } from '@/lib/search';
import { Input } from '@/components/ui/input';
import { findLessonLocation, href } from '@/lib/router';

const CLEARED_KEY = 'learnvault:history-cleared-at';
// One browser can serve several accounts; the key without an account is the one older versions wrote.
const clearedKey = (userId: string) => `${CLEARED_KEY}:${userId}`;
const readClearedAt = (userId: string) => {
	try {
		return Number(localStorage.getItem(clearedKey(userId)) ?? localStorage.getItem(CLEARED_KEY)) || 0;
	} catch {
		return 0;
	}
};

const FIRST_ROWS = 10;
const MORE_ROWS = 100;

/**
 * Every lesson the learner watched, most recent first. It is derived from the same study
 * state that drives the resume card, so completing a lesson or moving its position updates
 * this list without a second history store. A section of Progress; `#history` opens the page on it.
 */
export function WatchHistory({ className }: { className?: string }) {
	useLocale();
	const catalog = useCatalog();
	const recent = useRecent();
	// "Clear history" only hides what was opened so far: progress and completion stay on the server.
	const userId = useSession().data?.user?.userId ?? '';
	const [clearedAt, setClearedAt] = useState(() => readClearedAt(userId));
	const [confirmClear, setConfirmClear] = useState(false);
	const clearHistory = () => {
		const now = Math.floor(Date.now() / 1000);
		try {
			localStorage.setItem(clearedKey(userId), String(now));
		} catch {
			// Private mode: the list is only cleared for this visit.
		}
		setClearedAt(now);
		setConfirmClear(false);
	};

	const rows = useMemo(() => {
		const seen = new Set<string>();
		return (recent.data ?? []).flatMap((item) => {
			// No date: marked as studied elsewhere, never opened here.
			if (item.updatedAt === 0 || (item.updatedAt && item.updatedAt <= clearedAt)) return [];
			const location = findLessonLocation(catalog.data ?? null, item.mediaId);
			if (!location) return [];
			const key = `${location.courseId}/${location.lesson.path}`;
			if (seen.has(key)) return [];
			seen.add(key);
			return [{ item, location }];
		});
	}, [catalog.data, recent.data, clearedAt]);

	// One formatter for the whole list: toLocaleTimeString builds its own on every row.
	const clock = new Intl.DateTimeFormat(getLocale(), { hour: '2-digit', minute: '2-digit' });
	const [text, setText] = useState('');
	const [kind, setKind] = useState<'all' | 'video' | 'audio' | 'pdf'>('all');
	const [limit, setLimit] = useState(FIRST_ROWS);
	const list = useRef<HTMLDivElement>(null);
	const kindOf = (lesson: (typeof rows)[number]['location']['lesson']) => (findLessonPdf(lesson) ? 'pdf' : lesson.media[0] ? mediaPlaybackKind(lesson.media[0]) : 'video');
	const kindCount = (value: string) => rows.filter((row) => kindOf(row.location.lesson) === value).length;
	const kinds = [{ value: 'video' as const, label: tr('Video', 'Vídeo') }, { value: 'pdf' as const, label: 'PDF' }, { value: 'audio' as const, label: tr('Audio', 'Áudio') }].map((option) => ({ ...option, count: kindCount(option.value) })).filter((option) => option.count > 0);
	const shown = rows.filter((row) => (kind === 'all' || kindOf(row.location.lesson) === kind) && (!text.trim() || normalizeForSearch(`${row.location.lesson.title} ${row.location.courseTitle}`).includes(normalizeForSearch(text))));

	const showMore = () => {
		flushSync(() => setLimit(limit + MORE_ROWS));
		list.current?.querySelectorAll<HTMLAnchorElement>('li a')[limit]?.focus();
	};

	const days = (() => {
		const groups = new Map<string, { label: string; total: number; rows: typeof rows }>();
		const today = new Date().toDateString();
		const yesterday = new Date(new Date().setDate(new Date().getDate() - 1)).toDateString();
		shown.forEach((row, index) => {
			const date = row.item.updatedAt ? new Date(row.item.updatedAt * 1000) : null;
			const key = date?.toDateString() ?? '';
			const label = !date ? tr('Earlier', 'Antes') : key === today ? tr('Today', 'Hoje') : key === yesterday ? tr('Yesterday', 'Ontem') : date.toLocaleDateString(getLocale(), { weekday: 'long', day: 'numeric', month: 'short' });
			const group = groups.get(key) ?? { label, total: 0, rows: [] };
			group.total += 1;
			if (index < limit) group.rows.push(row);
			groups.set(key, group);
		});
		return [...groups.values()].filter((group) => group.rows.length > 0);
	})();
	const title = useRef<HTMLHeadingElement>(null);
	const { hash } = useLocation();
	const pending = catalog.isPending || recent.isPending;
	useEffect(() => {
		if (hash !== '#history' || pending) return;
		title.current?.scrollIntoView?.({ block: 'start' });
		title.current?.focus({ preventScroll: true });
	}, [hash, pending]);
	const heading = (
		<div className="mb-3 flex items-baseline gap-2">
			<h2 id="history-heading" ref={title} tabIndex={-1} className="scroll-mt-20 rounded-sm text-base font-semibold outline-none focus-visible:ring-3 focus-visible:ring-ring/50">{tr('Watch history', 'Histórico de aulas')}</h2>
			{rows.length > 0 && <span className="ml-auto text-xs text-muted-foreground">{formatCount(rows.length, tr('lesson opened', 'aula aberta'), tr('lessons opened', 'aulas abertas'))}</span>}
		</div>
	);
	if (pending) return <section aria-labelledby="history-heading" className={className}>{heading}<p role="status" className="text-sm text-muted-foreground">{tr('Loading your history…', 'Carregando seu histórico…')}</p></section>;
	if (catalog.isError || recent.isError) {
		const failed = catalog.isError ? catalog : recent;
		return <section aria-labelledby="history-heading" className={className}>{heading}<QueryFailure message={tr('Could not load your history.', 'Não foi possível carregar seu histórico.')} retry={() => void failed.refetch()} /></section>;
	}

	return (
		<section aria-labelledby="history-heading" className={className}>
			{heading}
			{rows.length > 0 && (
				<div className="mb-4 flex flex-wrap items-center gap-2">
					<div className="relative min-w-0 flex-1 basis-60">
						<Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
						<Input type="search" value={text} onChange={(event) => { setText(event.target.value); setLimit(FIRST_ROWS); }} aria-label={tr('Search lesson or course', 'Buscar aula ou curso')} placeholder={tr('Search lesson or course', 'Buscar aula ou curso')} className="pl-9" />
					</div>
					{kinds.length > 1 && <FilterGroup label={tr('Type', 'Tipo')} value={kind} onChange={(value) => { setKind(value); setLimit(FIRST_ROWS); }} options={[{ value: 'all', label: tr('All', 'Tudo') }, ...kinds]} />}
					<button type="button" className="ml-auto inline-flex min-h-8 items-center rounded-sm px-1 text-sm text-muted-foreground underline decoration-[var(--border-strong)] underline-offset-4 touch:min-h-11 hover:text-foreground hover:decoration-current focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none" onClick={() => setConfirmClear(true)}>{tr('Clear history', 'Limpar histórico')}</button>
				</div>
			)}
			{rows.length === 0 ? (
				<p className="text-sm text-muted-foreground">
					<span className="font-medium text-foreground">{clearedAt > 0 && (recent.data ?? []).length > 0 ? tr('Your history is clear', 'Seu histórico está limpo') : tr('No lessons watched yet', 'Nenhuma aula assistida ainda')}</span>{'. '}
					{tr('The lessons you study will appear here.', 'As aulas que você estudar aparecerão aqui.')}
				</p>
			) : shown.length === 0 ? (
				<EmptyState icon={Search} title={tr('No lessons match', 'Nenhuma aula encontrada')} actions={<Button onClick={() => { setText(''); setKind('all'); }}>{tr('Clear filters', 'Limpar filtros')}</Button>}>
					{tr('The search reads the lesson and the course name.', 'A busca lê o nome da aula e do curso.')}
				</EmptyState>
			) : (
				<div ref={list} className="space-y-6">
					{days.map(({ label, total, rows: dayRows }) => (
						<section key={label} aria-label={label}>
							<h3 className="flex items-baseline gap-2.5 pb-2 text-sm font-semibold"><span className="first-letter:uppercase">{label}</span><span className="text-xs font-normal text-muted-foreground">{formatCount(total, tr('lesson', 'aula'), tr('lessons', 'aulas'))}</span></h3>
							<ol aria-label={tr('Watched lessons', 'Aulas assistidas')} className="divide-y divide-[var(--study-rule)] border-y border-[var(--study-rule)]">
								{dayRows.map(({ item, location }) => {
									const watchedAt = item.updatedAt ? new Date(item.updatedAt * 1000) : null;
									const stopped = !item.completed && item.positionSeconds > 0;
									const pages = findLessonPdf(location.lesson) ? lessonPageCount(location.lesson) : null;
									const status = item.completed ? tr('Completed', 'Concluída')
										: !stopped ? tr('Opened', 'Aberta')
										: !findLessonPdf(location.lesson) ? tr(`Stopped at ${formatDuration(item.positionSeconds)}`, `Parou em ${formatDuration(item.positionSeconds)}`)
										: pages ? tr(`Page ${item.positionSeconds} of ${pages}`, `Página ${item.positionSeconds} de ${pages}`) : tr(`Page ${item.positionSeconds}`, `Página ${item.positionSeconds}`);
									// The whole row is one link: the title stretches over it, and "Resume" only shows what it does.
									return (
										<li key={`${location.courseId}/${location.lesson.path}`} className="relative grid grid-cols-[0.375rem_minmax(0,1fr)_auto] items-center gap-x-3 px-2 py-2.5 hover:bg-[var(--segment)]/50 has-[a:focus-visible]:ring-3 has-[a:focus-visible]:ring-ring/50 max-sm:gap-y-0.5 sm:h-12 sm:grid-cols-[4rem_0.375rem_minmax(0,6fr)_minmax(0,5fr)_9rem_4.5rem] sm:py-0">
											<time dateTime={watchedAt?.toISOString()} className="text-xs whitespace-nowrap text-muted-foreground max-sm:col-start-3 max-sm:row-start-2 max-sm:text-right">{watchedAt && clock.format(watchedAt)}</time>
											<span aria-hidden="true" className={`cloth-tick cover-g${coverIndex(location.courseId, location.courseTitle)} h-6 w-1.5 rounded-[2px] max-sm:row-span-2 max-sm:row-start-1 max-sm:h-8`} />
											<h4 className="truncate text-sm font-medium max-sm:row-start-1">
												<Link to={routerPath(href('course', location.courseId, location.lesson.path))} className="outline-none after:absolute after:inset-0">{displayLessonTitle(location.lesson.title, location.moduleTitle)}</Link>
											</h4>
											<p className="truncate text-xs text-muted-foreground max-sm:col-start-2 max-sm:row-start-2">{formatLocationContext(location.courseTitle, location.moduleTitle)}</p>
											<p className={cn('text-xs whitespace-nowrap max-sm:col-start-3 max-sm:row-start-1 max-sm:text-right sm:text-right', stopped ? 'font-medium text-ink-blue-text' : 'text-muted-foreground')}>{status}</p>
											{!item.completed && <span aria-hidden="true" className={cn(buttonVariants({ variant: 'outline', size: 'xs' }), 'max-sm:hidden')}>{stopped ? tr('Resume', 'Retomar') : tr('Open', 'Abrir')}</span>}
										</li>
									);
								})}
							</ol>
						</section>
					))}
					{shown.length > limit && <Button type="button" variant="outline" onClick={showMore}>{tr(`Show ${Math.min(MORE_ROWS, shown.length - limit)} more`, `Mostrar mais ${Math.min(MORE_ROWS, shown.length - limit)}`)}</Button>}
				</div>
			)}
			<ConfirmDelete open={confirmClear} onOpenChange={setConfirmClear} title={tr('Clear history?', 'Limpar o histórico?')} description={tr('The list will be emptied in this browser. Your progress, completed lessons and notes are kept.', 'A lista será esvaziada neste navegador. Seu progresso, as aulas concluídas e as notas são mantidos.')} label={tr('Clear history', 'Limpar histórico')} onConfirm={clearHistory} />
		</section>
	);
}
