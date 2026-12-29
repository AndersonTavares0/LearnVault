import type { ReactNode } from 'react';
import { CourseCover } from '@/components/course-cover';
import { usePhone } from '@/hooks/use-phone';
import { tr } from '@/lib/i18n';
import { formatDuration } from '@/lib/player';
import { findCourse } from '@/lib/router';
import { cn } from '@/lib/utils';
import { useCatalog, useSession } from '@/app/data';

type Chapter = { id: string; positionSeconds: number; label: string };

/**
 * An audio lesson as one card: the course cover, the lesson's title and the player controls, with the
 * chapters (the learner's own timestamps) in a list beside them, or below them when the card is narrow.
 */
export function AudioStage({ courseId, title, context, action, chapters = [], now = 0, onSeek, children }: { courseId: string; title: string; context?: string; action?: ReactNode; chapters?: Chapter[]; now?: number; onSeek?: (seconds: number) => void; children: ReactNode }) {
	const catalog = useCatalog();
	const session = useSession();
	const phone = usePhone();
	const course = findCourse(catalog.data ?? null, courseId);
	const items = [...chapters].sort((a, b) => a.positionSeconds - b.positionSeconds);
	const activeId = [...items].reverse().find((item) => item.positionSeconds <= now)?.id;
	return (
		<section className="@container/audio overflow-hidden rounded-xl border border-border bg-card">
			<div className="grid @min-[56rem]/audio:grid-cols-[minmax(0,1fr)_340px]">
				<div className={cn('grid content-center gap-4 p-4 sm:gap-x-7 lg:p-8', course && 'grid-cols-[4.5rem_minmax(0,1fr)] sm:grid-cols-[11rem_minmax(0,1fr)]')}>
					{course && <CourseCover course={course} profile={session.data?.user?.userId ?? ''} compact={phone} className="w-full self-start sm:row-span-2" />}
					<div className="flex min-w-0 items-start gap-3 self-end max-sm:self-center">
						<div className="min-w-0 flex-1 space-y-1">
							{context && <p className="text-xs text-muted-foreground">{context}</p>}
							{/* The page's own heading carries the name for assistive technology. */}
							<p aria-hidden="true" className="font-heading text-xl leading-tight font-medium tracking-[-0.015em] text-balance [overflow-wrap:anywhere] sm:text-2xl">{title}</p>
						</div>
						{action}
					</div>
					<div className={cn('min-w-0', course && 'max-sm:col-span-2')}>{children}</div>
				</div>
				<aside aria-label={tr('Chapters', 'Capítulos')} className="flex flex-col gap-0.5 border-t border-border bg-[var(--sheet-soft)] px-6 py-5 @min-[56rem]/audio:border-t-0 @min-[56rem]/audio:border-l">
					<h2 className="mb-2 text-sm font-semibold">{tr('Chapters', 'Capítulos')}</h2>
					{items.length === 0 ? (
						<p className="text-sm text-muted-foreground">{tr('No chapters yet.', 'Ainda não há capítulos.')}</p>
					) : (
						<ol className="m-0 list-none p-0">
							{items.map((chapter) => (
								<li key={chapter.id}>
									<button type="button" disabled={!onSeek} onClick={() => onSeek?.(chapter.positionSeconds)} aria-current={chapter.id === activeId ? 'location' : undefined} aria-label={tr(`Play from ${formatDuration(chapter.positionSeconds)}: ${chapter.label}`, `Reproduzir de ${formatDuration(chapter.positionSeconds)}: ${chapter.label}`)}
										className={cn('-mx-2 flex min-h-11 w-[calc(100%+1rem)] items-center rounded-[7px] px-2 text-left text-sm focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none sm:min-h-9 touch:min-h-11', chapter.id === activeId ? 'bg-ink-blue-soft font-semibold text-ink-blue-text' : chapter.positionSeconds < now ? 'text-muted-foreground hover:text-foreground' : 'hover:bg-accent')}>
										<span className="min-w-0 truncate">{chapter.label}</span>
										<span aria-hidden="true" className="mx-2.5 min-w-3 flex-1 -translate-y-1 border-b border-dotted border-border-strong" />
										<span className="text-xs text-muted-foreground">{formatDuration(chapter.positionSeconds)}</span>
									</button>
								</li>
							))}
						</ol>
					)}
					<p className="mt-2.5 text-xs text-muted-foreground">{tr('Chapters are your timestamps. Click one to jump.', 'Capítulos são os seus marcadores. Clique para pular.')}</p>
				</aside>
			</div>
		</section>
	);
}
