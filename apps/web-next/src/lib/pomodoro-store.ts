import { createStore } from './store';
import {
	DEFAULT_POMODORO_SETTINGS,
	POMODORO_SETTINGS_KEY,
	POMODORO_TIMER_KEY,
	modeSeconds,
	persistPomodoroSettings,
	playPomodoroAlarm,
	readPomodoroSettings,
	type PomodoroMode,
	type PomodoroSettings
} from './pomodoro';
import { FocusSessionConflict, InvalidFocusSession, transport, type FocusSessionInput } from './transport';
import { persistFocusOutbox, persistRejectedFocusSessions, readFocusOutbox, readRejectedFocusSessions, type RejectedFocusSession } from './focus-outbox';
import { tr } from './i18n';

export type PomodoroStatus = 'idle' | 'running' | 'paused';

type StoredTimer = {
	mode: PomodoroMode;
	status: PomodoroStatus;
	remainingSeconds: number;
	totalSeconds: number;
	cycle: number;
	startedAt: number | null;
	endAt: number | null;
	/** Account that started the timer; null until a session is known. */
	owner: string | null;
	lastCompleted: { mode: PomodoroMode; at: number } | null;
};

export type PomodoroState = StoredTimer & { settings: PomodoroSettings };

export type FocusSyncState = { pending: FocusSessionInput[]; rejected: RejectedFocusSession[]; saving: boolean; error: string | null; savedAt: number | null };

function storage(): Storage | null {
	try {
		return window.localStorage;
	} catch {
		return null;
	}
}

function modeTotal(mode: PomodoroMode, settings: PomodoroSettings): number {
	return modeSeconds(mode, settings);
}

function idleTimer(settings: PomodoroSettings, owner: string | null): StoredTimer {
	const total = modeTotal('focus', settings);
	return { mode: 'focus', status: 'idle', remainingSeconds: total, totalSeconds: total, cycle: 0, startedAt: null, endAt: null, owner, lastCompleted: null };
}

function readTimer(settings: PomodoroSettings): StoredTimer {
	const fallback = idleTimer(settings, null);
	try {
		const raw = storage()?.getItem(POMODORO_TIMER_KEY);
		if (!raw) return fallback;
		const value: unknown = JSON.parse(raw);
		if (!value || typeof value !== 'object') return fallback;
		const timer = value as Partial<StoredTimer>;
		const mode = timer.mode === 'short' || timer.mode === 'long' ? timer.mode : 'focus';
		const status = timer.status === 'running' || timer.status === 'paused' ? timer.status : 'idle';
		const total = typeof timer.totalSeconds === 'number' && timer.totalSeconds > 0 ? timer.totalSeconds : modeTotal(mode, settings);
		const remaining = typeof timer.remainingSeconds === 'number' && timer.remainingSeconds >= 0 ? Math.min(timer.remainingSeconds, total) : total;
		return {
			mode,
			status,
			remainingSeconds: remaining,
			totalSeconds: total,
			cycle: typeof timer.cycle === 'number' && timer.cycle >= 0 ? Math.floor(timer.cycle) : 0,
			startedAt: typeof timer.startedAt === 'number' ? timer.startedAt : null,
			endAt: typeof timer.endAt === 'number' ? timer.endAt : null,
			owner: typeof timer.owner === 'string' ? timer.owner : null,
			lastCompleted: timer.lastCompleted && typeof timer.lastCompleted.at === 'number' ? timer.lastCompleted : null
		};
	} catch {
		return fallback;
	}
}

const initialSettings = readPomodoroSettings(storage());
const stored = readTimer(initialSettings);
const loadedAt = Date.now();

export const pomodoro = createStore<PomodoroState>({
	...stored,
	settings: initialSettings,
	lastCompleted: null
});
export const focusSync = createStore<FocusSyncState>({ pending: [], rejected: [], saving: false, error: null, savedAt: null });
let focusOutboxScope: string | null = null;
let focusScopeRevision = 0;
let activeRetry: Promise<void> | null = null;

export function setFocusOutboxScope(scope: string | null): void {
	if (focusOutboxScope === scope) return;
	focusOutboxScope = scope;
	focusScopeRevision += 1;
	const pending = scope ? readFocusOutbox(storage(), scope) : [];
	const rejected = scope ? readRejectedFocusSessions(storage(), scope) : [];
	focusSync.set({ pending, rejected, saving: false, error: null, savedAt: null });
	if (pending.length > 0) void retryFocusSessions();
	if (!scope) return;
	const timer = pomodoro.get();
	if (timer.owner !== scope) setState(timer.owner === null ? { ...timer, owner: scope } : { ...idleTimer(timer.settings, scope), settings: timer.settings });
	tick();
}

