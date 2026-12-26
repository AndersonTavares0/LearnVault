import { MutationObserver, onlineManager, QueryObserver } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from './query-client';

afterEach(() => onlineManager.setOnline(true));

describe('createQueryClient', () => {
	it('asks the local server even when the browser reports no network, and again when the network is back', async () => {
		onlineManager.setOnline(false);
		const client = createQueryClient();
		client.mount();
		const load = vi.fn().mockResolvedValue('lessons');
		const stop = new QueryObserver(client, { queryKey: ['catalog'], queryFn: load }).subscribe(() => {});
		await vi.waitFor(() => expect(client.getQueryData(['catalog'])).toBe('lessons'));
		await expect(new MutationObserver(client, { mutationFn: async () => 'saved' }).mutate()).resolves.toBe('saved');
		onlineManager.setOnline(true);
		await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(2));
		stop();
		client.unmount();
	});
});
