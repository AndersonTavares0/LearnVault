import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { formatCount, formatMinutes } from '@/lib/catalog';
import { getLocale, tr } from '@/lib/i18n';
import { cn } from '@/lib/utils';

const WEEKS = 53;
const DAY_MS = 86_400_000;
/** Cell (10px) plus gap (3px): the horizontal step of the grid, in px. */
const PITCH = 13;

export type DayActivity = {
	score?: number;
	lessons?: number;
	completed?: number;
	focusMinutes?: number;
};

const LEVEL_MIX: Record<1 | 2 | 3, string> = {
	1: 'color-mix(in oklch, var(--ink-blue) 30%, var(--muted))',
	2: 'color-mix(in oklch, var(--ink-blue) 54%, var(--muted))',
	3: 'color-mix(in oklch, var(--ink-blue) 78%, var(--muted))'
};

function dayLevel(isActive: boolean, info?: DayActivity): 0 | 1 | 2 | 3 | 4 {
	const score = info?.score ?? (isActive ? 1 : 0);
	if (!isActive && score <= 0) return 0;
	if (score >= 5) return 4;
	if (score >= 3) return 3;
	if (score >= 2) return 2;
	return 1;
}

function levelStyle(level: 0 | 1 | 2 | 3 | 4): React.CSSProperties | undefined {
	if (level === 1 || level === 2 || level === 3) return { backgroundColor: LEVEL_MIX[level] };
	return undefined;
}

function formatDay(day: string): string {
	return new Date(`${day}T12:00:00Z`).toLocaleDateString(getLocale(), { month: 'short', day: 'numeric', year: 'numeric' });
}

function describeActivity(level: 0 | 1 | 2 | 3 | 4, info?: DayActivity): string {
	if (level === 0) return tr('No study recorded', 'Sem estudo registrado');
	const parts: string[] = [];
	if (info?.lessons) parts.push(formatCount(info.lessons, tr('lesson', 'aula'), tr('lessons', 'aulas')));
	if (info?.focusMinutes) parts.push(tr(`${formatMinutes(info.focusMinutes)} focus`, `${formatMinutes(info.focusMinutes)} de foco`));
	if (parts.length > 0) return parts.join(', ');
	return level >= 4 ? tr('Deep study', 'Estudo intenso') : level === 3 ? tr('Strong study', 'Bom ritmo') : level === 2 ? tr('Moderate study', 'Estudo moderado') : tr('Studied', 'Estudado');
}

/**
 * The last 53 weeks as whole Sunday-to-Saturday weeks, oldest first, as `YYYY-MM-DD` in UTC.
 * The final week includes the days after `today`; they stay empty.
 */
function lastWeeks(today: string): string[] {
	const end = Date.parse(`${today}T00:00:00Z`);
	const endOfWeek = end + (6 - new Date(end).getUTCDay()) * DAY_MS;
	const start = endOfWeek - (WEEKS * 7 - 1) * DAY_MS;
	return Array.from({ length: WEEKS * 7 }, (_, index) => new Date(start + index * DAY_MS).toISOString().slice(0, 10));
}

/**
 * Study days over the last year, read like a contribution graph: months across the top,
 * weekdays down the side, and one cell per day. The table provides the same daily details
 * as the pointer tooltip.
 */
