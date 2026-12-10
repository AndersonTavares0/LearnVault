import { Star } from 'lucide-react';
import { useId, type ReactNode } from 'react';
import { Link } from 'react-router';
import { CourseCover } from '@/components/course-cover';
import { CourseManagement } from '@/components/course-management';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useStore } from '@/hooks/use-store';
import { lessonLabels } from '@/components/curriculum';
import { appearanceStore } from '@/lib/appearance';
import { countCatalogNode, formatCount, formatTotalDuration, nodeDurationSeconds } from '@/lib/catalog';
import { getLocale, tr } from '@/lib/i18n';
import type { CourseEntry } from '@/lib/library';
import { studySyncSupported } from '@/lib/player';
import { href } from '@/lib/router';
import { cn } from '@/lib/utils';
import { useToggleCourseFavorite } from '@/app/data';

/** Router paths drop the leading `#` of the canonical hash links built by `href()`. */
export const routerPath = (hash: string) => hash.replace(/^#/, '');

export function ProgressBar({ value, label, action, className }: { value: number; label: string; action?: ReactNode; className?: string }) {
	const id = useId();
	const percent = Math.round(Math.min(1, Math.max(0, value)) * 100);
	return (
		<div className={cn('space-y-1.5', className)}>
			<div role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-labelledby={id} className="h-1 overflow-hidden rounded-full bg-muted">
				<div className="h-full rounded-full bg-primary transition-[width] duration-300" style={{ width: `${percent}%` }} />
			</div>
			<div className="flex flex-wrap items-center justify-between gap-x-2">
				<p id={id} className="meta min-w-0 text-xs leading-relaxed text-muted-foreground">{label}</p>
				{action}
			</div>
		</div>
	);
}

/** "42% complete · 3 lessons left", or its not-started and completed forms. */
export function progressLabel(entry: CourseEntry): string {
	if (entry.total === 0) {
		const { lessons } = countCatalogNode(entry.course);
		return lessons > 0
			? formatCount(lessons, tr('lesson', 'aula'), tr('lessons', 'aulas'))
			: emptyCourseLabel(entry.course);
	}
	const percent = Math.round((entry.done / entry.total) * 100);
	const left = formatCount(entry.total - entry.done, tr('lesson left', 'aula restante'), tr('lessons left', 'aulas restantes'));
	if (entry.status === 'completed') return tr('Completed', 'Concluído');
	if (entry.status === 'not_started') return formatCount(entry.total, tr('lesson', 'aula'), tr('lessons', 'aulas'));
	return `${tr(`${percent}% complete`, `${percent}% concluído`)} · ${left}`;
}

function emptyCourseLabel(course: CourseEntry['course']): string {
	if (course.scanStatus === 'not_started') return tr('Indexing pending', 'Indexação pendente');
	if (course.scanStatus === 'incomplete') return tr('Indexing incomplete', 'Indexação incompleta');
	return tr('No lessons found', 'Nenhuma aula encontrada');
}

type Props = { entry: CourseEntry; profile: string; variant?: 'grid' | 'shelf' | 'list' | 'compact'; canManage?: boolean; /** The one course under way: its cover wears the blue ribbon. */ active?: boolean };

/**
 * The cover anchors the card; the title and study status remain readable beside or below it.
 */
export function CourseCard({ entry, profile, variant = 'grid', canManage = false, active = false }: Props) {
	const look = useStore(appearanceStore);
	const toggle = useToggleCourseFavorite();
	const favoriteError = toggle.isError && (
		<p role="alert" className="mt-2 text-xs text-destructive">
			{tr('Could not update favorites. Try again.', 'Não foi possível atualizar os favoritos. Tente novamente.')}
		</p>
	);
	// Cover, lesson order and registry removal only exist for local courses; a remote course is managed from Settings.
	const manageable = canManage && !entry.course.remote;
	const listed = variant === 'list';
	const lastStudied = entry.lastStudiedAt ? new Date(entry.lastStudiedAt * 1000).toLocaleDateString(getLocale(), { month: 'short', day: 'numeric' }) : '–';
	if (variant === 'compact') {
		const percent = entry.total ? Math.round((entry.done / entry.total) * 100) : 0;
		return (
			<li data-row className="group/row relative -mx-2.5 flex items-center gap-3 rounded-xl px-2.5 py-2.5 transition-colors duration-150 hover:bg-panel/45 has-focus-visible:ring-3 has-focus-visible:ring-ring/50">
				<CourseCover course={entry.course} profile={profile} total={entry.total} compact className="w-10 shrink-0 rounded-md ring-1 ring-border/75" />
				<div className="min-w-0 flex-1">
					<h3 className="truncate text-sm font-semibold">
						<Link to={routerPath(href('course', entry.courseId))} className="after:absolute after:inset-0 after:content-[''] hover:underline focus-visible:outline-none">{entry.course.title}</Link>
					</h3>
					<p className="truncate text-xs text-muted-foreground">{progressLabel(entry)}</p>
				</div>
				<div aria-hidden="true" className="hidden w-32 shrink-0 lg:block">
					<div className="h-0.5 overflow-hidden rounded-full bg-border"><div className="h-full rounded-full bg-primary" style={{ width: `${percent}%` }} /></div>
				</div>
				<p className="hidden w-20 shrink-0 text-right text-xs text-muted-foreground lg:block">{lastStudied}</p>
				{entry.status === 'in_progress' && entry.next ? (
					<Link to={routerPath(href('course', entry.courseId, entry.next.path))} className="relative z-10 inline-flex min-h-11 shrink-0 items-center rounded-md px-1 text-xs font-semibold text-primary hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none" aria-label={tr(`Resume ${entry.course.title}: ${entry.next.title}`, `Retomar ${entry.course.title}: ${entry.next.title}`)}>{tr('Resume', 'Retomar')}</Link>
				) : (
					<span className="shrink-0 text-xs font-semibold text-primary">{tr('Open', 'Abrir')}</span>
				)}
				{manageable && <div className="relative z-10"><CourseManagement course={entry.course} courseId={entry.courseId} lessons={entry.total} compact /></div>}
			</li>
		);
	}
	if (listed) {
		const label = progressLabel(entry);
		return (
			<li data-row className="group/row relative -mx-3 flex items-center gap-4 border-b px-3 py-3 transition-colors duration-150 first:border-t hover:bg-panel/45 has-focus-visible:rounded-xl has-focus-visible:ring-3 has-focus-visible:ring-ring">
				<div className="w-11 shrink-0"><CourseCover course={entry.course} profile={profile} total={entry.total} compact className="aspect-square rounded-md ring-1 ring-border/75" /></div>
				<div className="min-w-0 flex-1">
					<h3 className="text-base font-semibold">
						<Link to={routerPath(href('course', entry.courseId))} title={entry.course.title} className="line-clamp-2 [overflow-wrap:anywhere] after:absolute after:inset-0 after:content-[''] hover:underline">{entry.course.title}</Link>
					</h3>
					<p className="truncate text-sm text-muted-foreground">{entry.next && entry.status === 'in_progress' ? `${tr('Next:', 'Próxima:')} ${entry.next.title}` : entry.total > 0 && entry.status === 'not_started' ? tr('Not started', 'Não iniciado') : label}</p>
				</div>
				<div className="hidden w-56 shrink-0 sm:block">{entry.done > 0 ? <ProgressBar value={entry.done / Math.max(1, entry.total)} label={label} /> : entry.total > 0 && <p className="text-sm text-muted-foreground">{label}</p>}</div>
				<span className="hidden w-32 shrink-0 text-sm text-muted-foreground md:block">{entry.lastStudiedAt ? tr(`Studied ${lastStudied}`, `Estudado ${lastStudied}`) : tr('Not studied', 'Não estudado')}</span>
				{entry.status === 'in_progress' && entry.next ? (
					<Link to={routerPath(href('course', entry.courseId, entry.next.path))} className="relative z-10 inline-flex min-h-11 w-16 shrink-0 items-center justify-end text-sm font-semibold text-primary hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none" aria-label={tr(`Resume ${entry.course.title}: ${entry.next.title}`, `Retomar ${entry.course.title}: ${entry.next.title}`)}>{tr('Resume', 'Retomar')}</Link>
				) : <span className="w-16 shrink-0 text-right text-sm font-semibold text-primary">{tr('Open', 'Abrir')}</span>}
				{manageable && <div className="relative z-10"><CourseManagement course={entry.course} courseId={entry.courseId} lessons={entry.total} compact /></div>}
			</li>
		);
	}
	if (variant === 'grid') {
		const percent = entry.total ? Math.round((entry.done / entry.total) * 100) : 0;
		const counts = countCatalogNode(entry.course);
		const totalDuration = nodeDurationSeconds(entry.course);
		const lessons = entry.total || counts.lessons;
		const chip = 'inline-flex h-5 w-fit items-center rounded-[5px] px-[7px] text-[11px] font-medium';
		const stoppedAt = entry.status === 'in_progress' && entry.next ? lessonLabels(entry.course.children).get(entry.next.path) : undefined;
		const status = entry.status === 'completed'
			? <span className={cn(chip, 'bg-[var(--segment)] text-foreground')}>{tr('Completed', 'Concluído')}</span>
			: entry.done > 0 || entry.status === 'in_progress'
				? <span className={cn(chip, 'bg-ink-blue-soft text-ink-blue-text tabular-nums')}>{percent}%{stoppedAt ? ` · ${tr(`stopped at ${stoppedAt}`, `parou na ${stoppedAt}`)}` : ''}</span>
			: <span className={cn(chip, 'bg-[var(--segment)] text-secondary-foreground')}>{lessons > 0 ? tr('Not started', 'Não iniciado') : emptyCourseLabel(entry.course)}</span>;
		const small = 'size-7 pointer-coarse:size-11';
		return (
			<li className="group/card relative flex min-w-0 flex-col gap-2">
				<div className="relative">
					<Link to={routerPath(href('course', entry.courseId))} tabIndex={-1} aria-hidden="true" className="block transition-transform duration-150 ease-[var(--ease-out)] group-hover/card:-translate-y-0.5 motion-reduce:transition-none">
						<CourseCover course={entry.course} profile={profile} ribbon={active} total={entry.total} className="book-cover w-full ring-0" />
					</Link>
				</div>
				<div className="flex min-w-0 items-start gap-0.5">
					<h3 className="min-w-0 flex-1 text-sm leading-snug font-medium">
						<Link to={routerPath(href('course', entry.courseId))} title={entry.course.title} className="rounded-sm hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
							<span className="line-clamp-2 min-w-0 wrap-anywhere">{entry.course.title}</span>
						</Link>
					</h3>
					{studySyncSupported && (
						<Button variant="ghost" size="icon-sm" aria-pressed={entry.favorite} disabled={toggle.isPending} onClick={() => toggle.mutate({ courseId: entry.courseId, favorite: !entry.favorite })}
							aria-label={entry.favorite ? tr(`Remove ${entry.course.title} from favorites`, `Remover ${entry.course.title} dos favoritos`) : tr(`Add ${entry.course.title} to favorites`, `Adicionar ${entry.course.title} aos favoritos`)}
							className={cn(small, '-mt-1 shrink-0 text-muted-foreground opacity-60 transition-opacity hover:text-foreground focus-visible:opacity-100 group-focus-within/card:opacity-100 group-hover/card:opacity-100 aria-pressed:text-due aria-pressed:opacity-100 [@media(hover:none)]:opacity-100')}>
							<Star className={cn('size-3.5', entry.favorite && 'fill-current')} aria-hidden="true" />
						</Button>
					)}
					{manageable && <CourseManagement course={entry.course} courseId={entry.courseId} lessons={entry.total} compact className={cn(small, '-mt-1 -mr-1 shrink-0 text-muted-foreground opacity-60 group-focus-within/card:opacity-100 group-hover/card:opacity-100 aria-expanded:opacity-100 [@media(hover:none)]:opacity-100')} />}
				</div>
				<span className="text-xs text-muted-foreground tabular-nums">{lessons > 0 ? formatCount(lessons, tr('lesson', 'aula'), tr('lessons', 'aulas')) : ''}{totalDuration > 0 ? ` · ${formatTotalDuration(totalDuration)}` : ''}{look.showCategories && entry.category && entry.category.toLowerCase() !== 'library' ? ` · ${entry.category}` : ''}</span>
				<span className="mt-auto flex flex-wrap gap-1.5">
					{status}
					{counts.missingLessons > 0 && <span className={cn(chip, 'bg-due-soft text-due-text')}>{formatCount(counts.missingLessons, tr('lesson missing', 'aula ausente'), tr('lessons missing', 'aulas ausentes'))}</span>}
				</span>
				{favoriteError}
			</li>
		);
	}
	const shownCategory = entry.category && entry.category.toLowerCase() !== 'library' ? entry.category : null;
	const resumeClass = 'relative z-10 inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center px-1 text-xs font-semibold text-primary hover:underline focus-visible:outline-2 focus-visible:outline-ring';
	return (
		<li data-card className="group/card relative flex min-w-0 flex-col rounded-[var(--radius-lg)] has-focus-visible:ring-2 has-focus-visible:ring-ring has-focus-visible:ring-offset-2 has-focus-visible:ring-offset-background">
			<div className="relative overflow-hidden rounded-[var(--radius-lg)] border border-[var(--study-rule)] bg-muted transition-transform duration-150 ease-[var(--ease-out)] group-hover/card:-translate-y-0.5 motion-reduce:transition-none motion-reduce:group-hover/card:translate-y-0">
				<CourseCover course={entry.course} profile={profile} ribbon={active} total={entry.total} className="aspect-[4/5] w-full rounded-none ring-0" />
				<span aria-hidden="true" className="pointer-events-none absolute inset-y-0 left-0 w-2.5 bg-gradient-to-r from-black/15 to-transparent dark:from-black/30" />
			</div>
			<div className="flex min-w-0 flex-1 flex-col gap-2 pt-2.5 pb-1">
				<h3 className="card-heading min-w-0 text-[0.95rem] leading-snug font-semibold">
					<Link to={routerPath(href('course', entry.courseId))} title={entry.course.title} className="line-clamp-3 [overflow-wrap:anywhere] after:absolute after:inset-0 after:content-[''] hover:underline focus-visible:underline focus-visible:outline-none">{entry.course.title}</Link>
				</h3>
				{entry.total > 0 ? (
					entry.done > 0 && look.showProgress ? (
						<ProgressBar
							value={entry.done / Math.max(1, entry.total)}
							label={progressLabel(entry)}
							action={entry.status === 'in_progress' && entry.next ? (
								<Link to={routerPath(href('course', entry.courseId, entry.next.path))} className={resumeClass} aria-label={tr(`Resume ${entry.course.title}: ${entry.next.title}`, `Retomar ${entry.course.title}: ${entry.next.title}`)}>
									{tr('Resume', 'Retomar')}
								</Link>
							) : undefined}
						/>
					) : (
						<div className="flex flex-wrap items-center justify-between gap-1.5 text-xs text-muted-foreground">
							{entry.status === 'completed' ? (
								<Badge variant="secondary" className="text-primary">{progressLabel(entry)}</Badge>
							) : (
								<span>{progressLabel(entry)}</span>
							)}
							{entry.done > 0 && entry.status === 'in_progress' && entry.next ? (
								<Link to={routerPath(href('course', entry.courseId, entry.next.path))} className={resumeClass} aria-label={tr(`Resume ${entry.course.title}: ${entry.next.title}`, `Retomar ${entry.course.title}: ${entry.next.title}`)}>
									{tr('Resume', 'Retomar')}
								</Link>
							) : look.showCategories && shownCategory ? (
								<Badge variant="outline" className="max-w-[8.5rem] truncate text-[11px] text-muted-foreground">{shownCategory}</Badge>
							) : null}
						</div>
					)
				) : (
					<p className="text-xs text-muted-foreground">{progressLabel(entry)}</p>
				)}
				{(studySyncSupported || manageable) && (
					<div className="relative z-10 mt-auto flex w-fit items-center text-muted-foreground">
						{studySyncSupported && (
							<Button variant="ghost" size="icon" aria-pressed={entry.favorite} disabled={toggle.isPending} onClick={() => toggle.mutate({ courseId: entry.courseId, favorite: !entry.favorite })}
								aria-label={entry.favorite ? tr(`Remove ${entry.course.title} from favorites`, `Remover ${entry.course.title} dos favoritos`) : tr(`Add ${entry.course.title} to favorites`, `Adicionar ${entry.course.title} aos favoritos`)}
								className="opacity-70 transition-opacity group-focus-within/card:opacity-100 group-hover/card:opacity-100 aria-pressed:text-primary aria-pressed:opacity-100 [@media(hover:none)]:opacity-100">
								<Star className={cn(entry.favorite && 'fill-current')} aria-hidden="true" />
							</Button>
						)}
						{manageable && <CourseManagement course={entry.course} courseId={entry.courseId} lessons={entry.total} compact className="opacity-70 transition-opacity group-focus-within/card:opacity-100 group-hover/card:opacity-100 aria-expanded:opacity-100 [@media(hover:none)]:opacity-100" />}
					</div>
				)}
				{favoriteError}
			</div>
		</li>
	);
}