/** Called after a session is saved, so screens can refetch focus and reward data. */
export const focusSaved = createStore(0);

let ticker: ReturnType<typeof setInterval> | null = null;

function persist(state: PomodoroState): void {
	try {
		const timer: StoredTimer = {
			mode: state.mode,
			status: state.status,
			remainingSeconds: state.remainingSeconds,
			totalSeconds: state.totalSeconds,
			cycle: state.cycle,
			startedAt: state.startedAt,
			endAt: state.endAt,
			owner: state.owner,
			lastCompleted: state.lastCompleted
		};
		storage()?.setItem(POMODORO_TIMER_KEY, JSON.stringify(timer));
	} catch {
		// The timer stays valid in memory when storage is blocked.
	}
}

function ensureTicker(): void {
	if (ticker !== null) return;
	ticker = setInterval(tick, 250);
}

function stopTickerIfIdle(): void {
	if (ticker === null) return;
	if (pomodoro.get().status !== 'running') {
		clearInterval(ticker);
		ticker = null;
	}
}

function setState(next: PomodoroState, persistState = true): void {
	pomodoro.set(next);
	if (persistState) persist(next);
	stopTickerIfIdle();
}

/** Follows what another tab did to the shared timer, so a block runs, pauses and ends once for all of them. */
function adoptStoredTimer(): void {
	const settings = readPomodoroSettings(storage());
	const timer = readTimer(settings);
	const current = pomodoro.get();
	if (current.owner !== null && timer.owner !== current.owner) {
		setState({ ...idleTimer(settings, current.owner), settings }, false);
		return;
	}
	// A round that ended before this tab opened is old news and must not raise the break screen.
	const lastCompleted = timer.lastCompleted && timer.lastCompleted.at >= loadedAt ? timer.lastCompleted : current.lastCompleted;
	setState({ ...timer, settings, lastCompleted }, false);
	if (timer.status === 'running') ensureTicker();
	tick();
}

function nextMode(state: PomodoroState): { mode: PomodoroMode; cycle: number } {
	if (state.mode !== 'focus') return { mode: 'focus', cycle: state.cycle };
	const cycle = state.cycle + 1;
	return { mode: cycle % state.settings.longEvery === 0 ? 'long' : 'short', cycle };
}

/** Adds the sessions other tabs still have to send, so saving this tab's list does not drop them. */
function withStoredOutbox(pending: FocusSessionInput[]): FocusSessionInput[] {
	const known = new Set(pending.map((entry) => entry.id));
	return focusOutboxScope ? [...readFocusOutbox(storage(), focusOutboxScope).filter((entry) => !known.has(entry.id)), ...pending] : pending;
}

function queueFocusSession(session: FocusSessionInput): void {
	focusSync.update((current) => {
		if (current.pending.some((entry) => entry.id === session.id)) return current;
		const pending = withStoredOutbox([...current.pending, session]);
		if (focusOutboxScope) persistFocusOutbox(storage(), focusOutboxScope, pending);
		return { ...current, pending, error: null };
	});
	void retryFocusSessions();
}

