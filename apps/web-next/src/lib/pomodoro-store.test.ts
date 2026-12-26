import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { persistFocusOutbox, readFocusOutbox, readRejectedFocusSessions } from './focus-outbox';
import type * as TransportModule from './transport';

const mocks = vi.hoisted(() => ({
	recordFocusSession: vi.fn(),
	focusSummary: vi.fn(),
	rewardSummary: vi.fn()
}));

vi.mock('./transport', async (importOriginal) => ({
	...(await importOriginal<typeof TransportModule>()),
	transport: mocks
}));

import {
	extendBreak,
	focusSync,
	pomodoro,
	pauseTimer,
	resetTimer,
	retryFocusSessions,
	saveSettings,
	setFocusOutboxScope,
	setMode,
	skipTimer,
	startTimer
} from './pomodoro-store';
import { POMODORO_TIMER_KEY } from './pomodoro';
import { FocusSessionConflict } from './transport';

const sessionA = { id: 'a', kind: 'focus' as const, plannedSeconds: 1500, actualSeconds: 1500, completed: true, startedAt: 100, endedAt: 1600 };
const sessionB = { ...sessionA, id: 'b' };

class MemoryStorage implements Storage {
	private values = new Map<string, string>();
	get length() { return this.values.size; }
	clear() { this.values.clear(); }
	getItem(key: string) { return this.values.get(key) ?? null; }
	key(index: number) { return [...this.values.keys()][index] ?? null; }
	removeItem(key: string) { this.values.delete(key); }
	setItem(key: string, value: string) { this.values.set(key, value); }
}

describe('Pomodoro sync scope changes', () => {
	let storage: MemoryStorage;
	let finishRequest: ((id: string) => void) | undefined;

	beforeEach(() => {
		vi.resetAllMocks();
		storage = new MemoryStorage();
		vi.stubGlobal('window', { localStorage: storage });
		mocks.focusSummary.mockResolvedValue({});
		mocks.rewardSummary.mockResolvedValue({});
		finishRequest = undefined;
	});
	afterEach(() => {
		setFocusOutboxScope(null);
		vi.unstubAllGlobals();
	});

	it('does not overlap accounts or mutate the new account when an old request completes', async () => {
		mocks.recordFocusSession.mockImplementation((session: { id: string }) => new Promise<void>((resolve) => {
			finishRequest = (id) => { if (id === session.id) resolve(); };
		}));
		persistFocusOutbox(storage, 'http:user-a', [sessionA]);
		setFocusOutboxScope('http:user-a');
		await vi.waitFor(() => expect(mocks.recordFocusSession).toHaveBeenCalledTimes(1));

		persistFocusOutbox(storage, 'http:user-b', [sessionB]);
		setFocusOutboxScope('http:user-b');
		expect(mocks.recordFocusSession).toHaveBeenCalledTimes(1);
		expect(focusSync.get().pending).toEqual([sessionB]);

		finishRequest?.('a');
		await vi.waitFor(() => expect(mocks.recordFocusSession).toHaveBeenCalledTimes(2));
		expect(mocks.recordFocusSession).toHaveBeenLastCalledWith(sessionB);
		expect(focusSync.get()).toMatchObject({ pending: [sessionB], savedAt: null });
		expect(readFocusOutbox(storage, 'http:user-a')).toEqual([sessionA]);
		expect(readFocusOutbox(storage, 'http:user-b')).toEqual([sessionB]);

		finishRequest?.('b');
		await vi.waitFor(() => expect(focusSync.get().pending).toEqual([]));
		expect(readFocusOutbox(storage, 'http:user-a')).toEqual([sessionA]);
		expect(readFocusOutbox(storage, 'http:user-b')).toEqual([]);
	});
	it('quarantines a conflict and continues saving the next session', async () => {
		mocks.recordFocusSession
			.mockRejectedValueOnce(new FocusSessionConflict())
			.mockResolvedValueOnce({});
		persistFocusOutbox(storage, 'http:user-a', [sessionA, sessionB]);
		setFocusOutboxScope('http:user-a');

		await vi.waitFor(() => expect(mocks.recordFocusSession).toHaveBeenCalledTimes(2));
		expect(mocks.recordFocusSession).toHaveBeenNthCalledWith(1, sessionA);
		expect(mocks.recordFocusSession).toHaveBeenNthCalledWith(2, sessionB);
		expect(focusSync.get()).toMatchObject({ pending: [], saving: false });
		expect(focusSync.get().rejected.map((entry) => entry.session)).toEqual([sessionA]);
		expect(readRejectedFocusSessions(storage, 'http:user-a').map((entry) => entry.session)).toEqual([sessionA]);
	});

	it('stops after a transient failure instead of retrying forever', async () => {
		mocks.recordFocusSession.mockRejectedValue(new Error('offline'));
		persistFocusOutbox(storage, 'http:user-a', [sessionA]);
		setFocusOutboxScope('http:user-a');
		await retryFocusSessions();

		expect(mocks.recordFocusSession).toHaveBeenCalledTimes(1);
		expect(focusSync.get()).toMatchObject({ pending: [sessionA], error: 'offline', saving: false });
	});
});

