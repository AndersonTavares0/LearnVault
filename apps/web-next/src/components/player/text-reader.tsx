import { useQuery } from '@tanstack/react-query';
import { RotateCcw } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useSession } from '@/app/data';
import { Markdown } from '@/components/markdown';
import { QueryFailure } from '@/components/query-failure';
import { Button, buttonVariants } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { usePlayerPreferences } from '@/hooks/use-player-preferences';
import { tr } from '@/lib/i18n';
import type { PdfTheme } from '@/lib/pdf';
import { lessonPreferenceKey, updateLessonPreference, type ReadingSize } from '@/lib/player-preferences';
import { isMarkdownFile, loadText } from '@/lib/text-lesson';
import { transport, type FileEntry } from '@/lib/transport';
import { cn } from '@/lib/utils';

type Props = {
	file: FileEntry;
	courseId: string;
	mediaId?: string | null;
};

const TEXT_SIZES: Record<ReadingSize, string> = {
	small: '0.9375rem',
	medium: '1.0625rem',
	large: '1.1875rem',
	xlarge: '1.375rem'
};

const SURFACES: Record<PdfTheme, string> = {
	paper: 'bg-card text-card-foreground',
	sepia: 'bg-[#FBF6EC] text-[#2C241B] [--muted:#EFE6D5] [--muted-foreground:#5C5142] [--border:#E6DBC8] [--border-strong:#CFC0A7] [--foreground:#2C241B]',
	night: 'bg-[#1B1C1F] text-[#E6E7E9] [--muted:#26282B] [--muted-foreground:#9B9DA0] [--border:#2C2E31] [--border-strong:#4A4C50] [--foreground:#E6E7E9]'
};

const BAR_SURFACES: Record<PdfTheme, string> = {
	paper: 'border-border bg-background text-foreground',
	sepia: 'border-[#E6DBC8] bg-[#F4ECDC] text-[#2C241B]',
	night: 'border-[#2C2E31] bg-[#141516] text-[#E6E7E9]'
};

const clampPercent = (value: number) => Math.max(0, Math.min(100, Math.round(value)));

/**
 * Reads a text or Markdown file from the course without altering it: Geist in a 68ch column,
 * four text sizes, paper/sepia/night surfaces shared with the PDF reader, and local percentage
 * progress that never writes seconds to the study progress endpoint.
 */
