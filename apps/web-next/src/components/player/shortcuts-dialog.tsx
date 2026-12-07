import { useEffect, useState } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { tr } from '@/lib/i18n';

/** Mirrors the player's aria-keyshortcuts (media-player.tsx onKeyDown). */
export const playerShortcuts = (): [string, string][] => [
	[tr('Play / Pause', 'Reproduzir / Pausar'), tr('Space / K', 'Espaço / K')],
	[tr('Back / forward 10s', 'Voltar / avançar 10s'), '← J / → L'],
	[tr('Volume', 'Volume'), '↑ / ↓'],
	[tr('Mute', 'Silenciar'), 'M'],
	[tr('Playback speed', 'Velocidade'), '[ / ]'],
	[tr('Fullscreen', 'Tela cheia'), 'F'],
	[tr('Cinema mode', 'Modo cinema'), 'T'],
	[tr('Picture-in-picture', 'Picture-in-picture'), 'P'],
	[tr('Add note', 'Nova nota'), 'N'],
	[tr('Jump to 0–90% of the lesson', 'Ir para 0–90% da aula'), '0–9'],
	[tr('This list', 'Esta lista'), '?']
];

/** The same keys as above, grouped like the board; one chip per key. */
const shortcutGroups = (): [string, [string, string[]][]][] => [
	[tr('Playback', 'Reprodução'), [
		[tr('Play / Pause', 'Tocar ou pausar'), ['K']],
		[tr('Back 10 s', 'Voltar 10 s'), ['J']],
		[tr('Forward 10 s', 'Avançar 10 s'), ['L']],
		[tr('Playback speed', 'Velocidade'), ['[', ']']],
		[tr('Jump to 0–90%', 'Ir para 0–90%'), ['0–9']],
		[tr('Volume', 'Volume'), ['↑', '↓']],
		[tr('Mute', 'Silenciar'), ['M']]
	]],
	[tr('Screen', 'Tela'), [
		[tr('Fullscreen', 'Tela cheia'), ['F']],
		[tr('Cinema mode', 'Modo cinema'), ['T']],
		[tr('Picture-in-picture', 'Picture-in-picture'), ['P']]
	]],
	[tr('Study', 'Estudo'), [
		[tr('Add note', 'Nova nota no tempo'), ['N']],
		[tr('This list', 'Esta lista'), ['?']]
	]]
];

const insidePlayer = (target: EventTarget | null) =>
	target instanceof HTMLElement &&
	Boolean(target.closest('[data-player]')) &&
	!target.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"], [role="menu"], [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"]');

export function ShortcutsDialog() {
	const [open, setOpen] = useState(false);
	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (event.key !== '?' || event.ctrlKey || event.metaKey || event.altKey || !insidePlayer(event.target)) return;
			event.preventDefault();
			setOpen(true);
		};
		document.addEventListener('keydown', onKey);
		return () => document.removeEventListener('keydown', onKey);
	}, []);
	return (
		<Dialog open={open} onOpenChange={setOpen}>
			<DialogContent className="sm:max-w-2xl">
				<div className="flex flex-wrap items-baseline gap-x-2.5 pr-8">
					<DialogTitle className="text-base">{tr('Player shortcuts', 'Atalhos do player')}</DialogTitle>
					<DialogDescription className="text-xs">{tr('Work while the player has focus.', 'valem quando o player está em foco')}</DialogDescription>
				</div>
				<div className="grid gap-x-6 gap-y-4 sm:grid-cols-3">
					{shortcutGroups().map(([group, rows]) => (
						<dl key={group} className="flex flex-col gap-1.5">
							<p className="mb-0.5 text-xs font-semibold text-muted-foreground">{group}</p>
							{rows.map(([label, keys]) => <div key={label} className="flex min-h-[26px] items-center gap-2 text-[13px]"><dt className="flex-1">{label}</dt><dd className="flex gap-[3px]">{keys.map((key) => <kbd key={key} className="inline-flex h-[22px] min-w-[22px] items-center justify-center rounded-[5px] border border-b-2 border-border-strong bg-card px-1.5 font-mono text-[11px] font-medium text-secondary-foreground">{key}</kbd>)}</dd></div>)}
						</dl>
					))}
				</div>
			</DialogContent>
		</Dialog>
	);
}
