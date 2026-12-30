import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearProgressOutbox } from '@/lib/progress-outbox';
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
	clearProgressOutbox();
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
	it('keeps video inline and gives the dark video controls a light keyboard focus indicator', async () => {
		renderApp('/course/c/c%2FOne', { catalog });
		const video = await screen.findByLabelText('Lesson player: One') as HTMLVideoElement;
		expect(video.hasAttribute('playsinline')).toBe(true);
		expect(screen.getByRole('button', { name: 'Play' }).className).toContain('focus-visible:ring-white/80');
		expect(screen.getByRole('slider', { name: 'Seek' }).className).toContain('focus-visible:outline-white');
		expect(screen.getByRole('slider', { name: 'Volume' }).className).toContain('focus-visible:outline-white');
		expect(screen.getByRole('combobox', { name: 'Speed' }).className).toContain('focus-visible:ring-white/80');
	});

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

	it('hides controls and cursor after 3s of playback, wakes on 10px move, and raises active subtitle cues while visible', async () => {
		renderApp('/course/c/c%2FOne', { catalog });
		const player = await screen.findByRole('group', { name: 'Media player' });
		const video = screen.getByLabelText('Lesson player: One') as HTMLVideoElement;
		const cue = { line: 'auto' as number | 'auto', snapToLines: true };
		const track = { cues: [cue], mode: 'showing', addEventListener: vi.fn(), removeEventListener: vi.fn() };
		Object.defineProperty(video, 'textTracks', { value: [track], configurable: true });

		vi.useFakeTimers();
		// Paused: controls are visible, cues are raised above the bar.
		fireEvent.play(video);
		fireEvent.pause(video);
		expect(player.hasAttribute('data-controls-hidden')).toBe(false);
		expect(cue.line).toBe(-4);

		// Playing: after 3s without input, controls hide and cues return to auto.
		fireEvent.play(video);
		act(() => { vi.advanceTimersByTime(3000); });
		expect(player.hasAttribute('data-controls-hidden')).toBe(true);
		expect(cue.line).toBe('auto');

		// Movement under 10px does not wake; 10px+ movement wakes controls and raises cues again.
		fireEvent.pointerMove(player, { clientX: 50, clientY: 50 });
		expect(player.hasAttribute('data-controls-hidden')).toBe(false);
		act(() => { vi.advanceTimersByTime(3000); });
		expect(player.hasAttribute('data-controls-hidden')).toBe(true);
		fireEvent.pointerMove(player, { clientX: 55, clientY: 50 });
		expect(player.hasAttribute('data-controls-hidden')).toBe(true);
		fireEvent.pointerMove(player, { clientX: 65, clientY: 50 });
		expect(player.hasAttribute('data-controls-hidden')).toBe(false);
		expect(cue.line).toBe(-4);
	});

	it('shows a seek bar time bubble with nearby bookmark name, shortcut titles, delayed loading spinner, and 600ms key feedback', async () => {
		vi.spyOn(transport, 'listBookmarks').mockResolvedValue([{ bookmarkId: 'b1', mediaId: 'one.mp4', positionSeconds: 100, label: 'Chorus', createdAt: 1 }]);
		renderApp('/course/c/c%2FOne', { catalog });
		const player = await screen.findByRole('group', { name: 'Media player' });
		const video = screen.getByLabelText('Lesson player: One') as HTMLVideoElement;
		Object.defineProperty(video, 'duration', { value: 200, configurable: true });
		fireEvent.loadedMetadata(video);

		// Centred paused play indicator instead of "Paused" pill, and shortcut titles on buttons.
		expect(player.querySelector('[data-paused-indicator]')).toBeTruthy();
		expect(screen.queryByText('Paused')).toBeNull();
		expect(screen.getByRole('button', { name: 'Mute' }).getAttribute('title')).toBe('Mute (M)');
		expect(screen.getByRole('button', { name: 'Play' }).getAttribute('title')).toBe('Play (K)');

		// Seek preview bubble at 50% (100s = 1:40) picks up the "Chorus" bookmark within 1%.
		const marker = await screen.findByRole('button', { name: 'Jump to timestamp: Chorus' });
		expect(marker.className).toContain('touch:size-11');
		const seekSlider = screen.getByRole('slider', { name: 'Seek' });
		const seekWrap = seekSlider.parentElement as HTMLElement;
		vi.spyOn(seekWrap, 'getBoundingClientRect').mockReturnValue({ left: 0, width: 200, top: 0, bottom: 20, right: 200, height: 20, x: 0, y: 0, toJSON: () => ({}) });
		fireEvent.pointerMove(seekWrap, { clientX: 100 });
		expect(screen.getByText('1:40 · Chorus')).toBeTruthy();
		fireEvent.pointerLeave(seekWrap);
		expect(screen.queryByText('1:40 · Chorus')).toBeNull();

		// Loading spinner appears only after 400ms.
		vi.useFakeTimers();
		fireEvent.waiting(video);
		act(() => { vi.advanceTimersByTime(300); });
		expect(screen.queryByText('Loading…')).toBeNull();
		act(() => { vi.advanceTimersByTime(150); });
		expect(screen.getByText('Loading…')).toBeTruthy();
		fireEvent.canPlay(video);
		expect(screen.queryByText('Loading…')).toBeNull();

		// Key answer feedback for 600ms, aria-hidden.
		fireEvent.keyDown(player, { key: 'l' });
		const fb = player.querySelector('[data-player-feedback]') as HTMLElement;
		expect(fb).toBeTruthy();
		expect(fb.getAttribute('aria-hidden')).toBe('true');
		expect(fb.textContent).toBe('+10 s');
		act(() => { vi.advanceTimersByTime(600); });
		expect(player.querySelector('[data-player-feedback]')).toBeNull();
	});

	it('keeps 10s skip buttons visible on phones, handles touch double-tap stacking, and wires Media Session API', async () => {
		const handlers = new Map<string, ((details?: Record<string, number>) => void) | null>();
		const mediaSessionMock = {
			metadata: null as unknown,
			playbackState: 'none',
			setActionHandler: vi.fn((action: string, handler: ((details?: Record<string, number>) => void) | null) => { handlers.set(action, handler); })
		};
		class FakeMediaMetadata {
			title: string; artist: string; album: string; artwork: unknown[];
			constructor(init: { title?: string; artist?: string; album?: string; artwork?: unknown[] }) {
				this.title = init.title ?? ''; this.artist = init.artist ?? ''; this.album = init.album ?? ''; this.artwork = init.artwork ?? [];
			}
		}
		Object.defineProperty(navigator, 'mediaSession', { value: mediaSessionMock, configurable: true });
		vi.stubGlobal('MediaMetadata', FakeMediaMetadata);

		const coverCatalog: Catalog = { ...catalog, nodes: [{ ...catalog.nodes[0], coverVersion: 3 }] };
		const { router } = renderApp('/course/c/c%2FOne', { catalog: coverCatalog });
		const player = await screen.findByRole('group', { name: 'Media player' });
		const video = screen.getByLabelText('Lesson player: One') as HTMLVideoElement;
		Object.defineProperty(video, 'duration', { value: 200, configurable: true });
		video.currentTime = 50;

		// Back 10s / Forward 10s are always shown on phones; inline speed select is hidden on phones.
		expect(screen.getByRole('button', { name: 'Back 10s' }).className).not.toContain('hidden');
		expect(screen.getByRole('button', { name: 'Forward 10s' }).className).not.toContain('hidden');
		expect(screen.getByRole('combobox', { name: 'Speed' }).className).toContain('hidden');

		// Touch double-tap on right third seeks +10s and adds up to +20s on a third tap.
		vi.spyOn(video, 'getBoundingClientRect').mockReturnValue({ left: 0, width: 300, top: 0, bottom: 169, right: 300, height: 169, x: 0, y: 0, toJSON: () => ({}) });
		fireEvent.pointerUp(video, { pointerType: 'touch', clientX: 250 });
		fireEvent.pointerUp(video, { pointerType: 'touch', clientX: 250 });
		expect(video.currentTime).toBe(60);
		expect(player.querySelector('[data-player-feedback]')?.textContent).toBe('+10 s');
		fireEvent.pointerUp(video, { pointerType: 'touch', clientX: 250 });
		expect(video.currentTime).toBe(70);
		expect(player.querySelector('[data-player-feedback]')?.textContent).toBe('+20 s');

		// Media Session metadata and handlers.
		const meta = mediaSessionMock.metadata as FakeMediaMetadata;
		expect(meta.title).toBe('One');
		expect(meta.artist).toBe('Course');
		expect(meta.artwork).toHaveLength(1);
		handlers.get('seekforward')?.({ seekOffset: 10 });
		expect(video.currentTime).toBe(80);
		handlers.get('seekto')?.({ seekTime: 120 });
		expect(video.currentTime).toBe(120);
		act(() => { handlers.get('nexttrack')?.(); });
		expect(router.state.location.pathname).toBe('/course/c/c%2FTwo');

		vi.unstubAllGlobals();
	});

	it('keeps controls visible after a tap from hidden in fullscreen including landscape touch wider than 640px', async () => {
		const origMatchMedia = window.matchMedia;
		window.matchMedia = vi.fn().mockImplementation((query: string) => ({
			matches: false,
			media: query,
			onchange: null,
			addEventListener: vi.fn(),
			removeEventListener: vi.fn(),
			addListener: vi.fn(),
			removeListener: vi.fn(),
			dispatchEvent: vi.fn()
		}));
		try {
			renderApp('/course/c/c%2FOne', { catalog });
			const player = await screen.findByRole('group', { name: 'Media player' });
			const video = screen.getByLabelText('Lesson player: One') as HTMLVideoElement;
			const pause = vi.spyOn(video, 'pause').mockImplementation(() => undefined);
			Object.defineProperty(document, 'fullscreenElement', { value: player, configurable: true });
			act(() => { document.dispatchEvent(new Event('fullscreenchange')); });

			vi.useFakeTimers();
			Object.defineProperty(video, 'paused', { value: false, configurable: true });
			fireEvent.play(video);
			act(() => { vi.advanceTimersByTime(3000); });
			expect(player.hasAttribute('data-controls-hidden')).toBe(true);

			// Hidden -> tap (pointerDown then pointerUp): controls wake and stay visible past the 250ms timer, without pausing.
			fireEvent.pointerDown(video, { pointerType: 'touch', clientX: 200, clientY: 100 });
			fireEvent.pointerUp(video, { pointerType: 'touch', clientX: 200, clientY: 100 });
			act(() => { vi.advanceTimersByTime(300); });
			expect(player.hasAttribute('data-controls-hidden')).toBe(false);
			expect(pause).not.toHaveBeenCalled();

			// Hidden -> two quick centre taps keep controls visible instead of letting the second pointerDown hide them.
			act(() => { vi.advanceTimersByTime(3000); });
			expect(player.hasAttribute('data-controls-hidden')).toBe(true);
			fireEvent.pointerDown(video, { pointerType: 'touch', clientX: 200, clientY: 100 });
			fireEvent.pointerUp(video, { pointerType: 'touch', clientX: 200, clientY: 100 });
			fireEvent.pointerDown(video, { pointerType: 'touch', clientX: 200, clientY: 100 });
			fireEvent.pointerUp(video, { pointerType: 'touch', clientX: 200, clientY: 100 });
			act(() => { vi.advanceTimersByTime(300); });
			expect(player.hasAttribute('data-controls-hidden')).toBe(false);

			// Visible -> tap (pointerDown then pointerUp): controls hide after the 250ms timer, still without pausing.
			fireEvent.pointerDown(video, { pointerType: 'touch', clientX: 200, clientY: 100 });
			fireEvent.pointerUp(video, { pointerType: 'touch', clientX: 200, clientY: 100 });
			act(() => { vi.advanceTimersByTime(300); });
			expect(player.hasAttribute('data-controls-hidden')).toBe(true);
			expect(pause).not.toHaveBeenCalled();

			// Paused in fullscreen -> tap starts playback instead of trying to hide controls.
			Object.defineProperty(video, 'paused', { value: true, configurable: true });
			const play = vi.spyOn(video, 'play').mockResolvedValue(undefined);
			fireEvent.pointerDown(video, { pointerType: 'touch', clientX: 200, clientY: 100 });
			fireEvent.pointerUp(video, { pointerType: 'touch', clientX: 200, clientY: 100 });
			act(() => { vi.advanceTimersByTime(300); });
			expect(play).toHaveBeenCalledTimes(1);
		} finally {
			delete (document as { fullscreenElement?: unknown }).fullscreenElement;
			window.matchMedia = origMatchMedia;
		}
	});

	it('keeps controls up only for keyboard focus-visible, not mouse click focus', async () => {
		renderApp('/course/c/c%2FOne', { catalog });
		const player = await screen.findByRole('group', { name: 'Media player' });
		const video = screen.getByLabelText('Lesson player: One') as HTMLVideoElement;
		const mute = screen.getByRole('button', { name: 'Mute' });
		const origMatches = Element.prototype.matches;
		let visibleFocus = false;
		vi.spyOn(Element.prototype, 'matches').mockImplementation(function (this: Element, selector: string) {
			if (selector === ':focus-visible') return visibleFocus;
			return origMatches.call(this, selector);
		});

		vi.useFakeTimers();
		fireEvent.play(video);
		// Mouse focus inside bar: controls still hide after 3s.
		visibleFocus = false;
		fireEvent.focus(mute);
		act(() => { vi.advanceTimersByTime(3000); });
		expect(player.hasAttribute('data-controls-hidden')).toBe(true);

		// Keyboard focus-visible inside bar: controls stay up.
		visibleFocus = true;
		fireEvent.focus(mute);
		act(() => { vi.advanceTimersByTime(3000); });
		expect(player.hasAttribute('data-controls-hidden')).toBe(false);
	});

	it('applies ?t= once in transcoding mode and resets mediaSession.playbackState to none on unmount', async () => {
		vi.spyOn(transport, 'mediaCapabilities').mockResolvedValue({ transcoding: true });
		const mediaSessionMock = {
			metadata: null as unknown,
			playbackState: 'none',
			setActionHandler: vi.fn()
		};
		Object.defineProperty(navigator, 'mediaSession', { value: mediaSessionMock, configurable: true });
		const { client, router } = renderApp('/course/c/c%2FOne?t=50', { catalog });
		const video = await screen.findByLabelText('Lesson player: One') as HTMLVideoElement;
		Object.defineProperty(video, 'readyState', { value: 2, configurable: true });
		Object.defineProperty(video, 'duration', { value: 200, configurable: true });
		fireEvent.loadedMetadata(video);
		fireEvent.play(video);
		expect(mediaSessionMock.playbackState).toBe('playing');

		await vi.waitFor(() => expect(client.getQueryState(['media-capabilities'])?.status).toBe('success'));
		fireEvent.click(screen.getByRole('button', { name: 'Player settings' }));
		fireEvent.click(await screen.findByRole('menuitem', { name: 'Play with transcoding' }));
		await vi.waitFor(() => expect(screen.getByLabelText('Lesson player: One').getAttribute('src')).toContain('start=50'));

		Object.defineProperty(video, 'duration', { value: 4, configurable: true });
		fireEvent.durationChange(video);
		expect((screen.getByRole('slider', { name: 'Seek' }) as HTMLInputElement).max).toBe('200');

		// Seek to 80 in transcoding mode; the ?t=50 effect must not snap playback back to 50.
		fireEvent.change(screen.getByRole('slider', { name: 'Seek' }), { target: { value: '80' } });
		await vi.waitFor(() => expect(screen.getByLabelText('Lesson player: One').getAttribute('src')).toContain('start=80'));

		// Seeking back to the current stream offset (80) resets the element clock to 0.
		const transcoded = screen.getByLabelText('Lesson player: One') as HTMLVideoElement;
		transcoded.currentTime = 12;
		fireEvent.change(screen.getByRole('slider', { name: 'Seek' }), { target: { value: '80' } });
		expect(transcoded.currentTime).toBe(0);

		const slider = screen.getByRole('slider', { name: 'Seek' });
		Object.defineProperty(slider, 'setPointerCapture', { value: vi.fn() });
		const pointer = (type: string) => {
			const event = new MouseEvent(type, { bubbles: true, button: 0 });
			Object.defineProperty(event, 'pointerId', { value: 1 });
			fireEvent(slider, event);
		};
		pointer('pointerdown');
		fireEvent.change(slider, { target: { value: '120' } });
		fireEvent.change(slider, { target: { value: '150' } });
		expect(transcoded.getAttribute('src')).toContain('start=80');
		pointer('pointerup');
		expect(transcoded.getAttribute('src')).toContain('start=150');

		pointer('pointerdown');
		fireEvent.change(slider, { target: { value: '110' } });
		pointer('lostpointercapture');
		expect(transcoded.getAttribute('src')).toContain('start=150');

		await act(() => router.navigate('/settings'));
		expect(mediaSessionMock.playbackState).toBe('none');
	});

	it('keeps playback running across transcoding on, a transcoded seek and stopping transcoding', async () => {
		vi.spyOn(transport, 'mediaCapabilities').mockResolvedValue({ transcoding: true });
		const { client } = renderApp('/course/c/c%2FOne', { catalog });
		const video = await screen.findByLabelText('Lesson player: One') as HTMLVideoElement;
		Object.defineProperty(video, 'paused', { value: false, configurable: true });
		Object.defineProperty(video, 'duration', { value: 200, configurable: true });
		const play = vi.spyOn(video, 'play').mockResolvedValue(undefined);
		fireEvent.play(video);
		await vi.waitFor(() => expect(client.getQueryState(['media-capabilities'])?.status).toBe('success'));

		fireEvent.click(screen.getByRole('button', { name: 'Player settings' }));
		fireEvent.click(await screen.findByRole('menuitem', { name: 'Play with transcoding' }));
		await vi.waitFor(() => expect(video.getAttribute('src')).toContain('/api/media/transcode?'));
		await vi.waitFor(() => expect(play).toHaveBeenCalledTimes(1));

		// Seeking in transcoding mode swaps the stream; playback continues from the new one.
		fireEvent.change(screen.getByRole('slider', { name: 'Seek' }), { target: { value: '50' } });
		await vi.waitFor(() => expect(video.getAttribute('src')).toContain('start=50'));
		await vi.waitFor(() => expect(play).toHaveBeenCalledTimes(2));

		// Stopping transcoding returns to the original file at the current position and keeps playing.
		video.currentTime = 15;
		fireEvent.click(screen.getByRole('button', { name: 'Player settings' }));
		fireEvent.click(await screen.findByRole('menuitem', { name: 'Stop transcoding' }));
		await vi.waitFor(() => expect(video.getAttribute('src')).not.toContain('/api/media/transcode'));
		await vi.waitFor(() => expect(play).toHaveBeenCalledTimes(3));
		fireEvent.loadedMetadata(video);
		expect(video.currentTime).toBe(65);

		// A paused element stays paused when the stream changes.
		Object.defineProperty(video, 'paused', { value: true, configurable: true });
		fireEvent.pause(video);
		fireEvent.click(screen.getByRole('button', { name: 'Player settings' }));
		fireEvent.click(await screen.findByRole('menuitem', { name: 'Play with transcoding' }));
		await vi.waitFor(() => expect(video.getAttribute('src')).toContain('/api/media/transcode?'));
		expect(play).toHaveBeenCalledTimes(3);
	});

	it('resumes a transcoded stream once when the saved position arrives after it started', async () => {
		vi.spyOn(transport, 'mediaCapabilities').mockResolvedValue({ transcoding: true });
		const saved = (positionSeconds: number) => ({ mediaId: 'one.mp4', positionSeconds, completed: false, updatedAt: 1, recorded: true });
		let answer!: (value: ReturnType<typeof saved>) => void;
		const studyProgress = vi.spyOn(transport, 'studyProgress').mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
		const record = vi.spyOn(transport, 'recordPosition').mockImplementation(async (_id, positionSeconds) => saved(positionSeconds));
		const { client } = renderApp('/course/c/c%2FOne', { catalog });
		const src = () => screen.getByLabelText('Lesson player: One').getAttribute('src');
		await screen.findByLabelText('Lesson player: One');
		await vi.waitFor(() => expect(client.getQueryState(['media-capabilities'])?.status).toBe('success'));
		fireEvent.click(screen.getByRole('button', { name: 'Player settings' }));
		fireEvent.click(await screen.findByRole('menuitem', { name: 'Play with transcoding' }));
		await vi.waitFor(() => expect(src()).toContain('/transcode?'));
		(screen.getByLabelText('Lesson player: One') as HTMLVideoElement).currentTime = 1;

		await act(async () => { answer(saved(120)); await new Promise((r) => setTimeout(r, 20)); });
		expect(src()).toContain('start=120');
		// Resuming is not progress: nothing is written back.
		expect(record).not.toHaveBeenCalled();

		// A later, further answer finds the stream under way and does not restart it.
		studyProgress.mockResolvedValue(saved(150));
		await act(() => client.refetchQueries({ queryKey: ['progress', 'one.mp4'] }));
		expect(src()).toContain('start=120');
	});

	it('creates a timestamp bookmark on B and toggles subtitles on C while player has focus', async () => {
		const createBookmark = vi.spyOn(transport, 'createBookmark').mockResolvedValue({
			bookmarkId: 'bm-1', mediaId: 'one.mp4', positionSeconds: 42, label: 'Marker at 0:42', createdAt: 1
		});
		renderApp('/course/c/c%2FOne', { catalog });
		const player = await screen.findByRole('group', { name: 'Media player' });
		const video = screen.getByLabelText('Lesson player: One') as HTMLVideoElement;
		Object.defineProperty(video, 'duration', { value: 200, configurable: true });
		video.currentTime = 42;
		fireEvent.loadedMetadata(video);

		const keyShortcuts = player.getAttribute('aria-keyshortcuts') ?? '';
		expect(keyShortcuts).toContain(' b ');
		expect(keyShortcuts).toContain(' c ');

		// Pressing B drops a timestamp bookmark at the current playback time.
		fireEvent.keyDown(player, { key: 'b' });
		await vi.waitFor(() => expect(createBookmark).toHaveBeenCalledWith('one.mp4', 42, 'Marker at 0:42'));

		// Pressing C toggles subtitles on/off and updates the button state.
		const subsButton = screen.getByRole('button', { name: 'Subtitles' });
		expect(subsButton.getAttribute('title')).toBe('Subtitles (C)');
		expect(subsButton.getAttribute('aria-keyshortcuts')).toBe('c');
		const before = subsButton.getAttribute('aria-pressed');
		fireEvent.keyDown(player, { key: 'c' });
		expect(subsButton.getAttribute('aria-pressed')).toBe(before === 'true' ? 'false' : 'true');
		fireEvent.keyDown(player, { key: 'C' });
		expect(subsButton.getAttribute('aria-pressed')).toBe(before);
	});
});
