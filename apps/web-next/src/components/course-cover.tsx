import { useEffect, useRef, useState, type ReactNode } from 'react';
import { CoverArt } from '@/components/cover-art';
import { useStore } from '@/hooks/use-store';
import { coverColorsStore, coverIndex, selectCourseCoverSource } from '@/lib/cover';
import { IndexedDbThumbnailCacheAdapter, loadCourseThumbnail, observeThumbnailVisibility, ThumbnailCache, ThumbnailTaskQueue } from '@/lib/thumbnails';
import { courseIdOf, transport, type CatalogNode } from '@/lib/transport';
import { cn } from '@/lib/utils';

// One cache and one queue for the whole app: at most two captures run at a time (ADR 0002).
// Created on first use so environments without IndexedDB can still import this module.
let thumbnailCache: ThumbnailCache | null = null;
const thumbnailQueue = new ThumbnailTaskQueue();
const mediaUrl = transport.mediaUrl.bind(transport);

type CoverProps = {
	course: CatalogNode;
	profile: string;
	className?: string;
	eager?: boolean;
	/** The ribbon says "you stopped here": only the one course under way gets it, never every started cover. */
	ribbon?: boolean;
	/** Small thumbnails leave the title out. */
	compact?: boolean;
};

/** What a 32×32 copy of an image tells: a nearly solid frame is no artwork, and a white slide needs dimming at night. */
export function readImage(image: HTMLImageElement): { detailed: boolean; light: boolean } {
	try {
		const canvas = document.createElement('canvas');
		// 32×32 keeps a slide's title line visible; 8×8 averaged it away and hid real lecture frames.
		canvas.width = canvas.height = 32;
		const context = canvas.getContext('2d');
		if (!context) return { detailed: true, light: false };
		context.drawImage(image, 0, 0, 32, 32);
		const { data } = context.getImageData(0, 0, 32, 32);
		let detailed = false;
		let sum = 0;
		for (let i = 0; i < data.length; i += 4) {
			detailed ||= Math.abs(data[i] - data[0]) > 16 || Math.abs(data[i + 1] - data[1]) > 16 || Math.abs(data[i + 2] - data[2]) > 16 || Math.abs(data[i + 3] - data[3]) > 16;
			sum += data[i] + data[i + 1] + data[i + 2];
		}
		return { detailed, light: sum / (data.length * 0.75) > 170 };
	} catch {
		// Some transports prevent reading pixels. Keep an image that cannot be inspected.
		return { detailed: true, light: false };
	}
}

/** The course's own picture, if it has one: the cover someone chose, else a frame of its first video. */
function useCourseImage(course: CatalogNode, profile: string) {
	const element = useRef<HTMLSpanElement>(null);
	const [thumbnailUrl, setThumbnailUrl] = useState<string | null>(null);
	const manualCoverUrl = transport.coverUrl(courseIdOf(course), course.coverVersion ?? null);
	const source = selectCourseCoverSource({ manualCoverUrl, thumbnailUrl });

	useEffect(() => {
		const target = element.current;
		if (!target || manualCoverUrl) return;
		let active = true;
		let objectUrl: string | null = null;
		const visibility = observeThumbnailVisibility(target, async () => {
			thumbnailCache ??= new ThumbnailCache(new IndexedDbThumbnailCacheAdapter());
			const blob = await loadCourseThumbnail({ course, profile, cache: thumbnailCache, queue: thumbnailQueue, mediaUrl, manualCoverUrl });
			if (!blob || !active) return;
			objectUrl = URL.createObjectURL(blob);
			setThumbnailUrl(objectUrl);
		});
		return () => {
			active = false;
			visibility.destroy();
			if (objectUrl) URL.revokeObjectURL(objectUrl);
			setThumbnailUrl(null);
		};
	}, [course, profile, manualCoverUrl]);

	return { element, image: source === 'manual' ? manualCoverUrl : source === 'thumbnail' ? thumbnailUrl : null };
}

function CoverImage({ src, eager, className }: { src: string; eager: boolean; className: string }) {
	return (
		<img key={src} src={src} alt="" loading={eager ? 'eager' : 'lazy'} decoding="async" className={cn('cover-image opacity-0 data-[ready]:opacity-100', className)} onLoad={({ currentTarget: image }) => {
			const { detailed, light } = readImage(image);
			image.toggleAttribute('data-light', light);
			image.toggleAttribute('data-portrait', image.naturalHeight > image.naturalWidth);
			image.toggleAttribute('data-ready', detailed);
		}} />
	);
}

const Ribbon = ({ className }: { className: string }) => <span aria-hidden="true" className={cn('cover-ribbon absolute top-0 [clip-path:polygon(0_0,100%_0,100%_100%,50%_78%,0_100%)]', className)} />;

/**
 * Decorative course art: always a cloth book. A landscape picture (a video frame, a slide) is a plate tipped in
 * above the title, never cropped; a portrait one is a real cover and fills the book.
 */
export function CourseCover({ course, profile, className, eager = false, ribbon = false, compact = false }: CoverProps) {
	const { element, image } = useCourseImage(course, profile);
	return (
		<span ref={element} aria-hidden="true" className={cn('book-cover group/cover relative block overflow-hidden', className)}>
			<CoverArt title={course.title} courseId={courseIdOf(course)} compact={compact} />
			{image && <CoverImage src={image} eager={eager} className="absolute top-[7%] right-[8%] left-[11%] max-h-[52%] w-[81%] rounded-[2px] object-contain object-top data-[portrait]:inset-0 data-[portrait]:size-full data-[portrait]:max-h-none data-[portrait]:rounded-none data-[portrait]:object-cover" />}
			{!compact && ribbon && <Ribbon className="right-[10%] h-[17%] max-h-8 w-[11%] max-w-4" />}
		</span>
	);
}

/**
 * The book you have open: a full-width card in the course's cloth for the one thing to do next (Home's Continue,
 * the course page). Everything inside takes the cream ink through `.on-cloth` (app.css).
 */
export function ClothCard({ course, profile, label, ribbon = false, className, children }: { course: CatalogNode; profile: string; label: string; ribbon?: boolean; className?: string; children: ReactNode }) {
	useStore(coverColorsStore);
	const { element, image } = useCourseImage(course, profile);
	return (
		<section aria-label={label} className={cn(`cover-plate cover-g${coverIndex(courseIdOf(course), course.title)} on-cloth relative min-w-0 overflow-hidden rounded-r-[var(--radius-xl)] rounded-l-[4px] py-6 pr-5 pl-7 sm:py-8 sm:pr-8 sm:pl-10`, className)}>
			{/* The text column never depends on the picture arriving, so nothing moves when it does. */}
			<div className="relative flex min-w-0 flex-col xl:max-w-[60%]">{children}</div>
			<span ref={element} aria-hidden="true" className="absolute inset-y-8 right-8 hidden w-[31%] items-center justify-end xl:flex">
				{image && <CoverImage src={image} eager className="max-h-full max-w-full rounded-[3px] shadow-[0_8px_24px_-10px_rgb(0_0_0/0.5)]" />}
			</span>
			{ribbon && <Ribbon className="right-6 h-9 w-[18px] sm:right-8" />}
		</section>
	);
}
