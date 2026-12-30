import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

const TONES = {
	plain: { box: 'border border-border bg-card text-foreground', icon: 'text-foreground' },
	info: { box: 'bg-brand-tint text-foreground', icon: 'text-foreground' },
	warn: { box: 'bg-warning-tint text-due-text', icon: 'text-warning' },
	danger: { box: 'bg-destructive/10 text-destructive', icon: 'text-destructive' }
} as const;

/** Compact notice under the top bar: one icon, one sentence, optional quiet actions on the right. */
export function Banner({ tone = 'plain', icon: Icon, label, children, actions, className, id, tabIndex, ...aria }: {
	tone?: keyof typeof TONES;
	icon: LucideIcon;
	label: string;
	children: ReactNode;
	actions?: ReactNode;
	className?: string;
	id?: string;
	tabIndex?: number;
	'aria-live'?: 'polite' | 'assertive';
}) {
	const t = TONES[tone];
	return (
		<section id={id} tabIndex={tabIndex} aria-label={label} className="mx-auto w-full max-w-[var(--container-max,72.5rem)] px-5 pt-3 sm:px-10 print:hidden">
			<div className={cn('flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg px-3.5 py-2 text-sm', t.box, className)}>
				<Icon aria-hidden="true" strokeWidth={1.75} className={cn('size-[18px] shrink-0', t.icon)} />
				<div role={tone === 'danger' ? 'alert' : 'status'} {...aria} className="min-w-0 flex-1 max-sm:basis-[calc(100%-2.5rem)]">{children}</div>
				{actions && <div className="flex shrink-0 items-center gap-1 max-sm:ml-auto">{actions}</div>}
			</div>
		</section>
	);
}

/** Banner button: compact with a mouse, the full 44px target on touch screens. */
export const bannerButton = 'h-8 px-3 text-sm';
