import { History } from 'lucide-react';
import { useMemo } from 'react';
import { Link } from 'react-router';
import { EmptyState } from '@/components/empty-state';
import { QueryFailure } from '@/components/query-failure';
import { PageHeader } from '@/app/shell';
import { routerPath } from '@/components/course-card';
import { buttonVariants } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { useCatalog, useRecent } from '@/app/data';
import { courseProgress, displayLessonTitle, formatLocationContext } from '@/lib/catalog';
import { getLocale, tr } from '@/lib/i18n';
import { useLocale } from '@/hooks/use-locale';
import { formatDuration } from '@/lib/player';
import { findCourse, findLessonLocation, href } from '@/lib/router';

/**
 * Every lesson the learner watched, most recent first. It is derived from the same study
 * state that drives the resume card, so completing a lesson or moving its position updates
 * this page without a second history store.
 */
export function HistoryPage() {
	useLocale();
	const catalog = useCatalog();
	const recent = useRecent();
	const completed = useMemo(() => new Set((recent.data ?? []).filter((item) => item.completed).map((item) => item.mediaId)), [recent.data]);

	const rows = useMemo(() => {
		const seen = new Set<string>();
		return (recent.data ?? []).flatMap((item) => {
			const location = findLessonLocation(catalog.data ?? null, item.mediaId);
			if (!location) return [];
			const key = `${location.courseId}/${location.lesson.path}`;
			if (seen.has(key)) return [];
			seen.add(key);
			const course = findCourse(catalog.data ?? null, location.courseId);
			const progress = course ? courseProgress(course, completed) : { done: 0, total: 0 };
			return [{ item, location, progress }];
		});
	}, [catalog.data, recent.data, completed]);

	const days = (() => {
		const groups = new Map<string, { label: string; rows: typeof rows }>();
		const today = new Date().toDateString();
		const yesterday = new Date(new Date().setDate(new Date().getDate() - 1)).toDateString();
		for (const row of rows) {
			const date = row.item.updatedAt ? new Date(row.item.updatedAt * 1000) : null;
			const key = date?.toDateString() ?? '';
			const label = !date ? tr('Earlier', 'Antes') : key === today ? tr('Today', 'Hoje') : key === yesterday ? tr('Yesterday', 'Ontem') : date.toLocaleDateString(getLocale(), { weekday: 'long', day: 'numeric', month: 'short' });
			const group = groups.get(key) ?? { label, rows: [] };
			group.rows.push(row);
			groups.set(key, group);
		}
		return [...groups.values()];
	})();
	if (catalog.isPending || recent.isPending) return <p role="status" className="text-muted-foreground">{tr('Loading your history…', 'Carregando seu histórico…')}</p>;
	if (catalog.isError || recent.isError) {
		const failed = catalog.isError ? catalog : recent;
		return <QueryFailure message={tr('Could not load your history.', 'Não foi possível carregar seu histórico.')} retry={() => void failed.refetch()} />;
	}

	return (
		<div className="space-y-8">
			<PageHeader icon={History} title={tr('History', 'Histórico')} description={tr('The lessons you opened, most recent first. Each link resumes where you stopped.', 'As aulas que você abriu, da mais recente para a mais antiga. Cada link retoma de onde você parou.')} />
			{rows.length === 0 ? (
				<EmptyState icon={History} title={tr('No lessons watched yet', 'Nenhuma aula assistida ainda')} actions={<Link to="/" className={buttonVariants()}>{tr('Browse your library', 'Ver sua biblioteca')}</Link>}>
					{tr('Open a course and the lessons you study will appear here.', 'Abra um curso e as aulas que você estudar aparecerão aqui.')}
				</EmptyState>
			) : (
				<div className="space-y-4">
					{days.map(({ label, rows: dayRows }) => (
						<section key={label} aria-label={label} className="overflow-hidden rounded-xl border border-border bg-card">
							<h2 className="px-5 py-3 text-sm font-semibold">{label}</h2>
							<ol aria-label={tr('Watched lessons', 'Aulas assistidas')} className="divide-y divide-[var(--study-rule)] border-t border-[var(--study-rule)]">
								{dayRows.map(({ item, location, progress }) => {
									const watchedAt = item.updatedAt ? new Date(item.updatedAt * 1000) : null;
									const resumeAt = !item.completed && item.positionSeconds > 0 ? item.positionSeconds : undefined;
									const target = routerPath(href('course', location.courseId, location.lesson.path, resumeAt));
									const status = item.completed ? tr('Completed', 'Concluída') : item.positionSeconds > 0 ? tr(`Stopped at ${formatDuration(item.positionSeconds)}`, `Parou em ${formatDuration(item.positionSeconds)}`) : tr('Opened, not started', 'Aberta, não iniciada');
									return (
										<li key={`${location.courseId}/${location.lesson.path}`} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3">
											{watchedAt && <time dateTime={watchedAt.toISOString()} className="w-11 shrink-0 font-mono text-xs text-muted-foreground">{watchedAt.toLocaleTimeString(getLocale(), { hour: '2-digit', minute: '2-digit' })}</time>}
											<span aria-hidden="true" className="h-8 w-1 shrink-0 rounded-sm bg-[#45505C]" />
											<div className="min-w-0 flex-1">
												<h3 className="truncate text-[13px] font-medium">
													<Link to={target} className="underline-offset-4 hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">{displayLessonTitle(location.lesson.title, location.moduleTitle)}</Link>
												</h3>
												<p className="truncate text-xs text-muted-foreground">{formatLocationContext(location.courseTitle, location.moduleTitle)}</p>
											</div>
											<div className="w-full sm:w-40">
												<p className={cn('text-xs', item.completed ? 'text-muted-foreground' : 'text-ink-blue-text')}>{status}</p>
												{progress.total > 0 && (
													<div role="progressbar" aria-label={tr(`Course progress: ${progress.done} of ${progress.total} lessons`, `Progresso do curso: ${progress.done} de ${progress.total} aulas`)} aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.done} className="mt-1 h-0.5 overflow-hidden rounded-full bg-border">
														<div className={cn('h-full rounded-full', item.completed ? 'bg-foreground' : 'bg-ink-blue')} style={{ width: `${(progress.done / progress.total) * 100}%` }} />
													</div>
												)}
											</div>
											<Link to={target} className={cn(buttonVariants({ variant: 'outline', size: 'sm' }), 'min-h-8 px-4')}>{item.completed ? tr('Review', 'Revisar') : tr('Resume', 'Retomar')}</Link>
										</li>
									);
								})}
							</ol>
						</section>
					))}
				</div>
			)}
		</div>
	);
}
