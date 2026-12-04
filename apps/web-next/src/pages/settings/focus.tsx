import { Bell } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Segmented, SettingsGroup, SettingsRow } from './rows';
import { SwitchCard } from './switch-card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useStore } from '@/hooks/use-store';
import { tr } from '@/lib/i18n';
import { DEFAULT_POMODORO_SETTINGS, playPomodoroAlarm, type AlarmSound, type PomodoroSettings } from '@/lib/pomodoro';
import { pomodoro, saveSettings } from '@/lib/pomodoro-store';

type NumberKey = 'focusMinutes' | 'shortMinutes' | 'longMinutes' | 'longEvery' | 'alarmRepeats';
const numberFields: Record<NumberKey, { label: () => string; min: number; max: number }> = {
	focusMinutes: { label: () => tr('Focus (minutes)', 'Foco (minutos)'), min: 1, max: 120 },
	shortMinutes: { label: () => tr('Short break (minutes)', 'Pausa curta (minutos)'), min: 1, max: 60 },
	longMinutes: { label: () => tr('Long break (minutes)', 'Pausa longa (minutos)'), min: 1, max: 120 },
	longEvery: { label: () => tr('Long break every (blocks)', 'Pausa longa a cada (blocos)'), min: 2, max: 12 },
	alarmRepeats: { label: () => tr('Alarm repeats', 'Repetições do alarme'), min: 1, max: 5 }
};
const durationKeys: NumberKey[] = ['focusMinutes', 'shortMinutes', 'longMinutes', 'longEvery'];

/** Whole number inside the field's range, or null while the text is empty or invalid. */
function parseNumber(text: string, key: NumberKey): number | null {
	const { min, max } = numberFields[key];
	const value = Number(text);
	return /^\d+$/.test(text) && value >= min && value <= max ? value : null;
}

const textsFrom = (settings: PomodoroSettings): Record<NumberKey, string> => ({
	focusMinutes: String(settings.focusMinutes),
	shortMinutes: String(settings.shortMinutes),
	longMinutes: String(settings.longMinutes),
	longEvery: String(settings.longEvery),
	alarmRepeats: String(settings.alarmRepeats)
});

const PRESETS = [
	{ name: () => tr('Classic', 'Clássico'), focusMinutes: 25, shortMinutes: 5, longMinutes: 15 },
	{ name: () => tr('Deep', 'Profundo'), focusMinutes: 50, shortMinutes: 10, longMinutes: 30 },
	{ name: () => tr('Light', 'Leve'), focusMinutes: 15, shortMinutes: 3, longMinutes: 10 }
];

