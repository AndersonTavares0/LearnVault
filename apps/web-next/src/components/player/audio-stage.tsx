import { CourseCover } from '@/components/course-cover';
import { tr } from '@/lib/i18n';
import { findCourse } from '@/lib/router';
import { useCatalog, useSession } from '@/app/data';

/** The cover beside the title for audio lessons, so a sound-only lesson is not a bare bar. */
export function AudioStage({ courseId, module }: { courseId: string; module?: string }) {
	const catalog = useCatalog();
	const session = useSession();
	const course = findCourse(catalog.data ?? null, courseId);
	if (!course) return null;
	return (
		<div className="flex items-center gap-5 py-2">
			<CourseCover course={course} profile={session.data?.user?.userId ?? ''} done={0} total={0} className="book-cover w-[120px] shrink-0 shadow-[inset_5px_0_0_rgba(0,0,0,.22),0_10px_24px_-14px_rgba(0,0,0,.45)] ring-0" />
			<div className="min-w-0">
				<p className="text-sm text-muted-foreground">{module ? `${module} · ` : ''}{tr('Audio', 'Áudio')}</p>
			</div>
		</div>
	);
}
