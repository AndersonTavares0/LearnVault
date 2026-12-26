import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { transport, type StudyProgress } from '@/lib/transport';
import { keys, useFavorites, useRecent, useSetLessonCompleted, useSetLessonsCompleted } from './data';

const lesson = (n: number): StudyProgress => ({ mediaId: `m${n}`, positionSeconds: 1, completed: n % 2 === 0, updatedAt: 1000 - n, recorded: true });

describe('useRecent', () => {
	afterEach(() => vi.restoreAllMocks());

	it('walks every page so a course of more than 100 lessons keeps its progress', async () => {
		const studyState = vi.spyOn(transport, 'studyState')
			.mockResolvedValueOnce({ items: Array.from({ length: 100 }, (_, n) => lesson(n)), nextCursor: '900.m99' })
			.mockResolvedValueOnce({ items: [lesson(100)], nextCursor: null });
		const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;

		const { result } = renderHook(() => useRecent(), { wrapper });

		await waitFor(() => expect(result.current.data).toHaveLength(101));
		expect(studyState).toHaveBeenNthCalledWith(1, null, 500);
		expect(studyState).toHaveBeenNthCalledWith(2, '900.m99', 500);
		expect(result.current.data?.[100].mediaId).toBe('m100');
	});
});

describe('useFavorites', () => {
	afterEach(() => vi.restoreAllMocks());

	it('reports a failure instead of an empty list', async () => {
		vi.spyOn(transport, 'listFavorites').mockRejectedValue(new Error('offline'));
		const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
		const { result } = renderHook(() => useFavorites(), { wrapper });
		await waitFor(() => expect(result.current.isError).toBe(true));
		expect(result.current.data).toBeUndefined();
	});
});

describe('useSetLessonsCompleted', () => {
	afterEach(() => vi.restoreAllMocks());

	it('shows the lessons already saved when the batch stops halfway', async () => {
		vi.spyOn(transport, 'setCompleted')
			.mockResolvedValueOnce({ ...lesson(1), completed: true })
			.mockRejectedValueOnce(new Error('offline'));
		const client = new QueryClient();
		client.setQueryData(keys.recent, [lesson(1), lesson(3)]);
		const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
		const { result } = renderHook(() => useSetLessonsCompleted(), { wrapper });

		await expect(result.current.mutateAsync({ mediaIds: ['m1', 'm3'], completed: true })).rejects.toThrow('offline');
		const recent = client.getQueryData<StudyProgress[]>(keys.recent)!;
		expect(recent.filter((item) => item.completed).map((item) => item.mediaId)).toEqual(['m1']);
		expect(recent).toHaveLength(2);
	});
});

describe('useSetLessonCompleted', () => {
	afterEach(() => vi.restoreAllMocks());

	it('updates the lesson header as well as the outline', async () => {
		const done = { ...lesson(1), completed: true };
		vi.spyOn(transport, 'setCompleted').mockResolvedValue(done);
		const client = new QueryClient();
		client.setQueryData(['progress', 'm1'], lesson(1));
		const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
		const { result } = renderHook(() => useSetLessonCompleted(), { wrapper });

		await result.current.mutateAsync({ mediaId: 'm1', completed: true });
		expect(client.getQueryData(['progress', 'm1'])).toEqual(done);
		expect(client.getQueryData(keys.recent)).toEqual([done]);
	});
});
