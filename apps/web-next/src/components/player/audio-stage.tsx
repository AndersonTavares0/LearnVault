import type { ReactNode } from 'react';
import { CourseCover } from '@/components/course-cover';
import { findCourse } from '@/lib/router';
import { useCatalog, useSession } from '@/app/data';

/** An audio lesson as one card: the course cover, the lesson's title, and the player controls beside them. */
export function AudioStage({ courseId, title, context, action, children }: { courseId: string; title: string; context?: string; action?: ReactNode; children: ReactNode }) {
	const catalog = useCatalog();
	const session = useSession();
	const course = findCourse(catalog.data ?? null, courseId);
	return (
		<section className="flex flex-col gap-5 rounded-xl border border-border bg-card p-5 sm:flex-row sm:items-center sm:gap-7 lg:p-6">
			{course && <CourseCover course={course} profile={session.data?.user?.userId ?? ''} done={0} total={0} className="book-cover w-[132px] shrink-0 shadow-[inset_5px_0_0_rgba(0,0,0,.22),0_10px_24px_-14px_rgba(0,0,0,.45)] ring-0 sm:w-[200px]" />}
			<div className="min-w-0 flex-1 space-y-4">
				<div className="flex items-start gap-3">
					<div className="min-w-0 flex-1 space-y-1">
						{context && <p className="text-[13px] text-muted-foreground">{context}</p>}
						{/* The page's own heading carries the name for assistive technology. */}
						<p aria-hidden="true" className="font-heading text-[28px] leading-tight font-medium tracking-[-0.015em] text-balance [overflow-wrap:anywhere]">{title}</p>
					</div>
					{action}
				</div>
				{children}
			</div>
		</section>
	);
}
