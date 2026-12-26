import { Check } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { PanelButton } from '@/components/player/player-panel';
import { tr } from '@/lib/i18n';

const RING = 144.5;

/**
 * End of a lesson: always says what comes next.
 * - Autoplay on (`seconds` is a number): countdown ring with Play now, Cancel, Watch again.
 * - Autoplay off (`seconds` is null): no ring, Next lesson, Watch again, Close.
 * - Last lesson (`seconds` is null): Course complete (Review cards or Back to the course) or open lessons remaining.
 * On phones sits under the 16:9 picture; from sm sits over the dimmed picture (max 26rem).
 */
export function UpNextPanel({ seconds, total = 5, done, eyebrow, title, meta, primaryLabel, onPrimary, onClose, onReplay, saveError, autoFocusPrimary }: {
	seconds: number | null;
	total?: number;
	/** What just ended, e.g. "3.4 completed · Module 3". */
	done?: string;
	eyebrow?: string;
	title: string;
	meta?: string | null;
	primaryLabel: string;
	onPrimary: () => void;
	onClose: () => void;
	onReplay: () => void;
	saveError?: { onRetry: () => void } | null;
	/** Moves focus to the primary action only when the player held focus when the lesson ended. */
	autoFocusPrimary?: boolean;
}) {
	const primaryRef = useRef<HTMLButtonElement>(null);
	useEffect(() => {
		if (autoFocusPrimary) primaryRef.current?.focus({ preventScroll: true });
	}, [autoFocusPrimary]);

	const counting = seconds !== null;
	return (
		<div
			role="status"
			aria-live="polite"
			className="bg-[#16171A] p-4 text-[#E9EAEB] max-sm:rounded-none max-sm:border-t max-sm:border-white/10 sm:absolute sm:inset-0 sm:z-10 sm:flex sm:items-center sm:justify-center sm:rounded-xl sm:bg-transparent sm:bg-gradient-to-b sm:from-[#0E110F]/55 sm:to-[#0E110F]/85 sm:px-4"
		>
			<div className="mx-auto flex w-full max-w-[26rem] flex-col gap-3.5">
				{done && (
					<p className="flex items-center gap-2 text-xs text-[#D6D7D9]">
						<Check aria-hidden="true" className="size-4 shrink-0" strokeWidth={1.75} />
						<span className="min-w-0 truncate">{done}</span>
					</p>
				)}
				<div className="flex items-center gap-3.5 rounded-[10px] border border-white/[0.12] bg-white/[0.07] p-3.5">
					{counting && (
						<div aria-hidden="true" className="relative size-[52px] shrink-0">
							<svg viewBox="0 0 52 52" width="52" height="52" className="-rotate-90">
								<circle cx="26" cy="26" r="23" fill="none" stroke="rgba(255,255,255,.2)" strokeWidth="3" />
								<circle cx="26" cy="26" r="23" fill="none" stroke="#FFFFFF" strokeWidth="3" strokeDasharray={RING} strokeDashoffset={RING * (1 - seconds / total)} strokeLinecap="round" className="transition-[stroke-dashoffset] duration-1000 ease-linear motion-reduce:transition-none" />
							</svg>
							<span className="absolute inset-0 grid place-items-center text-sm font-medium">{seconds}</span>
						</div>
					)}
					<div className="min-w-0 flex-1 space-y-0.5">
						{eyebrow && <p className="text-xs text-[#A8AAAD]">{eyebrow}</p>}
						<p className="text-base leading-snug font-medium">{title}</p>
						{meta && <p className="text-xs text-[#D6D7D9]">{meta}</p>}
						{counting && <p className="sr-only">{tr(`Starts in ${seconds} s`, `Começa em ${seconds} s`)}</p>}
					</div>
				</div>
				{saveError && (
					<div role="alert" className="flex items-center justify-between gap-2 rounded-lg border border-white/15 bg-white/[0.06] px-3 py-2 text-xs text-[#E0AD4A]">
						<span>{tr('Not saved yet', 'Ainda não foi salvo')}</span>
						<button type="button" onClick={saveError.onRetry} className="font-medium text-white underline underline-offset-4 hover:text-white/85 focus-visible:ring-2 focus-visible:ring-white focus-visible:outline-none">
							{tr('Try again', 'Tentar novamente')}
						</button>
					</div>
				)}
				<div className="flex flex-wrap gap-2">
					<PanelButton ref={primaryRef} className="border-white bg-white text-[#1B1C1D] hover:bg-white/90 hover:text-[#1B1C1D]" onClick={onPrimary}>{primaryLabel}</PanelButton>
					<PanelButton onClick={onReplay}>{tr('Watch again', 'Rever')}</PanelButton>
					<PanelButton className="ml-auto" onClick={onClose}>{counting ? tr('Cancel', 'Cancelar') : tr('Close', 'Fechar')}</PanelButton>
				</div>
			</div>
		</div>
	);
}
