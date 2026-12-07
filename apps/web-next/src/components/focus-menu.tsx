import { Timer } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { useLocale } from '@/hooks/use-locale';
import { useStore } from '@/hooks/use-store';
import { tr } from '@/lib/i18n';
import { formatClock, modeLabel, modeSeconds, POMODORO_MODES } from '@/lib/pomodoro';
import { abandonTimer, focusSync, pauseTimer, pomodoro, resetTimer, retryFocusSessions, setMode, skipTimer, startTimer } from '@/lib/pomodoro-store';
import { cn } from '@/lib/utils';

/**
 * Pomodoro in the topbar. The timer keeps running while you move between screens; the
 * dialog only announces mode changes and completions, never every second (WCAG 4.1.3).
 */
export function FocusMenu({ collapsed = false }: { collapsed?: boolean }) {
	useLocale();
	const state = useStore(pomodoro);
	const sync = useStore(focusSync);
	const [open, setOpen] = useState(false);
	const [confirmAbandon, setConfirmAbandon] = useState(false);
	const running = state.status === 'running';
	const paused = state.status === 'paused';
	const status = running ? tr('running', 'em andamento') : paused ? tr('paused', 'pausado') : tr('ready', 'pronto');
	const clock = formatClock(state.remainingSeconds);
	const showClock = !collapsed && (running || paused);
	const mode = modeLabel(state.mode);

	// Completion summary; the live region announces it when a block finishes.
	const announcement = !state.lastCompleted ? '' : state.lastCompleted.mode === 'focus'
		? tr(`Focus block done: ${Math.round(state.settings.focusMinutes)} minutes. Take a break.`, `Bloco de foco concluído: ${Math.round(state.settings.focusMinutes)} minutos. Faça uma pausa.`)
		: tr('Break over. Back to the lesson when you are ready.', 'Pausa encerrada. Volte para a aula quando quiser.');

	return (
		<Dialog open={open} onOpenChange={(next) => { setOpen(next); setConfirmAbandon(false); }}>
			<DialogTrigger render={<Button variant={running ? 'secondary' : 'ghost'} size={showClock ? 'sm' : 'icon'} title={collapsed ? tr('Pomodoro timer', 'Cronômetro Pomodoro') : undefined} aria-label={showClock ? `Pomodoro: ${clock} ${mode.toLowerCase()}, ${status}` : `Pomodoro: ${status}, ${mode}, ${clock}`} />}>
				<Timer />{showClock && <><span className="font-mono tabular-nums">{clock}</span>{' '}<span className="text-xs font-normal text-secondary-foreground">{mode.toLowerCase()}</span></>}
			</DialogTrigger>
			<DialogContent className="sm:max-w-md">
				<DialogHeader>
					<DialogTitle>Pomodoro</DialogTitle>
					<DialogDescription>{tr(`Cycle ${state.cycle + 1} · ${status}`, `Ciclo ${state.cycle + 1} · ${status}`)}</DialogDescription>
				</DialogHeader>
				<div className="relative mx-auto grid size-40 place-items-center">
					<svg viewBox="0 0 160 160" aria-hidden="true" className="absolute inset-0 -rotate-90">
						<circle cx="80" cy="80" r="76" fill="none" strokeWidth="3" className="stroke-border" />
						<circle cx="80" cy="80" r="76" fill="none" strokeWidth="3" strokeLinecap="round" strokeDasharray={2 * Math.PI * 76} strokeDashoffset={2 * Math.PI * 76 * (1 - Math.min(1, Math.max(0, 1 - state.remainingSeconds / Math.max(1, modeSeconds(state.mode, state.settings)))))} className="stroke-foreground" />
					</svg>
					<p className="text-center font-mono text-4xl font-medium tabular-nums" aria-label={tr(`${clock} remaining`, `${clock} restantes`)}>{clock}</p>
				</div>
				<div role="group" aria-label={tr('Timer mode', 'Modo do timer')} className="grid grid-cols-3 gap-0.5 rounded-lg bg-muted p-0.5">
					{POMODORO_MODES.map((mode) => (
						<button key={mode} type="button" aria-pressed={state.mode === mode} onClick={() => setMode(mode)} className={cn('min-h-9 rounded-md text-sm transition-colors focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none', state.mode === mode ? 'bg-card font-semibold shadow-xs' : 'text-muted-foreground hover:text-foreground')}>{modeLabel(mode)}</button>
					))}
				</div>
				<p role="status" aria-live="polite" className="text-center text-sm text-muted-foreground empty:hidden">{announcement}</p>
				<div className="flex flex-wrap justify-center gap-2">
					<Button onClick={() => (running ? pauseTimer() : startTimer())}>{running ? tr('Pause', 'Pausar') : paused ? tr('Resume', 'Retomar') : tr('Start', 'Iniciar')}</Button>
					<Button variant="outline" onClick={resetTimer}>{tr('Reset', 'Reiniciar')}</Button>
					<Button variant="ghost" onClick={skipTimer}>{tr('Skip', 'Pular')}</Button>
					{state.mode === 'focus' && state.startedAt !== null && <Button variant="ghost" onClick={() => setConfirmAbandon(true)}>{tr('Give up', 'Desistir')}</Button>}
				</div>
				{confirmAbandon && (
					<div role="alert" className="space-y-2 rounded-lg border p-3 text-sm">
						<p>{tr('Give up this focus block? It is saved as unfinished.', 'Desistir deste bloco de foco? Ele fica registrado como não concluído.')}</p>
						<div className="flex gap-2">
							<Button size="sm" variant="destructive" onClick={() => { abandonTimer(); setConfirmAbandon(false); }}>{tr('Give up', 'Desistir')}</Button>
							<Button size="sm" variant="outline" onClick={() => setConfirmAbandon(false)}>{tr('Keep focusing', 'Continuar focando')}</Button>
						</div>
					</div>
				)}
				{sync.error ? (
					<p role="status" className="text-sm">{sync.error} <Button variant="link" size="sm" disabled={sync.saving} onClick={() => void retryFocusSessions()}>{tr('Try again', 'Tentar de novo')}</Button></p>
				) : sync.pending.length > 0 ? (
					<p role="status" className="text-sm text-muted-foreground">{tr(`${sync.pending.length} session(s) waiting to sync.`, `${sync.pending.length} sessão(ões) aguardando sincronização.`)}</p>
				) : null}
				<div className="flex justify-between text-sm">
					<Link to="/progress" onClick={() => setOpen(false)} className="inline-flex min-h-11 items-center text-primary hover:underline">{tr('See progress', 'Ver progresso')}</Link>
					<Link to="/settings#focus" onClick={() => setOpen(false)} className="inline-flex min-h-11 items-center text-primary hover:underline">{tr('Adjust timers', 'Ajustar tempos')}</Link>
				</div>
			</DialogContent>
		</Dialog>
	);
}