describe('Pomodoro timer shared by tabs and accounts', () => {
	let storage: MemoryStorage;
	const otherTab = (change: object) => {
		storage.setItem(POMODORO_TIMER_KEY, JSON.stringify({ ...JSON.parse(storage.getItem(POMODORO_TIMER_KEY)!), ...change }));
	};

	beforeEach(() => {
		vi.resetAllMocks();
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2026-10-28T12:00:00.000Z'));
		storage = new MemoryStorage();
		vi.stubGlobal('window', { localStorage: storage });
		mocks.recordFocusSession.mockResolvedValue({});
		setFocusOutboxScope('http-user:a');
		setMode('focus');
		startTimer();
	});
	afterEach(() => {
		setFocusOutboxScope(null);
		resetTimer();
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	it('records a block with an id every tab derives the same way', () => {
		const { startedAt, endAt } = pomodoro.get();
		vi.advanceTimersByTime(1500_000);
		expect(mocks.recordFocusSession).toHaveBeenCalledTimes(1);
		expect(mocks.recordFocusSession).toHaveBeenCalledWith(expect.objectContaining({ id: `block-${startedAt}-${endAt}`, completed: true, endedAt: endAt! / 1000 }));
	});

	it('follows the tab that finished the block first instead of recording it again', () => {
		otherTab({ mode: 'short', status: 'idle', remainingSeconds: 300, totalSeconds: 300, cycle: 1, startedAt: null, endAt: null, lastCompleted: { mode: 'focus', at: Date.now() + 1500_000 } });
		vi.advanceTimersByTime(1500_000);
		expect(mocks.recordFocusSession).not.toHaveBeenCalled();
		expect(pomodoro.get()).toMatchObject({ mode: 'short', status: 'idle', lastCompleted: { mode: 'focus' } });
	});

	it('keeps the unsent sessions of another tab', async () => {
		mocks.recordFocusSession.mockRejectedValue(new Error('offline'));
		persistFocusOutbox(storage, 'http-user:a', [sessionA]);
		vi.advanceTimersByTime(1500_000);
		await vi.advanceTimersByTimeAsync(0);
		expect(readFocusOutbox(storage, 'http-user:a').map((entry) => entry.id)).toEqual(['a', expect.stringMatching(/^block-/)]);
	});

	it('waits for its owner when the session ends, and never credits another account', () => {
		setFocusOutboxScope(null);
		vi.advanceTimersByTime(1600_000);
		expect(pomodoro.get().status).toBe('running');
		setFocusOutboxScope('http-user:a');
		expect(mocks.recordFocusSession).toHaveBeenCalledTimes(1);

		setMode('focus');
		startTimer();
		setFocusOutboxScope(null);
		setFocusOutboxScope('http-user:b');
		vi.advanceTimersByTime(1600_000);
		expect(pomodoro.get()).toMatchObject({ status: 'idle', cycle: 0, owner: 'http-user:b' });
		expect(mocks.recordFocusSession).toHaveBeenCalledTimes(1);
	});

	it('keeps a paused block when a setting changes', () => {
		vi.advanceTimersByTime(60_000);
		pauseTimer();
		saveSettings({ ...pomodoro.get().settings, alarmEnabled: false });
		expect(pomodoro.get()).toMatchObject({ status: 'paused', remainingSeconds: 1440, settings: { alarmEnabled: false } });
		resetTimer();
		saveSettings({ ...pomodoro.get().settings, alarmEnabled: true, focusMinutes: 50 });
		expect(pomodoro.get()).toMatchObject({ status: 'idle', remainingSeconds: 3000 });
		saveSettings({ ...pomodoro.get().settings, focusMinutes: 25 });
	});
});

describe('Pomodoro timer controls', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2026-10-28T12:00:00.000Z'));
		resetTimer();
	});

	afterEach(() => {
		resetTimer();
		vi.useRealTimers();
	});

	it('shows start, pause, and resume immediately without advancing time early', () => {
		const initial = pomodoro.get();
		startTimer();
		const started = pomodoro.get();
		expect(started).toMatchObject({
			status: 'running',
			remainingSeconds: initial.remainingSeconds
		});
		expect(started.startedAt).toBe(Math.floor(Date.now() / 1000));

		vi.advanceTimersByTime(999);
		expect(pomodoro.get().remainingSeconds).toBe(initial.remainingSeconds);
		vi.advanceTimersByTime(1);
		expect(pomodoro.get().remainingSeconds).toBe(initial.remainingSeconds - 1);

		pauseTimer();
		expect(pomodoro.get()).toMatchObject({
			status: 'paused',
			remainingSeconds: initial.remainingSeconds - 1,
			startedAt: started.startedAt
		});
		vi.advanceTimersByTime(5_000);
		expect(pomodoro.get().remainingSeconds).toBe(initial.remainingSeconds - 1);

		startTimer();
		expect(pomodoro.get()).toMatchObject({
			status: 'running',
			remainingSeconds: initial.remainingSeconds - 1,
			startedAt: started.startedAt
		});
		vi.advanceTimersByTime(999);
		expect(pomodoro.get().remainingSeconds).toBe(initial.remainingSeconds - 1);
		vi.advanceTimersByTime(1);
		expect(pomodoro.get().remainingSeconds).toBe(initial.remainingSeconds - 2);
		expect(pomodoro.get().status).toBe('running');
	});

	it('raises the break screen when a focus block is skipped, and extends a break', () => {
		setMode('focus');
		skipTimer();
		expect(pomodoro.get()).toMatchObject({ mode: 'short', lastCompleted: { mode: 'focus', at: Date.now() } });
		const before = pomodoro.get().remainingSeconds;
		startTimer();
		const endAt = pomodoro.get().endAt!;
		extendBreak(5);
		expect(pomodoro.get()).toMatchObject({ remainingSeconds: before + 300, totalSeconds: before + 300, endAt: endAt + 300_000 });
		const lastCompleted = pomodoro.get().lastCompleted;
		skipTimer();
		expect(pomodoro.get().lastCompleted).toBe(lastCompleted);
	});
});
