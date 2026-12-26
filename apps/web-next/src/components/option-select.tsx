import type { ComponentProps } from 'react';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

/** `ui/select` for a plain list of labelled values. */
export function OptionSelect<T extends string>({ items, value, onChange, ...trigger }: { items: { value: T; label: string }[]; value: T; onChange: (value: T) => void } & Omit<ComponentProps<typeof SelectTrigger>, 'value' | 'onChange' | 'children'>) {
	return (
		<Select items={items} value={value} onValueChange={(next) => { if (next !== null) onChange(next as T); }}>
			<SelectTrigger {...trigger}><SelectValue className="min-w-0 truncate" /></SelectTrigger>
			<SelectContent align="start" className="max-w-[calc(100vw-2rem)]">
				<SelectGroup>
					{items.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}
				</SelectGroup>
			</SelectContent>
		</Select>
	);
}
