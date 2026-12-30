import { beforeEach, describe, expect, it, vi } from 'vitest';

const listen = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/event', () => ({ listen }));

import { SYNC_PULLED_EVENT, subscribeToSyncPulled } from './sync-events';

beforeEach(() => {
	listen.mockReset();
});

describe('desktop sync events', () => {
	it('does nothing outside the desktop app', async () => {
		const stop = await subscribeToSyncPulled(() => undefined, false);
		expect(listen).not.toHaveBeenCalled();
		expect(typeof stop).toBe('function');
	});

	it('forwards the desktop sync event and returns the unlisten callback', async () => {
		const unlisten = vi.fn();
		let handler: (() => void) | undefined;
		listen.mockImplementationOnce(async (_event: string, callback: () => void) => {
			handler = callback;
			return unlisten;
		});
		const onPulled = vi.fn();

		const stop = await subscribeToSyncPulled(onPulled, true);

		expect(listen).toHaveBeenCalledWith(SYNC_PULLED_EVENT, expect.any(Function));
		handler?.();
		expect(onPulled).toHaveBeenCalledTimes(1);
		stop();
		expect(unlisten).toHaveBeenCalledTimes(1);
	});

	it('returns a no-op when listening fails', async () => {
		listen.mockRejectedValueOnce(new Error('Tauri unavailable'));
		const stop = await subscribeToSyncPulled(() => undefined, true);
		expect(typeof stop).toBe('function');
		expect(() => stop()).not.toThrow();
	});
});
