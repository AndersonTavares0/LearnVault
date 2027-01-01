import { onlineManager } from '@tanstack/react-query';
import { invoke } from '@tauri-apps/api/core';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { studyDrafts } from '@/components/player/study-drafts';
import { pauseTimer, pomodoro, startTimer } from '@/lib/pomodoro-store';
import { lessonPreferenceKey, playerPreferencesKey } from '@/lib/player-preferences';
import { clearProgressOutbox, progressOutboxKey, readProgressOutbox } from '@/lib/progress-outbox';
import { DesktopTransport, transport, type Catalog, type CatalogNode, type FileEntry, type StudyProgress } from '@/lib/transport';
import { chooseOption } from '@/test/choose-option';
import { flushDeletes, setDeleteOwner } from '@/lib/undo';
import { renderApp } from '@/test/render-app';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

const media = (name: string, availability = 'available'): FileEntry => ({ name, path: `c/${name}`, size: 1, mediaId: name, kind: 'media', availability });
const lesson = (title: string, files: FileEntry[]): CatalogNode => ({ title, path: `c/${title}`, role: 'lesson', files, looseFiles: [], children: [] });
const catalog: Catalog = {
	complete: true,
	looseFiles: [],
	nodes: [{
		title: 'Course', path: 'c', role: 'course', courseId: 'c', files: [], looseFiles: [],
		children: [lesson('One', [media('one.mp4')]), lesson('Two', [media('two.mp4')]), lesson('Gone', [media('gone.mp4', 'missing')])]
	}]
};
const initialTimer = pomodoro.get();
const progress = (mediaId: string, completed = false): StudyProgress => ({ mediaId, positionSeconds: 0, completed, updatedAt: 1, recorded: false });

beforeEach(() => {
	clearProgressOutbox();
	localStorage.clear();
	vi.spyOn(transport, 'mediaCapabilities').mockResolvedValue({ transcoding: false });
	vi.spyOn(transport, 'studyProgress').mockImplementation(async (id) => progress(id));
	vi.spyOn(transport, 'listNotes').mockResolvedValue([]);
	vi.spyOn(transport, 'listBookmarks').mockResolvedValue([]);
	vi.spyOn(transport, 'listFlashcards').mockResolvedValue([]);
	vi.spyOn(transport, 'rewardSummary').mockRejectedValue(new Error('not needed'));
});
afterEach(() => {
	pauseTimer();
	pomodoro.set(initialTimer);
	vi.useRealTimers();
	cleanup();
	studyDrafts.set({ owner: null, values: {} });
	vi.restoreAllMocks();
});

/** Autoplay is an option of the player's settings menu. */
async function toggleAutoplay() {
	fireEvent.click(await screen.findByRole('button', { name: 'Player settings' }));
	fireEvent.click(await screen.findByRole('menuitemcheckbox', { name: 'Autoplay next' }));
	fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
	await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
}

