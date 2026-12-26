import { cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { transport, type Catalog, type CatalogNode, type FileEntry } from '@/lib/transport';
import { renderApp } from '@/test/render-app';

const media = (name: string): FileEntry => ({ name, path: `c/${name}`, size: 1, mediaId: name, kind: 'media', availability: 'available', durationSeconds: 200 });
const subtitle = (name: string): FileEntry => ({ name, path: `c/${name}`, size: 1, mediaId: name, kind: 'subtitle', availability: 'available' });
const lesson = (title: string, files: FileEntry[]): CatalogNode => ({ title, path: `c/${title}`, role: 'lesson', files, looseFiles: [], children: [] });
const catalog: Catalog = {
	complete: true,
	looseFiles: [],
	nodes: [{
		title: 'Course', path: 'c', role: 'course', courseId: 'c', files: [], looseFiles: [],
		children: [lesson('One', [media('one.mp4'), subtitle('one.vtt')]), lesson('Two', [media('two.mp4'), subtitle('two.vtt')])]
	}]
};

beforeEach(() => {
	localStorage.clear();
	vi.spyOn(transport, 'mediaCapabilities').mockResolvedValue({ transcoding: false });
	vi.spyOn(transport, 'studyProgress').mockImplementation(async (id) => ({ mediaId: id, positionSeconds: 0, completed: false, updatedAt: 1, recorded: false }));
	vi.spyOn(transport, 'listNotes').mockResolvedValue([]);
	vi.spyOn(transport, 'listBookmarks').mockResolvedValue([]);
	vi.spyOn(transport, 'listFlashcards').mockResolvedValue([]);
	vi.spyOn(transport, 'rewardSummary').mockRejectedValue(new Error('not needed'));
});
afterEach(() => {
	vi.useRealTimers();
	cleanup();
	vi.restoreAllMocks();
});

describe('MediaPlayer preferences', () => {
	it('remembers volume, mute and captions across lessons and sets caption size attribute', async () => {
		renderApp('/course/c/c%2FOne', { catalog });
		const player = await screen.findByRole('group', { name: 'Media player' });
		expect(player.getAttribute('data-caption-size')).toBe('medium');

		const volumeSlider = screen.getByRole('slider', { name: 'Volume' }) as HTMLInputElement;
		fireEvent.change(volumeSlider, { target: { value: '0.4' } });
		fireEvent.click(screen.getByRole('button', { name: 'Mute' }));
		fireEvent.click(screen.getByRole('button', { name: 'Subtitles' }));

		fireEvent.click(screen.getByRole('button', { name: /^Next:/ }));
		await screen.findByLabelText('Lesson player: Two');
		const videoTwo = screen.getByLabelText('Lesson player: Two') as HTMLVideoElement;
		expect(videoTwo.volume).toBeCloseTo(0.4);
		expect(videoTwo.muted).toBe(true);
		expect(screen.getByRole('button', { name: 'Unmute' }).getAttribute('aria-pressed')).toBe('true');
		expect(screen.getByRole('button', { name: 'Subtitles' }).getAttribute('aria-pressed')).toBe('false');
	});
});
