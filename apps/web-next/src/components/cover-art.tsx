import type { CSSProperties } from 'react';
import { courseMonogram } from '@/lib/cover';
import { tr } from '@/lib/i18n';

/** FNV-1a: the same title always gets the same ground. */
function hash(value: string): number {
	let h = 0x811c9dc5;
	for (let i = 0; i < value.length; i += 1) {
		h ^= value.charCodeAt(i);
		h = Math.imul(h, 0x01000193);
	}
	return h >>> 0;
}

// Curated editorial cloth hues: ink blue, terracotta, slate teal, plum, pine, ochre, rose.
const FRAME_HUES = [225, 25, 195, 265, 160, 48, 340];

/**
 * Architectural lesson matrix: small, uniform study tiles centered inside the bookplate so
 * courses with few lessons look structured rather than like stretched wireframe placeholders.
 */
function lessonMap(done: number, total: number, seed: number) {
	const empty = total <= 0;
	const shown = empty ? 8 : Math.min(total, 60);
	const columns = shown > 32 ? 10 : shown > 18 ? 8 : 6;
	const rows = Math.ceil(shown / columns);
	const gap = shown > 32 ? 3 : 4;
	const cell = shown > 32 ? 8 : shown > 18 ? 9.5 : 11;
	const gridWidth = columns * cell + (columns - 1) * gap;
	const gridHeight = rows * cell + (rows - 1) * gap;
	const startX = 12 + (136 - gridWidth) / 2;
	const startY = (100 - gridHeight) / 2;
	const finished = Math.min(done, total);
	const motif = seed % 3;

	return (
		<>
			{motif === 0 && <path d="M16 20 H144 M16 80 H144" stroke="var(--cover-rule)" strokeWidth="0.7" fill="none" />}
			{motif === 1 && <circle cx="132" cy="22" r="14" stroke="var(--cover-rule)" strokeWidth="0.8" fill="none" />}
			{motif === 2 && <path d="M22 86 L138 14" stroke="var(--cover-rule)" strokeWidth="0.7" fill="none" />}
			{Array.from({ length: shown }, (_, index) => {
				const isDone = !empty && index < finished;
				const isCurrent = !empty && finished > 0 && index === finished;
				return (
					<rect
						key={index}
						x={startX + (index % columns) * (cell + gap)}
						y={startY + Math.floor(index / columns) * (cell + gap)}
						width={cell}
						height={cell}
						rx="3"
						fill={isDone ? 'var(--primary)' : 'currentColor'}
						fillOpacity={isDone ? 0.92 : isCurrent ? 0.28 : 0.16}
						stroke={isCurrent ? 'var(--primary)' : 'currentColor'}
						strokeOpacity={isCurrent ? 0.95 : 0.22}
						strokeWidth={isCurrent ? 1.4 : 0.75}
					/>
				);
			})}
		</>
	);
}

type Props = {
	title: string;
	courseId?: string;
	/** Lessons finished and total lessons; the map draws the course as its own lessons. */
	done: number;
	total: number;
	/** Small thumbnails show only the monogram on the paper/slate plate. */
	compact?: boolean;
	/** Draws one block per lesson instead of the title, for places where the name is already the heading. */
	map?: boolean;
};

/**
 * Generated cover for a course with no uploaded image and no video frame (ADR 0002): a surface-aware
 * studio plate matching Light paper or Dark gallery, with crisp monogram or lesson-map geometry.
 */
export function CoverArt({ title, courseId, done, total, compact = false, map = false }: Props) {
	const seed = hash(courseId || title.normalize('NFD').toLowerCase());
	const hue = FRAME_HUES[seed % FRAME_HUES.length];
	const ground = { '--cover-hue': hue } as CSSProperties;
	const letter = courseMonogram(title).charAt(0);
	const lessons = total === 1 ? tr('1 lesson', '1 aula') : tr(`${total} lessons`, `${total} aulas`);
	return (
		<div aria-hidden="true" className="cover-plate absolute inset-0 @container overflow-hidden" style={ground}>
			{map && (
				<>
					<span className="pointer-events-none absolute inset-2.5 rounded-[calc(var(--radius)-2px)] border border-[var(--cover-rule)]" />
					<span className="pointer-events-none absolute inset-y-2.5 left-5 w-px bg-[var(--cover-rule)]" />
					<svg viewBox="0 0 160 100" focusable="false" className="pointer-events-none absolute inset-0 size-full" preserveAspectRatio="xMidYMid meet">
						{lessonMap(done, total, seed)}
					</svg>
				</>
			)}
			{!map && compact && (
				<span className="absolute inset-0 grid place-items-center font-heading text-base font-bold tracking-tight" style={{ color: 'var(--cover-ink)' }}>{letter}</span>
			)}
			{!map && !compact && (
				<div className="absolute inset-0 flex flex-col justify-center" style={{ padding: '8cqi' }}>
					<p className="shrink-0 line-clamp-3 text-balance font-heading font-semibold tracking-tight" style={{ color: 'var(--cover-ink)', fontSize: 'clamp(11px, 9.5cqi, 28px)', lineHeight: 1.18, paddingBottom: '0.06em' }}>{title}</p>
					{total > 0 && <p className="font-medium" style={{ marginTop: '2.5cqi', color: 'var(--cover-sub)', fontSize: 'clamp(11px, 4cqi, 13px)' }}>{lessons}</p>}
				</div>
			)}
		</div>
	);
}

const TONE_HUES = [38, 95, 150, 175, 225, 262, 330, 20];

/** The hue of a course's small labels, as a custom property the `.tone` class reads. */
export function courseTone(title: string): CSSProperties {
	return { '--hue': TONE_HUES[hash(title.normalize('NFD').toLowerCase()) % TONE_HUES.length] } as CSSProperties;
}