describe('lesson page', () => {
	it('takes the caption track out of the discarded player, so the browser can free the page', async () => {
		const subtitle: FileEntry = { name: 'one.vtt', path: 'c/one.vtt', size: 1, mediaId: 'one.vtt', kind: 'subtitle', availability: 'available' };
		const { router } = renderApp('/course/c/c%2FOne', { catalog: { ...catalog, nodes: [{ ...catalog.nodes[0], children: [lesson('One', [media('one.mp4'), subtitle])] }] } });
		const video = await screen.findByLabelText('Lesson player: One');
		await waitFor(() => expect(video.querySelector('track')).toBeTruthy());
		await act(() => router.navigate('/settings'));
		expect(video.isConnected).toBe(false);
		expect(video.querySelector('track')).toBeNull();
	});

	it('marks the document as a lesson route before the page paints and clears it after leaving', async () => {
		const { router } = renderApp('/course/c/c%2FOne', { catalog });
		expect(document.documentElement.dataset.lesson).toBe('');
		await act(() => router.navigate('/course/c'));
		await waitFor(() => expect(document.documentElement.dataset.lesson).toBeUndefined());
		await act(() => router.navigate('/course/c/c%2FOne'));
		expect(document.documentElement.dataset.lesson).toBe('');
	});

	it('switches the transcript subtitle track and stays readable when captions are off', async () => {
		const english: FileEntry = { name: 'one.en.vtt', path: 'c/one.en.vtt', size: 1, mediaId: 'one.en.vtt', kind: 'subtitle', availability: 'available' };
		const portuguese: FileEntry = { name: 'one.pt-BR.vtt', path: 'c/one.pt-BR.vtt', size: 1, mediaId: 'one.pt-BR.vtt', kind: 'subtitle', availability: 'available' };
		const read = vi.spyOn(transport, 'readMediaSlice').mockImplementation(async (file) => {
			const text = file.mediaId === english.mediaId
				? 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nEnglish line\n'
				: 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nPortuguese line\n';
			return { bytes: new TextEncoder().encode(text), total: text.length };
		});
		const withSubtitles = { ...catalog, nodes: [{ ...catalog.nodes[0], children: [lesson('One', [media('one.mp4'), english, portuguese])] }] };
		// Captions turned off in the player must not hide the lesson's transcript.
		localStorage.setItem(playerPreferencesKey('http-user:u1'), JSON.stringify({ lessons: { [lessonPreferenceKey('c', 'c/One')]: { subtitleId: null } } }));
		renderApp('/course/c/c%2FOne', { catalog: withSubtitles });
		const toolbar = await screen.findByRole('toolbar', { name: 'Player controls' });
		fireEvent.click(within(toolbar).getByRole('button', { name: 'Transcript' }));
		expect(await screen.findByText('English line')).toBeTruthy();
		await chooseOption('Subtitle language', /PT-BR · one\.pt-BR\.vtt/);
		expect(await screen.findByText('Portuguese line')).toBeTruthy();
		expect(read).toHaveBeenCalledWith(expect.objectContaining({ mediaId: 'one.pt-BR.vtt' }), 'c', 1_000_000);
		const stored = JSON.parse(localStorage.getItem(playerPreferencesKey('http-user:u1'))!) as { lessons: Record<string, { subtitleId?: string | null }> };
		expect(stored.lessons[lessonPreferenceKey('c', 'c/One')].subtitleId).toBe('one.pt-BR.vtt');
	});

	it('plays the lesson media and links to neighbouring lessons', async () => {
		renderApp('/course/c/c%2FOne', { catalog });
		expect(await screen.findByRole('heading', { level: 1, name: 'One' })).toBeTruthy();
		expect(screen.getByLabelText('Lesson player: One').getAttribute('src')).toBe('/api/media?course=c&path=c%2Fone.mp4');
		expect(screen.queryByRole('button', { name: 'Previous' })).toBeNull();
		expect((screen.getByRole('button', { name: /^Next:/ }) as HTMLButtonElement).disabled).toBe(false);
		expect(screen.getByText(/Lesson 1 of/)).toBeTruthy();
		// The outline sits in its own column on desktop; the tabs under the video are the study tools.
		const outline = within(screen.getByRole('complementary', { name: 'Course outline' }));
		expect(await outline.findByRole('link', { name: /Two/ })).toBeTruthy();
		expect(outline.getByText('0 of 2 video lessons done')).toBeTruthy();
		expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Contents', 'Notes 0', 'Cards 0', 'Overview', 'Transcript']);
	});

	it('opens the shortcut cheat sheet with ? anywhere except while typing', async () => {
		renderApp('/course/c/c%2FOne', { catalog });
		const player = await screen.findByRole('group', { name: 'Media player' });
		const input = document.createElement('input');
		document.body.append(input);
		fireEvent.keyDown(input, { key: '?' });
		expect(screen.queryByRole('dialog')).toBeNull();
		input.remove();
		fireEvent.keyDown(player, { key: '?', shiftKey: true });
		const dialog = await screen.findByRole('dialog', { name: 'Player shortcuts' });
		expect(dialog.textContent).toContain('Back 10 s');
		expect(dialog.textContent).toContain('Forward 10 s');
		expect(dialog.querySelectorAll('kbd').length).toBeGreaterThan(10);
	});

	it('has one set of controls on the player with 44px range targets and the browser\'s own are off', async () => {
		renderApp('/course/c/c%2FOne', { catalog });
		const video = await screen.findByLabelText('Lesson player: One');
		expect(video.hasAttribute('controls')).toBe(false);
		expect(screen.getByRole('slider', { name: 'Seek' }).className).toContain('min-h-11');
		expect(screen.getByRole('slider', { name: 'Volume' }).className).toContain('touch:h-11');
		for (const name of ['Play', 'Back 10s', 'Forward 10s', 'Mute', 'Player settings', 'Cinema mode', 'Fullscreen']) expect(screen.getAllByRole('button', { name }).length).toBe(1);
		expect(screen.getByRole('combobox', { name: 'Speed' })).toBeTruthy();
	});

	it('leaves Cinema with Escape without remounting the video or changing the outline preference', async () => {
		renderApp('/course/c/c%2FOne', { catalog });
		const video = await screen.findByLabelText('Lesson player: One') as HTMLVideoElement;
		const cinema = screen.getByRole('button', { name: 'Cinema mode' });
		fireEvent.click(screen.getByRole('button', { name: 'Hide contents' }));
		video.currentTime = 32;
		fireEvent.click(cinema);
		expect(cinema.getAttribute('aria-pressed')).toBe('true');
		const exit = screen.getByRole('button', { name: 'Exit cinema' });
		exit.focus();
		fireEvent.keyDown(exit, { key: 'Escape' });
		expect(cinema.getAttribute('aria-pressed')).toBe('false');
		expect(document.activeElement).toBe(cinema);
		expect(screen.getByLabelText('Lesson player: One')).toBe(video);
		expect(video.currentTime).toBe(32);
		expect(screen.getByRole('button', { name: 'Show contents' })).toBeTruthy();
	});

	it.each([true, false, undefined])('shows the system player action only with a confirmed capability (%s)', async (systemPlayer) => {
		const desktop = new DesktopTransport();
		vi.spyOn(transport, 'mediaCapabilities').mockImplementation(() => desktop.mediaCapabilities());
		if (systemPlayer === undefined) vi.mocked(invoke).mockRejectedValueOnce(new Error('IPC unavailable'));
		else vi.mocked(invoke).mockResolvedValueOnce({ transcoding: false, systemPlayer });

		const { client } = renderApp('/course/c/c%2FOne', { catalog });
		const video = await screen.findByLabelText('Lesson player: One');
		await waitFor(() => expect(client.getQueryState(['media-capabilities'])?.status).toBe('success'));

		fireEvent.click(screen.getByRole('button', { name: 'Player settings' }));
		await screen.findByRole('menuitem', { name: 'Loop a section' });
		expect(Boolean(screen.queryByRole('menuitem', { name: 'Open in system player' }))).toBe(systemPlayer === true);

		Object.defineProperty(video, 'error', { value: { code: 3 }, configurable: true });
		fireEvent.error(video);
		await screen.findByText('The media could not be decoded.');
		expect(Boolean(screen.queryByRole('button', { name: 'Open in system player' }))).toBe(systemPlayer === true);
	});

	it('hides the system player hint and action while capabilities are loading', async () => {
		vi.mocked(transport.mediaCapabilities).mockImplementation(() => new Promise(() => {}));
		vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 200 }));
		const course = { ...catalog.nodes[0], children: [lesson('One', [media('one.mkv')])] };
		const { client } = renderApp('/course/c/c%2FOne', { catalog: { ...catalog, nodes: [course] } });
		const video = await screen.findByLabelText('Lesson player: One');

		Object.defineProperty(video, 'error', { value: { code: 4 }, configurable: true });
		fireEvent.error(video);
		const alert = within(await screen.findByRole('alert'));
		expect(alert.getByText('This media format or codec is not supported here.')).toBeTruthy();
		expect(client.getQueryState(['media-capabilities'])?.status).toBe('pending');
		expect(alert.queryByText(/the system player/)).toBeNull();
		expect(alert.queryByRole('button', { name: 'Open in system player' })).toBeNull();
	});

	it('opens the module that holds the lesson even when module and lesson paths differ', async () => {
		// A course picked inside a remote source: the module path is relative to the course, the lesson keeps the source path.
		const module = (title: string, lessons: CatalogNode[]): CatalogNode => ({ title, path: title, role: 'module', files: [], looseFiles: [], children: lessons });
		const inModule = (moduleTitle: string, title: string): CatalogNode => ({ title, path: `Source/Course/${moduleTitle}/${title}.mp4`, role: 'lesson', files: [media(`${title}.mp4`)], looseFiles: [], children: [] });
		const modules: Catalog = { complete: true, looseFiles: [], nodes: [{ title: 'Course', path: '', role: 'course', courseId: 'c', files: [], looseFiles: [], children: [module('A', [inModule('A', 'One')]), module('B', [inModule('B', 'Two')])] }] };
		renderApp('/course/c/Source%2FCourse%2FB%2FTwo.mp4', { catalog: modules });
		const outline = within(await screen.findByRole('complementary', { name: 'Course outline' }));
		// The accessible name can carry a status line ("Up next") or the outline number, so match the title only.
		const current = await outline.findByRole('link', { name: /Two/, current: 'page' });
		expect(current.closest('details')?.open).toBe(true);
		expect(outline.getByRole('link', { name: /One/ }).closest('details')?.open).toBe(false);
	});

	it('numbers a module in the outline only when its title does not', async () => {
		const inModule = (moduleTitle: string, title: string) : CatalogNode => ({ title: moduleTitle, path: `c/${moduleTitle}`, role: 'module', files: [], looseFiles: [], children: [{ title, path: `c/${moduleTitle}/${title}`, role: 'lesson', files: [media(`${title}.mp4`)], looseFiles: [], children: [] }] });
		const modules: Catalog = { complete: true, looseFiles: [], nodes: [{ title: 'Course', path: '', role: 'course', courseId: 'c', files: [], looseFiles: [], children: [inModule('Módulo 1', 'One'), inModule('Basics', 'Two'), inModule('Week 3: Loops', 'Three')] }] };
		renderApp('/course/c/c%2FBasics%2FTwo', { catalog: modules });
		const outline = await screen.findByRole('complementary', { name: 'Course outline' });
		expect([...outline.querySelectorAll('summary > span:first-of-type')].map((title) => title.textContent)).toEqual(['Módulo 1', 'Module 2 · Basics (current module)', 'Week 3: Loops']);
	});

	it('finds a lesson in the course content and says when nothing matches', async () => {
		renderApp('/course/c/c%2FOne', { catalog });
		const sidebar = within(await screen.findByRole('complementary', { name: 'Course outline' }));
		// Compact outline rows read "Open lesson <number> <title>".
		expect(sidebar.getByRole('link', { name: /Two/ })).toBeTruthy();
		fireEvent.change(sidebar.getByRole('searchbox', { name: 'Find a lesson' }), { target: { value: 'tw' } });
		expect(sidebar.queryByRole('link', { name: /One/ })).toBeNull();
		expect(sidebar.getByRole('link', { name: /Two/ })).toBeTruthy();
		fireEvent.change(sidebar.getByRole('searchbox', { name: 'Find a lesson' }), { target: { value: 'zzz' } });
		expect(sidebar.getByText('No lesson matches.')).toBeTruthy();
	});

	it('keeps cinema mode and hidden course content between visits', async () => {
		renderApp('/course/c/c%2FOne', { catalog });
		fireEvent.click(await screen.findByRole('button', { name: 'Hide contents' }));
		expect(localStorage.getItem('learnvault-lesson-content')).toBe('0');
		fireEvent.click(screen.getByRole('button', { name: 'Show contents' }));
		expect(localStorage.getItem('learnvault-lesson-content')).toBe('1');
		fireEvent.click(screen.getByRole('button', { name: 'Cinema mode' }));
		expect(localStorage.getItem('learnvault-cinema')).toBe('1');
		// The outline column is gone on desktop; phones still get the Contents tab.
		expect(screen.getByRole('complementary', { name: 'Course outline' }).classList.contains('lg:flex')).toBe(false);
		expect(screen.getByRole('tab', { name: 'Contents' })).toBeTruthy();
		cleanup();
		renderApp('/course/c/c%2FOne', { catalog });
		expect((await screen.findByRole('button', { name: 'Cinema mode' })).getAttribute('aria-pressed')).toBe('true');
		fireEvent.click(screen.getByRole('button', { name: 'Exit cinema' }));
		expect(localStorage.getItem('learnvault-cinema')).toBe('0');
	});

	it('shows loading and paused player states and keeps notes usable on media error', async () => {
		renderApp('/course/c/c%2FOne', { catalog });
		const video = await screen.findByLabelText('Lesson player: One');
		const toolbar = screen.getByRole('toolbar', { name: 'Player controls' });
		expect(toolbar.parentElement?.className).toContain('sm:bg-transparent');
		expect(toolbar.parentElement?.className).toContain('sm:bg-linear-to-t');
		expect(document.querySelector('[data-paused-indicator]')).toBeTruthy();
		vi.useFakeTimers();
		fireEvent.loadStart(video);
		act(() => { vi.advanceTimersByTime(400); });
		expect(screen.getByText('Loading…')).toBeTruthy();
		vi.useRealTimers();
		Object.defineProperty(video, 'error', { value: { code: 3 }, configurable: true });
		fireEvent.error(video);
		expect(await screen.findByRole('alert')).toBeTruthy();
		expect(await screen.findByRole('button', { name: 'New note' })).toBeTruthy();
	});

	it('marks the lesson completed from the page', async () => {
		const setCompleted = vi.spyOn(transport, 'setCompleted').mockImplementation(async (id, completed) => progress(id, completed));
		renderApp('/course/c/c%2FOne', { catalog });
		fireEvent.click(await screen.findByRole('button', { name: 'Mark as completed' }));
		await waitFor(() => expect(setCompleted).toHaveBeenCalledWith('one.mp4', true));
		expect(await screen.findByRole('button', { name: 'Completed' })).toBeTruthy();
	});

	it('says so when the server refuses a completion or a favorite, and tries again', async () => {
		const setCompleted = vi.spyOn(transport, 'setCompleted').mockRejectedValue(new Error('down'));
		vi.spyOn(transport, 'setLessonFavorite').mockRejectedValue(new Error('down'));
		renderApp('/course/c/c%2FOne', { catalog });
		fireEvent.click(await screen.findByRole('button', { name: 'Favorite lesson' }));
		expect((await screen.findByRole('alert')).textContent).toBe('Your favorites could not be updated.');
		fireEvent.click(screen.getByRole('button', { name: 'Mark as completed' }));
		expect(await screen.findByText('This lesson could not be marked as completed.')).toBeTruthy();
		setCompleted.mockImplementation(async (id, completed) => progress(id, completed));
		fireEvent.click(screen.getAllByRole('button', { name: 'Try again' })[0]);
		expect(await screen.findByRole('button', { name: 'Completed' })).toBeTruthy();
		expect(screen.queryByText('This lesson could not be marked as completed.')).toBeNull();
	});

	it('walks the A-B loop control through start, end and clear', async () => {
		renderApp('/course/c/c%2FOne', { catalog });
		fireEvent.click(await screen.findByRole('button', { name: 'Player settings' }));
		fireEvent.click(await screen.findByRole('menuitem', { name: 'Loop a section' }));
		expect((await screen.findByRole('button', { name: /Loop from 0:00: set end/ })).getAttribute('aria-pressed')).toBe('true');
		fireEvent.click(screen.getByRole('button', { name: /Loop from 0:00: set end/ }));
		// End must be after the start, so with no playback time the loop stays open.
		expect(screen.getByRole('button', { name: /Loop from 0:00: set end/ })).toBeTruthy();
	});

	it('opens a note draft with the n shortcut', async () => {
		renderApp('/course/c/c%2FOne', { catalog });
		fireEvent.keyDown(await screen.findByRole('group', { name: 'Media player' }), { key: 'n' });
		expect(await screen.findByLabelText('Note at 0:00')).toBeTruthy();
	});

	it('counts down to the next lesson when auto-advance is on', async () => {
		vi.spyOn(transport, 'setCompleted').mockImplementation(async (id, completed) => progress(id, completed));
		const { router } = renderApp('/course/c/c%2FOne', { catalog });
		await toggleAutoplay();
		vi.useFakeTimers();
		fireEvent.ended(screen.getByLabelText('Lesson player: One'));
		expect(screen.getByText('Starts in 5 s')).toBeTruthy();
		for (let second = 0; second < 5; second += 1) await act(async () => { vi.advanceTimersByTime(1000); });
		vi.useRealTimers();
		expect(router.state.location.pathname).toBe('/course/c/c%2FTwo');
	});

	it('cancels a pending advance when autoplay is turned off', async () => {
		renderApp('/course/c/c%2FOne', { catalog });
		await toggleAutoplay();
		fireEvent.ended(screen.getByLabelText('Lesson player: One'));
		expect(screen.getByText('Starts in 5 s')).toBeTruthy();
		await toggleAutoplay();
		expect(screen.queryByText('Starts in 5 s')).toBeNull();
		expect(screen.getByRole('heading', { level: 1, name: 'One' })).toBeTruthy();
	});

	it('clears the end panel when a different course opens the same lesson path', async () => {
		vi.spyOn(transport, 'setCompleted').mockImplementation(async (id, completed) => progress(id, completed));
		const other = { ...catalog.nodes[0], title: 'Other course', courseId: 'other', path: 'other',
			children: [lesson('Another lesson', [media('another.mp4')]), lesson('Two', [media('other-two.mp4')])] };
		other.children[0].path = 'c/One';
		const { router } = renderApp('/course/c/c%2FOne', { catalog: { ...catalog, nodes: [...catalog.nodes, other] } });
		fireEvent.ended(await screen.findByLabelText('Lesson player: One'));
		expect(screen.getByText('Up next')).toBeTruthy();
		await act(() => router.navigate('/course/other/c%2FOne'));
		expect(await screen.findByLabelText('Lesson player: Another lesson')).toBeTruthy();
		expect(screen.queryByText('Up next')).toBeNull();
	});

	it('stops counting down when the learner starts writing', async () => {
		vi.spyOn(transport, 'setCompleted').mockImplementation(async (id, completed) => progress(id, completed));
		const { router } = renderApp('/course/c/c%2FOne', { catalog });
		await toggleAutoplay();
		fireEvent.click(await screen.findByRole('button', { name: 'New note' }));
		const note = await screen.findByLabelText('Note at 0:00');
		note.blur();
		vi.useFakeTimers();
		fireEvent.ended(screen.getByLabelText('Lesson player: One'));
		await act(async () => { vi.advanceTimersByTime(1000); });
		expect(screen.getByText('Starts in 4 s')).toBeTruthy();
		note.focus();
		await act(async () => { vi.advanceTimersByTime(1000); });
		expect(screen.queryByText(/Starts in/)).toBeNull();
		await act(async () => { vi.advanceTimersByTime(6000); });
		vi.useRealTimers();
		expect(router.state.location.pathname).toBe('/course/c/c%2FOne');
	});

	it('explains missing media without losing the lesson', async () => {
		renderApp('/course/c/c%2FGone', { catalog });
		expect(await screen.findByText('The file for “Gone” is not in the folder')).toBeTruthy();
		expect(screen.getByRole('heading', { level: 1, name: 'Gone' })).toBeTruthy();
	});

	it('shows an error with a retry when the lesson progress fails to load, queues locally, and holds saves on late recovery', async () => {
		const studyProgress = vi.spyOn(transport, 'studyProgress').mockRejectedValue(new Error('down'));
		const record = vi.spyOn(transport, 'recordPosition').mockImplementation(async (id, positionSeconds) => ({ ...progress(id), positionSeconds, recorded: true }));
		renderApp('/course/c/c%2FOne', { catalog });
		expect(await screen.findByText('Could not load your progress for this lesson.')).toBeTruthy();
		expect(screen.getByText(/Your position is kept in this browser/)).toBeTruthy();
		// The video stays playable; pauses go to the outbox and never overwrite the server while progress is unknown.
		const video = screen.getByLabelText('Lesson player: One') as HTMLVideoElement;
		video.currentTime = 30;
		fireEvent.pause(video);
		expect(record).not.toHaveBeenCalled();
		expect(readProgressOutbox(localStorage, 'http-user:u1')).toMatchObject([{ mediaId: 'one.mp4', positionSeconds: 30 }]);

		// Late recovery returns a larger saved position (40:00): do not yank playback, hold saves, and drop the older outbox entry.
		studyProgress.mockResolvedValue({ ...progress('one.mp4'), positionSeconds: 2400, recorded: true });
		fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
		await waitFor(() => expect(screen.queryByText('Could not load your progress for this lesson.')).toBeNull());
		expect(video.currentTime).toBe(30);
		expect(await screen.findByText(/previously saved at 40:00/)).toBeTruthy();
		await waitFor(() => expect(readProgressOutbox(localStorage, 'http-user:u1')).toEqual([]));

		// Continuing to watch below 40:00 must not overwrite 40:00.
		video.currentTime = 35;
		fireEvent.pause(video);
		await Promise.resolve();
		expect(record).not.toHaveBeenCalled();

		// Passing 40:00 (or clicking Resume / Save from here) releases the hold and resumes saving.
		video.currentTime = 2405;
		fireEvent.pause(video);
		await waitFor(() => expect(record).toHaveBeenCalledWith('one.mp4', 2405));
		expect(screen.queryByText(/previously saved at 40:00/)).toBeNull();
	});

	it('B1: keeps an active hold when seeking or pausing at or below the moved threshold (including 2.5s rounding down to 2)', async () => {
		const studyProgress = vi.spyOn(transport, 'studyProgress').mockRejectedValue(new Error('down'));
		const record = vi.spyOn(transport, 'recordPosition').mockImplementation(async (id, positionSeconds) => ({ ...progress(id), positionSeconds, recorded: true }));
		renderApp('/course/c/c%2FOne', { catalog });
		await screen.findByText('Could not load your progress for this lesson.');
		const video = screen.getByLabelText('Lesson player: One') as HTMLVideoElement;
		video.currentTime = 35;
		fireEvent.pause(video);

		studyProgress.mockResolvedValue({ ...progress('one.mp4'), positionSeconds: 2400, recorded: true });
		fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
		expect(await screen.findByText(/previously saved at 40:00/)).toBeTruthy();

		// Seeking back to 0:02 while held must NOT clear the hold or overwrite 40:00.
		video.currentTime = 2;
		fireEvent.pause(video);
		video.currentTime = 0;
		fireEvent.pause(video);
		await Promise.resolve();
		expect(record).not.toHaveBeenCalled();
		expect(screen.getByText(/previously saved at 40:00/)).toBeTruthy();

		// Also cover 2.0–2.99s rounding down to 2 before the hold is triggered.
		cleanup();
		clearProgressOutbox();
		studyProgress.mockRejectedValue(new Error('down'));
		renderApp('/course/c/c%2FOne', { catalog });
		await screen.findByText('Could not load your progress for this lesson.');
		const video2 = screen.getByLabelText('Lesson player: One') as HTMLVideoElement;
		video2.currentTime = 2.5;
		fireEvent.timeUpdate(video2);
		fireEvent.pause(video2);

		studyProgress.mockResolvedValue({ ...progress('one.mp4'), positionSeconds: 2400, recorded: true });
		fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
		expect(await screen.findByText(/previously saved at 40:00/)).toBeTruthy();
		video2.currentTime = 2.9;
		fireEvent.pause(video2);
		await Promise.resolve();
		expect(record).not.toHaveBeenCalled();
	});

	it('B2: holds saves when video moved past 2s from outbox before progress loaded, without leaking stale time across lessons', async () => {
		localStorage.setItem(progressOutboxKey('http-user:u1'), JSON.stringify([{ mediaId: 'one.mp4', positionSeconds: 1200, at: 5 }]));
		let resolveProgress!: (value: StudyProgress) => void;
		const studyProgress = vi.spyOn(transport, 'studyProgress')
			.mockImplementationOnce(() => new Promise<StudyProgress>((resolve) => { resolveProgress = resolve; }))
			.mockResolvedValue({ ...progress('two.mp4'), positionSeconds: 2400, recorded: true });
		const record = vi.spyOn(transport, 'recordPosition').mockImplementation(async (id, positionSeconds) => ({ ...progress(id), positionSeconds, recorded: true }));
		renderApp('/course/c/c%2FOne', { catalog });
		const video = await screen.findByLabelText('Lesson player: One') as HTMLVideoElement;
		Object.defineProperty(video, 'duration', { value: 3600, configurable: true });
		// Resumed at 20:00 from outbox before progress arrives (no recordPosition yet).
		video.currentTime = 1200;
		fireEvent.timeUpdate(video);

		resolveProgress({ ...progress('one.mp4'), positionSeconds: 2400, recorded: true });
		expect(await screen.findByText(/previously saved at 40:00/)).toBeTruthy();
		await waitFor(() => expect(readProgressOutbox(localStorage, 'http-user:u1')).toEqual([]));

		// Pressing play/pause at 20:00 must not overwrite 40:00.
		fireEvent.pause(video);
		await Promise.resolve();
		expect(record).not.toHaveBeenCalled();

		// Switching to lesson Two must NOT treat lesson One's stale time as movement on Two.
		studyProgress.mockImplementation(async (id) => ({ ...progress(id), positionSeconds: 2400, recorded: true }));
		fireEvent.click(screen.getByRole('button', { name: /^Next:/ }));
		const videoTwo = await screen.findByLabelText('Lesson player: Two') as HTMLVideoElement;
		await waitFor(() => expect(videoTwo).toBeTruthy());
		await Promise.resolve();
		expect(screen.queryByText(/previously saved at 40:00/)).toBeNull();
	});

	it('W1: refetches fresh progress before replaying outbox on visibilitychange and keeps entry if refetch fails', async () => {
		const studyProgress = vi.spyOn(transport, 'studyProgress').mockResolvedValue({ ...progress('one.mp4'), positionSeconds: 10, recorded: true });
		const record = vi.spyOn(transport, 'recordPosition').mockRejectedValue(new Error('offline'));
		renderApp('/course/c/c%2FOne', { catalog });
		const video = await screen.findByLabelText('Lesson player: One') as HTMLVideoElement;
		await screen.findByRole('button', { name: 'Resume from 0:10' });

		video.currentTime = 720;
		fireEvent.timeUpdate(video);
		fireEvent.pause(video);
		await waitFor(() => expect(readProgressOutbox(localStorage, 'http-user:u1')).toMatchObject([{ mediaId: 'one.mp4', positionSeconds: 720 }]));
		record.mockClear();
		record.mockImplementation(async (id, positionSeconds) => ({ ...progress(id), positionSeconds, recorded: true }));

		// If refetch fails on tab return, keep the outbox entry and send nothing.
		studyProgress.mockRejectedValueOnce(new Error('still offline'));
		act(() => { document.dispatchEvent(new Event('visibilitychange')); });
		await new Promise((r) => setTimeout(r, 20));
		expect(record).not.toHaveBeenCalled();
		expect(readProgressOutbox(localStorage, 'http-user:u1')).toMatchObject([{ mediaId: 'one.mp4', positionSeconds: 720 }]);

		// If another device reached 40:00, refetch sees 2400 and drops 12:00 without overwriting.
		studyProgress.mockResolvedValue({ ...progress('one.mp4'), positionSeconds: 2400, recorded: true });
		act(() => { document.dispatchEvent(new Event('visibilitychange')); });
		await waitFor(() => expect(readProgressOutbox(localStorage, 'http-user:u1')).toEqual([]));
		expect(record).not.toHaveBeenCalled();

		// Playing on from 12:00 must not overwrite the other device's 40:00 either.
		expect(await screen.findByText(/previously saved at 40:00/)).toBeTruthy();
		video.currentTime = 725;
		fireEvent.pause(video);
		await new Promise((r) => setTimeout(r, 20));
		expect(record).not.toHaveBeenCalled();
	});

	it('keeps the next lesson held when a slow Save from here of the previous one returns', async () => {
		const studyProgress = vi.spyOn(transport, 'studyProgress').mockRejectedValue(new Error('down'));
		let finishSave!: () => void;
		const record = vi.spyOn(transport, 'recordPosition').mockImplementation((id, positionSeconds) => new Promise((resolve) => { finishSave = () => resolve({ ...progress(id), positionSeconds, recorded: true }); }));
		renderApp('/course/c/c%2FOne', { catalog });
		await screen.findByText('Could not load your progress for this lesson.');
		const video = screen.getByLabelText('Lesson player: One') as HTMLVideoElement;
		video.currentTime = 35;
		fireEvent.pause(video);
		studyProgress.mockResolvedValue({ ...progress('one.mp4'), positionSeconds: 2400, recorded: true });
		fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
		await screen.findByText(/previously saved at 40:00/);
		fireEvent.click(screen.getByRole('button', { name: 'Save from here' }));
		await waitFor(() => expect(record).toHaveBeenCalledWith('one.mp4', 35));

		studyProgress.mockRejectedValue(new Error('down'));
		fireEvent.click(screen.getByRole('button', { name: /^Next:/ }));
		const two = await screen.findByLabelText('Lesson player: Two') as HTMLVideoElement;
		await screen.findByText('Could not load your progress for this lesson.');
		two.currentTime = 50;
		fireEvent.pause(two);
		studyProgress.mockResolvedValue({ ...progress('two.mp4'), positionSeconds: 1800, recorded: true });
		fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
		await screen.findByText(/previously saved at 30:00/);

		await act(async () => { finishSave(); await new Promise((r) => setTimeout(r, 20)); });
		expect(screen.getByText(/previously saved at 30:00/)).toBeTruthy();
	});

	it('W2: does not claim a text lesson position will sync when progress fails to load', async () => {
		const md: FileEntry = { name: 'notes.md', path: 'c/Read/notes.md', size: 120, mediaId: 'text-1', kind: 'material', availability: 'available' };
		const textCatalog: Catalog = { ...catalog, nodes: [{ ...catalog.nodes[0], children: [lesson('Read', [md])] }] };
		vi.spyOn(transport, 'readMediaSlice').mockResolvedValue({ bytes: new TextEncoder().encode('# Hello\nWorld'), total: 13 });
		vi.spyOn(transport, 'studyProgress').mockRejectedValue(new Error('down'));
		renderApp('/course/c/c%2FRead', { catalog: textCatalog });
		expect(await screen.findByText('Could not load your progress for this lesson.')).toBeTruthy();
		expect(screen.queryByText(/will sync once progress loads/)).toBeNull();
	});

	it('W3: clears moved flag when progress arrives while video is at or below 2s so a later rewind does not hold', async () => {
		let resolveProgress!: (value: StudyProgress) => void;
		vi.spyOn(transport, 'studyProgress')
			.mockImplementationOnce(() => new Promise<StudyProgress>((resolve) => { resolveProgress = resolve; }))
			.mockResolvedValue({ ...progress('one.mp4'), positionSeconds: 2400, recorded: true });
		const record = vi.spyOn(transport, 'recordPosition').mockImplementation(async (id, positionSeconds) => ({ ...progress(id), positionSeconds, recorded: true }));
		renderApp('/course/c/c%2FOne', { catalog });
		const video = await screen.findByLabelText('Lesson player: One') as HTMLVideoElement;
		video.currentTime = 1;
		fireEvent.pause(video);

		resolveProgress({ ...progress('one.mp4'), positionSeconds: 2400, recorded: true });
		await waitFor(() => expect(readProgressOutbox(localStorage, 'http-user:u1')).toEqual([]));
		expect(screen.queryByText(/previously saved at 40:00/)).toBeNull();

		video.currentTime = 15;
		fireEvent.pause(video);
		await waitFor(() => expect(record).toHaveBeenCalledWith('one.mp4', 15));
	});

	it('W4: keeps the hold when Save from here fails so the learner can retry', async () => {
		const studyProgress = vi.spyOn(transport, 'studyProgress').mockRejectedValue(new Error('down'));
		const record = vi.spyOn(transport, 'recordPosition').mockRejectedValueOnce(new Error('network')).mockImplementation(async (id, positionSeconds) => ({ ...progress(id), positionSeconds, recorded: true }));
		renderApp('/course/c/c%2FOne', { catalog });
		await screen.findByText('Could not load your progress for this lesson.');
		const video = screen.getByLabelText('Lesson player: One') as HTMLVideoElement;
		video.currentTime = 35;
		fireEvent.pause(video);

		studyProgress.mockResolvedValue({ ...progress('one.mp4'), positionSeconds: 2400, recorded: true });
		fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
		expect(await screen.findByText(/previously saved at 40:00/)).toBeTruthy();

		fireEvent.click(screen.getByRole('button', { name: 'Save from here' }));
		await waitFor(() => expect(record).toHaveBeenCalledWith('one.mp4', 35));
		// First save failed, so the hold must stay visible.
		expect(screen.getByText(/previously saved at 40:00/)).toBeTruthy();

		// Retry succeeds and clears the hold.
		fireEvent.click(screen.getByRole('button', { name: 'Save from here' }));
		await waitFor(() => expect(screen.queryByText(/previously saved at 40:00/)).toBeNull());
	});

	it('holds a save attempted while progress is pending and discards it when a larger saved position arrives', async () => {
		let resolveProgress!: (value: StudyProgress) => void;
		vi.spyOn(transport, 'studyProgress')
			.mockImplementationOnce(() => new Promise<StudyProgress>((resolve) => { resolveProgress = resolve; }))
			.mockResolvedValue({ ...progress('one.mp4'), positionSeconds: 2400, recorded: true });
		const record = vi.spyOn(transport, 'recordPosition').mockImplementation(async (id, positionSeconds) => ({ ...progress(id), positionSeconds, recorded: true }));
		renderApp('/course/c/c%2FOne', { catalog });
		const video = await screen.findByLabelText('Lesson player: One') as HTMLVideoElement;
		video.currentTime = 18;
		fireEvent.pause(video);
		expect(record).not.toHaveBeenCalled();
		expect(readProgressOutbox(localStorage, 'http-user:u1')).toMatchObject([{ mediaId: 'one.mp4', positionSeconds: 18 }]);

		resolveProgress({ ...progress('one.mp4'), positionSeconds: 2400, recorded: true });
		await waitFor(() => expect(readProgressOutbox(localStorage, 'http-user:u1')).toEqual([]));
		expect(record).not.toHaveBeenCalled();
		expect(await screen.findByRole('button', { name: 'Resume from 40:00' })).toBeTruthy();

		// Explicit Save from here releases the hold and saves the current position.
		fireEvent.click(await screen.findByRole('button', { name: 'Save from here' }));
		await waitFor(() => expect(record).toHaveBeenCalledWith('one.mp4', 18));
	});

	it('flushes progress watched while loading failed when retry returns an older server position', async () => {
		const studyProgress = vi.spyOn(transport, 'studyProgress').mockRejectedValue(new Error('down'));
		const record = vi.spyOn(transport, 'recordPosition').mockImplementation(async (id, positionSeconds) => ({ ...progress(id), positionSeconds, recorded: true }));
		renderApp('/course/c/c%2FOne', { catalog });
		await screen.findByText('Could not load your progress for this lesson.');
		const video = screen.getByLabelText('Lesson player: One') as HTMLVideoElement;
		video.currentTime = 30;
		fireEvent.pause(video);
		expect(record).not.toHaveBeenCalled();

		studyProgress.mockResolvedValue({ ...progress('one.mp4'), positionSeconds: 10, recorded: true });
		fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
		await waitFor(() => expect(record).toHaveBeenCalledWith('one.mp4', 30));
		await waitFor(() => expect(readProgressOutbox(localStorage, 'http-user:u1')).toEqual([]));
	});

	it('updates the progress cache for every lesson saved across a lesson switch', async () => {
		let resolveFirst!: (value: StudyProgress) => void;
		const record = vi.spyOn(transport, 'recordPosition')
			.mockImplementationOnce(() => new Promise<StudyProgress>((resolve) => { resolveFirst = resolve; }))
			.mockImplementation(async (id, positionSeconds) => ({ ...progress(id), positionSeconds, recorded: true }));
		const { client } = renderApp('/course/c/c%2FOne', { catalog });
		const videoOne = await screen.findByLabelText('Lesson player: One') as HTMLVideoElement;
		await waitFor(() => expect(client.getQueryState(['progress', 'one.mp4'])?.status).toBe('success'));
		videoOne.currentTime = 42;
		fireEvent.pause(videoOne);
		expect(record).toHaveBeenCalledWith('one.mp4', 42);

		// Switch to lesson Two while One's save is still in flight, and save Two.
		fireEvent.click(screen.getByRole('button', { name: /^Next:/ }));
		const videoTwo = await screen.findByLabelText('Lesson player: Two') as HTMLVideoElement;
		await waitFor(() => expect(client.getQueryState(['progress', 'two.mp4'])?.status).toBe('success'));
		videoTwo.currentTime = 15;
		fireEvent.pause(videoTwo);

		resolveFirst({ ...progress('one.mp4'), positionSeconds: 42, recorded: true });
		await waitFor(() => expect(record).toHaveBeenCalledWith('two.mp4', 15));
		await waitFor(() => expect(client.getQueryData<StudyProgress>(['progress', 'one.mp4'])?.positionSeconds).toBe(42));
		await waitFor(() => expect(client.getQueryData<StudyProgress>(['progress', 'two.mp4'])?.positionSeconds).toBe(15));
	});

	it('does not seed an unloaded recent history with a single save and invalidates it only once', async () => {
		const record = vi.spyOn(transport, 'recordPosition').mockImplementation(async (id, positionSeconds) => ({ ...progress(id), positionSeconds, recorded: true }));
		const { client } = renderApp('/course/c/c%2FOne', { catalog });
		const video = await screen.findByLabelText('Lesson player: One') as HTMLVideoElement;
		await waitFor(() => expect(client.getQueryState(['progress', 'one.mp4'])?.status).toBe('success'));
		const invalidate = vi.spyOn(client, 'invalidateQueries');
		// Simulate an unloaded history cache when position saves run.
		client.removeQueries({ queryKey: ['recent'] });

		video.currentTime = 12;
		fireEvent.pause(video);
		await waitFor(() => expect(record).toHaveBeenCalledWith('one.mp4', 12));
		expect(client.getQueryData(['recent'])).toBeUndefined();
		expect(invalidate).toHaveBeenCalledTimes(1);
		expect(invalidate).toHaveBeenCalledWith({ queryKey: ['recent'] });

		// A second save while history is still unloaded must not trigger another invalidation.
		video.currentTime = 24;
		fireEvent.pause(video);
		await waitFor(() => expect(record).toHaveBeenCalledWith('one.mp4', 24));
		expect(client.getQueryData(['recent'])).toBeUndefined();
		expect(invalidate).toHaveBeenCalledTimes(1);
	});

	it('keeps saved completion and notes reachable when the lesson media is missing', async () => {
		const studyProgress = vi.spyOn(transport, 'studyProgress').mockResolvedValue({
			mediaId: 'gone.mp4', positionSeconds: 42, completed: true, updatedAt: 1, recorded: true
		});
		const listNotes = vi.spyOn(transport, 'listNotes').mockResolvedValue([
			{ noteId: 'n1', mediaId: 'gone.mp4', positionSeconds: 12, content: 'Saved note on missing video', createdAt: 1, updatedAt: 1 }
		]);
		renderApp('/course/c/c%2FGone', { catalog });
		expect(await screen.findByText('The file for “Gone” is not in the folder')).toBeTruthy();
		expect(document.querySelector('video')).toBeNull();
		expect(screen.queryByRole('button', { name: 'Play' })).toBeNull();
		expect(screen.queryByRole('button', { name: /^Resume from/ })).toBeNull();
		const completedButton = await screen.findByRole('button', { name: 'Completed' });
		expect(completedButton.getAttribute('aria-pressed')).toBe('true');
		const notesTab = await screen.findByRole('tab', { name: 'Notes 1' });
		fireEvent.click(notesTab);
		expect(await within(screen.getByRole('tabpanel', { name: 'Notes 1' })).findByText('Saved note on missing video')).toBeTruthy();
		expect(studyProgress).toHaveBeenCalledWith('gone.mp4');
		expect(listNotes).toHaveBeenCalledWith('gone.mp4');
	});

	describe('study workspace', () => {
		const finishRound = (mode: 'focus' | 'short', at: number) => act(() => { pomodoro.update((state) => ({ ...state, mode: mode === 'focus' ? 'short' : 'focus', status: 'idle', remainingSeconds: 300, totalSeconds: 300, lastCompleted: { mode, at } })); });

		it('pauses the lesson and covers it with a break when a focus block ends', async () => {
			const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
			renderApp('/course/c/c%2FOne', { catalog });
			await screen.findByRole('heading', { level: 1, name: 'One' });
			finishRound('focus', Date.now() + 1);
			const region = await screen.findByRole('region', { name: 'Break' });
			expect(region.textContent).toContain('Round done.');
			expect(pause).toHaveBeenCalled();
			fireEvent.click(screen.getByRole('button', { name: 'End session' }));
			expect(screen.queryByRole('region', { name: 'Break' })).toBeNull();
		});

		it('offers to resume when the break is over, and does not resume by itself', async () => {
			vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
			const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
			renderApp('/course/c/c%2FOne', { catalog });
			await screen.findByRole('heading', { level: 1, name: 'One' });
			finishRound('focus', Date.now() + 1);
			await screen.findByRole('region', { name: 'Break' });
			finishRound('short', Date.now() + 2);
			expect(await screen.findByRole('heading', { name: 'Break over' })).toBeTruthy();
			expect(play).not.toHaveBeenCalled();
			fireEvent.click(screen.getByRole('button', { name: 'Resume lesson' }));
			expect(play).toHaveBeenCalled();
			expect(screen.queryByRole('region', { name: 'Break' })).toBeNull();
		});

		it('closes the break screen when the next focus round starts elsewhere', async () => {
			vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
			renderApp('/course/c/c%2FOne', { catalog });
			await screen.findByRole('heading', { level: 1, name: 'One' });
			finishRound('focus', Date.now() + 1);
			await screen.findByRole('region', { name: 'Break' });
			act(() => { pomodoro.update((state) => ({ ...state, mode: 'focus', status: 'running' })); });
			expect(screen.queryByRole('region', { name: 'Break' })).toBeNull();
		});

		it('leaves the lesson playing when the pause setting is off', async () => {
			pomodoro.update((state) => ({ ...state, settings: { ...state.settings, pauseVideoOnRoundEnd: false } }));
			renderApp('/course/c/c%2FOne', { catalog });
			await screen.findByRole('heading', { level: 1, name: 'One' });
			finishRound('focus', Date.now() + 1);
			expect(screen.queryByRole('region', { name: 'Break' })).toBeNull();
		});

		it('shows the note action and the card creator in the rail', async () => {
			vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
			renderApp('/course/c/c%2FOne', { catalog });
			expect(await screen.findByRole('button', { name: 'New note' })).toBeTruthy();
			fireEvent.click(screen.getByRole('tab', { name: /^Cards/ }));
			expect(await screen.findByRole('form', { name: 'New card' })).toBeTruthy();
		});

		it('saves a rail note at the time the draft was opened and seeks from its chip', async () => {
			vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
			const create = vi.spyOn(transport, 'createNote').mockResolvedValue({ noteId: 'n-new', mediaId: 'one.mp4', positionSeconds: 65, content: 'Fresh', createdAt: 1, updatedAt: 1 });
			vi.spyOn(transport, 'listNotes').mockResolvedValue([
				{ noteId: 'n-old', mediaId: 'one.mp4', positionSeconds: 30, content: 'Earlier', createdAt: 1, updatedAt: 1 }
			]);
			renderApp('/course/c/c%2FOne', { catalog });
			const video = await screen.findByLabelText('Lesson player: One') as HTMLVideoElement;
			video.currentTime = 65;
			fireEvent.timeUpdate(video);
			// The editor follows the player's time until the first keystroke pins it.
			fireEvent.click(await screen.findByRole('button', { name: 'New note' }));
			fireEvent.change(await screen.findByLabelText('Note at 1:05'), { target: { value: 'Fresh' } });
			fireEvent.click(screen.getByRole('button', { name: 'Save note' }));
			await waitFor(() => expect(create).toHaveBeenCalledWith('one.mp4', 65, 'Fresh'));
			const jump = await screen.findByRole('button', { name: 'Play from 0:30' });
			expect(jump.className).toContain('min-w-11');
			expect(jump.className).toContain('min-h-11');
			fireEvent.click(jump);
			expect(video.currentTime).toBe(30);
		});

		it('edits a rail note in place without changing its timestamp', async () => {
			vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
			vi.mocked(transport.listNotes).mockResolvedValue([
				{ noteId: 'n-edit', mediaId: 'one.mp4', positionSeconds: 83, content: 'Before', createdAt: 1, updatedAt: 1 }
			]);
			const update = vi.spyOn(transport, 'updateNote').mockResolvedValue({ noteId: 'n-edit', mediaId: 'one.mp4', positionSeconds: 83, content: 'After', createdAt: 1, updatedAt: 2 });
			renderApp('/course/c/c%2FOne', { catalog });
			fireEvent.click(await screen.findByRole('tab', { name: 'Notes 1' }));
			fireEvent.click(await screen.findByRole('button', { name: 'Edit note at 1:23' }));
			fireEvent.change(await screen.findByLabelText('Note text'), { target: { value: 'After' } });
			fireEvent.click(screen.getByRole('button', { name: 'Save' }));
			await waitFor(() => expect(update).toHaveBeenCalledWith('n-edit', 'After'));
			expect(screen.getByRole('button', { name: 'Play from 1:23' })).toBeTruthy();
		});

		it('deletes a rail note with Undo and keeps it when undone', async () => {
			setDeleteOwner('u1');
			vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
			vi.mocked(transport.listNotes).mockResolvedValue([
				{ noteId: 'n-delete', mediaId: 'one.mp4', positionSeconds: 83, content: 'Keep me', createdAt: 1, updatedAt: 1 }
			]);
			const remove = vi.spyOn(transport, 'deleteNote').mockResolvedValue(undefined);
			renderApp('/course/c/c%2FOne', { catalog });
			fireEvent.click(await screen.findByRole('tab', { name: 'Notes 1' }));
			fireEvent.click(await screen.findByRole('button', { name: 'Delete note at 1:23' }));
			expect(remove).not.toHaveBeenCalled();
			expect(screen.queryByText('Keep me')).toBeNull();
			fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
			expect(await screen.findByText('Keep me')).toBeTruthy();
			expect(remove).not.toHaveBeenCalled();

			fireEvent.click(screen.getByRole('button', { name: 'Delete note at 1:23' }));
			await act(async () => { await flushDeletes(); });
			await waitFor(() => expect(remove).toHaveBeenCalledWith('n-delete'));
			setDeleteOwner(null);
		});

		it('can show and hide the course outline and toggle live transcript in the right sidebar', async () => {
			renderApp('/course/c/c%2FOne', { catalog });
			const hide = await screen.findByRole('button', { name: 'Hide contents' });
			expect(hide.getAttribute('aria-pressed')).toBe('true');
			fireEvent.click(hide);
			expect(screen.getByRole('button', { name: 'Show contents' }).getAttribute('aria-pressed')).toBe('false');
			fireEvent.click(screen.getByRole('button', { name: 'Show contents' }));
			expect(screen.getByRole('button', { name: 'Hide contents' }).getAttribute('aria-pressed')).toBe('true');
			// Player Transcript button swaps the right sidebar from Course outline to Transcript and back.
			const transcriptBtn = within(screen.getByRole('toolbar', { name: 'Player controls' })).getByRole('button', { name: 'Transcript' });
			fireEvent.click(transcriptBtn);
			expect(screen.getByRole('complementary', { name: 'Transcript' })).toBeTruthy();
			fireEvent.click(transcriptBtn);
			expect(screen.getByRole('complementary', { name: 'Course outline' })).toBeTruthy();
		});

		it('keeps keyboard focus inside the sidebar header when switching between contents and transcript', async () => {
			renderApp('/course/c/c%2FOne', { catalog });
			const outline = await screen.findByRole('complementary', { name: 'Course outline' });
			fireEvent.click(within(outline).getByRole('button', { name: 'Transcript' }));
			const transcript = screen.getByRole('complementary', { name: 'Transcript' });
			const back = within(transcript).getByRole('button', { name: 'Contents' });
			await waitFor(() => expect(document.activeElement).toBe(back));
			fireEvent.click(back);
			const outlineAgain = screen.getByRole('complementary', { name: 'Course outline' });
			await waitFor(() => expect(document.activeElement).toBe(within(outlineAgain).getByRole('button', { name: 'Transcript' })));
		});

		it('creates a card at the current player time', async () => {
			vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
			vi.spyOn(transport, 'recordPosition').mockImplementation(async (id, position) => ({ ...progress(id), positionSeconds: position, recorded: true }));
			const create = vi.spyOn(transport, 'createFlashcard').mockResolvedValue({
				cardId: 'card-1', mediaId: 'one.mp4', positionSeconds: 65, front: 'Question', back: 'Answer', intervalDays: 0, nextDue: 1, createdAt: 1, updatedAt: 1
			});
			renderApp('/course/c/c%2FOne', { catalog });
			const video = await screen.findByLabelText('Lesson player: One') as HTMLVideoElement;
			video.currentTime = 65;
			fireEvent.timeUpdate(video);
			fireEvent.click(screen.getByRole('tab', { name: /^Cards/ }));
			fireEvent.change(await screen.findByLabelText('Front: question or concept'), { target: { value: 'Question' } });
			fireEvent.change(screen.getByLabelText('Back: answer or explanation'), { target: { value: 'Answer' } });
			expect(within(screen.getByRole('form', { name: 'New card' })).getByText('1:05')).toBeTruthy();
			fireEvent.click(screen.getByRole('button', { name: 'Create card' }));
			await waitFor(() => expect(create).toHaveBeenCalledWith('one.mp4', 'Question', 'Answer', 65));
		});

		it('deletes a card with Undo', async () => {
			setDeleteOwner('u1');
			vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
			vi.mocked(transport.listFlashcards).mockResolvedValue([{ cardId: 'card-1', mediaId: 'one.mp4', positionSeconds: null, front: 'Question', back: 'Answer', intervalDays: 0, nextDue: 1, createdAt: 1, updatedAt: 1 }]);
			const remove = vi.spyOn(transport, 'deleteFlashcard').mockResolvedValue(undefined);
			renderApp('/course/c/c%2FOne', { catalog });
			fireEvent.click(await screen.findByRole('tab', { name: /^Cards/ }));
			fireEvent.click(await screen.findByRole('button', { name: 'Delete card: Question' }));
			expect(remove).not.toHaveBeenCalled();
			expect(screen.queryByText('Question')).toBeNull();
			fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
			expect(await screen.findByText('Question')).toBeTruthy();

			fireEvent.click(screen.getByRole('button', { name: 'Delete card: Question' }));
			await act(async () => { await flushDeletes(); });
			await waitFor(() => expect(remove).toHaveBeenCalledWith('card-1'));
			setDeleteOwner(null);
		});

		it('turns a saved note into a card seeded with its content and timestamp', async () => {
			vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
			vi.mocked(transport.listNotes).mockResolvedValue([
				{ noteId: 'note-1', mediaId: 'one.mp4', positionSeconds: 83, content: 'Noise floor sits around -60 dBFS.', createdAt: 1, updatedAt: 1 }
			]);
			const create = vi.spyOn(transport, 'createFlashcard').mockResolvedValue({
				cardId: 'card-note', mediaId: 'one.mp4', positionSeconds: 83, front: 'Typical room tone floor?', back: 'Noise floor sits around -60 dBFS.', intervalDays: 0, nextDue: 1, createdAt: 1, updatedAt: 1
			});
			renderApp('/course/c/c%2FOne', { catalog });
			fireEvent.click(await screen.findByRole('tab', { name: /Notes/ }));
			fireEvent.click(await screen.findByRole('button', { name: 'Make card from note at 1:23' }));
			expect(await screen.findByRole('form', { name: 'New card' })).toBeTruthy();
			expect((screen.getByLabelText('Back: answer or explanation') as HTMLTextAreaElement).value).toBe('Noise floor sits around -60 dBFS.');
			expect(within(screen.getByRole('form', { name: 'New card' })).getByText('1:23')).toBeTruthy();
			fireEvent.change(screen.getByLabelText('Front: question or concept'), { target: { value: 'Typical room tone floor?' } });
			fireEvent.click(screen.getByRole('button', { name: 'Create card' }));
			await waitFor(() => expect(create).toHaveBeenCalledWith('one.mp4', 'Typical room tone floor?', 'Noise floor sits around -60 dBFS.', 83));
		});
	});

	it('turns the note being written into a card without saving it first', async () => {
		vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
		renderApp('/course/c/c%2FOne', { catalog });
		fireEvent.click(await screen.findByRole('button', { name: 'New note' }));
		const draft = await screen.findByLabelText('Note at 0:00');
		expect(screen.queryByRole('button', { name: 'Make card' })).toBeNull();
		fireEvent.change(draft, { target: { value: 'Draft idea' } });
		fireEvent.click(await screen.findByRole('button', { name: 'Make card' }));
		expect((await screen.findByLabelText('Back: answer or explanation') as HTMLTextAreaElement).value).toBe('Draft idea');
	});

	describe('resume and persistence', () => {
		const saved = (positionSeconds: number, completed = false): StudyProgress => ({ mediaId: 'one.mp4', positionSeconds, completed, updatedAt: 1, recorded: true });

		it('starts at the saved position, clamped to the media duration', async () => {
			vi.spyOn(transport, 'studyProgress').mockResolvedValue(saved(42));
			renderApp('/course/c/c%2FOne', { catalog });
			const video = await screen.findByLabelText('Lesson player: One') as HTMLVideoElement;
			await screen.findByRole('button', { name: 'Resume from 0:42' });
			Object.defineProperty(video, 'duration', { configurable: true, value: 120 });
			fireEvent.loadedMetadata(video);
			expect(video.currentTime).toBe(42);
		});

		it('starts a completed lesson from the beginning', async () => {
			vi.spyOn(transport, 'studyProgress').mockResolvedValue(saved(42, true));
			renderApp('/course/c/c%2FOne', { catalog });
			const video = await screen.findByLabelText('Lesson player: One') as HTMLVideoElement;
			await screen.findByRole('button', { name: 'Completed' });
			Object.defineProperty(video, 'duration', { configurable: true, value: 120 });
			fireEvent.loadedMetadata(video);
			expect(video.currentTime).toBe(0);
		});

		it('saves on pause and on seek', async () => {
			const record = vi.spyOn(transport, 'recordPosition').mockImplementation(async (id, positionSeconds) => ({ ...saved(positionSeconds), mediaId: id }));
			renderApp('/course/c/c%2FOne', { catalog });
			const video = await screen.findByLabelText('Lesson player: One') as HTMLVideoElement;
			video.currentTime = 42;
			fireEvent.pause(video);
			await waitFor(() => expect(record).toHaveBeenCalledWith('one.mp4', 42));

			record.mockClear();
			video.currentTime = 10;
			fireEvent.click(screen.getByRole('button', { name: 'Forward 10s' }));
			await waitFor(() => expect(record).toHaveBeenCalledWith('one.mp4', 20));
		});

		it('never writes on every timeupdate and flushes the last position on unmount', async () => {
			const record = vi.spyOn(transport, 'recordPosition').mockImplementation(async (id, positionSeconds) => ({ ...saved(positionSeconds), mediaId: id }));
			vi.spyOn(performance, 'now').mockReturnValue(10_000);
			renderApp('/course/c/c%2FOne', { catalog });
			const video = await screen.findByLabelText('Lesson player: One') as HTMLVideoElement;
			video.currentTime = 3;
			fireEvent.timeUpdate(video);
			fireEvent.timeUpdate(video);
			await waitFor(() => expect(record).toHaveBeenCalledTimes(1));
			expect(record).toHaveBeenLastCalledWith('one.mp4', 3);

			vi.mocked(performance.now).mockReturnValue(0);
			video.currentTime = 55;
			fireEvent.timeUpdate(video);
			record.mockClear();
			cleanup();
			await waitFor(() => expect(record).toHaveBeenCalledWith('one.mp4', 55));
		});

		it('does not write a resumed position back when the tab hides or closes', async () => {
			vi.spyOn(transport, 'studyProgress').mockResolvedValue(saved(42));
			const record = vi.spyOn(transport, 'recordPosition').mockImplementation(async (id, positionSeconds) => ({ ...saved(positionSeconds), mediaId: id }));
			vi.spyOn(performance, 'now').mockReturnValue(10_000);
			renderApp('/course/c/c%2FOne', { catalog });
			const video = await screen.findByLabelText('Lesson player: One') as HTMLVideoElement;
			await screen.findByRole('button', { name: 'Resume from 0:42' });
			Object.defineProperty(video, 'duration', { configurable: true, value: 120 });
			fireEvent.loadedMetadata(video);
			fireEvent.timeUpdate(video);
			vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
			act(() => { document.dispatchEvent(new Event('visibilitychange')); });
			cleanup();
			await Promise.resolve();
			expect(record).not.toHaveBeenCalled();
		});

		it('starts at a saved position of a few seconds, as the resume links promise', async () => {
			vi.spyOn(transport, 'studyProgress').mockResolvedValue(saved(3));
			renderApp('/course/c/c%2FOne', { catalog });
			const video = await screen.findByLabelText('Lesson player: One') as HTMLVideoElement;
			await screen.findByRole('button', { name: 'Resume from 0:03' });
			Object.defineProperty(video, 'duration', { configurable: true, value: 120 });
			fireEvent.loadedMetadata(video);
			expect(video.currentTime).toBe(3);
		});

		describe('reopening with cached progress', () => {
			const wait = () => act(() => new Promise((r) => setTimeout(r, 20)));
			/** Opens the lesson at 12:00, leaves it and comes back; the second read of the progress is the test's to answer. */
			const reopen = async () => {
				vi.spyOn(HTMLMediaElement.prototype, 'readyState', 'get').mockReturnValue(1);
				vi.spyOn(HTMLMediaElement.prototype, 'duration', 'get').mockReturnValue(3600);
				const studyProgress = vi.spyOn(transport, 'studyProgress').mockResolvedValue(saved(720));
				const record = vi.spyOn(transport, 'recordPosition').mockImplementation(async (id, positionSeconds) => ({ ...saved(positionSeconds), mediaId: id }));
				const { client, router } = renderApp('/course/c/c%2FOne', { catalog });
				// As in the app, where cached progress is always stale.
				client.setQueryDefaults(['progress'], { staleTime: 0 });
				await screen.findByRole('button', { name: 'Resume from 12:00' });
				await act(() => router.navigate('/settings'));
				let answer!: (value: StudyProgress) => void;
				let fail!: (cause: Error) => void;
				studyProgress.mockImplementationOnce(() => new Promise((resolve, reject) => { answer = resolve; fail = reject; }));
				await act(() => router.navigate('/course/c/c%2FOne'));
				const video = await screen.findByLabelText('Lesson player: One') as HTMLVideoElement;
				const settle = (value: StudyProgress | Error) => act(async () => {
					if (value instanceof Error) fail(value);
					else {
						studyProgress.mockResolvedValue(value);
						answer(value);
					}
					await new Promise((r) => setTimeout(r, 20));
				});
				return { client, record, router, settle, studyProgress, video };
			};

			it('starts at a newer position from another device', async () => {
				const { settle, video } = await reopen();
				await settle(saved(2400));
				expect(video.currentTime).toBe(2400);
				expect(screen.queryByText(/previously saved at/)).toBeNull();
			});

			it('holds saves when the learner moved before the newer position arrived', async () => {
				const { record, settle, video } = await reopen();
				video.currentTime = 30;
				fireEvent.pause(video);
				expect(record).not.toHaveBeenCalled();
				await settle(saved(2400));
				expect(video.currentTime).toBe(30);
				expect(screen.getByText(/previously saved at 40:00/)).toBeTruthy();
				video.currentTime = 40;
				fireEvent.pause(video);
				await wait();
				expect(record).not.toHaveBeenCalled();
			});

			it('saves what was watched before the answer when the server is behind', async () => {
				const { record, settle, video } = await reopen();
				video.currentTime = 800;
				fireEvent.pause(video);
				await settle(saved(720));
				await waitFor(() => expect(record).toHaveBeenCalledWith('one.mp4', 800));
				await waitFor(() => expect(readProgressOutbox(localStorage, 'http-user:u1')).toEqual([]));
				expect(screen.queryByText(/previously saved at/)).toBeNull();
			});

			it('falls back to the cached position when the refetch fails, and keeps saving', async () => {
				const { record, settle, video } = await reopen();
				await settle(new Error('offline'));
				expect(video.currentTime).toBe(720);
				video.currentTime = 730;
				fireEvent.pause(video);
				await waitFor(() => expect(record).toHaveBeenCalledWith('one.mp4', 730));
			});

			it('holds saves when the learner moved and went back to the start before the answer', async () => {
				const { record, settle, video } = await reopen();
				video.currentTime = 35;
				fireEvent.timeUpdate(video);
				video.currentTime = 1;
				fireEvent.timeUpdate(video);
				fireEvent.pause(video);
				await settle(saved(2400));
				expect(video.currentTime).toBe(1);
				expect(screen.getByText(/previously saved at 40:00/)).toBeTruthy();
				video.currentTime = 6;
				fireEvent.pause(video);
				await wait();
				expect(record).not.toHaveBeenCalled();
			});

			it('resumes, without a hold, when playback never passed two seconds before the answer', async () => {
				const { record, settle, video } = await reopen();
				video.currentTime = 1;
				fireEvent.timeUpdate(video);
				fireEvent.pause(video);
				await settle(saved(2400));
				expect(video.currentTime).toBe(2400);
				expect(screen.queryByText(/previously saved at/)).toBeNull();
				video.currentTime = 15;
				fireEvent.timeUpdate(video);
				fireEvent.pause(video);
				await waitFor(() => expect(record).toHaveBeenCalledWith('one.mp4', 15));
			});

			describe('after the opening read failed', () => {
				const down = async () => {
					const opened = await reopen();
					opened.studyProgress.mockRejectedValue(new Error('offline'));
					await opened.settle(new Error('offline'));
					expect(opened.video.currentTime).toBe(720);
					opened.studyProgress.mockClear();
					return { ...opened, tick: async (at: number) => {
						opened.video.currentTime = at;
						fireEvent.timeUpdate(opened.video);
						fireEvent.pause(opened.video);
						await wait();
					} };
				};
				const outbox = () => readProgressOutbox(localStorage, 'http-user:u1');

				it.each([725, 1])('reads before saving %i s, and holds when another device went further', async (at) => {
					const { record, studyProgress, tick } = await down();
					studyProgress.mockResolvedValue(saved(2400));
					await tick(at);
					expect(record).not.toHaveBeenCalled();
					expect(screen.getByText(/previously saved at 40:00/)).toBeTruthy();
					await tick(at + 5);
					expect(record).not.toHaveBeenCalled();
					fireEvent.click(screen.getByRole('button', { name: 'Save from here' }));
					await waitFor(() => expect(record).toHaveBeenCalledWith('one.mp4', at + 5));
					await waitFor(() => expect(screen.queryByText(/previously saved at/)).toBeNull());
					await tick(at + 10);
					expect(record).toHaveBeenLastCalledWith('one.mp4', at + 10);
				});

				it('keeps the position in the browser with one read per save while the server is down, then saves again', async () => {
					const { record, studyProgress, tick } = await down();
					await tick(725);
					await tick(730);
					expect(studyProgress).toHaveBeenCalledTimes(2);
					expect(record).not.toHaveBeenCalled();
					expect(outbox()).toMatchObject([{ mediaId: 'one.mp4', positionSeconds: 730 }]);

					// Saves that come while a read is on its way join it, and the newest one wins.
					let answer!: (value: StudyProgress) => void;
					studyProgress.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
					await tick(735);
					await tick(740);
					expect(studyProgress).toHaveBeenCalledTimes(3);
					await act(async () => { answer(saved(720)); await new Promise((r) => setTimeout(r, 20)); });
					expect(record.mock.calls).toEqual([['one.mp4', 740]]);
					expect(outbox()).toEqual([]);
					await tick(745);
					expect(record).toHaveBeenLastCalledWith('one.mp4', 745);
					expect(studyProgress).toHaveBeenCalledTimes(3);
				});

				it('still holds when something else read the newer position first', async () => {
					const { client, record, studyProgress, tick } = await down();
					await tick(725);
					studyProgress.mockResolvedValue(saved(2400));
					await act(() => client.refetchQueries({ queryKey: ['progress', 'one.mp4'] }));
					await tick(730);
					expect(record).not.toHaveBeenCalled();
					expect(screen.getByText(/previously saved at 40:00/)).toBeTruthy();
				});

				it('holds when a newer position is read before the first save', async () => {
					const { client, record, studyProgress, tick } = await down();
					studyProgress.mockResolvedValue(saved(2400));
					await act(() => client.refetchQueries({ queryKey: ['progress', 'one.mp4'] }));
					await tick(725);
					expect(record).not.toHaveBeenCalled();
					expect(screen.getByText(/previously saved at 40:00/)).toBeTruthy();
				});

				it('saves a deliberate rewind when nobody else moved the position', async () => {
					const { record, studyProgress, tick } = await down();
					studyProgress.mockResolvedValue(saved(720));
					await tick(300);
					expect(record).toHaveBeenCalledWith('one.mp4', 300);
					expect(screen.queryByText(/previously saved at/)).toBeNull();
				});

				it('keeps the position when the learner leaves before the answer and sends it on the next visit', async () => {
					const { record, router, studyProgress, video } = await down();
					studyProgress.mockReturnValueOnce(new Promise(() => {}));
					video.currentTime = 725;
					fireEvent.timeUpdate(video);
					await act(() => router.navigate('/settings'));
					expect(outbox()).toMatchObject([{ mediaId: 'one.mp4', positionSeconds: 725 }]);
					expect(record).not.toHaveBeenCalled();
					cleanup();
					studyProgress.mockResolvedValue(saved(720));
					renderApp('/course/c/c%2FOne', { catalog });
					await waitFor(() => expect(record).toHaveBeenCalledWith('one.mp4', 725));
				});

				it('still marks the lesson as completed', async () => {
					const { studyProgress, tick } = await down();
					const setCompleted = vi.spyOn(transport, 'setCompleted').mockResolvedValue(saved(720, true));
					await tick(725);
					studyProgress.mockResolvedValue(saved(720, true));
					fireEvent.click(screen.getByRole('button', { name: 'Mark as completed' }));
					expect(await screen.findByRole('button', { name: 'Completed' })).toBeTruthy();
					expect(setCompleted).toHaveBeenCalledWith('one.mp4', true);
				});
			});

			it('starts at the newer position when "Next" leads to a lesson with stale progress', async () => {
				const { router, settle, studyProgress } = await reopen();
				await settle(saved(720));
				const two = (positionSeconds: number) => ({ ...saved(positionSeconds), mediaId: 'two.mp4' });
				const next = () => fireEvent.click(screen.getByRole('button', { name: /^Next:/ }));
				studyProgress.mockImplementation(async (id) => (id === 'two.mp4' ? two(600) : saved(720)));
				next();
				await screen.findByRole('button', { name: 'Resume from 10:00' });
				await act(() => router.navigate('/course/c/c%2FOne'));
				studyProgress.mockImplementation(async (id) => (id === 'two.mp4' ? two(2400) : saved(720)));
				next();
				const video = await screen.findByLabelText('Lesson player: Two') as HTMLVideoElement;
				await waitFor(() => expect(video.currentTime).toBe(2400));
				expect(screen.queryByText(/previously saved at/)).toBeNull();
			});

			it('does not wait for the browser to be online', async () => {
				onlineManager.setOnline(false);
				try {
					const { settle, video } = await reopen();
					await settle(new Error('offline'));
					expect(video.currentTime).toBe(720);
				} finally {
					onlineManager.setOnline(true);
				}
			});

			it('neither holds nor jumps on a deliberate rewind while an earlier save is still answering', async () => {
				const { record, settle, video } = await reopen();
				await settle(saved(720));
				let landed!: (value: StudyProgress) => void;
				record.mockImplementationOnce(() => new Promise((resolve) => { landed = resolve; })).mockReturnValueOnce(new Promise(() => {}));
				video.currentTime = 900;
				fireEvent.pause(video);
				video.currentTime = 1;
				fireEvent.pause(video);
				await act(async () => { landed(saved(900)); await new Promise((r) => setTimeout(r, 20)); });
				expect(video.currentTime).toBe(1);
				expect(record).toHaveBeenLastCalledWith('one.mp4', 1);
				expect(screen.queryByText(/previously saved at/)).toBeNull();
			});

			it('does not step back to its own save in the first two seconds', async () => {
				const { client, record, settle, video } = await reopen();
				await settle({ ...progress('one.mp4'), recorded: true });
				video.currentTime = 1.7;
				fireEvent.pause(video);
				await waitFor(() => expect(record).toHaveBeenCalledWith('one.mp4', 1));
				await waitFor(() => expect(client.getQueryData<StudyProgress>(['progress', 'one.mp4'])?.positionSeconds).toBe(1));
				await wait();
				expect(video.currentTime).toBe(1.7);
			});
		});

		const outboxKey = progressOutboxKey('http-user:u1');
		const queued = (positionSeconds: number) => localStorage.setItem(outboxKey, JSON.stringify([{ mediaId: 'one.mp4', positionSeconds, at: 5 }]));
		const notice = 'Progress is not saved yet. It will retry when the connection is back.';

		it('queues a failed save, says so, and retries it when the tab comes back', async () => {
			vi.spyOn(transport, 'studyProgress').mockResolvedValue(saved(10));
			const record = vi.spyOn(transport, 'recordPosition').mockRejectedValue(new Error('offline'));
			renderApp('/course/c/c%2FOne', { catalog });
			const video = await screen.findByLabelText('Lesson player: One') as HTMLVideoElement;
			// The resume at 0:10 means the progress query settled and the retry listener is on.
			await screen.findByRole('button', { name: 'Resume from 0:10' });
			video.currentTime = 42;
			fireEvent.pause(video);

			const status = await screen.findByText(notice);
			expect(status.getAttribute('role')).toBe('status');
			expect(readProgressOutbox(localStorage, 'http-user:u1')).toMatchObject([{ mediaId: 'one.mp4', positionSeconds: 42 }]);

			record.mockImplementation(async (id, positionSeconds) => ({ ...saved(positionSeconds), mediaId: id }));
			act(() => { document.dispatchEvent(new Event('visibilitychange')); });

			await waitFor(() => expect(screen.queryByText(notice)).toBeNull());
			expect(record).toHaveBeenLastCalledWith('one.mp4', 42);
			expect(readProgressOutbox(localStorage, 'http-user:u1')).toEqual([]);
		});

		it('resumes from a queued position the server does not have yet', async () => {
			vi.spyOn(transport, 'studyProgress').mockResolvedValue(saved(10));
			const record = vi.spyOn(transport, 'recordPosition').mockImplementation(async (id, positionSeconds) => ({ ...saved(positionSeconds), mediaId: id }));
			queued(42);
			renderApp('/course/c/c%2FOne', { catalog });

			expect(await screen.findByRole('button', { name: 'Resume from 0:42' })).toBeTruthy();
			await waitFor(() => expect(record).toHaveBeenCalledWith('one.mp4', 42));
			await waitFor(() => expect(readProgressOutbox(localStorage, 'http-user:u1')).toEqual([]));
		});

		it('discards a queued position the server has already passed', async () => {
			vi.spyOn(transport, 'studyProgress').mockResolvedValue(saved(100));
			const record = vi.spyOn(transport, 'recordPosition').mockImplementation(async (id, positionSeconds) => ({ ...saved(positionSeconds), mediaId: id }));
			queued(10);
			renderApp('/course/c/c%2FOne', { catalog });

			expect(await screen.findByRole('button', { name: 'Resume from 1:40' })).toBeTruthy();
			await waitFor(() => expect(readProgressOutbox(localStorage, 'http-user:u1')).toEqual([]));
			expect(record).not.toHaveBeenCalled();
		});

		it('clears the unsaved position queue on sign out', async () => {
			vi.spyOn(transport, 'recordPosition').mockRejectedValue(new Error('offline'));
			vi.spyOn(transport, 'logout').mockResolvedValue(undefined);
			queued(42);
			renderApp('/course/c/c%2FOne', { catalog });
			await waitFor(() => expect(localStorage.getItem(outboxKey)).not.toBeNull());

			fireEvent.click(await screen.findByRole('button', { name: 'Account: admin' }));
			fireEvent.click(await screen.findByRole('menuitem', { name: 'Sign out' }));
			fireEvent.click(await screen.findByRole('button', { name: 'Sign out anyway' }));

			await waitFor(() => expect(localStorage.getItem(outboxKey)).toBeNull());
		});
	});

	describe('timestamp bookmarks', () => {
		const bookmark = { bookmarkId: 'b1', mediaId: 'one.mp4', positionSeconds: 30, label: 'Intro', createdAt: 1 };

		it('draws timeline markers and seeks from them', async () => {
			vi.spyOn(transport, 'listBookmarks').mockResolvedValue([bookmark]);
			renderApp('/course/c/c%2FOne', { catalog });
			const video = await screen.findByLabelText('Lesson player: One') as HTMLVideoElement;
			Object.defineProperty(video, 'duration', { configurable: true, value: 100 });
			fireEvent.loadedMetadata(video);
			fireEvent.durationChange(video);
			fireEvent.click(await screen.findByRole('button', { name: 'Jump to timestamp: Intro' }));
			expect(video.currentTime).toBe(30);
		});

		it('adds and deletes a bookmark with a label', async () => {
			setDeleteOwner('u1');
			const list = vi.spyOn(transport, 'listBookmarks').mockResolvedValue([]);
			const create = vi.spyOn(transport, 'createBookmark').mockImplementation(async (mediaId, positionSeconds, label) => {
				const created = { ...bookmark, mediaId, positionSeconds, label };
				list.mockResolvedValue([created]);
				return created;
			});
			const remove = vi.spyOn(transport, 'deleteBookmark').mockResolvedValue(undefined);
			renderApp('/course/c/c%2FOne', { catalog });
			fireEvent.change(await screen.findByLabelText('Timestamp name'), { target: { value: 'Intro' } });
			fireEvent.click(screen.getByRole('button', { name: /^Mark 0:00/ }));
			await waitFor(() => expect(create).toHaveBeenCalledWith('one.mp4', 0, 'Intro'));
			expect(await within(screen.getByRole('region', { name: /^Timestamps/ })).findByText('Intro')).toBeTruthy();
			fireEvent.click(screen.getByRole('button', { name: 'Delete timestamp: Intro' }));
			expect(remove).not.toHaveBeenCalled();
			expect(await screen.findByText('Timestamp deleted')).toBeTruthy();
			await act(async () => { await flushDeletes(); });
			await waitFor(() => expect(remove).toHaveBeenCalledWith('b1'));
			setDeleteOwner(null);
		});
	});

	it('advances to the next lesson on schedule even while the Pomodoro timer ticks every second', async () => {
		const { router } = renderApp('/course/c/c%2FOne', { catalog });
		await toggleAutoplay();
		vi.useFakeTimers();
		act(() => { startTimer(); });
		fireEvent.ended(screen.getByLabelText('Lesson player: One'));
		expect(screen.getByText('Starts in 5 s')).toBeTruthy();
		for (let step = 0; step < 20; step += 1) await act(async () => { vi.advanceTimersByTime(250); });
		act(() => { pauseTimer(); });
		vi.useRealTimers();
		expect(router.state.location.pathname).toBe('/course/c/c%2FTwo');
	});

	it('never carries a draft or a revealed flashcard into another lesson', async () => {
		vi.spyOn(transport, 'listFlashcards').mockImplementation(async (mediaId = 'one.mp4') => [{
			cardId: `card-${mediaId}`,
			mediaId,
			front: mediaId === 'one.mp4' ? 'Front 1' : 'Front 2',
			back: mediaId === 'one.mp4' ? 'Back 1' : 'Back 2',
			positionSeconds: null,
			intervalDays: 0,
			nextDue: 1,
			createdAt: 1,
			updatedAt: 1
		}]);
		renderApp('/course/c/c%2FOne', { catalog });
		fireEvent.click(await screen.findByRole('button', { name: 'New note' }));
		fireEvent.change(await screen.findByLabelText('Note at 0:00'), { target: { value: 'Draft from One' } });
		fireEvent.click(screen.getByRole('tab', { name: /Cards/ }));
		fireEvent.click(await screen.findByRole('button', { name: 'Review 1 due' }));
		fireEvent.click(await screen.findByRole('button', { name: 'Show answer' }));
		expect(screen.getByText('Back 1')).toBeTruthy();

		fireEvent.click(screen.getByRole('button', { name: /^Next:/ }));
		expect(await screen.findByRole('heading', { level: 1, name: 'Two' })).toBeTruthy();
		expect(await screen.findByText('Front 2')).toBeTruthy();
		expect(screen.queryByText('Back 2')).toBeNull();
		fireEvent.click(screen.getByRole('button', { name: 'Review 1 due' }));
		expect(screen.getByRole('button', { name: 'Show answer' })).toBeTruthy();
		expect(screen.queryByText('Back 2')).toBeNull();

		fireEvent.click(screen.getByRole('tab', { name: /Notes/ }));
		expect(screen.queryByDisplayValue('Draft from One')).toBeNull();
	});

	it('ignores player shortcuts while interacting inside the Player settings menu', async () => {
		const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
		renderApp('/course/c/c%2FOne', { catalog });
		const video = await screen.findByLabelText('Lesson player: One') as HTMLVideoElement;
		Object.defineProperty(video, 'volume', { value: 0.5, writable: true, configurable: true });
		Object.defineProperty(video, 'muted', { value: false, writable: true, configurable: true });

		fireEvent.click(screen.getByRole('button', { name: 'Player settings' }));
		const item = await screen.findByRole('menuitem', { name: 'Loop a section' });
		item.focus();
		for (const key of ['ArrowDown', 'ArrowRight', ' ', 'm']) {
			fireEvent.keyDown(item, { key });
		}
		expect(video.volume).toBe(0.5);
		expect(video.currentTime).toBe(0);
		expect(video.muted).toBe(false);
		expect(play).not.toHaveBeenCalled();
	});

	it('seeks when navigating to another ?t= timestamp on the lesson already open', async () => {
		const { router } = renderApp('/course/c/c%2FOne', { catalog });
		const video = await screen.findByLabelText('Lesson player: One') as HTMLVideoElement;
		Object.defineProperty(video, 'readyState', { value: 2, configurable: true });
		Object.defineProperty(video, 'duration', { value: 300, configurable: true });
		video.currentTime = 45;
		await act(() => router.navigate('/course/c/c%2FOne?t=120'));
		expect(video.currentTime).toBe(120);
		await act(() => router.navigate('/course/c/c%2FOne?t=0'));
		expect(video.currentTime).toBe(0);
	});

	it('hides transcoding options for remote courses even when server transcoding is enabled', async () => {
		vi.spyOn(transport, 'mediaCapabilities').mockResolvedValue({ transcoding: true });
		const remoteCatalog: Catalog = { ...catalog, nodes: [{ ...catalog.nodes[0], remote: true }] };
		const { client } = renderApp('/course/c/c%2FOne', { catalog: remoteCatalog });
		await screen.findByLabelText('Lesson player: One');
		await waitFor(() => expect(client.getQueryState(['media-capabilities'])?.status).toBe('success'));
		fireEvent.click(screen.getByRole('button', { name: 'Player settings' }));
		await screen.findByRole('menuitem', { name: 'Loop a section' });
		expect(screen.queryByRole('menuitem', { name: 'Play with transcoding' })).toBeNull();
	});

	it('renders a padded empty state with an action when the lesson is not found', async () => {
		renderApp('/course/c/c%2FMissing', { catalog });
		expect(await screen.findByRole('heading', { name: 'This lesson is not here any more' })).toBeTruthy();
		expect(screen.getByText('It may have been renamed or removed.')).toBeTruthy();
		const open = screen.getByRole('link', { name: 'Open the course' });
		expect(open.getAttribute('href')).toBe('/course/c');
	});

	it('wires TextReader with completion, favorite, untimed notes and cards for text lessons', async () => {
		const md: FileEntry = { name: 'notes.md', path: 'c/Read/notes.md', size: 120, mediaId: 'text-1', kind: 'material', availability: 'available' };
		const textCatalog: Catalog = { ...catalog, nodes: [{ ...catalog.nodes[0], children: [lesson('Read', [md])] }] };
		vi.spyOn(transport, 'readMediaSlice').mockResolvedValue({ bytes: new TextEncoder().encode('# Hello\nWorld'), total: 13 });
		renderApp('/course/c/c%2FRead', { catalog: textCatalog });
		expect(await screen.findByRole('article', { name: 'notes.md' })).toBeTruthy();
		expect(screen.getByRole('button', { name: 'Mark as completed' })).toBeTruthy();
		expect(screen.getByRole('button', { name: 'Favorite lesson' })).toBeTruthy();
		expect(screen.getByRole('tab', { name: /^Notes/ })).toBeTruthy();
		expect(screen.getByRole('tab', { name: /^Cards/ })).toBeTruthy();
		fireEvent.click(await screen.findByRole('button', { name: 'New note' }));
		expect(await screen.findByLabelText('Note text')).toBeTruthy();
		expect(screen.queryByRole('heading', { name: /^Timestamps/ })).toBeNull();
	});

	it('displays the next lesson title visibly on the Next button', async () => {
		renderApp('/course/c/c%2FOne', { catalog });
		const nextBtn = await screen.findByRole('button', { name: /^Next:/ });
		expect(nextBtn.textContent).toContain('Two');
		expect(nextBtn.querySelector('.sr-only')).toBeNull();
		expect(nextBtn.getAttribute('title')).toContain('Two');
		expect(nextBtn.getAttribute('aria-keyshortcuts')).toBe('Shift+N');
	});

	it('navigates between lessons with Shift+N and Shift+P, ignores inputs, and lists them in shortcuts dialog', async () => {
		renderApp('/course/c/c%2FOne', { catalog });
		const player = await screen.findByRole('group', { name: 'Media player' });

		// On first lesson, Shift+P is a no-op
		fireEvent.keyDown(player, { key: 'P', shiftKey: true });
		expect(screen.getByRole('heading', { level: 1, name: 'One' })).toBeTruthy();

		// Ignored inside an input
		const input = document.createElement('input');
		document.body.append(input);
		fireEvent.keyDown(input, { key: 'N', shiftKey: true });
		expect(screen.getByRole('heading', { level: 1, name: 'One' })).toBeTruthy();
		input.remove();

		// Listed in the shortcuts dialog
		fireEvent.keyDown(player, { key: '?', shiftKey: true });
		const dialog = await screen.findByRole('dialog', { name: 'Player shortcuts' });
		expect(dialog.textContent).toContain('Next lesson');
		expect(dialog.textContent).toContain('Previous lesson');
		fireEvent.keyDown(dialog, { key: 'Escape' });

		// Shift+N navigates to lesson Two
		fireEvent.keyDown(player, { key: 'N', shiftKey: true });
		expect(await screen.findByRole('heading', { level: 1, name: 'Two' })).toBeTruthy();

		// On last playable lesson, Shift+N is a no-op
		const playerTwo = await screen.findByRole('group', { name: 'Media player' });
		fireEvent.keyDown(playerTwo, { key: 'N', shiftKey: true });
		expect(screen.getByRole('heading', { level: 1, name: 'Two' })).toBeTruthy();

		// Shift+P navigates back to lesson One (works from outside the player too)
		fireEvent.keyDown(document.body, { key: 'P', shiftKey: true });
		expect(await screen.findByRole('heading', { level: 1, name: 'One' })).toBeTruthy();
	});

	it('pauses playback while typing a note and resumes on save or cancel if it was playing', async () => {
		vi.spyOn(transport, 'createNote').mockResolvedValue({ noteId: 'n1', mediaId: 'one.mp4', positionSeconds: 0, content: 'Hello', createdAt: 1, updatedAt: 1 });
		renderApp('/course/c/c%2FOne', { catalog });
		const video = await screen.findByLabelText('Lesson player: One') as HTMLVideoElement;
		let paused = false;
		Object.defineProperty(video, 'paused', { get: () => paused, configurable: true });
		const pauseSpy = vi.spyOn(video, 'pause').mockImplementation(() => { paused = true; });
		const playSpy = vi.spyOn(video, 'play').mockImplementation(async () => { paused = false; });

		fireEvent.click(screen.getByRole('button', { name: 'New note' }));
		const field = await screen.findByLabelText(/Note at/);
		fireEvent.change(field, { target: { value: 'Hello' } });
		expect(pauseSpy).toHaveBeenCalledTimes(1);
		expect(paused).toBe(true);

		// Closing the editor resumes playback because it was playing before typing
		fireEvent.click(screen.getByRole('button', { name: 'Close editor' }));
		expect(playSpy).toHaveBeenCalledTimes(1);
		expect(paused).toBe(false);

		// Typing again pauses, saving resumes
		fireEvent.click(screen.getByRole('button', { name: 'Continue draft' }));
		const field2 = await screen.findByLabelText(/Note at/);
		fireEvent.change(field2, { target: { value: 'Hello world' } });
		expect(pauseSpy).toHaveBeenCalledTimes(2);
		fireEvent.click(screen.getByRole('button', { name: 'Save note' }));
		await waitFor(() => expect(playSpy).toHaveBeenCalledTimes(2));
		expect(paused).toBe(false);
	});

	it('does not auto-resume if video was already paused', async () => {
		renderApp('/course/c/c%2FOne', { catalog });
		const video = await screen.findByLabelText('Lesson player: One') as HTMLVideoElement;
		let paused = true;
		Object.defineProperty(video, 'paused', { get: () => paused, configurable: true });
		const pauseSpy = vi.spyOn(video, 'pause').mockImplementation(() => { paused = true; });
		const playSpy = vi.spyOn(video, 'play').mockImplementation(async () => { paused = false; });

		fireEvent.click(screen.getByRole('button', { name: 'New note' }));
		fireEvent.change(await screen.findByLabelText(/Note at/), { target: { value: 'Paused note' } });
		expect(pauseSpy).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole('button', { name: 'Close editor' }));
		expect(playSpy).not.toHaveBeenCalled();
	});

	it('does not auto-pause when pauseWhileTypingNote setting is off', async () => {
		localStorage.setItem(playerPreferencesKey('http-user:u1'), JSON.stringify({ pauseWhileTypingNote: false }));
		renderApp('/course/c/c%2FOne', { catalog });
		const video = await screen.findByLabelText('Lesson player: One') as HTMLVideoElement;
		Object.defineProperty(video, 'paused', { get: () => false, configurable: true });
		const pauseSpy = vi.spyOn(video, 'pause').mockImplementation(() => undefined);
		const playSpy = vi.spyOn(video, 'play').mockImplementation(async () => undefined);
		fireEvent.click(screen.getByRole('button', { name: 'New note' }));
		fireEvent.change(await screen.findByLabelText(/Note at/), { target: { value: 'No pause' } });
		expect(pauseSpy).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole('button', { name: 'Close editor' }));
		expect(playSpy).not.toHaveBeenCalled();
	});

});
