import { Check, Star } from 'lucide-react';
import { useId, type ReactNode } from 'react';
import { Link } from 'react-router';
import { CourseCover } from '@/components/course-cover';
import { CourseManagement } from '@/components/course-management';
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
			<div role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-labelledby={id} className="h-1 overflow-hidden rounded-full bg-[var(--segment)]">
				<div className="h-full rounded-full bg-ink-blue transition-[width] duration-300" style={{ width: `${percent}%` }} />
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

export type CourseResume = NonNullable<CourseEntry['next']> & { position?: number | null };

type Props = { entry: CourseEntry; profile: string; variant?: 'grid' | 'list' | 'compact'; canManage?: boolean; /** The one course under way: its cover wears the blue ribbon. */ active?: boolean; /** Last-opened unfinished lesson for this course, matching Home and Course. */ resume?: CourseResume | null };

/**
 * The cover anchors the card; the title and study status remain readable beside or below it.
 */
export function CourseCard({ entry, profile, variant = 'grid', canManage = false, active = false, resume }: Props) {
	const look = useStore(appearanceStore);
	const toggle = useToggleCourseFavorite();
	const next = resume ?? entry.next;
	const nextHref = next ? routerPath(href('course', entry.courseId, next.path, resume?.position ?? null)) : null;
	const inProgress = entry.status === 'in_progress' || (entry.status !== 'completed' && Boolean(resume));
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
				<CourseCover course={entry.course} profile={profile} compact className="w-8 shrink-0" />
				<div className="min-w-0 flex-1">
					<h3 className="truncate text-sm font-semibold">
						<Link to={routerPath(href('course', entry.courseId))} className="after:absolute after:inset-0 after:content-[''] hover:underline focus-visible:outline-none">{entry.course.title}</Link>
					</h3>
					<p className="truncate text-xs text-muted-foreground">{progressLabel(entry)}</p>
				</div>
				<div aria-hidden="true" className="hidden w-32 shrink-0 lg:block">
					<div className="h-1 overflow-hidden rounded-full bg-[var(--segment)]"><div className="h-full rounded-full bg-ink-blue" style={{ width: `${percent}%` }} /></div>
				</div>
				<p className="hidden w-20 shrink-0 text-right text-xs text-muted-foreground lg:block">{lastStudied}</p>
				{inProgress && next && nextHref ? (
					<Link to={nextHref} className="relative z-10 inline-flex min-h-11 w-16 shrink-0 items-center justify-end rounded-md px-1 text-sm font-medium underline decoration-[var(--border-strong)] underline-offset-4 hover:decoration-current focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none" aria-label={tr(`Resume ${entry.course.title}: ${next.title}`, `Retomar ${entry.course.title}: ${next.title}`)}>{tr('Resume', 'Retomar')}</Link>
				) : (
					<span className="w-16 shrink-0 px-1 text-right text-sm text-muted-foreground">{tr('Open', 'Abrir')}</span>
				)}
				{manageable && <div className="relative z-10"><CourseManagement course={entry.course} courseId={entry.courseId} lessons={entry.total} compact /></div>}
			</li>
		);
	}
	if (listed) {
		const label = progressLabel(entry);
		return (
			<li data-row className="group/row relative -mx-3 flex items-center gap-4 border-b px-3 py-3 transition-colors duration-150 first:border-t hover:bg-panel/45 has-focus-visible:rounded-xl has-focus-visible:ring-3 has-focus-visible:ring-ring">
				<div className="w-11 shrink-0"><CourseCover course={entry.course} profile={profile} compact className="w-full" /></div>
				<div className="min-w-0 flex-1">
					<h3 className="text-base font-semibold">
						<Link to={routerPath(href('course', entry.courseId))} title={entry.course.title} className="line-clamp-2 [overflow-wrap:anywhere] after:absolute after:inset-0 after:content-[''] hover:underline">{entry.course.title}</Link>
					</h3>
					<p className="truncate text-sm text-muted-foreground">{next && inProgress ? `${tr('Next:', 'Próxima:')} ${next.title}` : entry.total > 0 && entry.status === 'not_started' ? tr('Not started', 'Não iniciado') : label}</p>
				</div>
				<div className="hidden w-56 shrink-0 sm:block">{entry.done > 0 ? <ProgressBar value={entry.done / Math.max(1, entry.total)} label={label} /> : entry.total > 0 && <p className="text-sm text-muted-foreground">{label}</p>}</div>
				<span className="hidden w-32 shrink-0 text-sm text-muted-foreground md:block">{entry.lastStudiedAt ? tr(`Studied ${lastStudied}`, `Estudado ${lastStudied}`) : tr('Not studied', 'Não estudado')}</span>
				{inProgress && next && nextHref ? (
					<Link to={nextHref} className="relative z-10 inline-flex min-h-11 w-16 shrink-0 items-center justify-end text-sm font-medium underline decoration-[var(--border-strong)] underline-offset-4 hover:decoration-current focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none" aria-label={tr(`Resume ${entry.course.title}: ${next.title}`, `Retomar ${entry.course.title}: ${next.title}`)}>{tr('Resume', 'Retomar')}</Link>
				) : <span className="w-16 shrink-0 text-right text-sm text-muted-foreground">{tr('Open', 'Abrir')}</span>}
				{manageable && <div className="relative z-10"><CourseManagement course={entry.course} courseId={entry.courseId} lessons={entry.total} compact /></div>}
			</li>
		);
	}
	const percent = entry.total ? Math.round((entry.done / entry.total) * 100) : 0;
	const counts = countCatalogNode(entry.course);
	const lessons = entry.total || counts.lessons;
	const duration = nodeDurationSeconds(entry.course);
	const started = entry.done > 0 || inProgress;
	const nextNumber = inProgress && next ? lessonLabels(entry.course.children).get(next.path) : undefined;
	const facts = [
		lessons > 0 && formatCount(lessons, tr('lesson', 'aula'), tr('lessons', 'aulas')),
		duration > 0 && formatTotalDuration(duration),
		look.showCategories && entry.category && entry.category.toLowerCase() !== 'library' && entry.category
	].filter(Boolean).join(' · ');
	const action = 'mr-auto inline-flex min-h-8 min-w-8 items-center rounded-sm text-sm font-medium underline decoration-[var(--border-strong)] underline-offset-4 touch:min-h-11 touch:min-w-11 hover:decoration-current focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none';
	const quiet = 'size-8 shrink-0 text-muted-foreground hover:text-foreground';
	return (
		<li data-card className="group/card relative flex min-w-0 flex-col">
			<Link to={routerPath(href('course', entry.courseId))} tabIndex={-1} aria-hidden="true" className="block">
				<CourseCover course={entry.course} profile={profile} ribbon={active} className="w-full" />
			</Link>
			<h3 className="mt-3 mb-2 text-sm leading-snug font-semibold">
				<Link to={routerPath(href('course', entry.courseId))} title={entry.course.title} className="line-clamp-2 rounded-sm wrap-anywhere hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">{entry.course.title}</Link>
			</h3>
			{/* Pinned to the foot of the row, so status and actions line up under one- and two-line titles. */}
			<div className="mt-auto flex flex-col gap-0.5 text-xs text-muted-foreground tabular-nums">
				{started && entry.status !== 'completed' && look.showProgress && (
					<div role="progressbar" aria-label={tr(`Progress in ${entry.course.title}`, `Progresso em ${entry.course.title}`)} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} className="mb-1.5 h-1 overflow-hidden rounded-full bg-[var(--segment)]">
						<div className="h-full rounded-full bg-ink-blue" style={{ width: `${percent}%` }} />
					</div>
				)}
				<p className="flex flex-wrap items-center gap-x-1 text-foreground">
					{entry.status === 'completed'
						? <><Check className="size-3.5" aria-hidden="true" /><span>{tr('Completed', 'Concluído')}</span></>
						: started
							? <span>{percent}%{nextNumber ? ` · ${next?.started ? tr(`stopped at ${nextNumber}`, `parou na ${nextNumber}`) : tr(`next ${nextNumber}`, `próxima ${nextNumber}`)}` : ''}</span>
							: <span>{lessons > 0 ? tr('Not started', 'Não iniciado') : emptyCourseLabel(entry.course)}</span>}
				</p>
				{facts && <p className="truncate" title={facts}>{facts}</p>}
				{counts.missingLessons > 0 && <p className="text-due-text">{formatCount(counts.missingLessons, tr('lesson missing', 'aula ausente'), tr('lessons missing', 'aulas ausentes'))}</p>}
				<div className="mt-1 flex min-h-8 items-center">
					{next && nextHref && entry.status !== 'completed' && (
						<Link to={nextHref} className={cn(action, 'text-foreground')} aria-label={started ? tr(`Resume ${entry.course.title}: ${next.title}`, `Retomar ${entry.course.title}: ${next.title}`) : tr(`Start ${entry.course.title}: ${next.title}`, `Começar ${entry.course.title}: ${next.title}`)}>
							{started ? tr('Resume', 'Retomar') : tr('Start', 'Começar')}
						</Link>
					)}
					{studySyncSupported && (
						<Button variant="ghost" size="icon-sm" aria-pressed={entry.favorite} disabled={toggle.isPending} onClick={() => toggle.mutate({ courseId: entry.courseId, favorite: !entry.favorite })}
							aria-label={entry.favorite ? tr(`Remove ${entry.course.title} from favorites`, `Remover ${entry.course.title} dos favoritos`) : tr(`Add ${entry.course.title} to favorites`, `Adicionar ${entry.course.title} aos favoritos`)}
							className={cn(quiet, 'ml-auto aria-pressed:text-foreground')}>
							<Star className={cn(entry.favorite && 'fill-current')} aria-hidden="true" />
						</Button>
					)}
					{manageable && <CourseManagement course={entry.course} courseId={entry.courseId} lessons={entry.total} compact className={cn(quiet, '-mr-1.5', !studySyncSupported && 'ml-auto')} />}
				</div>
			</div>
			{favoriteError}
		</li>
	);
}
