import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { transport, type Catalog, type FileEntry, type MediaBookmark } from '@/lib/transport';
import { renderApp } from '@/test/render-app';

const audio: FileEntry = { name: 'talk.mp3', path: 'c/talk.mp3', size: 1, mediaId: 'talk', kind: 'media', availability: 'available' };
const catalog: Catalog = { complete: true, looseFiles: [], nodes: [{ title: 'Course', path: 'c', role: 'course', courseId: 'c', files: [], looseFiles: [], children: [{ title: 'Talk', path: 'c/Talk', role: 'lesson', files: [audio], looseFiles: [], children: [] }] }] };
const chapter = (id: string, positionSeconds: number, label: string): MediaBookmark => ({ bookmarkId: id, mediaId: 'talk', positionSeconds, label, createdAt: 1 });

beforeEach(() => {
	localStorage.clear();
	vi.spyOn(transport, 'mediaCapabilities').mockResolvedValue({ transcoding: false });
	vi.spyOn(transport, 'studyProgress').mockResolvedValue({ mediaId: 'talk', positionSeconds: 0, completed: false, updatedAt: 1, recorded: false });
	vi.spyOn(transport, 'listNotes').mockResolvedValue([]);
	vi.spyOn(transport, 'listFlashcards').mockResolvedValue([]);
	vi.spyOn(transport, 'listBookmarks').mockResolvedValue([chapter('b', 120, 'Second'), chapter('a', 30, 'First')]);
	vi.spyOn(transport, 'rewardSummary').mockRejectedValue(new Error('not needed'));
});
afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

describe('audio lesson', () => {
	it('puts the title, a round play button and a speed segment beside the cover, and lists chapters in time order', async () => {
		renderApp('/course/c/c%2FTalk', { catalog });
		const group = await screen.findByRole('group', { name: 'Media player' });
		expect(within(group).getByRole('button', { name: 'Play' })).toBeTruthy();
		const speeds = within(group).getByRole('radiogroup', { name: 'Speed' });
		expect(within(speeds).getByRole('radio', { name: '1×', checked: true })).toBeTruthy();
		fireEvent.click(within(speeds).getByRole('radio', { name: '1.5×' }));
		expect(within(speeds).getByRole('radio', { name: '1.5×', checked: true })).toBeTruthy();
		// The card lists the learner's timestamps as chapters, in time order, and the tab keeps the editable list.
		const chapters = within(await screen.findByRole('complementary', { name: 'Chapters' }));
		expect((await chapters.findAllByRole('button')).map((row) => row.textContent)).toEqual(['First0:30', 'Second2:00']);
		fireEvent.click(await screen.findByRole('tab', { name: /^Chapters/ }));
		expect(await screen.findByLabelText('Timestamp name')).toBeTruthy();
	});

	it('moves between audio speeds with arrow keys without seeking playback', async () => {
		renderApp('/course/c/c%2FTalk', { catalog });
		const group = await screen.findByRole('group', { name: 'Media player' });
		const player = screen.getByLabelText('Lesson player: Talk') as HTMLAudioElement;
		player.currentTime = 40;
		const speeds = within(group).getByRole('radiogroup', { name: 'Speed' });
		const normal = within(speeds).getByRole('radio', { name: '1×', checked: true });
		const faster = within(speeds).getByRole('radio', { name: '1.25×' });
		expect(normal.tabIndex).toBe(0);
		expect(faster.tabIndex).toBe(-1);

		normal.focus();
		fireEvent.keyDown(normal, { key: 'ArrowRight' });
		expect(faster.getAttribute('aria-checked')).toBe('true');
		expect(faster.tabIndex).toBe(0);
		expect(document.activeElement).toBe(faster);
		expect(player.currentTime).toBe(40);

		fireEvent.keyDown(faster, { key: 'ArrowLeft' });
		expect(normal.getAttribute('aria-checked')).toBe('true');
		expect(document.activeElement).toBe(normal);
		fireEvent.keyDown(normal, { key: 'End' });
		expect(within(speeds).getByRole('radio', { name: '2×', checked: true })).toBeTruthy();
		expect(document.activeElement).toBe(within(speeds).getByRole('radio', { name: '2×' }));
	});
});
