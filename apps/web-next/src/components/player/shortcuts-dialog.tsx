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
			<DialogContent>
				<DialogTitle>{tr('Keyboard shortcuts', 'Atalhos de teclado')}</DialogTitle>
				<DialogDescription>{tr('Work while the player has focus.', 'Funcionam com o player em foco.')}</DialogDescription>
				<dl className="space-y-1.5">
					{playerShortcuts().map(([label, keys]) => <div key={label} className="flex items-center justify-between gap-3"><dt>{label}</dt><dd className="rounded border border-border-strong px-1.5 py-0.5 font-mono text-xs">{keys}</dd></div>)}
				</dl>
			</DialogContent>
		</Dialog>
	);
}
