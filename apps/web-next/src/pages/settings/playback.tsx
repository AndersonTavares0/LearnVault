import { Segmented, SettingsGroup, SettingsRow } from './rows';
import { SwitchCard } from './switch-card';
import { usePlayerPreferences } from '@/hooks/use-player-preferences';
import { tr } from '@/lib/i18n';
import { PLAYBACK_SPEEDS, type PlaybackSpeed } from '@/lib/player';
import { READING_SIZES, type ReadingSize } from '@/lib/player-preferences';
import { cn } from '@/lib/utils';

const CAPTION_EM: Record<ReadingSize, string> = {
	small: '0.85em',
	medium: '1em',
	large: '1.3em',
	xlarge: '1.6em'
};

const SPEED_OPTIONS = PLAYBACK_SPEEDS.map(String);

const formatSpeed = (value: string) => `${value}×`;

/**
 * Playback and reading defaults: speeds follow the account on the server; everything else
 * stays in this browser. Every change applies at once.
 */
export function PlaybackSettings({ userId }: { userId?: string | null }) {
	const [preferences, save] = usePlayerPreferences(userId);
	const sizeLabel = (size: ReadingSize) => ({
		small: tr('Small', 'Pequeno'),
		medium: tr('Medium', 'Médio'),
		large: tr('Large', 'Grande'),
		xlarge: tr('Extra large', 'Extra grande')
	})[size];
	return (
		<SettingsGroup>
			<Segmented
				label={tr('Video speed', 'Velocidade do vídeo')}
				help={tr('Follows your account on every device.', 'Segue sua conta em todos os dispositivos.')}
				options={SPEED_OPTIONS}
				value={String(preferences.videoSpeed)}
				text={formatSpeed}
				onChange={(value) => save({ ...preferences, videoSpeed: Number(value) as PlaybackSpeed })}
			/>
			<Segmented
				label={tr('Audio speed', 'Velocidade do áudio')}
				help={tr('Follows your account on every device.', 'Segue sua conta em todos os dispositivos.')}
				options={SPEED_OPTIONS}
				value={String(preferences.audioSpeed)}
				text={formatSpeed}
				onChange={(value) => save({ ...preferences, audioSpeed: Number(value) as PlaybackSpeed })}
			/>
			<SwitchCard
				label={tr('Play the next lesson automatically', 'Tocar a próxima aula automaticamente')}
				help={tr('Kept in this browser.', 'Guardado neste navegador.')}
				checked={preferences.autoNext}
				onChange={(autoNext) => save({ ...preferences, autoNext })}
			/>
			<SwitchCard
				label={tr('Pause playback while typing a note', 'Pausar reprodução ao escrever uma nota')}
				help={tr('Resumes when you save or cancel, if it was playing before. Kept in this browser.', 'Retoma ao salvar ou cancelar, se estava tocando antes. Guardado neste navegador.')}
				checked={preferences.pauseWhileTypingNote}
				onChange={(pauseWhileTypingNote) => save({ ...preferences, pauseWhileTypingNote })}
			/>
			<SwitchCard
				label={tr('Show subtitles when there are any', 'Mostrar legendas quando houver')}
				help={tr('Kept in this browser.', 'Guardado neste navegador.')}
				checked={preferences.captionsOn}
				onChange={(captionsOn) => save({ ...preferences, captionsOn })}
			/>
			<SettingsRow
				label={tr('Subtitle size', 'Tamanho da legenda')}
				help={tr('Kept in this browser.', 'Guardado neste navegador.')}
				group
				className="sm:flex-col sm:items-stretch"
			>
				<div className="flex flex-wrap gap-1 rounded-lg bg-[var(--segment)] p-1">
					{READING_SIZES.map((size) => (
						<button
							key={size}
							type="button"
							aria-pressed={preferences.captionSize === size}
							onClick={() => save({ ...preferences, captionSize: size })}
							className={cn(
								'inline-flex min-h-9 flex-1 items-center justify-center rounded-md px-3 text-sm whitespace-nowrap transition-colors touch:min-h-11 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none',
								preferences.captionSize === size
									? 'bg-card font-medium text-foreground shadow-[0_1px_2px_rgba(0,0,0,0.08)]'
									: 'text-secondary-foreground hover:text-foreground'
							)}
						>
							{sizeLabel(size)}
						</button>
					))}
				</div>
				<div aria-hidden="true" className="mt-2 flex min-h-14 items-center justify-center rounded-lg bg-black px-4 py-2.5 text-center text-white">
					<span style={{ fontSize: CAPTION_EM[preferences.captionSize] }} className="leading-snug">
						{tr('The quick brown fox jumps over the lazy dog.', 'A rápida raposa marrom salta sobre o cão preguiçoso.')}
					</span>
				</div>
			</SettingsRow>
			<Segmented
				label={tr('Reading background', 'Fundo da leitura')}
				help={tr('Applies to PDFs and text lessons. Kept in this browser.', 'Vale para PDF e aulas em texto. Guardado neste navegador.')}
				options={['paper', 'sepia', 'night'] as const}
				value={preferences.pdfTheme}
				text={(option) => ({ paper: tr('Paper', 'Papel'), sepia: tr('Sepia', 'Sépia'), night: tr('Night', 'Noite') })[option]}
				onChange={(pdfTheme) => save({ ...preferences, pdfTheme })}
			/>
		</SettingsGroup>
	);
}
