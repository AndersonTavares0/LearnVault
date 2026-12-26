import { cn } from '@/lib/utils';

/** Plain text choices with an optional count; the selected one has a soft fill, so a filter never outweighs the page's action. */
export function FilterGroup<T extends string>({ label, options, value, onChange, className }: { label: string; options: readonly { value: T; label: string; count?: number }[]; value: T; onChange: (value: T) => void; className?: string }) {
	return (
		<div role="group" aria-label={label} className={cn('flex flex-wrap gap-0.5', className)}>
			{options.map((option) => (
				<button key={option.value} type="button" aria-pressed={value === option.value} onClick={() => onChange(option.value)} className={cn('inline-flex h-10 min-w-9 items-center justify-center gap-1.5 rounded-lg px-2.5 text-sm font-medium whitespace-nowrap transition-colors duration-150 touch:h-11 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none', value === option.value ? 'bg-[var(--segment)] text-foreground' : 'text-muted-foreground hover:bg-[var(--segment)]/60 hover:text-foreground')}>
					{option.label}
					{option.count !== undefined && <span className="text-xs font-normal text-muted-foreground tabular-nums">{option.count}</span>}
				</button>
			))}
		</div>
	);
}
