import { PageSkeleton } from '@/components/skeleton';
import { Award, BookOpen, CirclePlay, GraduationCap, Library, Lock, Trophy, type LucideIcon } from 'lucide-react';
import { QueryFailure } from '@/components/query-failure';
import { useQuery } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { ActivityHeatmap, type DayActivity } from '@/components/activity-heatmap';
import { FilterGroup } from '@/components/filter-group';
import { WeekMarks } from '@/components/week-marks';
import { routerPath } from '@/components/course-card';
import { Button, buttonVariants } from '@/components/ui/button';
import { useLocale } from '@/hooks/use-locale';
import { buildGamification, type Badge } from '@/lib/gamification';
import { formatCount } from '@/lib/catalog';
import { getLocale, tr } from '@/lib/i18n';
import { buildLibrary } from '@/lib/library';
import { studySyncSupported } from '@/lib/player';
import { href, findLessonLocations } from '@/lib/router';
import { cn } from '@/lib/utils';
import { useCatalog, useClaimMission, useFavorites, useFocusSessions, useFocusSummary, useRecent, useRewards } from '@/app/data';
import { PageHeader } from '@/app/shell';
import { transport, type FocusSessionRecord } from '@/lib/transport';

type Period = 'week' | 'month' | 'year';
type ChartDay = { day: string; label: string; minutes: number; active: boolean; today?: boolean };

const block = 'min-w-0 border-t border-[var(--study-rule)] pt-5';
const heading = 'text-base font-semibold';
const caption = 'text-xs text-muted-foreground';
/** Fallback daily focus goal when the server sends no "fifty minutes" mission. */
const DAILY_GOAL_MINUTES = 50;

const dayKey = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
const localDayKey = (seconds: number) => dayKey(new Date(seconds * 1000));
const parseDay = (day: string) => new Date(`${day}T12:00:00`);
const weekday = (day: string) => parseDay(day).toLocaleDateString(getLocale(), { weekday: 'short' });
const shortDate = (day: string) => parseDay(day).toLocaleDateString(getLocale(), { day: 'numeric', month: 'short' });

/** "0 min", "35 min", "2 h", "1 h 5 min". */
function formatMinutes(total: number): string {
	const minutes = Math.max(0, Math.round(total));
	const hours = Math.floor(minutes / 60);
	const rest = minutes % 60;
	return hours === 0 ? `${rest} min` : rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}

