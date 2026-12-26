import { useStore } from '@/hooks/use-store';
import { coverColorsStore, coverIndex } from '@/lib/cover';

type Props = {
	title: string;
	courseId?: string;
	/** Small thumbnails keep the cloth only: a title would be unreadable at that size. */
	compact?: boolean;
};

/**
 * The one generated cover (ADR 0002): a cloth colour chosen by hash and the title in the serif, set at the foot so
 * a tipped-in picture has the top of the board.
 */
export function CoverArt({ title, courseId, compact = false }: Props) {
	useStore(coverColorsStore);
	return (
		<div aria-hidden="true" className={`cover-plate cover-g${coverIndex(courseId, title)} absolute inset-0 @container overflow-hidden`}>
			{!compact && (
				<div className="absolute inset-0 flex flex-col justify-end" style={{ padding: '9cqi 8cqi 9cqi 11cqi' }}>
					<p className="line-clamp-5 hyphens-auto text-balance break-words font-[family-name:var(--font-reading)] font-medium group-has-[[data-ready]]/cover:line-clamp-3" style={{ fontSize: 'clamp(12px, 10.5cqi, 26px)', lineHeight: 1.15, overflowWrap: 'anywhere' }}>{title}</p>
				</div>
			)}
		</div>
	);
}