export function TextReader({ file, courseId, mediaId }: Props) {
	const session = useSession();
	const [preferences, savePreferences] = usePlayerPreferences(session.data?.user?.userId);
	const key = lessonPreferenceKey(courseId, file.path);
	const savedPercent = preferences.lessons[key]?.textPercent ?? 0;

	const [percent, setPercent] = useState(() => clampPercent(savedPercent));
	const [returnedAt, setReturnedAt] = useState<number | null>(() => (savedPercent > 0 ? clampPercent(savedPercent) : null));
	const boxRef = useRef<HTMLElement>(null);
	const restoredRef = useRef(false);
	const frameRef = useRef(0);
	const saveTimerRef = useRef<number | null>(null);
	const prefsRef = useRef(preferences);
	const saveRef = useRef(savePreferences);
	useEffect(() => {
		prefsRef.current = preferences;
		saveRef.current = savePreferences;
	});

	const url = transport.mediaUrl(file, courseId);
	const content = useQuery({
		queryKey: ['lesson-text', courseId, mediaId ?? file.mediaId ?? file.path],
		enabled: Boolean(url),
		staleTime: Infinity,
		queryFn: () => loadText(file, courseId)
	});

	useEffect(() => () => {
		cancelAnimationFrame(frameRef.current);
		if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
	}, []);

	// Restore saved scroll position silently once content has rendered.
	useEffect(() => {
		if (restoredRef.current || !content.isSuccess || savedPercent <= 0) return;
		restoredRef.current = true;
		const element = boxRef.current;
		if (!element) return;
		requestAnimationFrame(() => {
			const max = element.scrollHeight - element.clientHeight;
			if (max > 0) element.scrollTop = Math.round((savedPercent / 100) * max);
		});
	}, [content.isSuccess, savedPercent]);

	const persistPercent = (next: number) => {
		if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
		saveTimerRef.current = window.setTimeout(() => {
			saveTimerRef.current = null;
			saveRef.current(updateLessonPreference(prefsRef.current, courseId, file.path, { textPercent: next }));
		}, 350);
	};

	const onScroll = (element: HTMLElement) => {
		if (frameRef.current !== 0) return;
		frameRef.current = requestAnimationFrame(() => {
			frameRef.current = 0;
			const max = element.scrollHeight - element.clientHeight;
			if (max <= 0) return;
			const next = clampPercent((element.scrollTop / max) * 100);
			setPercent(next);
			setReturnedAt(null);
			persistPercent(next);
		});
	};

	const startFromTop = () => {
		if (boxRef.current) boxRef.current.scrollTop = 0;
		if (typeof window !== 'undefined' && window.scrollY > 0) window.scrollTo?.({ top: 0 });
		setPercent(0);
		setReturnedAt(null);
		if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
		savePreferences(updateLessonPreference(preferences, courseId, file.path, { textPercent: 0 }));
	};

	const theme = preferences.pdfTheme;
	const textSize = preferences.textSize;
	const markdown = isMarkdownFile(file);

	if (content.isError) {
		return <QueryFailure message={tr('Could not load this text.', 'Não foi possível carregar este texto.')} retry={() => void content.refetch()} />;
	}

	return (
		<div className={cn('overflow-hidden rounded-lg border border-border', SURFACES[theme])}>
			<div className={cn('sticky top-0 z-10 flex min-h-11 items-center justify-between gap-2 border-b px-3 py-1 sm:static sm:px-4', BAR_SURFACES[theme])}>
				<div className="flex min-w-0 items-center gap-2 text-xs tabular-nums">
					{returnedAt !== null ? (
						<>
							<span className="truncate">{tr(`Back at ${returnedAt}%`, `De volta em ${returnedAt}%`)}</span>
							<button
								type="button"
								onClick={startFromTop}
								className="inline-flex min-h-8 shrink-0 items-center gap-1 rounded-sm px-1.5 touch:min-h-11 text-xs underline decoration-current/40 underline-offset-4 hover:decoration-current focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
							>
								<RotateCcw className="size-3.5" aria-hidden="true" />
								{tr('Start from the top', 'Ir para o começo')}
							</button>
						</>
					) : (
						<span>{tr(`${percent}% read`, `${percent}% lido`)}</span>
					)}
				</div>

				<DropdownMenu>
					<DropdownMenuTrigger
						render={
							<Button
								variant="ghost"
								size="sm"
								aria-label={tr('Reading options', 'Opções de leitura')}
								className="h-8 touch:h-11 px-2.5 text-xs font-medium text-current hover:bg-black/5 dark:hover:bg-white/10"
							/>
						}
					>
						Aa
					</DropdownMenuTrigger>
					<DropdownMenuContent align="end" className="w-56">
						<DropdownMenuGroup>
							<DropdownMenuLabel>{tr('Text size', 'Tamanho do texto')}</DropdownMenuLabel>
							<DropdownMenuRadioGroup value={textSize} onValueChange={(value) => savePreferences({ ...preferences, textSize: value as ReadingSize })}>
								<DropdownMenuRadioItem value="small">{tr('Small', 'Pequeno')}</DropdownMenuRadioItem>
								<DropdownMenuRadioItem value="medium">{tr('Medium', 'Médio')}</DropdownMenuRadioItem>
								<DropdownMenuRadioItem value="large">{tr('Large', 'Grande')}</DropdownMenuRadioItem>
								<DropdownMenuRadioItem value="xlarge">{tr('Extra large', 'Extra grande')}</DropdownMenuRadioItem>
							</DropdownMenuRadioGroup>
						</DropdownMenuGroup>
						<DropdownMenuSeparator />
						<DropdownMenuGroup>
							<DropdownMenuLabel>{tr('Background', 'Fundo')}</DropdownMenuLabel>
							<DropdownMenuRadioGroup value={theme} onValueChange={(value) => savePreferences({ ...preferences, pdfTheme: value as PdfTheme })}>
								<DropdownMenuRadioItem value="paper">{tr('Paper', 'Papel')}</DropdownMenuRadioItem>
								<DropdownMenuRadioItem value="sepia">{tr('Sepia', 'Sépia')}</DropdownMenuRadioItem>
								<DropdownMenuRadioItem value="night">{tr('Night', 'Noite')}</DropdownMenuRadioItem>
							</DropdownMenuRadioGroup>
						</DropdownMenuGroup>
					</DropdownMenuContent>
				</DropdownMenu>
			</div>

			{/* Beside the study tabs the text scrolls in its own box on larger screens; on phones the page scrolls. */}
			<article
				ref={boxRef}
				// eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- scrollable region needs keyboard access
				tabIndex={0}
				aria-label={file.name}
				onScroll={(event) => onScroll(event.currentTarget)}
				className="px-5 py-6 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none sm:max-h-[70vh] sm:overflow-y-auto sm:px-8 sm:py-8"
			>
				{content.isPending ? (
					<div role="status" aria-label={tr('Loading…', 'Carregando…')} className="mx-auto max-w-[68ch] space-y-3">
						<div className="h-6 w-2/5 rounded bg-current/10 motion-safe:animate-pulse" />
						<div className="h-4 w-full rounded bg-current/10 motion-safe:animate-pulse" />
						<div className="h-4 w-11/12 rounded bg-current/10 motion-safe:animate-pulse" />
						<div className="h-4 w-4/5 rounded bg-current/10 motion-safe:animate-pulse" />
						<div className="h-4 w-full rounded bg-current/10 motion-safe:animate-pulse" />
						<div className="h-4 w-3/4 rounded bg-current/10 motion-safe:animate-pulse" />
					</div>
				) : content.data.text.trim() === '' ? (
					<p className="mx-auto max-w-[68ch] py-8 text-center text-sm opacity-75">{tr('This file is empty.', 'Este arquivo está vazio.')}</p>
				) : (
					<div className="mx-auto max-w-[68ch] font-sans leading-[1.65]" style={{ fontSize: TEXT_SIZES[textSize] }}>
						{markdown ? (
							<Markdown text={content.data.text} className="space-y-4" />
						) : (
							<div className="break-words whitespace-pre-wrap">{content.data.text}</div>
						)}
						{content.data.truncated && (
							<div className="mt-6 flex flex-wrap items-center gap-3 border-t border-current/15 pt-4 text-sm opacity-85">
								<span>{tr('This file is long; only the beginning is shown.', 'Este arquivo é longo; só o começo é mostrado.')}</span>
								{url && (
									<a href={url} target="_blank" rel="noopener noreferrer" className={buttonVariants({ variant: 'outline', size: 'sm' })}>
										{tr('Open the original file', 'Abrir o arquivo original')}
									</a>
								)}
							</div>
						)}
					</div>
				)}
			</article>
		</div>
	);
}
