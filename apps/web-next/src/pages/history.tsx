import { PageSkeleton } from '@/components/skeleton';
import { History } from 'lucide-react';
import { useDeferredValue, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { ConfirmDelete } from '@/components/confirm-delete';
import { EmptyState } from '@/components/empty-state';
import { QueryFailure } from '@/components/query-failure';
import { PageHeader } from '@/app/shell';
import { routerPath } from '@/components/course-card';
import { Button, buttonVariants } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { useCatalog, useRecent } from '@/app/data';
import { courseProgress, displayLessonTitle, formatLocationContext, lessonDurationSeconds, lessonPageCount } from '@/lib/catalog';
import { getLocale, tr } from '@/lib/i18n';
import { useLocale } from '@/hooks/use-locale';
import { formatDuration, mediaPlaybackKind } from '@/lib/player';
import { findLessonPdf } from '@/lib/pdf';
import { normalizeForSearch } from '@/lib/search';
import { Input } from '@/components/ui/input';
import { findCourse, findLessonLocation, href } from '@/lib/router';

const CLEARED_KEY = 'learnvault:history-cleared-at';
const readClearedAt = () => {
	try {
		return Number(localStorage.getItem(CLEARED_KEY)) || 0;
	} catch {
		return 0;
	}
};

/**
 * Every lesson the learner watched, most recent first. It is derived from the same study
 * state that drives the resume card, so completing a lesson or moving its position updates
 * this page without a second history store.
 */
export function HistoryPage() {
	useLocale();
	const catalog = useCatalog();
	const recent = useRecent();
	// "Clear history" only hides what was opened so far: progress and completion stay on the server.
	const [clearedAt, setClearedAt] = useState(readClearedAt);
	const [confirmClear, setConfirmClear] = useState(false);
	const clearHistory = () => {
		const now = Math.floor(Date.now() / 1000);
		try {
			localStorage.setItem(CLEARED_KEY, String(now));
		} catch {
			// Private mode: the list is only cleared for this visit.
		}
		setClearedAt(now);
		setConfirmClear(false);
	};
	const completed = useMemo(() => new Set((recent.data ?? []).filter((item) => item.completed).map((item) => item.mediaId)), [recent.data]);

	const rows = useMemo(() => {
		const seen = new Set<string>();
		const progressByCourse = new Map<string, ReturnType<typeof courseProgress>>();
		return (recent.data ?? []).flatMap((item) => {
			if (item.updatedAt && item.updatedAt <= clearedAt) return [];
			const location = findLessonLocation(catalog.data ?? null, item.mediaId);
			if (!location) return [];
			const key = `${location.courseId}/${location.lesson.path}`;
			if (seen.has(key)) return [];
			seen.add(key);
			const course = findCourse(catalog.data ?? null, location.courseId);
			const progress = progressByCourse.get(location.courseId) ?? (course ? courseProgress(course, completed) : { done: 0, total: 0 });
			progressByCourse.set(location.courseId, progress);
			return [{ item, location, progress }];
		});
	}, [catalog.data, recent.data, completed, clearedAt]);

	// One formatter for the whole list: toLocaleTimeString builds its own on every row.
	const clock = new Intl.DateTimeFormat(getLocale(), { hour: '2-digit', minute: '2-digit' });
	// A long history paints its newest rows at once; the rest follows in an interruptible render.
	const complete = useDeferredValue(true, false);
	const [text, setText] = useState('');
	const [kind, setKind] = useState<'all' | 'video' | 'audio' | 'pdf'>('all');
	const kindOf = (lesson: (typeof rows)[number]['location']['lesson']) => (findLessonPdf(lesson) ? 'pdf' : lesson.media[0] ? mediaPlaybackKind(lesson.media[0]) : 'video');
	const shown = rows.filter((row) => (kind === 'all' || kindOf(row.location.lesson) === kind) && (!text.trim() || normalizeForSearch(`${row.location.lesson.title} ${row.location.courseTitle}`).includes(normalizeForSearch(text))));

	// The list is the whole study state, so the label only claims 30 days when that is true.
	const oldest = rows.reduce((min, row) => Math.min(min, row.item.updatedAt ?? Number.POSITIVE_INFINITY), Number.POSITIVE_INFINITY);
	const windowLabel = oldest >= new Date().getTime() / 1000 - 30 * 86400 ? tr('Last 30 days', 'Últimos 30 dias') : tr('All history', 'Todo o histórico');

	const days = (() => {
		const groups = new Map<string, { label: string; rows: typeof rows }>();
		const today = new Date().toDateString();
		const yesterday = new Date(new Date().setDate(new Date().getDate() - 1)).toDateString();
		for (const row of shown) {
			const date = row.item.updatedAt ? new Date(row.item.updatedAt * 1000) : null;
			const key = date?.toDateString() ?? '';
			const label = !date ? tr('Earlier', 'Antes') : key === today ? tr('Today', 'Hoje') : key === yesterday ? tr('Yesterday', 'Ontem') : date.toLocaleDateString(getLocale(), { weekday: 'long', day: 'numeric', month: 'short' });
			const group = groups.get(key) ?? { label, rows: [] };
			group.rows.push(row);
			groups.set(key, group);
		}
		return [...groups.values()];
	})();
	if (catalog.isPending || recent.isPending) return <PageSkeleton label={tr('Loading your history…', 'Carregando seu histórico…')} />;
	if (catalog.isError || recent.isError) {
		const failed = catalog.isError ? catalog : recent;
		return <QueryFailure page message={tr('Could not load your history.', 'Não foi possível carregar seu histórico.')} retry={() => void failed.refetch()} />;
	}

	return (
		<div className="space-y-8">
			<PageHeader icon={History} title={tr('Watch history', 'Histórico de aulas')} description={tr('What you opened and where you stopped', 'O que você abriu e onde parou')} actions={rows.length > 0 && <Button type="button" variant="ghost" size="sm" className="text-muted-foreground" onClick={() => setConfirmClear(true)}>{tr('Clear history', 'Limpar histórico')}</Button>} />
			{rows.length > 0 && (
				<div className="flex flex-wrap items-center gap-2">
					<Input type="search" value={text} onChange={(event) => setText(event.target.value)} aria-label={tr('Search lesson or course', 'Buscar aula ou curso')} placeholder={tr('Search lesson or course', 'Buscar aula ou curso')} className="h-9 w-72 bg-card" />
					<div role="group" aria-label={tr('Type', 'Tipo')} className="flex gap-1">
						{([['all', tr('All', 'Tudo')], ['video', tr('Video', 'Vídeo')], ['pdf', 'PDF'], ['audio', tr('Audio', 'Áudio')]] as const).map(([id, label]) => (
							<button key={id} type="button" aria-pressed={kind === id} onClick={() => setKind(id)} className={cn('min-h-9 rounded-md border px-3 text-sm transition-colors', kind === id ? 'border-foreground bg-foreground text-background' : 'border-border bg-card text-foreground hover:bg-muted')}>{label}</button>
						))}
					</div>
					<span className="ms-auto text-[13px] text-muted-foreground">{windowLabel}</span>
				</div>
			)}
			{rows.length === 0 ? (
				<EmptyState icon={History} title={tr('No lessons watched yet', 'Nenhuma aula assistida ainda')} actions={<Link to="/" className={buttonVariants()}>{tr('Browse your library', 'Ver sua biblioteca')}</Link>}>
					{tr('Open a course and the lessons you study will appear here.', 'Abra um curso e as aulas que você estudar aparecerão aqui.')}
				</EmptyState>
			) : days.length === 0 ? (
				<p role="status" className="text-sm text-muted-foreground">{tr('No lessons match.', 'Nenhuma aula encontrada.')}</p>
			) : (
				<div className="space-y-4">
					{(complete ? days : days.slice(0, 3)).map(({ label, rows: dayRows }) => (
						<section key={label} aria-label={label} className="overflow-hidden rounded-xl border border-border bg-card">
							<h2 className="flex items-baseline gap-2 px-5 py-3 text-sm font-semibold">{label}<span className="font-mono text-xs font-normal text-muted-foreground">{tr(dayRows.length === 1 ? '1 lesson' : `${dayRows.length} lessons`, dayRows.length === 1 ? '1 aula' : `${dayRows.length} aulas`)}</span></h2>
							<ol aria-label={tr('Watched lessons', 'Aulas assistidas')} className="divide-y divide-[var(--study-rule)] border-t border-[var(--study-rule)]">
								{(complete ? dayRows : dayRows.slice(0, 40)).map(({ item, location, progress }) => {
									const watchedAt = item.updatedAt ? new Date(item.updatedAt * 1000) : null;
									const resumeAt = !item.completed && item.positionSeconds > 0 ? item.positionSeconds : undefined;
									const target = routerPath(href('course', location.courseId, location.lesson.path, resumeAt));
									const pdf = Boolean(findLessonPdf(location.lesson));
									const totalDuration = pdf ? null : lessonDurationSeconds(location.lesson);
									const pages = pdf ? lessonPageCount(location.lesson) : null;
									const status = item.completed
										? tr('Completed', 'Concluída')
										: item.positionSeconds > 0
											? pdf
												? pages
													? tr(`Page ${item.positionSeconds} of ${pages}`, `Página ${item.positionSeconds} de ${pages}`)
													: tr(`Page ${item.positionSeconds}`, `Página ${item.positionSeconds}`)
												: totalDuration
													? tr(`Stopped at ${formatDuration(item.positionSeconds)} / ${formatDuration(totalDuration)}`, `Parou em ${formatDuration(item.positionSeconds)} / ${formatDuration(totalDuration)}`)
													: tr(`Stopped at ${formatDuration(item.positionSeconds)}`, `Parou em ${formatDuration(item.positionSeconds)}`)
											: totalDuration
												? tr(`Opened · ${formatDuration(totalDuration)}`, `Aberta · ${formatDuration(totalDuration)}`)
												: pages
													? tr(`Opened · ${pages} p.`, `Aberta · ${pages} p.`)
													: tr('Opened, not started', 'Aberta, não iniciada');
									return (
										<li key={`${location.courseId}/${location.lesson.path}`} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-2.5 [contain-intrinsic-size:auto_3.5rem] [content-visibility:auto]">
											{watchedAt && <time dateTime={watchedAt.toISOString()} className="min-w-11 shrink-0 font-mono text-xs whitespace-nowrap text-muted-foreground">{clock.format(watchedAt)}</time>}
											<span aria-hidden="true" className="h-8 w-1 shrink-0 rounded-sm bg-[#45505C]" />
											<div className="min-w-0 flex-1">
												<h3 className="truncate text-[13px] font-medium">
													<Link to={target} className="underline-offset-4 hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">{displayLessonTitle(location.lesson.title, location.moduleTitle)}</Link>
												</h3>
												<p className="truncate text-xs text-muted-foreground">{formatLocationContext(location.courseTitle, location.moduleTitle)}</p>
											</div>
											<div className="w-full sm:w-40 sm:shrink-0">
												<p className={cn('text-xs', item.completed ? 'text-muted-foreground' : 'text-ink-blue-text')}>{status}</p>
												{item.completed ? (
													<div role="progressbar" aria-label={tr('Lesson completed', 'Aula concluída')} aria-valuemin={0} aria-valuemax={1} aria-valuenow={1} className="mt-1 h-0.5 overflow-hidden rounded-full bg-border">
														<div className="h-full w-full rounded-full bg-foreground" />
													</div>
												) : progress.total > 0 && (
													<div role="progressbar" aria-label={tr(`Course progress: ${progress.done} of ${progress.total} lessons`, `Progresso do curso: ${progress.done} de ${progress.total} aulas`)} aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.done} className="mt-1 h-0.5 overflow-hidden rounded-full bg-border">
														<div className="h-full rounded-full bg-ink-blue" style={{ width: `${(progress.done / progress.total) * 100}%` }} />
													</div>
												)}
											</div>
											<Link to={target} className={cn(buttonVariants({ variant: 'outline', size: 'sm' }), 'min-h-8 w-24 justify-center px-4')}>{item.completed ? tr('Review', 'Revisar') : tr('Resume', 'Retomar')}</Link>
										</li>
									);
								})}
							</ol>
						</section>
					))}
				</div>
			)}
			<ConfirmDelete open={confirmClear} onOpenChange={setConfirmClear} title={tr('Clear history?', 'Limpar o histórico?')} description={tr('The list will be emptied. Your progress, completed lessons and notes are kept.', 'A lista será esvaziada. Seu progresso, as aulas concluídas e as notas são mantidos.')} label={tr('Clear history', 'Limpar histórico')} onConfirm={clearHistory} />
		</div>
	);
}