export function retryFocusSessions(): Promise<void> {
	if (activeRetry) return activeRetry;
	const scope = focusOutboxScope;
	const revision = focusScopeRevision;
	if (!scope) return Promise.resolve();
	focusSync.update((current) => ({ ...current, saving: true, error: null }));
	const task = (async () => {
		while (scope === focusOutboxScope && revision === focusScopeRevision && focusSync.get().pending.length > 0) {
			const session = focusSync.get().pending[0]!;
			try {
				await transport.recordFocusSession(session);
				if (scope !== focusOutboxScope || revision !== focusScopeRevision) break;
				focusSync.update((current) => {
					const pending = withStoredOutbox(current.pending).filter((entry) => entry.id !== session.id);
					persistFocusOutbox(storage(), scope, pending);
					return { ...current, pending, savedAt: Date.now() };
				});
				focusSaved.set(focusSaved.get() + 1);
			} catch (cause) {
				if (scope !== focusOutboxScope || revision !== focusScopeRevision) break;
				const current = focusSync.get();
				if (cause instanceof FocusSessionConflict || cause instanceof InvalidFocusSession) {
					const reason = cause.message;
					const rejected = [...current.rejected, { session, reason }];
					const durable = persistRejectedFocusSessions(storage(), scope, rejected);
					if (!durable) {
						focusSync.update((state) => ({ ...state, error: `${reason} ${tr('Could not keep the rejection in storage; the session stays pending on this screen.', 'Não foi possível preservar a rejeição no armazenamento; a sessão continua pendente nesta tela.')}` }));
						break;
					}
					const pending = withStoredOutbox(current.pending).filter((entry) => entry.id !== session.id);
					persistFocusOutbox(storage(), scope, pending);
					focusSync.update((state) => ({ ...state, pending, rejected, error: null }));
					continue;
				}
				const durable = persistFocusOutbox(storage(), scope, current.pending);
				focusSync.update((state) => ({
					...state,
					error: durable
						? (cause instanceof Error ? cause.message : tr('Could not save focus session.', 'Não foi possível salvar a sessão de foco.'))
						: tr('Could not sync; this session is only on this screen.', 'Não foi possível sincronizar; esta sessão ainda está somente nesta tela.')
				}));
				break;
			}
		}
		if (scope === focusOutboxScope && revision === focusScopeRevision) {
			focusSync.update((current) => ({ ...current, saving: false }));
		}
	})();
	activeRetry = task.finally(() => {
		activeRetry = null;
		if ((scope !== focusOutboxScope || revision !== focusScopeRevision) && focusOutboxScope && focusSync.get().pending.length > 0) void retryFocusSessions();
	});
	return activeRetry;
}

