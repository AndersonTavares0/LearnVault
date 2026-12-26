import { Bell } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Segmented, SettingsGroup, SettingsRow, SettingsSelect } from './rows';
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

const PRESETS = [
	{ name: () => tr('Classic', 'Clássico'), focusMinutes: 25, shortMinutes: 5, longMinutes: 15 },
	{ name: () => tr('Deep', 'Profundo'), focusMinutes: 50, shortMinutes: 10, longMinutes: 30 },
	{ name: () => tr('Light', 'Leve'), focusMinutes: 15, shortMinutes: 3, longMinutes: 10 }
];

const SAVED_MS = 3000;

/** Pomodoro durations and alarm; saved at once in this browser like the rest of Settings. */
export function FocusSettings() {
	const state = useStore(pomodoro);
	const settings = state.settings;
	// Only fields the learner edited since the last commit; untouched fields follow `settings`.
	const [drafts, setDrafts] = useState<Partial<Record<NumberKey, string>>>({});
	const [savedRow, setSavedRow] = useState<string | null>(null);
	const [saveError, setSaveError] = useState<{ row: string; next: PomodoroSettings } | null>(null);
	const [notice, setNotice] = useState('');
	const timerRef = useRef<number | null>(null);
	const flushRef = useRef<() => void>(() => {});

	useEffect(() => {
		const flush = () => flushRef.current();
		window.addEventListener('pagehide', flush);
		return () => {
			window.removeEventListener('pagehide', flush);
			flush();
			if (timerRef.current !== null) window.clearTimeout(timerRef.current);
		};
	}, []);

	const flashSaved = (row: string) => {
		setSavedRow(row);
		if (timerRef.current !== null) window.clearTimeout(timerRef.current);
		timerRef.current = window.setTimeout(() => setSavedRow((current) => (current === row ? null : current)), SAVED_MS);
	};

	const commit = (row: string, next: PomodoroSettings) => {
		if (saveSettings({ ...next })) {
			setSaveError(null);
			flashSaved(row);
		} else {
			setSavedRow((current) => (current === row ? null : current));
			setSaveError({ row, next });
		}
	};

	const savedTag = (row: string) => (
		<>
			{savedRow === row && <span role="status" className="text-xs font-medium text-muted-foreground">{tr('Saved', 'Salvo')}</span>}
			{saveError?.row === row && (
				<span role="alert" className="inline-flex items-center gap-2 text-xs text-destructive">
					{tr('Could not save.', 'Não foi possível salvar.')}
					<button type="button" onClick={() => commit(row, saveError.next)} className="font-medium underline underline-offset-2">{tr('Try again', 'Tentar novamente')}</button>
				</span>
			)}
		</>
	);

	const set = <K extends keyof PomodoroSettings>(key: K, value: PomodoroSettings[K]) => {
		commit(key, { ...settings, [key]: value });
	};
	const applyPreset = (next: PomodoroSettings, row: string) => {
		setDrafts({});
		commit(row, next);
	};
	const textOf = (key: NumberKey) => drafts[key] ?? String(settings[key]);
	const clearDraft = (key: NumberKey) => setDrafts((current) => {
		if (!(key in current)) return current;
		const next = { ...current };
		delete next[key];
		return next;
	});
	const setNumber = (key: NumberKey, text: string) => {
		setDrafts((current) => ({ ...current, [key]: text }));
	};
	const commitNumber = (key: NumberKey) => {
		if (!(key in drafts)) return;
		const value = parseNumber(drafts[key]!, key);
		clearDraft(key);
		if (value !== null && value !== settings[key]) commit(key, { ...settings, [key]: value });
	};
	useEffect(() => {
		flushRef.current = () => {
			let next = settings;
			let changed = false;
			for (const [rawKey, text] of Object.entries(drafts) as [NumberKey, string | undefined][]) {
				if (text === undefined) continue;
				const value = parseNumber(text, rawKey);
				if (value !== null && value !== next[rawKey]) {
					next = { ...next, [rawKey]: value };
					changed = true;
				}
			}
			if (changed) saveSettings(next);
		};
	});
	const numberInput = (key: NumberKey, className: string) => {
		const raw = textOf(key);
		const valid = parseNumber(raw, key) !== null;
		return (
			<div className="flex flex-wrap items-center gap-2">
				{savedTag(key)}
				<Input
					id={`timer-${key}`}
					type="number"
					inputMode="numeric"
					min={numberFields[key].min}
					max={numberFields[key].max}
					required
					aria-invalid={!valid}
					value={raw}
					onChange={(event) => setNumber(key, event.target.value)}
					onKeyDown={(event) => {
						if (event.key === 'Enter') {
							event.preventDefault();
							commitNumber(key);
						}
					}}
					onBlur={() => commitNumber(key)}
					className={className}
				/>
			</div>
		);
	};

	const askNotifications = async () => {
		if (typeof Notification === 'undefined') return setNotice(tr('This browser does not support notifications.', 'Este navegador não oferece notificações.'));
		const permission = await Notification.requestPermission().catch(() => 'denied');
		setNotice(permission === 'granted' ? tr('Notifications allowed.', 'Notificações permitidas.') : tr('Notifications were not allowed.', 'Notificações não foram permitidas.'));
	};

	const activePreset = PRESETS.find((preset) => settings.focusMinutes === preset.focusMinutes && settings.shortMinutes === preset.shortMinutes && settings.longMinutes === preset.longMinutes);

	return (
		<div className="space-y-8">
			<SettingsGroup title={tr('Durations', 'Durações')}>
				<Segmented
					label={tr('Preset', 'Predefinição')}
					help={savedRow === 'preset' ? tr('Saved', 'Salvo') : tr('Sets focus, short and long break together.', 'Define foco, pausa curta e longa juntos.')}
					options={PRESETS.map((preset) => String(preset.focusMinutes))}
					value={String(activePreset?.focusMinutes ?? '')}
					text={(minutes) => PRESETS.find((preset) => String(preset.focusMinutes) === minutes)!.name()}
					onChange={(minutes) => { const preset = PRESETS.find((item) => String(item.focusMinutes) === minutes)!; applyPreset({ ...settings, focusMinutes: preset.focusMinutes, shortMinutes: preset.shortMinutes, longMinutes: preset.longMinutes }, 'preset'); }}
				/>
				{durationKeys.map((key) => (
					<SettingsRow key={key} label={numberFields[key].label()} htmlFor={`timer-${key}`}>
						{numberInput(key, 'w-24')}
					</SettingsRow>
				))}
			</SettingsGroup>

			<SettingsGroup title={tr('Alarm and sound', 'Alarme e som')}>
				<SettingsRow label={tr('Alarm sound', 'Som do alarme')}>
					{savedTag('alarmSound')}
					<SettingsSelect label={tr('Alarm sound', 'Som do alarme')} options={[{ value: 'sine', label: tr('Soft', 'Suave') }, { value: 'triangle', label: tr('Clear', 'Claro') }, { value: 'square', label: tr('Bold', 'Marcante') }] as { value: AlarmSound; label: string }[]} value={settings.alarmSound} onChange={(value) => set('alarmSound', value)} />
					<Button type="button" variant="outline" onClick={() => playPomodoroAlarm(settings.alarmSound, settings.alarmVolume, 1)}>{tr('Test alarm', 'Testar alarme')}</Button>
				</SettingsRow>
				<SettingsRow label={tr('Alarm repeats', 'Repetições do alarme')} htmlFor="timer-alarmRepeats">
					{numberInput('alarmRepeats', 'w-24')}
				</SettingsRow>
				<SettingsRow label={tr('Alarm volume', 'Volume do alarme')} htmlFor="timer-volume">
					{savedTag('alarmVolume')}
					<span className="w-10 text-right text-sm text-muted-foreground tabular-nums">{Math.round(settings.alarmVolume * 100)}%</span>
					<input id="timer-volume" type="range" min={0} max={1} step={0.05} value={settings.alarmVolume} onChange={(event) => set('alarmVolume', Number(event.target.value))} className="h-11 w-40 cursor-pointer accent-[var(--primary)]" />
				</SettingsRow>
				<SettingsRow label={tr('System notifications', 'Notificações do sistema')} help={notice || tr('Ask the browser for permission.', 'Pede permissão ao navegador.')}>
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
					<SwitchCard key={key} label={label} help={savedRow === key ? tr('Saved', 'Salvo') : undefined} checked={settings[key]} onChange={(checked) => set(key, checked)} />
				))}
			</SettingsGroup>

			<div className="flex flex-wrap items-center justify-between gap-3">
				<Button type="button" variant="ghost" onClick={() => { applyPreset({ ...DEFAULT_POMODORO_SETTINGS }, 'defaults'); setNotice(tr('Defaults restored.', 'Padrões restaurados.')); }}>{tr('Restore defaults', 'Restaurar padrões')}</Button>
				{savedTag('defaults')}
			</div>
		</div>
	);
}
