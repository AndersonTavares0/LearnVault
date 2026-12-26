import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { transport, type Catalog, type FileEntry, type MediaBookmark } from '@/lib/transport';
import { flushDeletes, setDeleteOwner } from '@/lib/undo';
import { renderApp } from '@/test/render-app';

const media = (name: string): FileEntry => ({ name, path: `c/${name}`, size: 1, mediaId: name, kind: 'media', availability: 'available' });
const catalog: Catalog = {
	complete: true,
	looseFiles: [],
	nodes: [{
		title: 'Course', path: 'c', role: 'course', courseId: 'c', files: [], looseFiles: [],
		children: [{ title: 'One', path: 'c/One', role: 'lesson', files: [media('one.mp4')], looseFiles: [], children: [] }]
	}]
};
const bookmark: MediaBookmark = { bookmarkId: 'b1', mediaId: 'one.mp4', positionSeconds: 42, label: 'Key moment', createdAt: 1, updatedAt: 1 };

beforeEach(() => {
	localStorage.clear();
	setDeleteOwner('u1');
	vi.spyOn(transport, 'mediaCapabilities').mockResolvedValue({ transcoding: false });
	vi.spyOn(transport, 'studyProgress').mockResolvedValue({ mediaId: 'one.mp4', positionSeconds: 0, completed: false, updatedAt: 1, recorded: false });
	vi.spyOn(transport, 'listNotes').mockResolvedValue([]);
	vi.spyOn(transport, 'listBookmarks').mockResolvedValue([bookmark]);
	vi.spyOn(transport, 'listFlashcards').mockResolvedValue([]);
	vi.spyOn(transport, 'rewardSummary').mockRejectedValue(new Error('not needed'));
});
afterEach(async () => {
	await flushDeletes();
	setDeleteOwner(null);
	cleanup();
	vi.restoreAllMocks();
});

describe('Bookmarks undo delete', () => {
	it('hides the timestamp immediately, updates the count, and restores it on Undo without calling the server', async () => {
		const del = vi.spyOn(transport, 'deleteBookmark').mockResolvedValue(undefined);
		renderApp('/course/c/c%2FOne', { catalog });
		fireEvent.click(await screen.findByRole('tab', { name: /Timestamps 1/ }));
		expect(await screen.findByText('Key moment')).toBeTruthy();

		fireEvent.click(screen.getByRole('button', { name: 'Delete timestamp: Key moment' }));
		expect(screen.queryByRole('alertdialog')).toBeNull();
		expect(screen.queryByText('Key moment')).toBeNull();
		expect(screen.getByRole('tab', { name: /Timestamps 0/ })).toBeTruthy();
		expect(await screen.findByText('Timestamp deleted')).toBeTruthy();
		expect(del).not.toHaveBeenCalled();

		fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
		expect(await screen.findByText('Key moment')).toBeTruthy();
		expect(screen.getByRole('tab', { name: /Timestamps 1/ })).toBeTruthy();
		expect(del).not.toHaveBeenCalled();
	});

	it('commits the deletion when flushed and removes it from the cache', async () => {
		const del = vi.spyOn(transport, 'deleteBookmark').mockResolvedValue(undefined);
		renderApp('/course/c/c%2FOne', { catalog });
		fireEvent.click(await screen.findByRole('tab', { name: /Timestamps 1/ }));
		await screen.findByText('Key moment');

		fireEvent.click(screen.getByRole('button', { name: 'Delete timestamp: Key moment' }));
		await screen.findByText('Timestamp deleted');
		await act(async () => { await flushDeletes(); });
		await waitFor(() => expect(del).toHaveBeenCalledWith('b1'));
		expect(screen.queryByText('Key moment')).toBeNull();
	});
});