export function ActivityHeatmap({ today, activeDays, activity, aside }: { today: string; activeDays: string[]; activity?: Record<string, DayActivity>; aside?: ReactNode }) {
	const active = useMemo(() => new Set(activeDays), [activeDays]);
	const days = useMemo(() => lastWeeks(today), [today]);
	const containerRef = useRef<HTMLDivElement>(null);
	const [showDetails, setShowDetails] = useState(false);
	const [hovered, setHovered] = useState<{ day: string; x: number; y: number; width: number } | null>(null);
	const months = useMemo(() => {
		const found: { key: string; label: string; week: number }[] = [];
		days.forEach((day, index) => {
			const key = day.slice(0, 7);
			const week = Math.floor(index / 7);
			if (week >= 51 || found.at(-1)?.key === key) return;
			const label = new Date(`${day}T12:00:00Z`).toLocaleDateString(getLocale(), { month: 'short' });
			if (found.length === 1 && week - found[0].week < 3) found[0] = { key, label, week };
			else found.push({ key, label, week });
		});
		return found;
	}, [days]);
	const total = days.filter((day) => active.has(day) || (activity?.[day]?.score ?? 0) > 0).length;
	// On narrow screens the grid scrolls; start at the newest weeks, on the right.
	const scroller = useRef<HTMLDivElement>(null);
	useEffect(() => {
		if (scroller.current) scroller.current.scrollLeft = scroller.current.scrollWidth;
	}, []);
	const summary = tr(
		`${formatCount(total, 'day with study', 'days with study')} in the last year`,
		`${formatCount(total, 'dia com estudo', 'dias com estudo')} no último ano`,
	);
	const weekdays = ['', tr('Mon', 'Seg'), '', tr('Wed', 'Qua'), '', tr('Fri', 'Sex'), ''];
	const hoveredInfo = hovered ? activity?.[hovered.day] : undefined;
	const hoveredLevel = hovered ? dayLevel(active.has(hovered.day), hoveredInfo) : 0;
	const tipTransform = hovered
		? hovered.x < 104
			? 'translate(0, calc(-100% - 8px))'
			: hovered.width - hovered.x < 104
				? 'translate(-100%, calc(-100% - 8px))'
				: 'translate(-50%, calc(-100% - 8px))'
		: undefined;
	const tipLeft = hovered
		? hovered.x < 104
			? Math.max(0, hovered.x - 8)
			: hovered.width - hovered.x < 104
				? Math.min(hovered.width, hovered.x + 8)
				: hovered.x
		: 0;
	return (
		<section aria-labelledby="heatmap-heading" className="space-y-3">
			<div>
				<div className="flex items-center justify-between gap-3">
					<h2 id="heatmap-heading" className="text-base font-semibold">{tr('Study days', 'Dias de estudo')}</h2>
					<Button variant="ghost" size="sm" aria-expanded={showDetails} aria-controls="heatmap-table" onClick={() => setShowDetails((value) => !value)} className="-mr-2.5 text-secondary-foreground">
						{showDetails ? tr('Hide table', 'Ocultar tabela') : tr('View as table', 'Ver como tabela')}
					</Button>
				</div>
				<p className="text-xs text-muted-foreground"><span>{summary}</span>. {tr('A day counts with 1 lesson, 5 min of video or 1 review.', 'Um dia conta com 1 aula, 5 min de vídeo ou 1 revisão.')}</p>
			</div>
			<div className="flex flex-col gap-4 xl:flex-row xl:gap-6">
				<div ref={containerRef} className="relative flex min-w-0 gap-2 xl:flex-1">
					<div aria-hidden="true" className="grid shrink-0 grid-rows-[16px_repeat(7,10px)] gap-y-[3px] pb-2 text-2xs leading-[10px] text-muted-foreground">
						<span />
						{weekdays.map((day, index) => <span key={index}>{day}</span>)}
					</div>
					<div
						ref={scroller}
						role="region"
						aria-label={tr('Study activity heatmap', 'Mapa de atividade de estudo')}
						// eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- scrollable region must be keyboard-focusable
						tabIndex={0}
						className="min-w-0 flex-1 overflow-x-auto rounded-lg pb-2 focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring"
					>
						<div aria-hidden="true" className="w-max">
							<div className="relative h-4 text-2xs whitespace-nowrap text-muted-foreground">
								{months.map((month) => <span key={month.key} className="absolute" style={{ left: month.week * PITCH }}>{month.label}</span>)}
							</div>
							<div data-heatmap-grid onMouseLeave={() => setHovered(null)} className="grid auto-cols-[10px] grid-flow-col grid-rows-7 gap-[3px]">
								{days.map((day) => {
									const info = activity?.[day];
									const level = dayLevel(active.has(day), info);
									return (
										<span
											key={day}
											data-day={day}
											data-level={level}
											style={levelStyle(level)}
											onMouseEnter={(event) => {
												const box = containerRef.current?.getBoundingClientRect();
												const cell = event.currentTarget.getBoundingClientRect();
												setHovered({
													day,
													x: box ? cell.left - box.left + cell.width / 2 : 0,
													y: box ? cell.top - box.top : 0,
													width: box?.width ?? 0
												});
											}}
											className={cn(
												'size-[10px] rounded-[2px] transition-[box-shadow] duration-100 hover:ring-2 hover:ring-foreground/60',
												level > 0 ? 'bg-ink-blue' : 'bg-[var(--segment)]',
												day === today && 'outline-[1.5px] outline-offset-1 outline-foreground',
												day > today && 'invisible'
											)}
										/>
									);
								})}
							</div>
						</div>
					</div>
					{hovered && (
						<div role="tooltip" className="pointer-events-none absolute z-20 rounded-lg bg-foreground px-2.5 py-1.5 text-xs font-medium whitespace-nowrap text-background shadow-md" style={{ left: tipLeft, top: hovered.y, transform: tipTransform }}>
							{formatDay(hovered.day)} · {describeActivity(hoveredLevel, hoveredInfo)}
						</div>
					)}
				</div>
				<div className="flex flex-wrap gap-x-8 gap-y-3 text-sm xl:w-48 xl:shrink-0 xl:flex-col xl:justify-end xl:gap-3">
					{aside}
					<div aria-hidden="true" className="flex items-center gap-1 text-2xs text-muted-foreground">
						<span>{tr('Less', 'Menos')}</span>
						<span className="size-[10px] rounded-[2px] bg-[var(--segment)]" />
						{([1, 2, 3, 4] as const).map((level) => (
							<span key={level} data-level={level} style={levelStyle(level)} className="size-[10px] rounded-[2px] bg-ink-blue" />
						))}
						<span>{tr('More', 'Mais')}</span>
					</div>
				</div>
			</div>
			{showDetails && (
				<table id="heatmap-table" className="w-full text-left text-sm text-foreground">
					<caption className="sr-only">{tr('Daily study activity', 'Atividade diária de estudo')}</caption>
					<thead>
						<tr className="border-b border-[var(--study-rule)]">
							<th scope="col" className="px-2 py-1.5">{tr('Date', 'Data')}</th>
							<th scope="col" className="px-2 py-1.5">{tr('Activity', 'Atividade')}</th>
						</tr>
					</thead>
					<tbody>
						{days.filter((day) => day <= today).reverse().map((day) => {
							const info = activity?.[day];
							return (
								<tr key={day} className="border-b border-[var(--study-rule)]">
									<th scope="row" className="px-2 py-1.5 font-normal">{formatDay(day)}</th>
									<td className="px-2 py-1.5">{describeActivity(dayLevel(active.has(day), info), info)}</td>
								</tr>
							);
						})}
					</tbody>
				</table>
			)}
		</section>
	);
}
