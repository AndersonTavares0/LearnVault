import { useId } from 'react';

/** A switch row (label left, switch right) backed by a real checkbox; sits inside a SettingsGroup. */
export function SwitchCard({ label, help, role = 'switch', checked, onChange }: { label: string; help?: string; role?: 'checkbox' | 'switch'; checked: boolean; onChange: (checked: boolean) => void }) {
	const id = useId();
	return (
		<label htmlFor={id} className="flex min-h-11 cursor-pointer items-center justify-between gap-4 rounded-md py-2.5 has-[:focus-visible]:ring-3 has-[:focus-visible]:ring-ring/50">
			<span className="min-w-0">
				<span className="block text-sm font-medium">{label}</span>
				{help && <span className="block text-sm text-muted-foreground">{help}</span>}
			</span>
			<span className="relative inline-flex h-5 w-9 shrink-0 items-center">
				<input id={id} type="checkbox" role={role} checked={checked} onChange={(event) => onChange(event.target.checked)} className="peer absolute inset-0 z-10 cursor-pointer opacity-0" />
				<span aria-hidden="true" className="h-5 w-9 rounded-full bg-border-strong/50 transition-colors duration-150 peer-checked:bg-primary after:absolute after:top-0.5 after:left-0.5 after:size-4 after:rounded-full after:bg-card after:shadow-xs after:transition-transform after:duration-150 after:content-[''] peer-checked:after:translate-x-4" />
			</span>
		</label>
	);
}
