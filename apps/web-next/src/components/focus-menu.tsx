import { Popover as PopoverPrimitive } from '@base-ui/react/popover';
import { RotateCcw, Timer } from 'lucide-react';
import { useState } from 'react';
import { Link, useLocation } from 'react-router';
import { useCatalog, useFocusSummary } from '@/app/data';
import { Button } from '@/components/ui/button';
import { BreakOverlay } from '@/components/player/break-overlay';
import { useLocale } from '@/hooks/use-locale';
import { useStore } from '@/hooks/use-store';
import { tr } from '@/lib/i18n';
import { formatClock, modeLabel, modeSeconds, POMODORO_MODES } from '@/lib/pomodoro';
import { abandonTimer, focusSync, pauseTimer, pomodoro, resetTimer, retryFocusSessions, saveSettings, setMode, skipTimer, startTimer } from '@/lib/pomodoro-store';
import { findLesson } from '@/lib/router';
import { cn } from '@/lib/utils';

const PRESETS = [[25, 5], [50, 10]] as const;

/** The lesson the learner has open, so the popover can say what the block is for. */
function useOpenLesson(enabled: boolean): string | null {
	const { pathname } = useLocation();
	const catalog = useCatalog(enabled);
	const match = /^\/course\/([^/]+)\/(.+)$/.exec(pathname);
	if (!match) return null;
	try {
		return findLesson(catalog.data ?? null, decodeURIComponent(match[1]), decodeURIComponent(match[2]))?.title ?? null;
	} catch {
		return null;
	}
}

/**
 * Pomodoro in the topbar: a chip with the live countdown that opens an anchored popover. The timer keeps running while you move
 * between screens; the popover only announces mode changes and completions, never every second (WCAG 4.1.3).
 */
