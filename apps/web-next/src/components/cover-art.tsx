import type { CSSProperties } from 'react';
import { useStore } from '@/hooks/use-store';
import { coverColorsStore, coverIndex, hashTitle } from '@/lib/cover';
import { tr } from '@/lib/i18n';

type Props = {
	title: string;
	courseId?: string;
	/** Lesson count, shown as the footer line when known. */
	total: number;
	/** Small thumbnails keep the gradient only: a title would be unreadable at that size. */
	compact?: boolean;
};

/**
 * The one generated cover (ADR 0002), used wherever a course has no image or video frame:
 * a curated gradient chosen by hash plus the title in the serif. Gradient and serif are allowed
 * only here (DESIGN.md, "Generated covers"); the rest of the interface stays flat.
 */
export function CoverArt({ title, courseId, total, compact = false }: Props) {
	useStore(coverColorsStore);
	const lessons = total === 1 ? tr('1 lesson', '1 aula') : tr(`${total} lessons`, `${total} aulas`);
	return (
		<div aria-hidden="true" className={`cover-plate cover-g${coverIndex(courseId, title)} absolute inset-0 @container overflow-hidden`}>
			{!compact && (
				<div className="absolute inset-0 flex flex-col justify-between" style={{ padding: '9cqi 8cqi' }}>
					{total > 0 ? <p className="shrink-0 font-medium tracking-[0.06em] uppercase" style={{ color: 'var(--cover-sub)', fontSize: 'clamp(9px, 6cqi, 11px)' }}>{lessons}</p> : <span />}
					<p className="line-clamp-5 hyphens-auto text-balance break-words font-[family-name:var(--font-reading)] font-medium" style={{ fontSize: 'clamp(12px, 10.5cqi, 26px)', lineHeight: 1.15, overflowWrap: 'anywhere' }}>{title}</p>
				</div>
			)}
		</div>
	);
}

const TONE_HUES = [38, 95, 150, 175, 225, 262, 330, 20];

/** The hue of a course's small labels, as a custom property the `.tone` class reads. */
export function courseTone(title: string): CSSProperties {
	return { '--hue': TONE_HUES[hashTitle(title.normalize('NFD').toLowerCase()) % TONE_HUES.length] } as CSSProperties;
}
