import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { routerPath } from '@/components/course-card';
import { buttonVariants } from '@/components/ui/button';
import { useCatalog, useRecent } from '@/app/data';
import { tr } from '@/lib/i18n';
import { findLessonLocation, href } from '@/lib/router';
import { cn } from '@/lib/utils';

/** Nothing here yet, or nothing matches: one icon, a serif title, one sentence that says what fills the page, one action. */
export function EmptyState({ icon: Icon, title, children, actions, className }: { icon: LucideIcon; title: string; children: ReactNode; actions?: ReactNode; className?: string }) {
	return (
		<section className={cn('mx-auto flex w-full max-w-[28rem] flex-col items-center gap-3 py-12 text-center sm:py-16', className)}>
			<Icon className="size-8 text-muted-foreground" strokeWidth={1.5} aria-hidden="true" />
			<h2 className="font-heading text-[1.375rem] leading-tight font-medium text-balance">{title}</h2>
			<p className="text-sm leading-relaxed text-muted-foreground">{children}</p>
			{actions && <div className="flex flex-wrap items-center justify-center gap-2 pt-2">{actions}</div>}
		</section>
	);
}

/**
 * The one primary action of an empty page: resume the most recent unfinished lesson (what Home's Continue
 * shows), or browse the library when there is nothing to resume.
 */
export function ResumeOrBrowse({ variant = 'default' }: { variant?: 'default' | 'outline' }) {
	const catalog = useCatalog();
	const recent = useRecent();
	if (recent.isPending || catalog.isPending) return null;
	for (const item of recent.data ?? []) {
		if (item.completed || item.positionSeconds === 0) continue;
		const location = findLessonLocation(catalog.data ?? null, item.mediaId);
		if (location) return <Link to={routerPath(href('course', location.courseId, location.lesson.path, item.positionSeconds))} className={buttonVariants({ variant })}><span className="max-w-[20rem] truncate">{tr(`Resume ${location.courseTitle}`, `Retomar ${location.courseTitle}`)}</span></Link>;
	}
	return <Link to="/library" className={buttonVariants({ variant })}>{tr('Browse your library', 'Explorar a biblioteca')}</Link>;
}