/** Pomodoro durations and alarm; stored in this browser like the rest of the timer. */
export function FocusSettings() {
	const state = useStore(pomodoro);
	const [draft, setDraft] = useState<PomodoroSettings>(state.settings);
	// Raw field text, so a cleared field can stay empty while the user types; draft keeps the last valid number.
	const [texts, setTexts] = useState(() => textsFrom(state.settings));
	const [message, setMessage] = useState('');
	const set = <K extends keyof PomodoroSettings>(key: K, value: PomodoroSettings[K]) => setDraft({ ...draft, [key]: value });
	const applyDraft = (next: PomodoroSettings) => { setDraft(next); setTexts(textsFrom(next)); };
	const setNumber = (key: NumberKey, text: string) => {
		setTexts({ ...texts, [key]: text });
		const value = parseNumber(text, key);
		if (value !== null) setDraft({ ...draft, [key]: value });
	};
	const restoreNumber = (key: NumberKey) => { if (parseNumber(texts[key], key) === null) setTexts({ ...texts, [key]: String(draft[key]) }); };
	const invalidKey = (Object.keys(numberFields) as NumberKey[]).find((key) => parseNumber(texts[key], key) === null);
	const numberInput = (key: NumberKey, className: string) => (
		<Input id={`timer-${key}`} type="number" inputMode="numeric" min={numberFields[key].min} max={numberFields[key].max} required aria-invalid={parseNumber(texts[key], key) === null} value={texts[key]} onChange={(event) => setNumber(key, event.target.value)} onBlur={() => restoreNumber(key)} className={className} />
	);

	const submit = (event: FormEvent) => {
		event.preventDefault();
		if (invalidKey) return;
		saveSettings({ ...draft });
		setMessage(tr('Timer settings saved.', 'Ajustes do timer salvos.'));
	};
	const askNotifications = async () => {
		if (typeof Notification === 'undefined') return setMessage(tr('This browser does not support notifications.', 'Este navegador não oferece notificações.'));
		const permission = await Notification.requestPermission().catch(() => 'denied');
		setMessage(permission === 'granted' ? tr('Notifications allowed.', 'Notificações permitidas.') : tr('Notifications were not allowed.', 'Notificações não foram permitidas.'));
	};

	return (
		<form onSubmit={submit} className="space-y-8">
			<SettingsGroup title={tr('Durations', 'Durações')}>
				<Segmented
					label={tr('Preset', 'Predefinição')}
					help={tr('Sets focus, short and long break together.', 'Define foco, pausa curta e longa juntos.')}
					options={PRESETS.map((preset) => String(preset.focusMinutes))}
					value={String(PRESETS.find((preset) => draft.focusMinutes === preset.focusMinutes && draft.shortMinutes === preset.shortMinutes && draft.longMinutes === preset.longMinutes)?.focusMinutes ?? '')}
					text={(minutes) => PRESETS.find((preset) => String(preset.focusMinutes) === minutes)!.name()}
					onChange={(minutes) => { const preset = PRESETS.find((item) => String(item.focusMinutes) === minutes)!; applyDraft({ ...draft, focusMinutes: preset.focusMinutes, shortMinutes: preset.shortMinutes, longMinutes: preset.longMinutes }); }}
				/>
				{durationKeys.map((key) => (
					<SettingsRow key={key} label={numberFields[key].label()} htmlFor={`timer-${key}`}>
						{numberInput(key, 'w-24')}
					</SettingsRow>
				))}
			</SettingsGroup>

			<SettingsGroup title={tr('Alarm and sound', 'Alarme e som')}>
				<SettingsRow label={tr('Alarm sound', 'Som do alarme')} htmlFor="timer-alarmSound">
					<select id="timer-alarmSound" value={draft.alarmSound} onChange={(event) => set('alarmSound', event.target.value as AlarmSound)} className="h-11 rounded-lg border border-input bg-background px-3 text-sm">
						<option value="sine">{tr('Soft', 'Suave')}</option>
						<option value="triangle">{tr('Clear', 'Claro')}</option>
						<option value="square">{tr('Bold', 'Marcante')}</option>
					</select>
					<Button type="button" variant="outline" onClick={() => playPomodoroAlarm(draft.alarmSound, draft.alarmVolume, 1)}>{tr('Test alarm', 'Testar alarme')}</Button>
				</SettingsRow>
				<SettingsRow label={tr('Alarm repeats', 'Repetições do alarme')} htmlFor="timer-alarmRepeats">
					{numberInput('alarmRepeats', 'w-24')}
				</SettingsRow>
				<SettingsRow label={tr('Alarm volume', 'Volume do alarme')} htmlFor="timer-volume">
					<span className="w-10 text-right text-sm text-muted-foreground tabular-nums">{Math.round(draft.alarmVolume * 100)}%</span>
					<input id="timer-volume" type="range" min={0} max={1} step={0.05} value={draft.alarmVolume} onChange={(event) => set('alarmVolume', Number(event.target.value))} className="h-11 w-40 cursor-pointer accent-[var(--primary)]" />
				</SettingsRow>
				<SettingsRow label={tr('System notifications', 'Notificações do sistema')} help={tr('Ask the browser for permission.', 'Pede permissão ao navegador.')}>
					<Button type="button" variant="outline" onClick={() => void askNotifications()}><Bell className="size-3.5" aria-hidden="true" />{tr('Allow notifications', 'Permitir notificações')}</Button>
				</SettingsRow>
			</SettingsGroup>

			<SettingsGroup title={tr('Automation', 'Automação')}>
				{([
					['autoStartNext', tr('Start the next block automatically', 'Iniciar o próximo bloco automaticamente')],
					['pauseVideoOnRoundEnd', tr('Pause the lesson when a focus block ends', 'Pausar a aula quando um bloco de foco termina')],
					['alarmEnabled', tr('Play the alarm when a block ends', 'Tocar o alarme ao fim do bloco')],
					['notificationsEnabled', tr('Show a system notification', 'Mostrar notificação do sistema')]
				] as const).map(([key, label]) => (
					<SwitchCard key={key} label={label} checked={draft[key]} onChange={(checked) => set(key, checked)} />
				))}
			</SettingsGroup>

			<div className="flex flex-wrap items-center justify-between gap-3">
				<Button type="button" variant="ghost" onClick={() => { applyDraft({ ...DEFAULT_POMODORO_SETTINGS }); setMessage(tr('Defaults restored; save to apply.', 'Padrões restaurados; salve para aplicar.')); }}>{tr('Restore defaults', 'Restaurar padrões')}</Button>
				<div className="flex flex-wrap items-center gap-3">
					<p role="status" aria-live="polite" className="text-sm text-muted-foreground empty:hidden">{message}</p>
					{invalidKey && <p className="text-sm text-destructive">{tr(`${numberFields[invalidKey].label()} must be ${numberFields[invalidKey].min} to ${numberFields[invalidKey].max}.`, `${numberFields[invalidKey].label()} deve ser de ${numberFields[invalidKey].min} a ${numberFields[invalidKey].max}.`)}</p>}
					<Button type="submit" disabled={Boolean(invalidKey)}>{tr('Save timer settings', 'Salvar ajustes do timer')}</Button>
				</div>
			</div>
		</form>
	);
}
