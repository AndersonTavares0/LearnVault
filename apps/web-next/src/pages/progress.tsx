import { PageSkeleton } from '@/components/skeleton';
import { ArrowRight, ChartNoAxesColumn, Check, History, Lock, Timer } from 'lucide-react';
import { QueryFailure } from '@/components/query-failure';
import { type ReactNode, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { ActivityHeatmap, type DayActivity } from '@/components/activity-heatmap';
import { CourseCover } from '@/components/course-cover';
import { LessonSegments } from '@/components/lesson-segments';
import { Panel } from '@/components/panel';
import { progressLabel, routerPath } from '@/components/course-card';
import { Button, buttonVariants } from '@/components/ui/button';
import { useLocale } from '@/hooks/use-locale';
import { buildGamification, type Badge } from '@/lib/gamification';
import { getLocale, tr } from '@/lib/i18n';
import { formatCount } from '@/lib/catalog';
import { buildLibrary } from '@/lib/library';
import { studySyncSupported } from '@/lib/player';
import { href } from '@/lib/router';
import { cn } from '@/lib/utils';
import { useCatalog, useClaimMission, useFavorites, useFocusSessions, useFocusSummary, useRecent, useRewards, useSession } from '@/app/data';
import { PageHeader } from '@/app/shell';
import type { FocusSessionRecord } from '@/lib/transport';

const weekday = (day: string) => new Date(`${day}T12:00:00`).toLocaleDateString(getLocale(), { weekday: 'short' });
const localDayKey = (seconds: number) => {
	const d = new Date(seconds * 1000);
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/**
 * Progress: the week's focus and a glance at the habit, then study days beside today's missions,
 * then the badges. XP and level stay in one line under the page title.
 */
export function ProgressPage() {
	useLocale();
	const rewards = useRewards();
	const profile = useSession().data?.user?.userId ?? '';
	const focus = useFocusSummary();
	const sessions = useFocusSessions();
	const catalog = useCatalog();
	const recent = useRecent();
	const favorites = useFavorites();
	const claim = useClaimMission();
	const [range, setRange] = useState<'week' | 'all'>('week');
	const [showAllSessions, setShowAllSessions] = useState(false);
	const library = useMemo(() => buildLibrary({ catalog: catalog.data, recent: recent.data ?? [], favoriteCourseIds: new Set(favorites.data?.courseIds ?? []) }), [catalog.data, recent.data, favorites.data]);
	const game = rewards.data ? buildGamification({ rewards: rewards.data, completedCourses: library.entries.filter((entry) => entry.status === 'completed').length }) : null;
	const dayActivity = useMemo(() => {
		const map: Record<string, DayActivity> = {};
		const ensure = (day: string) => (map[day] ??= { score: 0, lessons: 0, completed: 0, focusMinutes: 0 });
		for (const item of recent.data ?? []) {
			if (!item.updatedAt) continue;
			const entry = ensure(localDayKey(item.updatedAt));
			entry.lessons = (entry.lessons ?? 0) + 1;
			if (item.completed) {
				entry.completed = (entry.completed ?? 0) + 1;
				entry.score = (entry.score ?? 0) + 2;
			} else {
				entry.score = (entry.score ?? 0) + 1;
			}
		}
		for (const day of focus.data?.days ?? []) {
			if (day.minutes <= 0) continue;
			const entry = ensure(day.day);
			entry.focusMinutes = (entry.focusMinutes ?? 0) + day.minutes;
			entry.score = (entry.score ?? 0) + Math.max(1, Math.ceil(day.minutes / 15));
		}
		for (const day of rewards.data?.study.activeDaysYear ?? []) {
			const entry = ensure(day);
			entry.score = Math.max(1, entry.score ?? 0);
		}
		return map;
	}, [recent.data, focus.data?.days, rewards.data?.study.activeDaysYear]);
	const allTimeDays = useMemo(() => buildAllTimeChartDays(sessions.data ?? [], rewards.data?.study.today ?? ''), [sessions.data, rewards.data?.study.today]);

	if (!studySyncSupported) return <PageHeader title={tr('Progress', 'Progresso')} description={tr('Study tracking is off on this server.', 'O acompanhamento de estudo está desligado neste servidor.')} />;
	if (rewards.isPending) return <><PageHeader title={tr('Progress', 'Progresso')} /><PageSkeleton label={tr('Loading your progress…', 'Carregando seu progresso…')} /></>;
	// A failed refetch keeps showing the last good data.
	if (!rewards.data || !game) return <><PageHeader title={tr('Progress', 'Progresso')} /><QueryFailure message={rewards.error?.message ?? tr('Could not load your progress.', 'Não foi possível carregar seu progresso.')} retry={() => void rewards.refetch()} /></>;

	const study = rewards.data.study;
	const goal = rewards.data.weeklyGoal;
	const missing = Math.max(0, goal - study.weekActiveDays);

	const minutes = new Map((focus.data?.days ?? []).map((day) => [day.day, day.minutes]));
	const weekDays = study.days.map((day) => ({ day: day.day, label: weekday(day.day), minutes: minutes.get(day.day) ?? 0, active: day.active }));
	const chartDays = range === 'week' ? weekDays : (allTimeDays.length > 0 ? allTimeDays : weekDays);
	const total = range === 'week' ? focus.data?.weekMinutes ?? weekDays.reduce((sum, day) => sum + day.minutes, 0) : focus.data?.totalMinutes ?? 0;
	const focusFailed = focus.isError && !focus.data;
	const noFocus = !focusFailed && chartDays.every((day) => day.minutes === 0);
	const resume = library.resume[0];
	const focusHref = resume
		? routerPath(href('course', resume.location.courseId, resume.location.lesson.path, resume.progress.positionSeconds))
		: routerPath(href('home'));

	const earned = game.badges.filter((badge) => badge.earned).length;
	return (
		<div className="space-y-4">
			<PageHeader icon={ChartNoAxesColumn} title={tr('Progress', 'Progresso')} />

			<section aria-label={tr('Summary', 'Resumo')} className="grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4">
				{[
					{ label: tr('Study time this week', 'Tempo de estudo na semana'), value: ((m) => `${Math.floor(m / 60)} h ${String(Math.round(m % 60)).padStart(2, '0')}`)(focus.data?.weekMinutes ?? weekDays.reduce((sum, day) => sum + day.minutes, 0)), note: tr('from the focus timer', 'pelo timer de foco') },
					{ label: tr('Streak', 'Sequência'), value: tr(`${study.currentStreak} ${study.currentStreak === 1 ? 'day' : 'days'}`, `${study.currentStreak} ${study.currentStreak === 1 ? 'dia' : 'dias'}`), note: tr('a day counts with 1 lesson, 5 min of video or 1 review', 'o dia conta com 1 aula, 5 min de vídeo ou 1 revisão') },
					{ label: tr('Lessons finished', 'Aulas concluídas'), value: String(rewards.data.completedLessons), note: tr('in total', 'no total') },
					{ label: tr('Level', 'Nível'), value: String(game.level.level), note: `${game.level.xp} XP` }
				].map((stat) => (
					<div key={stat.label} className="rounded-[var(--radius-lg)] border border-[var(--study-rule)] bg-card px-5 py-4">
						<p className="text-xs text-muted-foreground">{stat.label}</p>
						<p className="mt-1.5 font-mono text-[1.625rem] leading-tight font-medium tracking-tight tabular-nums">{stat.value}</p>
						<p className="mt-2 text-xs text-muted-foreground">{stat.note}</p>
					</div>
				))}
			</section>

			<Panel className="rounded-xl border border-border bg-card p-5 sm:p-6 [&_[data-level='0']]:border-[var(--border-strong)]/60 [&_[data-level='0']]:bg-panel [&_[aria-hidden='true']>span.border]:border-[var(--border-strong)]/60 [&_[aria-hidden='true']>span.border]:bg-panel">
				<ActivityHeatmap today={study.today} activeDays={study.activeDaysYear} activity={dayActivity} />
			</Panel>

			<div className="grid gap-4 lg:grid-cols-12">
			<Panel className="rounded-xl border border-border bg-card p-5 sm:p-6 lg:col-span-7"><section aria-labelledby="focus-heading" className="space-y-4">
				<div className="flex flex-wrap items-center justify-between gap-2">
					<h2 id="focus-heading" className="font-sans text-[15px] font-semibold">{range === 'week' ? tr('Weekly breakdown', 'Detalhamento semanal') : tr('All-time focus', 'Foco em todo o tempo')}</h2>
					<div role="group" aria-label={tr('Focus time period', 'Período do tempo de foco')} className="inline-flex rounded-[var(--radius)] border border-[var(--study-rule)] bg-panel p-0.5">
						{([['week', tr('This week', 'Esta semana')], ['all', tr('All time', 'Todo o tempo')]] as const).map(([value, text]) => (
							<button key={value} type="button" aria-pressed={range === value} onClick={() => setRange(value)} className={cn('min-h-11 rounded-[calc(var(--radius)-2px)] px-3 text-xs font-medium transition-colors focus-visible:ring-3 focus-visible:ring-ring/60 focus-visible:outline-none sm:text-sm', range === value ? 'bg-card font-semibold text-foreground shadow-2xs' : 'text-muted-foreground hover:text-foreground')}>{text}</button>
						))}
					</div>
				</div>
				{focus.data && <p className="text-sm text-muted-foreground"><span className="font-semibold text-foreground tabular-nums">{formatMinutes(total)}</span> {range === 'week' ? tr('of focus this week.', 'de foco esta semana.') : tr('of focus in total.', 'de foco no total.')} {tr('Only the Pomodoro timer counts here.', 'Só o cronômetro Pomodoro conta aqui.')}</p>}
				{focus.isPending ? (
					<p role="status" className="text-sm text-muted-foreground">{tr('Loading focus statistics…', 'Carregando estatísticas de foco…')}</p>
				) : focusFailed ? (
					<div className="space-y-2">
						<p role="alert" className="text-sm text-destructive">{tr('Focus statistics could not be loaded. No focus total is available right now.', 'Não foi possível carregar as estatísticas de foco. O total de foco está indisponível no momento.')}</p>
						<Button variant="outline" onClick={() => void focus.refetch()}>{tr('Try again', 'Tentar novamente')}</Button>
					</div>
				) : (
					<FocusChart range={range} days={chartDays} emptyAction={noFocus ? <Link to={focusHref} className={buttonVariants({ variant: 'outline' })}>{tr('Start a focus session', 'Iniciar uma sessão de foco')}</Link> : undefined} />
				)}
			</section></Panel>

			<Panel className="rounded-xl border border-border bg-card p-5 sm:p-6 lg:col-span-5"><section aria-labelledby="sessions-heading" className="space-y-2">
				<h2 id="sessions-heading" className="font-sans text-[15px] font-semibold">{tr('Recent sessions', 'Sessões recentes')}</h2>
				{range === 'all' && sessions.isError ? (
					<div className="space-y-2 border-t border-[var(--study-rule)] pt-3">
						<p role="alert" className="text-sm text-destructive">{tr('Focus session history could not be loaded.', 'Não foi possível carregar o histórico de sessões de foco.')}</p>
						<Button variant="outline" onClick={() => void sessions.refetch()}>{tr('Try again', 'Tentar novamente')}</Button>
					</div>
				) : !focusFailed && (sessions.data?.length ?? 0) > 0 && (
					<FocusSessionLog sessions={sessions.data!} expanded={showAllSessions} onToggle={() => setShowAllSessions((value) => !value)} />
				)}
				{!focusFailed && (sessions.data?.length ?? 0) === 0 && <p className="text-sm text-muted-foreground">{tr('No sessions yet.', 'Ainda sem sessões.')}</p>}
			</section></Panel>
			</div>
			<div className="grid gap-4 lg:grid-cols-12">
				<Panel className="rounded-xl border border-border bg-card p-5 sm:p-6 lg:col-span-7"><section aria-labelledby="week-heading" className="space-y-4">
					<h2 id="week-heading" className="text-[15px] font-semibold">{tr('This week', 'Esta semana')}</h2>
					<div className="space-y-1">
						<p className="text-2xl font-semibold tabular-nums">{tr(`${Math.min(study.weekActiveDays, goal)} of ${goal} days`, `${Math.min(study.weekActiveDays, goal)} de ${goal} dias`)}</p>
						<p className="text-sm text-muted-foreground">
							{missing === 0 ? tr('Weekly goal reached.', 'Meta da semana atingida.') : tr(`${formatCount(missing, 'more day', 'more days')} to reach your weekly goal.`, `Faltam ${formatCount(missing, 'dia', 'dias')} para a meta da semana.`)}
							{' '}{study.currentStreak > 0 ? tr(`Streak: ${formatCount(study.currentStreak, 'day', 'days')}.`, `Sequência: ${formatCount(study.currentStreak, 'dia', 'dias')}.`) : tr('No streak yet.', 'Sem sequência ainda.')}
						</p>
					</div>
					<ol aria-label={tr('Study days this week', 'Dias de estudo desta semana')} className="flex justify-between gap-1 sm:justify-start sm:gap-3">
						{weekDays.map((day) => (
							<li key={day.day} className="flex flex-col items-center gap-1.5 text-xs text-muted-foreground">
								<span aria-hidden="true" className={cn('grid size-8 place-items-center rounded-full border', day.active ? 'border-primary bg-primary text-primary-foreground' : day.day === study.today ? 'border-foreground' : 'border-[var(--study-rule)]')}>{day.active && <Check className="size-4" />}</span>
								<span>{day.label}<span className="sr-only">{day.active ? tr(', studied', ', estudou') : tr(', no study', ', sem estudo')}</span></span>
							</li>
						))}
					</ol>
				</section></Panel>

				<Panel className="rounded-xl border border-border bg-card p-5 sm:p-6 lg:col-span-5"><section aria-labelledby="missions-heading" className="space-y-2">
					<h2 id="missions-heading" className="text-[15px] font-semibold">{tr('Today', 'Hoje')}</h2>
					<ul className="divide-y divide-[var(--study-rule)]">
						{game.missions.map((mission) => {
							const done = mission.progress >= mission.target;
							return (
								<li key={mission.id} className="flex min-h-11 items-center gap-3 py-1.5">
									<span aria-hidden="true" className={cn('grid size-5 shrink-0 place-items-center rounded-full border', done ? 'border-primary bg-primary text-primary-foreground' : 'border-border-strong')}>{done && <Check className="size-3" />}</span>
									<p className={cn('min-w-0 flex-1 text-sm', mission.claimed && 'text-muted-foreground')}>{mission.title}</p>
									{mission.claimed ? (
										<span className="shrink-0 text-xs text-muted-foreground">{tr(`Claimed · ${mission.rewardXp} XP`, `Resgatada · ${mission.rewardXp} XP`)}</span>
									) : done ? (
										<Button size="sm" variant="outline" className="min-h-11" disabled={claim.isPending} onClick={() => claim.mutate(mission.id)}>{tr(`Claim ${mission.rewardXp} XP`, `Resgatar ${mission.rewardXp} XP`)}</Button>
									) : (
										<span className="study-timecode shrink-0 text-muted-foreground">{Math.min(mission.progress, mission.target)} / {mission.target}</span>
									)}
								</li>
							);
						})}
					</ul>
				</section></Panel>
			</div>

			<Panel className="rounded-xl border border-border bg-card p-5 sm:p-6"><section aria-labelledby="badges-heading" className="space-y-3">
				<h2 id="badges-heading" className="text-[15px] font-semibold" aria-label={tr(`Badges, ${earned} of ${game.badges.length}`, `Emblemas, ${earned} de ${game.badges.length}`)}>{tr('Badges', 'Emblemas')}<span className="ml-2 text-sm font-normal text-muted-foreground tabular-nums">{tr(`${earned} of ${game.badges.length}`, `${earned} de ${game.badges.length}`)}</span></h2>
				<p className="text-sm text-muted-foreground tabular-nums">{game.level.xp > 0
					? tr(`Level ${game.level.level} · ${game.level.title} · ${game.level.xp} XP · ${game.level.xpToNext} XP to the next level`, `Nível ${game.level.level} · ${game.level.title} · ${game.level.xp} XP · ${game.level.xpToNext} XP para o próximo nível`)
					: tr(`Level ${game.level.level} · ${game.level.title} · 0 of ${game.level.xpToNext} XP until the next level`, `Nível ${game.level.level} · ${game.level.title} · 0 de ${game.level.xpToNext} XP para o próximo nível`)}</p>
				<ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
					{game.badges.map((badge) => <BadgeRow key={badge.id} badge={badge} />)}
				</ul>
			</section></Panel>
			{(catalog.isError && !catalog.data) || (recent.isError && !recent.data) ? (
				<QueryFailure message={tr('Could not load course progress.', 'Não foi possível carregar o progresso dos cursos.')} retry={() => {
					if (catalog.isError) void catalog.refetch();
					if (recent.isError) void recent.refetch();
				}} />
			) : catalog.isPending || recent.isPending ? (
				<p role="status" className="text-sm text-muted-foreground">{tr('Loading course progress…', 'Carregando o progresso dos cursos…')}</p>
			) : <CoursesPanel entries={library.entries} profile={profile} />}

		</div>
	);
}

type LibraryEntries = ReturnType<typeof buildLibrary>['entries'];

/** Where the learner stands in the library: lessons done, courses under way and finished, most recent first. */
function CoursesPanel({ entries, profile }: { entries: LibraryEntries; profile: string }) {
	const finished = entries.filter((entry) => entry.status === 'completed').length;
	const active = entries.filter((entry) => entry.status === 'in_progress').sort((a, b) => (b.lastStudiedAt ?? 0) - (a.lastStudiedAt ?? 0));
	const lessonsDone = entries.reduce((sum, entry) => sum + entry.done, 0);
	const metrics = [
		{ label: tr('Lessons completed', 'Aulas concluídas'), value: lessonsDone },
		{ label: tr('Courses in progress', 'Cursos em andamento'), value: active.length },
		{ label: tr('Courses completed', 'Cursos concluídos'), value: finished }
	];
	return (
		<Panel className="rounded-xl border border-border bg-card p-5 sm:p-6"><section aria-labelledby="courses-heading" className="space-y-4">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<h2 id="courses-heading" className="font-sans text-[15px] font-semibold">{tr('Courses', 'Cursos')}</h2>
				<div className="flex flex-wrap items-center gap-1">
					<Link to={routerPath(href('history'))} className={buttonVariants({ variant: 'ghost', size: 'sm' })}>
						<History aria-hidden="true" />
						{tr('Watch history', 'Histórico de aulas')}
					</Link>
					<Link to={routerPath(href('home'))} className={buttonVariants({ variant: 'ghost', size: 'sm' })}>{tr('All courses', 'Todos os cursos')}<ArrowRight aria-hidden="true" /></Link>
				</div>
			</div>
			<dl className="grid grid-cols-3 gap-3 rounded-lg border border-[var(--study-rule)] bg-card p-3 sm:gap-6 sm:px-5 sm:py-4">
				{metrics.map(({ label, value }) => <div key={label} className="flex flex-col-reverse gap-1">
					<dt className="text-xs leading-tight text-muted-foreground sm:text-sm">{label}</dt>
					<dd className="text-xl font-semibold tabular-nums sm:text-2xl">{value}</dd>
				</div>)}
			</dl>
			{active.length === 0 ? (
				<p className="text-sm text-muted-foreground">{tr('No course under way. Open a lesson and it shows up here.', 'Nenhum curso em andamento. Abra uma aula e ele aparece aqui.')}</p>
			) : (
				<ul className="divide-y divide-[var(--study-rule)]">
					{active.slice(0, 6).map((entry) => {
						const studied = entry.lastStudiedAt ? new Date(entry.lastStudiedAt * 1000).toLocaleDateString(getLocale(), { month: 'short', day: 'numeric' }) : null;
						const context = [studied && tr(`Last studied ${studied}`, `Estudado ${studied}`), entry.next && `${tr('next:', 'próxima:')} ${entry.next.title}`].filter(Boolean).join(' · ');
						return (
							<li key={entry.courseId} className="flex items-center gap-4 py-4 first:pt-0 last:pb-0">
								<div className="w-24 shrink-0 sm:w-36">
									<CourseCover course={entry.course} profile={profile} done={entry.done} total={entry.total} compact className="aspect-[4/3] w-full" />
								</div>
								<div className="min-w-0 flex-1 space-y-2">
									<div className="min-w-0 space-y-0.5">
										<Link to={routerPath(href('course', entry.courseId))} title={entry.course.title} className="line-clamp-1 rounded-sm font-semibold text-foreground underline-offset-4 hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">{entry.course.title}</Link>
										<p className="text-xs text-muted-foreground">{progressLabel(entry)}</p>
										{context && <p className="wrap-anywhere text-xs text-muted-foreground">{context}</p>}
									</div>
									<LessonSegments done={entry.done} total={entry.total} current={entry.done} tall className="max-w-sm" />
								</div>
								{entry.next && (
									<Link to={routerPath(href('course', entry.courseId, entry.next.path))} className={cn(buttonVariants({ variant: 'outline' }), 'min-h-11 shrink-0 px-4')}>
										{tr('Resume', 'Retomar')}
									</Link>
								)}
							</li>
						);
					})}
				</ul>
			)}
		</section></Panel>
	);
}

type ChartDay = { day: string; label: string; minutes: number; active: boolean };

/** Hours and minutes, short: "1h 5m", "35m". */
function formatMinutes(total: number): string {
	const minutes = Math.max(0, Math.round(total));
	const hours = Math.floor(minutes / 60);
	return hours > 0 ? `${hours}h ${minutes % 60}m` : `${minutes}m`;
}

/**
 * Buckets historical completed focus sessions for the All-time chart: daily up to 14 distinct days,
 * or monthly across longer history, capped cleanly to readable chart points.
 */
function buildAllTimeChartDays(sessions: FocusSessionRecord[], today: string): ChartDay[] {
	const completed = sessions.filter((session) => session.kind === 'focus' && session.completed && session.endedAt > 0);
	if (completed.length === 0) return [];
	const byDay = new Map<string, number>();
	for (const session of completed) {
		const day = localDayKey(session.endedAt);
		byDay.set(day, (byDay.get(day) ?? 0) + Math.floor(session.actualSeconds / 60));
	}
	const sortedDays = [...byDay.keys()].sort();
	const useMonths = sortedDays.length > 14;
	if (!useMonths) {
		const recent = sortedDays.slice(-10);
		return recent.map((day) => ({
			day,
			label: new Date(`${day}T12:00:00`).toLocaleDateString(getLocale(), { month: 'short', day: 'numeric' }),
			minutes: byDay.get(day) ?? 0,
			active: day === today || (byDay.get(day) ?? 0) > 0
		}));
	}
	const byMonth = new Map<string, number>();
	for (const [day, mins] of byDay.entries()) {
		const month = day.slice(0, 7);
		byMonth.set(month, (byMonth.get(month) ?? 0) + mins);
	}
	return [...byMonth.entries()]
		.sort(([a], [b]) => a.localeCompare(b))
		.slice(-12)
		.map(([month, mins]) => ({
			day: month,
			label: new Date(`${month}-15T12:00:00`).toLocaleDateString(getLocale(), { month: 'short' }),
			minutes: mins,
			active: mins > 0
		}));
}

/**
 * Focus minutes for each day of the week (or all-time buckets) as a smooth area, with the peak labelled.
 * The numbers are also in a table for screen readers, so nothing depends on seeing the curve.
 */
function FocusChart({ range, days, emptyAction }: { range: 'week' | 'all'; days: ChartDay[]; emptyAction?: ReactNode }) {
	const width = 700;
	const empty = days.every((day) => day.minutes === 0);
	const height = 170;
	const top = 28;
	const max = Math.max(1, ...days.map((day) => day.minutes));
	const step = days.length > 1 ? (width - 40) / (days.length - 1) : 0;
	const points = days.map((day, index) => ({ x: days.length === 1 ? width / 2 : 20 + index * step, y: top + (1 - day.minutes / max) * (height - top - 8) }));
	// A smooth line through the points: each segment's control points sit a third of the way along.
	const line = points.map((point, index) => {
		if (index === 0) return `M${point.x},${point.y}`;
		const before = points[index - 1];
		const dx = (point.x - before.x) / 3;
		return `C${before.x + dx},${before.y} ${point.x - dx},${point.y} ${point.x},${point.y}`;
	}).join(' ');
	const area = points.length > 1 ? `${line} L${points.at(-1)!.x},${height} L${points[0].x},${height} Z` : '';
	const peak = days.findIndex((day) => day.minutes === max && day.minutes > 0);
	const chartLabel = range === 'week'
		? tr('Chart of focus minutes for each day this week; the same numbers are in the table below.', 'Gráfico dos minutos de foco em cada dia desta semana; os mesmos números estão na tabela abaixo.')
		: tr('Chart of focus minutes across recorded study periods; the same numbers are in the table below.', 'Gráfico dos minutos de foco ao longo dos períodos registrados; os mesmos números estão na tabela abaixo.');
	return (
		<div className="flex flex-1 flex-col">
			{!empty ? (
				<svg viewBox={`0 0 ${width} ${height + 24}`} role="img" aria-label={chartLabel} className="mt-2 w-full">
				{area && <path d={area} className="fill-brand-tint" />}
				{points.length > 1 && <path d={line} fill="none" strokeWidth="2.5" strokeLinecap="round" className="stroke-primary" />}
				{peak >= 0 && (
					<g>
						<circle cx={points[peak].x} cy={points[peak].y} r="4.5" className="fill-card stroke-primary" strokeWidth="2.5" />
						<text x={points[peak].x} y={Math.max(14, points[peak].y - 12)} textAnchor="middle" fontSize="13" fontWeight="700" className="fill-foreground">{formatMinutes(days[peak].minutes)}</text>
					</g>
				)}
				{days.map((day, index) => (
					<g key={day.day}>
						<text x={points[index].x} y={height + 16} textAnchor="middle" fontSize="12" className={day.active ? 'fill-foreground font-bold' : 'fill-muted-foreground'}>{day.label}</text>
					</g>
				))}
			</svg>
			) : (
				<div className="mt-1 flex flex-1 flex-col items-start gap-2.5 rounded-[var(--radius-lg)] border border-[var(--study-rule)] bg-panel/35 p-5 sm:p-6">
					<div className="flex items-center gap-2 text-foreground">
						<Timer className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
						<p className="font-semibold">{tr('No focus time yet', 'Ainda sem tempo de foco')}</p>
					</div>
					<p className="max-w-md text-sm text-muted-foreground">{tr('Start the Pomodoro timer in a lesson and each session shows up here, day by day.', 'Inicie o cronômetro Pomodoro numa aula e cada sessão aparece aqui, dia a dia.')}</p>
					{emptyAction && <div className="pt-1">{emptyAction}</div>}
				</div>
			)}
			<div className="sr-only">
				<table aria-label={tr('Focus minutes by day', 'Minutos de foco por dia')}>
					<caption>{tr('Focus minutes by day', 'Minutos de foco por dia')}</caption>
					<thead><tr><th scope="col">{tr('Day', 'Dia')}</th><th scope="col">{tr('Minutes', 'Minutos')}</th></tr></thead>
					<tbody>{days.map((day) => <tr key={day.day}><th scope="row">{day.label}</th><td>{day.minutes}</td></tr>)}</tbody>
				</table>
			</div>
		</div>
	);
}

function FocusSessionLog({ sessions, expanded, onToggle }: { sessions: FocusSessionRecord[]; expanded: boolean; onToggle: () => void }) {
	const visible = expanded ? sessions.slice(0, 20) : sessions.slice(0, 5);
	const kindLabel = (kind: FocusSessionRecord['kind']) =>
		kind === 'focus' ? tr('Focus', 'Foco') : kind === 'short' ? tr('Short break', 'Pausa curta') : tr('Long break', 'Pausa longa');
	return (
		<div className="border-t border-[var(--study-rule)] pt-3">
			<div className="flex items-center justify-between gap-2">
				<h3 className="text-sm font-semibold">{tr('Recent sessions', 'Sessões recentes')}</h3>
				{sessions.length > 5 && (
					<Button variant="ghost" size="sm" onClick={onToggle}>{expanded ? tr('Show less', 'Mostrar menos') : tr(`Show ${Math.min(20, sessions.length)}`, `Mostrar ${Math.min(20, sessions.length)}`)}</Button>
				)}
			</div>
			<ul className="mt-2 divide-y divide-[var(--study-rule)] text-sm">
				{visible.map((session) => (
					<li key={session.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
						<span className="font-medium text-foreground">{kindLabel(session.kind)}</span>
						<span className="study-timecode text-xs text-muted-foreground">{formatMinutes(session.actualSeconds / 60)}</span>
						<span className={cn('text-xs', session.completed ? 'text-primary' : 'text-muted-foreground')}>
							{session.completed ? tr('Completed', 'Concluída') : tr('Stopped early', 'Encerrada antes')}
						</span>
						<time dateTime={new Date(session.endedAt * 1000).toISOString()} className="ml-auto text-xs text-muted-foreground">
							{new Date(session.endedAt * 1000).toLocaleDateString(getLocale(), { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
						</time>
					</li>
				))}
			</ul>
		</div>
	);
}

/** A badge card: earned badges stand out with a filled check and card surface; locked badges sit recessed with a lock and progress. */
function BadgeRow({ badge }: { badge: Badge }) {
	return (
		<li className={cn(
			'flex min-h-11 items-center justify-between gap-3 rounded-[var(--radius)] border px-3.5 py-2.5 text-sm transition-colors',
			badge.earned
				? 'border-primary/35 bg-card text-foreground'
				: 'border-dashed border-[var(--study-rule)] bg-panel/35 text-muted-foreground'
		)}>
			<div className="flex min-w-0 items-center gap-2.5">
				<span
					aria-hidden="true"
					className={cn(
						'grid size-6 shrink-0 place-items-center rounded-full',
						badge.earned
							? 'bg-primary text-primary-foreground'
							: 'border border-[var(--border-strong)]/60 bg-muted text-muted-foreground'
					)}
				>
					{badge.earned ? <Check className="size-3.5" /> : <Lock className="size-3.5" />}
				</span>
				<p className={cn('min-w-0', badge.earned && 'font-medium')}>{badge.title}</p>
			</div>
			<p className={cn('shrink-0 text-xs tabular-nums', badge.earned ? 'font-medium text-primary' : 'text-muted-foreground')}>
				{badge.earned ? tr('Earned', 'Conquistada') : (
					<>
						<span aria-hidden="true">{badge.progress}/{badge.target}</span>
						<span className="sr-only">{tr(`Locked, ${badge.progress} of ${badge.target}`, `Bloqueada, ${badge.progress} de ${badge.target}`)}</span>
					</>
				)}
			</p>
		</li>
	);
}
