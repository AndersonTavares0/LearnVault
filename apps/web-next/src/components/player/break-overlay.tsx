import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Button } from '@/components/ui/button';
import { useStore } from '@/hooks/use-store';
import { tr } from '@/lib/i18n';
import { formatClock, modeLabel, type PomodoroMode } from '@/lib/pomodoro';
import { extendBreak, pomodoro } from '@/lib/pomodoro-store';
import { cn } from '@/lib/utils';

type Props = {
	/** `break` while the break runs, `over` once it ends. */
	phase: 'break' | 'over';
	mode: PomodoroMode;
	remainingSeconds: number;
	/** False while the break has not started (the timer waits for Start). */
	running: boolean;
	notes: number;
	/** Where the lesson picks up again, in seconds; the footer line is left out when unknown. */
	resumeAt?: number;
	onStart: () => void;
	onOpenNotes: () => void;
	onSkip: () => void;
	onEnd: () => void;
	onResume: () => void;
};

const ghost = 'h-10 border-white/20 bg-transparent px-4 text-[#E9EAEB] hover:bg-white/10 hover:text-white';
const solid = 'h-10 bg-[#E9EAEB] px-4 text-[#1F2022] hover:bg-white';

/**
 * Full-screen break when a focus block ends: the lesson is paused, so the break is a break. It
 * offers a short review of the notes taken, and never resumes on its own (browsers block
 * autoplay anyway, and the person decides when to go back). Esc closes it and returns to the lesson.
 */
export function BreakOverlay({ phase, mode, remainingSeconds, running, notes, resumeAt, onStart, onOpenNotes, onSkip, onEnd, onResume }: Props) {
	const primary = useRef<HTMLButtonElement>(null);
	const { cycle, settings } = useStore(pomodoro);
	useEffect(() => primary.current?.focus(), [phase]);
	// The app behind is inert while the screen is up, so focus and keys cannot reach it.
	useEffect(() => {
		const app = document.getElementById('app');
		app?.setAttribute('inert', '');
		return () => app?.removeAttribute('inert');
	}, []);
	useEffect(() => {
		const close = (event: KeyboardEvent) => { if (event.key === 'Escape' && !event.defaultPrevented) onResume(); };
		document.addEventListener('keydown', close);
		return () => document.removeEventListener('keydown', close);
	}, [onResume]);
	const filled = cycle > 0 && cycle % settings.longEvery === 0 ? settings.longEvery : cycle % settings.longEvery;
	const message = mode === 'long'
		? tr('Take a real rest: walk a little and stretch.', 'Descanse de verdade: caminhe um pouco e alongue o corpo.')
		: tr('Stand up, look away from the screen for 20 seconds and drink some water.', 'Levante, olhe para longe da tela por 20 segundos e beba água.');
	const clock = formatClock(remainingSeconds);
	return createPortal(
		<div role="region" aria-label={tr('Break', 'Pausa')} className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-5 overflow-y-auto overscroll-contain bg-[#1F2022] p-6 text-center text-[#E9EAEB]">
			{phase === 'break' ? (
				<>
					<p className="text-sm text-[#A8AAAD]">{tr(`Round done. ${modeLabel(mode)}.`, `Rodada concluída. ${modeLabel(mode)}.`)}</p>
					<p className="text-7xl leading-none font-normal tracking-tight sm:text-8xl" aria-label={tr(`${clock} remaining`, `${clock} restantes`)}>{clock}</p>
					<h2 className="max-w-[460px] font-reading text-xl leading-normal font-normal text-balance">{message}</h2>
					<div className="flex gap-1.5" role="img" aria-label={tr(`Focus ${filled} of ${settings.longEvery}`, `Foco ${filled} de ${settings.longEvery}`)}>
						{Array.from({ length: settings.longEvery }, (_, index) => <i key={index} className={cn('h-1 w-7 rounded-sm', index < filled ? 'bg-[#D6D7D9]' : 'bg-[#3A3C3F]')} />)}
					</div>
					<div className="mt-2 flex flex-wrap justify-center gap-2.5">
						{!running && <Button ref={primary} className={solid} onClick={onStart}>{tr('Start break', 'Iniciar pausa')}</Button>}
						<Button ref={running ? primary : undefined} className={running ? solid : ghost} variant={running ? 'default' : 'outline'} onClick={onSkip}>{running ? tr('Back to studying now', 'Voltar a estudar agora') : tr('Skip break', 'Pular pausa')}</Button>
						<Button variant="outline" className={ghost} onClick={() => extendBreak(5)}>{tr('+5 min break', '+5 min de pausa')}</Button>
						{notes > 0 && <Button variant="outline" className={ghost} onClick={onOpenNotes}>{notes === 1 ? tr('Re-read your 1 note', 'Reler sua 1 nota') : tr(`Re-read your ${notes} notes`, `Reler suas ${notes} notas`)}</Button>}
						<Button variant="ghost" className="px-3 text-[#A8AAAD] underline decoration-white/40 underline-offset-4 hover:bg-white/10 hover:text-white hover:decoration-white" onClick={onEnd}>{tr('End session', 'Encerrar sessão')}</Button>
					</div>
				</>
			) : (
				<>
					<h2 className="font-reading text-2xl font-normal text-balance">{tr('Break over', 'Pausa encerrada')}</h2>
					<p className="text-[#A8AAAD]">{tr('Pick the lesson up where you stopped.', 'Retome a aula de onde parou.')}</p>
					<Button ref={primary} className={solid} onClick={onResume}>{tr('Resume lesson', 'Retomar aula')}</Button>
				</>
			)}
			<p className="mt-4 text-xs text-[#A8AAAD] sm:absolute sm:bottom-6 sm:mt-0">
				{resumeAt !== undefined && <>{tr('When you return, the lesson continues from ', 'Ao voltar, a aula continua de ')}{formatClock(resumeAt)}{' · '}</>}
				{tr('Esc closes', 'Esc fecha')}
			</p>
		</div>,
		document.body
	);
}
