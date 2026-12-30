import type { ComponentProps, ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

/** The dark 16:9 stage the player shows instead of the picture (codec error, missing file). It grows when a phone needs more height for the text. */
export function PlayerPanel({ children, className, ...props }: { children: ReactNode } & ComponentProps<'div'>) {
	return (
		<div {...props} className={cn('relative flex aspect-video items-center justify-center rounded-[10px] bg-[#101112] px-6 py-8 text-[#E9EAEB] max-sm:rounded-none', className)}>
			<div className="flex max-w-[27.5rem] flex-col items-center gap-3 text-center">{children}</div>
		</div>
	);
}

/** A moment in the lesson: blue, because it is the learner's place in it. */
export const timeChip = 'inline-flex h-6 shrink-0 items-center justify-center rounded-md bg-ink-blue-soft px-1.5 text-2xs font-medium text-ink-blue-text';
export const panelTitle = 'text-base leading-snug font-semibold text-balance';
export const panelText = 'text-xs leading-relaxed text-[#A8AAAD]';

/** Quiet button on the dark stage; `primary` is the board's graphite fill. Built on `secondary`: the stage is dark in both themes, and outline's `dark:` fill would win over the one set here. */
export function PanelButton({ primary, className, ...props }: { primary?: boolean } & ComponentProps<typeof Button>) {
	return <Button variant="secondary" {...props} className={cn('text-xs', primary ? 'border-[#2A2B2E] bg-[#2A2B2E] text-white hover:bg-[#3A3B3F] hover:text-white' : 'border-white/[0.18] bg-white/[0.08] text-[#F4F4F5] hover:bg-white/15 hover:text-white', className)} />;
}
