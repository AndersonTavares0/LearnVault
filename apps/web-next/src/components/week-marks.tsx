import { getLocale, tr } from '@/lib/i18n';
import { cn } from '@/lib/utils';

/** "2 of 3 days"; once the goal is passed, just "5 days". */
export const goalDays = (active: number, goal: number) => active > goal
	? tr(`${active} days`, `${active} dias`)
	: tr(`${active} of ${goal} ${goal === 1 ? 'day' : 'days'}`, `${active} de ${goal} ${goal === 1 ? 'dia' : 'dias'}`);

/** The week as seven marks: filled when that day had study, outlined for today while it has none. */
export function WeekMarks({ days, today, label }: { days: readonly { day: string; active: boolean }[]; today: string; label: string }) {
	return (
		<ol aria-label={label} className="grid grid-cols-7 gap-1.5">
			{days.map(({ day, active }) => {
				const date = new Date(`${day}T12:00:00`);
				return (
					<li key={day} className="flex flex-col items-center gap-1">
						<span aria-hidden="true" className={cn('h-4 w-full rounded-[4px]', active ? 'bg-ink-blue' : 'bg-[var(--segment)]', day === today && !active && 'outline-2 -outline-offset-2 outline-ink-blue')} />
						<span aria-hidden="true" className={cn('text-2xs', day === today ? 'font-semibold text-foreground' : 'text-muted-foreground')}>{date.toLocaleDateString(getLocale(), { weekday: 'narrow' })}</span>
						<span className="sr-only">{date.toLocaleDateString(getLocale(), { weekday: 'long' })}, {active ? tr('studied', 'estudou') : tr('no study', 'sem estudo')}</span>
					</li>
				);
			})}
		</ol>
	);
}