/** "25:00" or "1:02:03". */
function formatClock(seconds: number): string {
	const s = Math.max(0, Math.round(seconds));
	const h = Math.floor(s / 3600);
	const m = Math.floor((s % 3600) / 60);
	const rest = String(s % 60).padStart(2, '0');
	return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${rest}` : `${m}:${rest}`;
}

/** The chart's x axis for each period: seven days, the last thirty days, or the last twelve months. */
function buildPeriodDays(period: Period, today: string, weekDays: ChartDay[], dayMinutes: Map<string, number>): ChartDay[] {
	if (period === 'week') return weekDays;
	const now = parseDay(today);
	if (period === 'month') {
		return Array.from({ length: 30 }, (_, index) => {
			const date = new Date(now);
			date.setDate(date.getDate() - (29 - index));
			const day = dayKey(date);
			const minutes = dayMinutes.get(day) ?? 0;
			return { day, label: String(date.getDate()), minutes, active: minutes > 0, today: day === today };
		});
	}
	return Array.from({ length: 12 }, (_, index) => {
		const date = new Date(now.getFullYear(), now.getMonth() - (11 - index), 15, 12);
		const month = dayKey(date).slice(0, 7);
		let minutes = 0;
		for (const [day, value] of dayMinutes) if (day.startsWith(month)) minutes += value;
		return { day: month, label: date.toLocaleDateString(getLocale(), { month: 'short' }), minutes, active: minutes > 0, today: index === 11 };
	});
}

/**
 * Progress: the weekly goal leads, with the period's numbers beside it. Below, open sections: study days, focus per
 * day beside the recent sessions, then missions, level with badges, and the course table.
 */
export function ProgressPage() {
	useLocale();
	const rewards = useRewards();
	const focus = useFocusSummary();
	const sessions = useFocusSessions();
	const catalog = useCatalog();
	const recent = useRecent();
	const favorites = useFavorites();
	const claim = useClaimMission();
	const cards = useQuery({ queryKey: ['flashcards', 'all'], enabled: studySyncSupported, queryFn: () => transport.listFlashcards() });
	const cardStats = useQuery({
		queryKey: ['flashcards', 'stats'],
		enabled: studySyncSupported && typeof transport.flashcardStats === 'function',
		queryFn: () => transport.flashcardStats!()
	});
	const [period, setPeriod] = useState<Period>('week');
	const [showAllSessions, setShowAllSessions] = useState(false);
	const library = useMemo(() => buildLibrary({ catalog: catalog.data, recent: recent.data ?? [], favoriteCourseIds: new Set(favorites.data?.courseIds ?? []) }), [catalog.data, recent.data, favorites.data]);
	const game = rewards.data ? buildGamification({ rewards: rewards.data, completedCourses: library.entries.filter((entry) => entry.status === 'completed').length }) : null;
	const focusWeekDays = focus.data?.days;
	const focusYearDays = focus.data?.yearDays;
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
		for (const day of focusYearDays ?? focusWeekDays ?? []) {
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
	}, [recent.data, focusWeekDays, focusYearDays, rewards.data?.study.activeDaysYear]);
	// Focus minutes per day: server-aggregated 365-day totals when available, falling back to recent sessions.
	const dayMinutes = useMemo(() => {
		const map = new Map<string, number>();
		if (focusYearDays !== undefined) {
			for (const day of focusYearDays) map.set(day.day, day.minutes);
		} else {
			for (const session of sessions.data ?? []) {
				if (session.kind !== 'focus' || !session.completed || session.endedAt <= 0) continue;
				const day = localDayKey(session.endedAt);
				map.set(day, (map.get(day) ?? 0) + Math.floor(session.actualSeconds / 60));
			}
		}
		for (const day of focusWeekDays ?? []) map.set(day.day, day.minutes);
		return map;
	}, [sessions.data, focusWeekDays, focusYearDays]);
	// Lessons finished this week, per course, for the course table.
	const weekStart = rewards.data?.study.days[0]?.day;
	const weekLessons = useMemo(() => {
		const counts = new Map<string, number>();
		if (!weekStart) return counts;
		const since = parseDay(weekStart).getTime() / 1000 - 12 * 3600;
		const items = (recent.data ?? []).filter((item) => item.completed && (item.updatedAt ?? 0) >= since);
		for (const location of findLessonLocations(catalog.data ?? null, items.map((item) => item.mediaId)).values()) counts.set(location.courseId, (counts.get(location.courseId) ?? 0) + 1);
		return counts;
	}, [catalog.data, recent.data, weekStart]);

	if (!studySyncSupported) return <PageHeader title={tr('Progress', 'Progresso')} description={tr('Study tracking is off on this server.', 'O acompanhamento de estudo está desligado neste servidor.')} />;
	if (rewards.isPending) return <><PageHeader title={tr('Progress', 'Progresso')} /><PageSkeleton label={tr('Loading your progress…', 'Carregando seu progresso…')} /></>;
	// A failed refetch keeps showing the last good data.
	if (!rewards.data || !game) return <><PageHeader title={tr('Progress', 'Progresso')} /><QueryFailure page message={rewards.error?.message ?? tr('Could not load your progress.', 'Não foi possível carregar seu progresso.')} retry={() => void rewards.refetch()} /></>;

	const study = rewards.data.study;
	const goal = rewards.data.weeklyGoal;
	const weekDays: ChartDay[] = study.days.map((day) => ({ day: day.day, label: weekday(day.day), minutes: dayMinutes.get(day.day) ?? 0, active: day.active, today: day.day === study.today }));
	const chartDays = buildPeriodDays(period, study.today, weekDays, dayMinutes);
	const periodMinutes = period === 'week' ? focus.data?.weekMinutes ?? weekDays.reduce((sum, day) => sum + day.minutes, 0) : chartDays.reduce((sum, day) => sum + day.minutes, 0);
	const focusFailed = focus.isError && !focus.data;
	const noFocus = !focusFailed && chartDays.every((day) => day.minutes === 0);
	const dailyGoal = rewards.data.dailyFocusMinutes ?? rewards.data.missions.find((mission) => mission.id === 'focus-fifty')?.target ?? DAILY_GOAL_MINUTES;
	const resume = library.resume[0];
	const focusHref = resume
		? routerPath(href('course', resume.location.courseId, resume.location.lesson.path, resume.progress.positionSeconds))
		: routerPath(href('home'));
	const sessionsCapped = focus.data?.yearDays === undefined && (sessions.data?.length ?? 0) >= 100;

	const first = shortDate(study.days[0]?.day ?? study.today);
	const last = shortDate(study.days.at(-1)?.day ?? study.today);
	const rangeText = period === 'week'
		? tr(`Week of ${first} to ${last}`, `Semana de ${first} a ${last}`)
		: period === 'month' ? tr('Last 30 days', 'Últimos 30 dias') : tr('Last 12 months', 'Últimos 12 meses');
	const periodNote = period === 'week' ? tr('this week', 'esta semana') : period === 'month' ? tr('last 30 days', 'últimos 30 dias') : tr('last 12 months', 'últimos 12 meses');
	const reviewed = cardStats.data ? cardStats.data[period] : (cards.data ?? []).filter((card) => card.intervalDays > 0).length;
	const dueCards = (cards.data ?? []).filter((card) => !card.suspended && card.nextDue <= cards.dataUpdatedAt / 1000).length;
	const missing = Math.max(0, goal - study.weekActiveDays);
	// Longest and average focus day, from the finished sessions on record.
	const focusDays = [...dayMinutes.entries()].filter(([, minutes]) => minutes > 0);
	const longest = focusDays.reduce<[string, number] | null>((best, entry) => (!best || entry[1] > best[1] ? entry : best), null);
	const average = focusDays.length > 0 ? focusDays.reduce((sum, [, minutes]) => sum + minutes, 0) / focusDays.length : 0;

	return (
		<div className="space-y-8">
			<PageHeader
				title={tr('Progress', 'Progresso')}
				description={rangeText}
				actions={
					<FilterGroup label={tr('Period', 'Período')} value={period} onChange={setPeriod} options={[
						{ value: 'week', label: tr('Week', 'Semana') },
						{ value: 'month', label: tr('Month', 'Mês') },
						{ value: 'year', label: tr('Year', 'Ano') }
					]} />
				}
			/>

			<section aria-label={tr('Summary', 'Resumo')} className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)] lg:gap-12">
				<div className="flex min-w-0 flex-col gap-3">
					<div>
						<h2 className={heading}>{tr('Weekly goal', 'Meta da semana')}</h2>
						<p className="mt-1 text-[1.75rem] leading-tight font-semibold tabular-nums">{study.weekActiveDays > goal ? formatCount(study.weekActiveDays, tr('day', 'dia'), tr('days', 'dias')) : tr(`${study.weekActiveDays} of ${goal} ${goal === 1 ? 'day' : 'days'}`, `${study.weekActiveDays} de ${goal} ${goal === 1 ? 'dia' : 'dias'}`)}</p>
						<p className={cn(caption, 'mt-1')}>
							{missing === 0 ? tr(`Goal of ${goal} reached`, `Meta de ${goal} atingida`) : tr(`${missing} to go`, `${missing === 1 ? 'Falta' : 'Faltam'} ${missing}`)}
							{' · '}{tr(`streak ${formatCount(study.currentStreak, 'day', 'days')}, best ${study.longestStreak}`, `sequência de ${formatCount(study.currentStreak, 'dia', 'dias')}, recorde ${study.longestStreak}`)}
						</p>
					</div>
					<WeekMarks days={study.days} today={study.today} label={tr('Study days this week', 'Dias de estudo desta semana')} />
				</div>
				<dl className="divide-y divide-[var(--study-rule)] max-sm:border-t max-sm:border-[var(--study-rule)] sm:grid sm:grid-cols-3 sm:divide-x sm:divide-y-0">
					<Stat label={tr('Study time', 'Tempo de estudo')} value={focus.data ? formatMinutes(periodMinutes) : '—'} note={focusFailed ? tr('focus time unavailable', 'tempo de foco indisponível') : tr(`focus timer, ${periodNote}`, `timer de foco, ${periodNote}`)} />
					<Stat label={tr('Lessons finished', 'Aulas concluídas')} value={rewards.data.completedLessons.toLocaleString(getLocale())} note={tr('in total', 'no total')} />
					<Stat label={tr('Cards reviewed', 'Cartões revisados')} value={cards.data ? reviewed.toLocaleString(getLocale()) : '—'} note={cards.data ? tr(`${cards.data.length} cards, ${dueCards} due`, `${cards.data.length} cartões, ${dueCards} para revisar`) : tr('cards unavailable', 'cartões indisponíveis')} />
				</dl>
			</section>

			<div className={block}>
				<ActivityHeatmap
					today={study.today}
					activeDays={study.activeDaysYear}
					activity={dayActivity}
					aside={<>
						<div><p className={caption}>{tr('Longest day', 'Dia mais longo')}</p><p className="tabular-nums">{longest ? formatMinutes(longest[1]) : '—'}{longest && <> {tr('on', 'em')} {shortDate(longest[0])}</>}</p></div>
						<div><p className={caption}>{tr('Average on focus days', 'Média nos dias de foco')}</p><p className="tabular-nums">{average > 0 ? formatMinutes(average) : '—'}</p></div>
					</>}
				/>
			</div>

			<div className="grid gap-8 lg:grid-cols-[1.3fr_1fr] lg:gap-12">
				<section aria-labelledby="focus-heading" className={cn(block, 'space-y-2')}>
					<div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
						<h2 id="focus-heading" className={heading}>{tr('Focus per day', 'Foco por dia')}</h2>
						<p className={cn(caption, 'min-w-0')}>
							{period === 'year' ? tr('minutes by month', 'minutos por mês') : tr(`daily goal ${dailyGoal} min`, `meta diária de ${dailyGoal} min`)}
						</p>
						{focus.data && <p className={cn(caption, 'ml-auto tabular-nums')}>{formatMinutes(focus.data.totalMinutes)} {tr('in total', 'no total')}</p>}
					</div>
					{focus.isPending ? (
						<p role="status" className="text-sm text-muted-foreground">{tr('Loading focus statistics…', 'Carregando estatísticas de foco…')}</p>
					) : focusFailed ? (
						<div className="space-y-2">
							<p role="alert" className="text-sm text-destructive">{tr('Focus statistics could not be loaded. No focus total is available right now.', 'Não foi possível carregar as estatísticas de foco. O total de foco está indisponível no momento.')}</p>
							<Button variant="outline" onClick={() => void focus.refetch()}>{tr('Try again', 'Tentar novamente')}</Button>
						</div>
					) : (
						<>
							{noFocus ? (
								<p className="text-sm text-muted-foreground">
									<span className="font-medium text-foreground">{tr('No focus time yet', 'Ainda sem tempo de foco')}</span>{'. '}
									{tr('Start the Pomodoro timer in a lesson and each session shows up here, day by day.', 'Inicie o cronômetro Pomodoro numa aula e cada sessão aparece aqui, dia a dia.')}{' '}
									<Link to={focusHref} className="font-medium text-foreground underline underline-offset-4">{tr('Start a focus session', 'Iniciar uma sessão de foco')}</Link>
								</p>
							) : <FocusBars period={period} days={chartDays} goal={period === 'year' ? 0 : dailyGoal} />}
							{period !== 'week' && sessionsCapped && <p className={caption}>{tr('Counts the 100 most recent sessions.', 'Conta as 100 sessões mais recentes.')}</p>}
						</>
					)}
				</section>

				<section aria-labelledby="sessions-heading" className={cn(block, 'flex h-full flex-col')}>
					<h2 id="sessions-heading" className={heading}>{tr('Recent sessions', 'Sessões recentes')}</h2>
					{sessions.isError ? (
						<div className="mt-2 space-y-2">
							<p role="alert" className="text-sm text-destructive">{tr('Focus session history could not be loaded.', 'Não foi possível carregar o histórico de sessões de foco.')}</p>
							<Button variant="outline" onClick={() => void sessions.refetch()}>{tr('Try again', 'Tentar novamente')}</Button>
						</div>
					) : !focusFailed && (sessions.data?.length ?? 0) > 0 ? (
						<FocusSessionLog sessions={sessions.data!} expanded={showAllSessions} onToggle={() => setShowAllSessions((value) => !value)} />
					) : !focusFailed && <p className="mt-1 text-sm text-muted-foreground">{tr('No sessions yet.', 'Ainda sem sessões.')}</p>}
				</section>
			</div>

			<div className="grid gap-8 lg:grid-cols-3 lg:gap-10">
				<section aria-labelledby="missions-heading" className={cn(block, 'flex flex-col gap-3')}>
					<div className="flex items-baseline gap-2">
						<h2 id="missions-heading" className={heading}>{tr('Today’s missions', 'Missões de hoje')}</h2>
						<span className={cn(caption, 'ml-auto')}>{tr('renew every day', 'renovam todo dia')}</span>
					</div>
					<ul className="space-y-3">
						{game.missions.map((mission) => (
							<li key={mission.id} className="flex min-h-11 items-center gap-3">
								<div className="min-w-0 flex-1">
									<p className={cn('text-sm', mission.claimed && 'text-muted-foreground')}>{mission.title}</p>
									<Bar value={mission.progress / mission.target} className="mt-1.5" />
								</div>
								{mission.claimed ? (
									<span className={cn(caption, 'shrink-0')}>{tr(`Claimed · ${mission.rewardXp} XP`, `Resgatada · ${mission.rewardXp} XP`)}</span>
								) : mission.progress >= mission.target ? (
									<Button variant="outline" className="shrink-0" disabled={claim.isPending} onClick={() => claim.mutate(mission.id)}>{tr(`Claim ${mission.rewardXp} XP`, `Pegar ${mission.rewardXp} XP`)}</Button>
								) : (
									<span className="shrink-0 text-sm text-secondary-foreground tabular-nums">{Math.min(mission.progress, mission.target)}/{mission.target}</span>
								)}
							</li>
						))}
					</ul>
				</section>

				<LevelPanel game={game} />

				{(catalog.isError && !catalog.data) || (recent.isError && !recent.data) ? (
					<div className={block}><QueryFailure message={tr('Could not load course progress.', 'Não foi possível carregar o progresso dos cursos.')} retry={() => {
						if (catalog.isError) void catalog.refetch();
						if (recent.isError) void recent.refetch();
					}} /></div>
				) : catalog.isPending || recent.isPending ? (
					<div className={block}><p role="status" className="text-sm text-muted-foreground">{tr('Loading course progress…', 'Carregando o progresso dos cursos…')}</p></div>
				) : <CoursesPanel entries={library.entries} weekLessons={weekLessons} />}
			</div>
		</div>
	);
}

function Bar({ value, className }: { value: number; className?: string }) {
	return <div aria-hidden="true" className={cn('h-1 overflow-hidden rounded-full bg-[var(--segment)]', className)}><i className="block h-full rounded-full bg-ink-blue" style={{ width: `${Math.round(Math.min(1, Math.max(0, value)) * 100)}%` }} /></div>;
}

/** One quiet number: a row on the phone, a column from 640 px. */
function Stat({ label, value, note }: { label: string; value: string; note: string }) {
	return (
		<div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 py-3 sm:flex sm:flex-col sm:items-start sm:gap-1 sm:px-5 sm:py-0 sm:first:pl-0">
			<dt className="text-sm text-secondary-foreground">{label}</dt>
			<dd className="row-span-2 text-xl font-semibold tabular-nums max-sm:col-start-2 max-sm:row-start-1">{value}</dd>
			<dd className={cn(caption, 'max-sm:col-start-1')}>{note}</dd>
		</div>
	);
}

type LibraryEntries = ReturnType<typeof buildLibrary>['entries'];

/** Where the learner stands in the library: courses started, with how far along and what they finished this week. */
function CoursesPanel({ entries, weekLessons }: { entries: LibraryEntries; weekLessons: Map<string, number> }) {
	const finished = entries.filter((entry) => entry.status === 'completed').length;
	const started = entries.filter((entry) => entry.status !== 'not_started').sort((a, b) => (b.lastStudiedAt ?? 0) - (a.lastStudiedAt ?? 0));
	const active = entries.filter((entry) => entry.status === 'in_progress').length;
	return (
		<section aria-labelledby="courses-heading" className={cn(block, 'flex flex-col gap-1')}>
			<div className="flex items-baseline gap-2">
				<h2 id="courses-heading" className={heading}>{tr('Courses', 'Cursos')}</h2>
				<span className={cn(caption, 'ml-auto')}>{tr(`${active} in progress · ${finished} completed`, `${active} em andamento · ${finished} concluídos`)}</span>
			</div>
			{started.length === 0 ? (
				<p className="mt-2 text-sm text-muted-foreground">{tr('No course under way. Open a lesson and it shows up here.', 'Nenhum curso em andamento. Abra uma aula e ele aparece aqui.')}</p>
			) : (
				<table className="mt-1.5 w-full border-collapse text-sm">
					<thead>
						<tr className="border-b border-border text-xs font-medium text-muted-foreground">
							<th scope="col" className="py-2 text-left font-medium">{tr('Course', 'Curso')}</th>
							<th scope="col" className="w-24 py-2 text-left font-medium">{tr('Done', 'Feito')}</th>
							<th scope="col" className="w-14 py-2 text-right font-medium">{tr('Week', 'Semana')}<span className="sr-only"> {tr('(lessons finished)', '(aulas concluídas)')}</span></th>
						</tr>
					</thead>
					<tbody>
						{started.slice(0, 6).map((entry) => {
							const percent = entry.total > 0 ? Math.round((entry.done / entry.total) * 100) : 0;
							const week = weekLessons.get(entry.courseId) ?? 0;
							return (
								<tr key={entry.courseId} className="h-11 border-b border-[var(--study-rule)] last:border-b-0">
									<td className="max-w-0 truncate pr-2.5">
										<Link to={routerPath(href('course', entry.courseId))} title={entry.course.title} className="rounded-sm text-foreground underline-offset-4 hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">{entry.course.title}</Link>
									</td>
									<td className="whitespace-nowrap">
										<Bar value={percent / 100} className="inline-block w-12 align-middle" />
										<span className="ml-1.5 text-xs text-secondary-foreground tabular-nums">{percent}%<span className="sr-only"> {tr(`${entry.done} of ${entry.total} lessons`, `${entry.done} de ${entry.total} aulas`)}</span></span>
									</td>
									<td className="text-right text-xs text-secondary-foreground tabular-nums">{week > 0 ? week : '—'}</td>
								</tr>
							);
						})}
					</tbody>
				</table>
			)}
			<div className="mt-2 -ml-3 flex flex-wrap items-center gap-1">
				<Link to={routerPath(href('history'))} className={buttonVariants({ variant: 'ghost', size: 'sm' })}>{tr('Watch history', 'Histórico de aulas')}</Link>
				<Link to="/library" className={buttonVariants({ variant: 'ghost', size: 'sm' })}>{tr('All courses', 'Todos os cursos')}</Link>
			</div>
		</section>
	);
}

const BADGE_ICONS: Record<string, LucideIcon> = {
	'first-lesson': CirclePlay,
	'five-lessons': BookOpen,
	'twenty-five-lessons': Library,
	'hundred-lessons': Trophy,
	'first-course': GraduationCap,
	'three-courses': Award
};

/** Level, XP to the next level, and the badge tiles: earned ones filled, locked ones dashed with their progress. */
function LevelPanel({ game }: { game: ReturnType<typeof buildGamification> }) {
	const earned = game.badges.filter((badge) => badge.earned).length;
	const { level } = game;
	return (
		<section aria-labelledby="level-heading" className={cn(block, 'flex flex-col gap-3')}>
			<h2 id="level-heading" className={heading}>{tr(`Level ${level.level}`, `Nível ${level.level}`)} · {level.title}</h2>
			<Bar value={level.progress} />
			<p className={cn(caption, 'tabular-nums')}>{tr(`${level.xp} of ${level.nextLevelXp} XP to the next level`, `${level.xp} de ${level.nextLevelXp} XP para o próximo nível`)}</p>
			<h3 id="badges-heading" className="text-sm font-semibold" aria-label={tr(`Badges, ${earned} of ${game.badges.length}`, `Emblemas, ${earned} de ${game.badges.length}`)}>{tr('Badges', 'Emblemas')}<span className="ml-2 font-normal text-muted-foreground tabular-nums">{tr(`${earned} of ${game.badges.length}`, `${earned} de ${game.badges.length}`)}</span></h3>
			<ul aria-labelledby="badges-heading" className="grid grid-cols-3 gap-2">
				{game.badges.map((badge) => <BadgeTile key={badge.id} badge={badge} />)}
			</ul>
		</section>
	);
}

/** A badge tile: earned badges sit on the selection tint; locked ones are dashed and show their progress. */
function BadgeTile({ badge }: { badge: Badge }) {
	const Icon = badge.earned ? (BADGE_ICONS[badge.id] ?? Award) : Lock;
	return (
		<li title={badge.description} className={cn('flex min-w-0 flex-col items-center gap-1.5 rounded-[10px] px-1 py-2.5 text-center', badge.earned ? 'bg-brand-tint text-foreground' : 'border border-dashed border-[var(--study-rule)] text-muted-foreground')}>
			<Icon aria-hidden="true" className={cn('size-5.5', badge.earned ? 'text-ink-blue-text' : 'text-muted-foreground')} />
			<span className="text-xs leading-tight wrap-anywhere">{badge.title}</span>
			{badge.earned ? <span className="sr-only">{tr('Earned', 'Conquistada')}</span> : (
				<>
					<span aria-hidden="true" className="text-2xs tabular-nums">{badge.progress}/{badge.target}</span>
					<span className="sr-only">{tr(`Locked, ${badge.progress} of ${badge.target}`, `Bloqueada, ${badge.progress} de ${badge.target}`)}</span>
				</>
			)}
		</li>
	);
}

/**
 * Focus minutes per day (or per month) as plain bars, like the board: value above each bar, a dashed line
 * at the daily goal, today's label in bold. The same numbers sit in a table for screen readers; the bars are decoration.
 */
function FocusBars({ period, days, goal }: { period: Period; days: ChartDay[]; goal: number }) {
	const PLOT = 150;
	const scaleMax = Math.max(1, goal, ...days.map((day) => day.minutes));
	const px = (minutes: number) => Math.round((minutes / scaleMax) * PLOT);
	const dense = days.length > 12;
	const gap = dense ? 'gap-0.5 sm:gap-1' : 'gap-1.5 sm:gap-4.5';
	const label = period === 'week' ? tr('Focus minutes by day', 'Minutos de foco por dia') : period === 'month' ? tr('Focus minutes by day, last 30 days', 'Minutos de foco por dia, últimos 30 dias') : tr('Focus minutes by month', 'Minutos de foco por mês');
	return (
		<div>
			<div aria-hidden="true" className={cn('relative mt-3 flex h-[180px] items-end border-b border-[var(--border-strong)] px-1', gap)}>
				{goal > 0 && (
					<>
						<div className="absolute right-0 left-0 border-t border-dashed border-muted-foreground" style={{ bottom: px(goal) }} />
						<span className="absolute right-0 text-2xs text-muted-foreground tabular-nums" style={{ bottom: px(goal) + 3 }}>{goal}</span>
					</>
				)}
				{days.map((day) => (
					<div key={day.day} className="flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1.5">
						{!dense && <span className="text-2xs text-secondary-foreground tabular-nums">{day.minutes}</span>}
						<i className="block w-full max-w-11 rounded-t bg-ink-blue" style={{ height: day.minutes > 0 ? Math.max(2, px(day.minutes)) : 0 }} />
					</div>
				))}
			</div>
			<div aria-hidden="true" className={cn('flex px-1 pt-1.5 text-xs text-muted-foreground', gap)}>
				{days.map((day, index) => <span key={day.day} className={cn('min-w-0 flex-1 text-center whitespace-nowrap', !dense && day.today && 'font-semibold text-foreground')}>{dense && index % 5 !== 4 ? '' : day.label}</span>)}
			</div>
			<div className="sr-only">
				<table aria-label={label}>
					<caption>{label}</caption>
					<thead><tr><th scope="col">{period === 'year' ? tr('Month', 'Mês') : tr('Day', 'Dia')}</th><th scope="col">{tr('Minutes', 'Minutos')}</th></tr></thead>
					<tbody>{days.map((day) => <tr key={day.day}><th scope="row">{period === 'week' ? day.label : day.day}</th><td>{day.minutes}</td></tr>)}</tbody>
				</table>
			</div>
		</div>
	);
}

/** When a session ended: "today 21:10", "yesterday 20:40", else the date. */
function whenLabel(endedAt: number): string {
	const date = new Date(endedAt * 1000);
	const time = date.toLocaleTimeString(getLocale(), { hour: '2-digit', minute: '2-digit' });
	const key = dayKey(date);
	const now = new Date();
	if (key === dayKey(now)) return `${tr('today', 'hoje')} ${time}`;
	now.setDate(now.getDate() - 1);
	if (key === dayKey(now)) return `${tr('yesterday', 'ontem')} ${time}`;
	return date.toLocaleDateString(getLocale(), { day: 'numeric', month: 'short' });
}

function FocusSessionLog({ sessions, expanded, onToggle }: { sessions: FocusSessionRecord[]; expanded: boolean; onToggle: () => void }) {
	const visible = expanded ? sessions.slice(0, 20) : sessions.slice(0, 5);
	const kindLabel = (kind: FocusSessionRecord['kind']) =>
		kind === 'focus' ? tr('Focus', 'Foco') : kind === 'short' ? tr('Short break', 'Pausa curta') : tr('Long break', 'Pausa longa');
	return (
		<div>
			<ul className="mt-1">
				{visible.map((session) => (
					<li key={session.id} className="flex min-h-12 items-center gap-3 border-b border-[var(--study-rule)] py-1.5 last:border-b-0">
						<time dateTime={new Date(session.endedAt * 1000).toISOString()} className="w-24 shrink-0 text-xs text-muted-foreground tabular-nums">{whenLabel(session.endedAt)}</time>
						<span className="min-w-0 flex-1 text-sm">
							<span className="block truncate">{kindLabel(session.kind)}</span>
							<span className={caption}>{session.completed ? tr('Completed', 'Concluída') : tr('Stopped early', 'Encerrada antes')}</span>
						</span>
						<span className="text-sm tabular-nums">{formatClock(session.actualSeconds)}</span>
					</li>
				))}
			</ul>
			{sessions.length > 5 && (
				<Button variant="ghost" size="sm" className="mt-1 -ml-3" onClick={onToggle}>{expanded ? tr('Show less', 'Mostrar menos') : tr(`Show ${Math.min(20, sessions.length)}`, `Mostrar ${Math.min(20, sessions.length)}`)}</Button>
			)}
		</div>
	);
}
