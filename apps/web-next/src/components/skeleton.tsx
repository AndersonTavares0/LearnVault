import { cn } from '@/lib/utils';

const bar = 'block rounded-md bg-[var(--segment)]';

/** Loading state: the shape of the page that is coming, no spinner. The label is for screen readers. */
export function PageSkeleton({ label, className }: { label: string; className?: string }) {
	return (
		<div role="status" aria-busy="true" className={cn('flex flex-col gap-3.5 rounded-[14px] border border-border bg-card p-5', className)}>
			<span className="sr-only">{label}</span>
			<div aria-hidden="true" className="flex gap-4">
				<i className={cn(bar, 'h-32 w-24 shrink-0')} />
				<div className="flex min-w-0 flex-1 flex-col gap-2.5 pt-1.5">
					<i className={cn(bar, 'h-[22px] w-3/5')} />
					<i className={cn(bar, 'h-3 w-2/5')} />
					<i className={cn(bar, 'h-3 w-4/5')} />
					<i className={cn(bar, 'mt-auto h-[34px] w-40')} />
				</div>
			</div>
			<i aria-hidden="true" className={cn(bar, 'h-3.5')} />
			<i aria-hidden="true" className={cn(bar, 'h-3.5 w-[85%]')} />
			<i aria-hidden="true" className={cn(bar, 'h-3.5 w-[70%]')} />
		</div>
	);
}
