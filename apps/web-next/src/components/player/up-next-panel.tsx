import { Check } from 'lucide-react';
import { PanelButton } from '@/components/player/player-panel';
import { tr } from '@/lib/i18n';

const RING = 144.5;

/** End of a lesson with autoplay on: a ring counts down to the next lesson over the dimmed picture. */
export function UpNextPanel({ seconds, total, done, nextTitle, onPlayNow, onCancel, onReplay }: {
	seconds: number;
	total: number;
	/** What just ended, e.g. "3.4 concluída · Módulo 3". */
	done: string;
	nextTitle: string;
	onPlayNow: () => void;
	onCancel: () => void;
	onReplay: () => void;
}) {
	return (
		<div role="status" aria-live="polite" className="absolute inset-0 z-10 flex items-center justify-center bg-gradient-to-b from-[#0E110F]/55 to-[#0E110F]/85 px-4 text-[#E9EAEB] max-sm:rounded-none sm:rounded-xl">
			<div className="flex w-full max-w-[26.25rem] flex-col gap-3.5">
				<p className="flex items-center gap-2 text-[13px] text-[#D6D7D9]"><Check aria-hidden="true" className="size-4" strokeWidth={1.75} /><span className="min-w-0 truncate">{done}</span></p>
				<div className="flex items-center gap-3.5 rounded-[10px] border border-white/[0.12] bg-white/[0.07] p-3.5">
					<div aria-hidden="true" className="relative size-[52px] shrink-0">
						<svg viewBox="0 0 52 52" width="52" height="52" className="-rotate-90">
							<circle cx="26" cy="26" r="23" fill="none" stroke="rgba(255,255,255,.2)" strokeWidth="3" />
							<circle cx="26" cy="26" r="23" fill="none" stroke="#FFFFFF" strokeWidth="3" strokeDasharray={RING} strokeDashoffset={RING * (1 - seconds / total)} strokeLinecap="round" className="transition-[stroke-dashoffset] duration-1000 ease-linear motion-reduce:transition-none" />
						</svg>
						<span className="absolute inset-0 grid place-items-center font-mono text-[15px] font-medium tabular-nums">{seconds}</span>
					</div>
					<div className="min-w-0 flex-1">
						<p className="text-xs text-[#A8AAAD]">{tr('Up next', 'A seguir')}</p>
						<p className="font-reading text-lg leading-snug">{nextTitle}</p>
						<p className="sr-only">{tr(`Starts in ${seconds} s`, `Começa em ${seconds} s`)}</p>
					</div>
				</div>
				<div className="flex flex-wrap gap-2">
					<PanelButton className="border-white bg-white text-[#1B1C1D] hover:bg-white/90 hover:text-[#1B1C1D]" onClick={onPlayNow}>{tr('Play now', 'Assistir agora')}</PanelButton>
					<PanelButton onClick={onCancel}>{tr('Cancel', 'Cancelar')}</PanelButton>
					<PanelButton className="ml-auto" onClick={onReplay}>{tr('Watch again', 'Rever')}</PanelButton>
				</div>
			</div>
		</div>
	);
}
