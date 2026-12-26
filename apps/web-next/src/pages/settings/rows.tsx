import { useId, type ReactNode } from 'react';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { cn } from '@/lib/utils';

/** A titled run of rows: a small sans subheading, then hairline-separated rows (no boxes). */
export function SettingsGroup({ title, description, children, className }: { title?: string; description?: string; children: ReactNode; className?: string }) {
	const id = useId();
	return (
		<section aria-labelledby={title ? id : undefined} className={cn('space-y-1', className)}>
			{title && <h3 id={id} className="pb-1 text-base font-semibold">{title}</h3>}
			{description && <p className="text-sm text-muted-foreground">{description}</p>}
			<div className="divide-y divide-[var(--study-rule)] overflow-hidden rounded-xl border border-[var(--study-rule)] bg-card px-5">{children}</div>
		</section>
	);
}

/** Label and short help on the left, the control on the right; stacked on phones. */
export function SettingsRow({ label, help, htmlFor, group = false, children, className }: { label: ReactNode; help?: ReactNode; htmlFor?: string; group?: boolean; children: ReactNode; className?: string }) {
	const id = useId();
	const text = (
		<div className="min-w-0 space-y-0.5 sm:max-w-[26rem] sm:flex-1">
			{htmlFor ? <label htmlFor={htmlFor} id={id} className="block text-sm font-medium">{label}</label> : <p id={id} className="text-sm font-medium">{label}</p>}
			{help && <div className="text-sm text-muted-foreground">{help}</div>}
		</div>
	);
	return (
		<div role={group ? 'group' : undefined} aria-labelledby={group ? id : undefined} className={cn('flex flex-col gap-2 py-3.5 sm:min-h-16 sm:flex-row sm:items-center sm:justify-between sm:gap-6', className)}>
			{text}
			<div className="flex min-w-0 flex-wrap items-center gap-2 sm:justify-end">{children}</div>
		</div>
	);
}

/** Segmented single choice; keeps `aria-pressed` buttons inside a named group. */
export function Segmented<T extends string>({ label, help, options, value, text, disabled = false, equalRow = false, onChange }: { label: string; help?: ReactNode; options: readonly T[]; value: T; text: (value: T) => string; disabled?: boolean; equalRow?: boolean; onChange: (value: T) => void }) {
	return (
		<SettingsRow label={label} help={help} group>
			<div className={cn('gap-0.5 rounded-lg bg-muted p-0.5', equalRow ? 'grid w-full grid-flow-col auto-cols-fr sm:inline-flex sm:w-auto' : 'inline-flex flex-wrap')}>
				{options.map((option) => (
					<button key={option} type="button" aria-pressed={option === value} disabled={disabled} onClick={() => onChange(option)} className={cn('min-h-9 rounded-md touch:min-h-11 text-sm transition-colors focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-50', equalRow ? 'min-w-0 px-0 sm:min-w-9 sm:px-3 sm:touch:min-w-10' : 'min-w-9 px-3 touch:min-w-10', option === value ? 'bg-card font-semibold text-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground')}>{text(option)}</button>
				))}
			</div>
		</SettingsRow>
	);
}

/** The app's Select inside a settings row; `label` is its accessible name. */
export function SettingsSelect<T extends string>({ label, options, value, onChange, className }: { label: string; options: readonly { value: T; label: string }[]; value: T; onChange: (value: T) => void; className?: string }) {
	return (
		<Select items={options as { value: T; label: string }[]} value={value} onValueChange={(next) => { if (next) onChange(next as T); }}>
			<SelectTrigger aria-label={label} className={cn('min-w-44', className)}>
				<SelectValue />
			</SelectTrigger>
			<SelectContent align="end">
				<SelectGroup>
					{options.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}
				</SelectGroup>
			</SelectContent>
		</Select>
	);
}