function createFocusSessionId(): string {
	if (typeof crypto === 'undefined') throw new Error(tr('No secure random generator is available to identify the focus session.', 'Não há gerador criptográfico disponível para identificar a sessão de foco.'));
	if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
	if (typeof crypto.getRandomValues !== 'function') throw new Error(tr('No secure random generator is available to identify the focus session.', 'Não há gerador criptográfico disponível para identificar a sessão de foco.'));
	const bytes = crypto.getRandomValues(new Uint8Array(16));
	bytes[6] = (bytes[6]! & 0x0f) | 0x40;
	bytes[8] = (bytes[8]! & 0x3f) | 0x80;
	const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function recordSession(state: PomodoroState, completed: boolean): FocusSessionInput | null {
	if (state.mode !== 'focus' || state.startedAt === null) return null;
	// A finished block ended when its time ran out, even if no tab was open to see it.
	const endedAt = Math.max(0, Math.floor((completed && state.endAt !== null ? state.endAt : Date.now()) / 1000));
	const elapsed = Math.max(0, Math.min(state.totalSeconds, state.totalSeconds - state.remainingSeconds));
	if (!completed && elapsed < 1) return null;
	const actualSeconds = completed ? state.totalSeconds : elapsed;
	const session: FocusSessionInput = {
		// Two tabs that finish the same block together send the same id, and the server keeps one.
		id: completed ? `block-${state.startedAt}-${state.endAt}` : createFocusSessionId(),
		kind: 'focus',
		plannedSeconds: state.totalSeconds,
		actualSeconds,
		completed,
		// The server refuses an interval over two hours, which a long pause can reach.
		startedAt: Math.max(state.startedAt, endedAt - 7200),
		endedAt
	};
	queueFocusSession(session);
	return session;
}

function complete(): void {
	const state = pomodoro.get();
	if (state.status !== 'running') return;
	const shared = readTimer(state.settings);
	if (shared.owner === state.owner && (shared.status !== 'running' || shared.endAt !== state.endAt)) {
		adoptStoredTimer();
		return;
	}
	recordSession(state, true);

	// Sound and browser notification (opt-in)
	if (state.settings.alarmEnabled) {
		playPomodoroAlarm(state.settings.alarmSound, state.settings.alarmVolume, state.settings.alarmRepeats);
	}
	if (state.settings.notificationsEnabled && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
		try {
			const title = state.mode === 'focus' ? tr('Focus block done', 'Bloco de foco concluído') : tr('Break over', 'Pausa encerrada');
			const body = state.mode === 'focus' ? tr('Time for a break. Your lesson is paused.', 'Hora da pausa. Sua aula está pausada.') : tr('Ready to pick the lesson back up?', 'Pronto para retomar a aula?');
			new Notification(title, { body });
		} catch {
			// Ignores a browser notification failure
		}
	}

	const next = nextMode(state);
	const total = modeTotal(next.mode, state.settings);
	const running = state.settings.autoStartNext;
	setState({
		...state,
		mode: next.mode,
		cycle: next.cycle,
		status: running ? 'running' : 'idle',
		remainingSeconds: total,
		totalSeconds: total,
		startedAt: running ? Math.floor(Date.now() / 1000) : null,
		endAt: running ? Date.now() + total * 1000 : null,
		lastCompleted: { mode: state.mode, at: Date.now() }
	});
	if (running) ensureTicker();
}

export function tick(): void {
	const state = pomodoro.get();
	if (state.status !== 'running' || state.endAt === null) return;
	const remaining = Math.max(0, Math.ceil((state.endAt - Date.now()) / 1000));
	if (remaining <= 0) {
		// With nobody signed in there is no account to credit; the owner's next session finishes the block.
		if (focusOutboxScope) complete();
		return;
	}
	if (remaining !== state.remainingSeconds) {
		setState({ ...state, remainingSeconds: remaining }, false);
	}
}

export function startTimer(): void {
	const state = pomodoro.get();
	if (state.status === 'running') return;
	const remaining = state.remainingSeconds > 0 ? state.remainingSeconds : state.totalSeconds;
	const startedAt = state.startedAt ?? Math.floor(Date.now() / 1000);
	const endAt = Date.now() + remaining * 1000;
	setState({ ...state, status: 'running', remainingSeconds: remaining, startedAt, endAt });
	ensureTicker();
}

export function pauseTimer(): void {
	const state = pomodoro.get();
	if (state.status !== 'running' || state.endAt === null) return;
	const remaining = Math.max(0, Math.ceil((state.endAt - Date.now()) / 1000));
	setState({ ...state, status: 'paused', remainingSeconds: remaining, endAt: null });
}

export function resetTimer(): void {
	const state = pomodoro.get();
	const total = modeTotal(state.mode, state.settings);
	setState({ ...state, status: 'idle', remainingSeconds: total, totalSeconds: total, startedAt: null, endAt: null });
}

/**
 * Explicit abandonment of the active focus session.
 *
 * Only this deliberate give-up action produces an incomplete session (withered tree).
 * Network interruptions, tab closing, restarts or pauses preserve the attempt.
 */
export function abandonTimer(): void {
	const state = pomodoro.get();
	if (state.mode === 'focus' && state.startedAt !== null) {
		recordSession(state, false);
	}
	const total = modeTotal(state.mode, state.settings);
	setState({ ...state, status: 'idle', remainingSeconds: total, totalSeconds: total, startedAt: null, endAt: null });
}

export function skipTimer(): void {
	const state = pomodoro.get();
	recordSession(state, false);
	const next = nextMode(state);
	const total = modeTotal(next.mode, state.settings);
	// Skipping a focus block to its break also raises the break screen, like a block that ran out.
	setState({ ...state, mode: next.mode, cycle: next.cycle, status: 'idle', remainingSeconds: total, totalSeconds: total, startedAt: null, endAt: null, lastCompleted: state.mode === 'focus' ? { mode: 'focus', at: Date.now() } : state.lastCompleted });
}

/** Adds minutes to the break in progress (the break screen's "+5 min"); a focus block is left alone. */
export function extendBreak(minutes: number): void {
	const state = pomodoro.get();
	if (state.mode === 'focus') return;
	const extra = Math.max(0, Math.round(minutes * 60));
	const running = state.status === 'running' && state.endAt !== null;
	setState({ ...state, remainingSeconds: state.remainingSeconds + extra, totalSeconds: state.totalSeconds + extra, endAt: running ? state.endAt! + extra * 1000 : state.endAt });
}

export function setMode(mode: PomodoroMode): void {
	const state = pomodoro.get();
	if (state.status === 'running') recordSession(state, false);
	const total = modeTotal(mode, state.settings);
	setState({ ...state, mode, status: 'idle', remainingSeconds: total, totalSeconds: total, startedAt: null, endAt: null });
}

export function saveSettings(next: PomodoroSettings): boolean {
	const saved = persistPomodoroSettings(storage(), next);
	const state = pomodoro.get();
	const total = modeTotal(state.mode, next);
	// A block already started keeps its length: the server refuses one longer than the time it took.
	setState({ ...state, settings: next, ...(state.status === 'idle' ? { remainingSeconds: total, totalSeconds: total } : {}) });
	return saved;
}

if (stored.status === 'running') {
	ensureTicker();
	tick();
}
if (typeof window !== 'undefined') {
	window.addEventListener('storage', (event) => {
		if (event.key === POMODORO_TIMER_KEY || event.key === POMODORO_SETTINGS_KEY) adoptStoredTimer();
	});
}

export { DEFAULT_POMODORO_SETTINGS };