export function FocusMenu({ collapsed = false }: { collapsed?: boolean }) {
	useLocale();
	const state = useStore(pomodoro);
	const sync = useStore(focusSync);
	const { pathname } = useLocation();
	const inLesson = /^\/course\/[^/]+\/.+$/.test(pathname);
	const [open, setOpen] = useState(false);
	const [confirmAbandon, setConfirmAbandon] = useState(false);
	const [seenRound, setSeenRound] = useState(state.lastCompleted?.at ?? 0);
	const [breakPhase, setBreakPhase] = useState<'break' | 'over' | null>(null);
	if (state.lastCompleted && state.lastCompleted.at !== seenRound) {
		setSeenRound(state.lastCompleted.at);
		if (!inLesson) {
			if (state.lastCompleted.mode === 'focus') {
				setBreakPhase('break');
				setOpen(false);
			} else if (breakPhase === 'break') {
				setBreakPhase('over');
			}
		}
	}
	if (breakPhase && (inLesson || (state.mode === 'focus' && state.status !== 'idle'))) setBreakPhase(null);
	const { settings } = state;
	const [free, setFree] = useState(() => !PRESETS.some(([focus, short]) => focus === settings.focusMinutes && short === settings.shortMinutes));
	const summary = useFocusSummary(open);
	const lesson = useOpenLesson(open);
	const running = state.status === 'running';
	const paused = state.status === 'paused';
	const status = running ? tr('running', 'em andamento') : paused ? tr('paused', 'pausado') : tr('ready', 'pronto');
	const clock = formatClock(state.remainingSeconds);
	const showClock = !collapsed && (running || paused);
	const mode = modeLabel(state.mode);
	const focusMode = state.mode === 'focus';
	const total = Math.max(1, modeSeconds(state.mode, settings));
	const circle = 2 * Math.PI * 76;
	const round = (state.cycle % settings.longEvery) + 1;

	// Completion summary; the live region announces it when a block finishes.
	const announcement = !state.lastCompleted ? '' : state.lastCompleted.mode === 'focus'
		? tr(`Focus block done: ${Math.round(settings.focusMinutes)} minutes. Take a break.`, `Bloco de foco concluído: ${Math.round(settings.focusMinutes)} minutos. Faça uma pausa.`)
		: tr('Break over. Back to the lesson when you are ready.', 'Pausa encerrada. Volte para a aula quando quiser.');

	const preset = (focus: number, short: number) => { setFree(false); saveSettings({ ...settings, focusMinutes: focus, shortMinutes: short }); };
	const minutes = (key: 'focusMinutes' | 'shortMinutes', max: number) => (value: string) => {
		const next = Number(value);
		if (Number.isInteger(next) && next >= 1 && next <= max) saveSettings({ ...settings, [key]: next });
	};
	const segment = (active: boolean) => cn('min-h-9 rounded-md text-[13px] transition-colors focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none pointer-coarse:min-h-11', active ? 'bg-card font-medium text-foreground shadow-xs' : 'text-secondary-foreground hover:text-foreground');
	const toggles: [string, boolean, (next: boolean) => void][] = [
		[tr('Pause the video when focus ends', 'Pausar o vídeo quando o foco acabar'), settings.pauseVideoOnRoundEnd, (next) => saveSettings({ ...settings, pauseVideoOnRoundEnd: next })],
		[tr('Sound when it ends', 'Som ao terminar'), settings.alarmEnabled, (next) => saveSettings({ ...settings, alarmEnabled: next })],
		[tr('Start the next stage automatically', 'Iniciar a próxima etapa automaticamente'), settings.autoStartNext, (next) => saveSettings({ ...settings, autoStartNext: next })]
	];

	return (
		<>
		<PopoverPrimitive.Root open={open} onOpenChange={(next) => { setOpen(next); setConfirmAbandon(false); }}>
			<PopoverPrimitive.Trigger render={<Button variant="ghost" size={showClock ? 'sm' : 'icon'} title={collapsed ? tr('Pomodoro timer', 'Cronômetro Pomodoro') : undefined} aria-label={showClock ? undefined : `Pomodoro: ${status}, ${mode}, ${clock}`} className={cn(showClock && 'bg-[var(--segment)] hover:bg-[var(--segment)]')} />}>
				<Timer />{showClock && <><span className="sr-only">Pomodoro: </span><span className="font-mono tabular-nums">{clock}</span> <span className="text-xs font-normal text-secondary-foreground">{mode.toLowerCase()}</span><span className="sr-only">, {status}</span></>}
			</PopoverPrimitive.Trigger>
			<PopoverPrimitive.Portal>
				<PopoverPrimitive.Positioner side="bottom" align="end" sideOffset={8} collisionPadding={12} className="isolate z-50 outline-none">
					<PopoverPrimitive.Popup aria-label="Pomodoro" className="max-h-(--available-height) w-[min(26.25rem,calc(100vw-1.5rem))] origin-(--transform-origin) overflow-y-auto rounded-[14px] bg-popover p-[22px] text-sm text-popover-foreground shadow-[0_24px_60px_-28px_rgba(25,29,26,0.45)] ring-1 ring-border duration-150 outline-none data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95">
						<div className="relative mx-auto grid size-40 place-items-center">
							<svg viewBox="0 0 160 160" aria-hidden="true" className="absolute inset-0 -rotate-90">
								<circle cx="80" cy="80" r="76" fill="none" strokeWidth="3" className="stroke-border" />
								<circle cx="80" cy="80" r="76" fill="none" strokeWidth="3" strokeLinecap="round" strokeDasharray={circle} strokeDashoffset={circle * (1 - Math.min(1, Math.max(0, 1 - state.remainingSeconds / total)))} className="stroke-foreground" />
							</svg>
							<div className="text-center">
								<p className="font-mono text-[40px] leading-none font-medium tabular-nums" aria-label={tr(`${clock} remaining`, `${clock} restantes`)}>{clock}</p>
								<p className="mt-1.5 text-xs text-muted-foreground">{focusMode ? tr(`focus ${round} of ${settings.longEvery}`, `foco ${round} de ${settings.longEvery}`) : mode.toLowerCase()}</p>
							</div>
						</div>
						{focusMode && lesson && <p className="mt-3 truncate text-center text-[13px] text-secondary-foreground">{tr(`Studying: ${lesson}`, `Estudando: ${lesson}`)}</p>}
						<div role="group" aria-label={tr('Timer mode', 'Modo do timer')} className="mt-2 flex flex-wrap justify-center gap-x-3 text-xs">
							{POMODORO_MODES.map((entry) => (
								<button key={entry} type="button" aria-pressed={state.mode === entry} onClick={() => setMode(entry)} className={cn('min-h-6 rounded-sm focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none pointer-coarse:min-h-11', state.mode === entry ? 'font-semibold text-foreground' : 'text-muted-foreground hover:text-foreground')}>{modeLabel(entry)}</button>
							))}
						</div>
						<p role="status" aria-live="polite" className="mt-2 text-center text-sm text-muted-foreground empty:hidden">{announcement}</p>
						<div className="mt-4 flex items-center gap-2">
							<Button className="flex-1" onClick={() => (running ? pauseTimer() : startTimer())}>{running ? tr('Pause', 'Pausar') : paused ? tr('Resume', 'Retomar') : tr('Start', 'Iniciar')}</Button>
							<Button variant="outline" className="flex-1" onClick={skipTimer}>{focusMode ? tr('Skip to break', 'Pular para a pausa') : tr('Skip break', 'Pular pausa')}</Button>
							<Button variant="ghost" size="icon" onClick={resetTimer} aria-label={tr('Reset', 'Reiniciar')} title={tr('Reset', 'Reiniciar')}><RotateCcw /></Button>
						</div>
						{focusMode && state.startedAt !== null && !confirmAbandon && <Button variant="ghost" size="sm" className="mt-1 w-full text-muted-foreground" onClick={() => setConfirmAbandon(true)}>{tr('Give up', 'Desistir')}</Button>}
						{confirmAbandon && (
							<div role="alert" className="mt-2 space-y-2 rounded-lg border p-3 text-sm">
								<p>{tr('Give up this focus block? It is saved as unfinished.', 'Desistir deste bloco de foco? Ele fica registrado como não concluído.')}</p>
								<div className="flex gap-2">
									<Button size="sm" variant="destructive" onClick={() => { abandonTimer(); setConfirmAbandon(false); }}>{tr('Give up', 'Desistir')}</Button>
									<Button size="sm" variant="outline" onClick={() => setConfirmAbandon(false)}>{tr('Keep focusing', 'Continuar focando')}</Button>
								</div>
							</div>
						)}
						<hr className="my-4 border-border" />
						<div role="group" aria-label={tr('Durations', 'Durações')} className="grid grid-cols-3 gap-0.5 rounded-lg bg-[var(--segment)] p-0.5">
							{PRESETS.map(([focus, short]) => (
								<button key={focus} type="button" aria-pressed={!free && settings.focusMinutes === focus && settings.shortMinutes === short} onClick={() => preset(focus, short)} className={segment(!free && settings.focusMinutes === focus && settings.shortMinutes === short)}>{focus} / {short}</button>
							))}
							<button type="button" aria-pressed={free} onClick={() => setFree(true)} className={segment(free)}>{tr('Free', 'Livre')}</button>
						</div>
						{free && (
							<div className="mt-2 grid grid-cols-2 gap-2">
								{([['focusMinutes', tr('Focus (min)', 'Foco (min)'), 120], ['shortMinutes', tr('Break (min)', 'Pausa (min)'), 60]] as const).map(([key, label, max]) => (
									<label key={key} className="flex flex-col gap-1 text-xs text-muted-foreground">
										{label}
										<input type="number" inputMode="numeric" min={1} max={max} defaultValue={settings[key]} onChange={(event) => minutes(key, max)(event.target.value)} className="h-9 rounded-lg border border-input bg-background px-2.5 font-mono text-sm text-foreground pointer-coarse:h-11" />
									</label>
								))}
							</div>
						)}
						<div className="mt-3 flex flex-col">
							{toggles.map(([label, checked, change]) => (
								<label key={label} className="flex min-h-9 cursor-pointer items-center justify-between gap-3 text-[13px] pointer-coarse:min-h-11">
									{label}
									<input type="checkbox" checked={checked} onChange={(event) => change(event.target.checked)} className="size-4 shrink-0 accent-primary" />
								</label>
							))}
						</div>
						{sync.error ? (
							<p role="status" className="mt-2 text-sm">{sync.error} <Button variant="link" size="sm" disabled={sync.saving} onClick={() => void retryFocusSessions()}>{tr('Try again', 'Tentar de novo')}</Button></p>
						) : sync.pending.length > 0 ? (
							<p role="status" className="mt-2 text-sm text-muted-foreground">{tr(`${sync.pending.length} session(s) waiting to sync.`, `${sync.pending.length} sessão(ões) aguardando sincronização.`)}</p>
						) : null}
						<p className="mt-3 text-xs text-muted-foreground">
							{summary.data && <>{tr('Today: ', 'Hoje: ')}<span className="font-mono tabular-nums">{summary.data.todayMinutes}</span>{tr(' min of focus. ', ' min de foco. ')}</>}
							<Link to="/progress" onClick={() => setOpen(false)} className="underline underline-offset-2 hover:text-foreground">{tr('See progress', 'Ver progresso')}</Link>
							{' · '}
							<Link to="/settings#focus" onClick={() => setOpen(false)} className="underline underline-offset-2 hover:text-foreground">{tr('Adjust timers', 'Ajustar tempos')}</Link>
						</p>
					</PopoverPrimitive.Popup>
				</PopoverPrimitive.Positioner>
			</PopoverPrimitive.Portal>
		</PopoverPrimitive.Root>
		{!inLesson && breakPhase && (
			<BreakOverlay
				phase={breakPhase}
				mode={state.mode}
				remainingSeconds={state.remainingSeconds}
				running={running}
				notes={0}
				onStart={startTimer}
				onOpenNotes={() => setBreakPhase(null)}
				onSkip={() => { skipTimer(); setBreakPhase(null); }}
				onEnd={() => { resetTimer(); setBreakPhase(null); }}
				onResume={() => setBreakPhase(null)}
			/>
		)}
		</>
	);
}
