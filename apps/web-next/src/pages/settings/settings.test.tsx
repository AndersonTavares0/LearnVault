import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pomodoro, saveSettings } from '@/lib/pomodoro-store';
import { transport, type Catalog, type LocalUser } from '@/lib/transport';
import { admin, renderApp } from '@/test/render-app';
import { resolveTheme } from '@/lib/appearance';

const student = { userId: 'u2', username: 'ana', role: 'user', isAdmin: false, mustChangeCredentials: false };
const catalog: Catalog = { complete: true, looseFiles: [], nodes: [
	{ title: 'Rust', path: 'r', role: 'course', courseId: 'rust', files: [], looseFiles: [], children: [] },
	{ title: 'Go', path: 'g', role: 'course', courseId: 'go', files: [], looseFiles: [], children: [] }
] };
const users: LocalUser[] = [{ userId: 'u1', username: 'admin', isAdmin: true, createdAt: 1, canTranscribe: true, canUseAi: true, allowedCourseIds: null }];

beforeEach(() => {
	vi.spyOn(transport, 'checkUpdate').mockResolvedValue({ current: '0.9.0', enabled: true, available: false, latest: '0.9.0', releasedAt: null, url: null, changelog: null, checkedAt: null, error: null });
	vi.spyOn(transport, 'updateHistory').mockResolvedValue([]);
	vi.spyOn(transport, 'listUsers').mockResolvedValue(users);
	vi.spyOn(transport, 'listSessions').mockResolvedValue([]);
});
afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

describe('settings', () => {
	it('customizes the look at once and can put the default back', async () => {
		renderApp('/settings', { catalog });
		const accent = await screen.findByRole('group', { name: 'Accent color' });
		const dark = resolveTheme('system') === 'dark';
		fireEvent.click(within(accent).getByRole('button', { name: 'Plum' }));
		expect(document.documentElement.style.getPropertyValue('--brand')).toBe(dark ? '#C58BD0' : '#7A3B7B');
		fireEvent.click(within(screen.getByRole('group', { name: 'Corners' })).getByRole('button', { name: 'Round' }));
		expect(document.documentElement.dataset.radius).toBe('round');
		fireEvent.click(within(screen.getByRole('group', { name: 'Course content in a lesson' })).getByRole('button', { name: 'On the left' }));
		expect(document.documentElement.dataset.sidebar).toBe('left');
		fireEvent.click(screen.getByRole('switch', { name: 'Streak' }));
		expect(JSON.parse(localStorage.getItem('learnvault-appearance')!)).toMatchObject({ accent: '#7A3B7B', radius: 'round', sidebar: 'left', showStreak: false });
		fireEvent.click(screen.getByRole('button', { name: 'Reset to the default look' }));
		expect(document.documentElement.style.getPropertyValue('--brand')).toBe(dark ? '#E9EAEB' : '#2A2B2E');
		expect(document.documentElement.dataset.radius).toBe('soft');
	});

	it('changes the weekly goal and surfaces save or failure feedback', async () => {
		const goal = vi.spyOn(transport, 'setWeeklyGoal').mockResolvedValueOnce(5).mockRejectedValueOnce(new Error('Could not save weekly goal.'));
		renderApp('/settings#study', { catalog, rewards: { xp: 0, completedLessons: 0, weeklyGoal: 3, missions: [], study: { currentStreak: 0, longestStreak: 0, today: '2026-11-09', todayActive: false, atRisk: false, weekActiveDays: 0, completedLessons: 0, activeDaysYear: [], days: [] } } });
		expect(screen.getByRole('button', { name: 'Study habits' })).toBeTruthy();
		expect(await screen.findByText(/personal to your account/)).toBeTruthy();
		const group = await screen.findByRole('group', { name: 'Weekly goal, in study days' });
		expect(within(group).getByRole('button', { name: '3' }).getAttribute('aria-pressed')).toBe('true');
		fireEvent.click(within(group).getByRole('button', { name: '5' }));
		await waitFor(() => expect(goal).toHaveBeenCalledWith(5));
		expect(await screen.findByText('Weekly goal set to 5 study days.')).toBeTruthy();

		fireEvent.click(within(group).getByRole('button', { name: '6' }));
		expect((await within(document.getElementById('study')!).findByRole('alert')).textContent).toContain('Could not save weekly goal.');
	});

	it('saves the daily focus goal on blur or Enter without firing on intermediate keystrokes', async () => {
		const daily = vi.spyOn(transport, 'setDailyFocusGoal').mockResolvedValue(120);
		renderApp('/settings#study', { catalog, rewards: { xp: 0, completedLessons: 0, weeklyGoal: 3, dailyFocusMinutes: 50, missions: [], study: { currentStreak: 0, longestStreak: 0, today: '2026-11-09', todayActive: false, atRisk: false, weekActiveDays: 0, completedLessons: 0, activeDaysYear: [], days: [] } } });
		const input = (await screen.findByLabelText('Daily focus goal in minutes')) as HTMLInputElement;
		fireEvent.change(input, { target: { value: '12' } });
		expect(daily).not.toHaveBeenCalled();
		fireEvent.change(input, { target: { value: '120' } });
		expect(daily).not.toHaveBeenCalled();
		fireEvent.blur(input);
		await waitFor(() => expect(daily).toHaveBeenCalledTimes(1));
		expect(daily).toHaveBeenCalledWith(120);
	});

	it('sends a return to the old daily focus goal while a previous save is still pending', async () => {
		let resolveFirst!: (value: number) => void;
		const daily = vi.spyOn(transport, 'setDailyFocusGoal')
			.mockImplementationOnce(() => new Promise((resolve) => { resolveFirst = resolve; }))
			.mockResolvedValueOnce(50);
		renderApp('/settings#study', { catalog, rewards: { xp: 0, completedLessons: 0, weeklyGoal: 3, dailyFocusMinutes: 50, missions: [], study: { currentStreak: 0, longestStreak: 0, today: '2026-11-09', todayActive: false, atRisk: false, weekActiveDays: 0, completedLessons: 0, activeDaysYear: [], days: [] } } });
		const input = (await screen.findByLabelText('Daily focus goal in minutes')) as HTMLInputElement;
		fireEvent.change(input, { target: { value: '12' } });
		fireEvent.keyDown(input, { key: 'Enter' });
		fireEvent.change(input, { target: { value: '50' } });
		fireEvent.blur(input);
		await waitFor(() => expect(resolveFirst).toBeTypeOf('function'));
		resolveFirst(12);
		await waitFor(() => expect(daily).toHaveBeenCalledTimes(2));
		expect(daily).toHaveBeenNthCalledWith(1, 12);
		expect(daily).toHaveBeenNthCalledWith(2, 50);
	});


	it('shows admin sections only to administrators', async () => {
		renderApp('/settings#profile', { catalog, user: student });
		expect(await screen.findByRole('heading', { name: 'Profile' })).toBeTruthy();
		expect(screen.queryByRole('button', { name: 'Backup' })).toBeNull();
		expect(screen.queryByRole('button', { name: 'Updates' })).toBeNull();
		expect(screen.queryByRole('heading', { name: 'Accounts and course access' })).toBeNull();
		expect(screen.queryByRole('heading', { name: 'Backup' })).toBeNull();
		expect(screen.queryByRole('heading', { name: 'Updates' })).toBeNull();
		cleanup();
		renderApp('/settings#users', { catalog, user: admin });
		expect(await screen.findByRole('heading', { name: 'Accounts and course access' })).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Backup' }));
		expect(screen.getByRole('link', { name: /Download backup/ }).getAttribute('href')).toBe('/api/admin/backup');
		fireEvent.click(screen.getByRole('button', { name: 'Updates' }));
		expect(await screen.findByText('You are using the latest version.')).toBeTruthy();
	});

	it('stacks every section on one page and scrolls to the one picked in the nav or the link', async () => {
		const scroll = vi.fn();
		Element.prototype.scrollIntoView = scroll;
		renderApp('/settings#updates', { catalog, user: admin });
		for (const name of ['Appearance', 'Profile', 'Updates', 'Accounts and course access', 'Backup']) expect(await screen.findByRole('heading', { name })).toBeTruthy();
		// The link's hash scrolls to that section on arrival.
		await waitFor(() => expect(scroll.mock.contexts.some((el) => (el as HTMLElement).id === 'updates')).toBe(true));
		fireEvent.click(screen.getByRole('button', { name: 'Backup' }));
		expect(scroll.mock.contexts.at(-1)).toBe(document.getElementById('backup'));
		expect(screen.getByRole('button', { name: 'Backup' }).getAttribute('aria-current')).toBe('page');
		delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
	});

	it('puts administration first', async () => {
		renderApp('/settings', { catalog, user: admin });
		await screen.findByRole('heading', { name: 'Accounts and course access' });
		const ids = [...document.querySelectorAll('#main section[id]')].map((section) => section.id);
		expect(ids.slice(0, 4)).toEqual(['users', 'sources', 'backup', 'appearance']);
	});

	it('falls back to Appearance for a section the account cannot access', async () => {
		renderApp('/settings#users', { catalog, user: student });
		expect(await screen.findByRole('heading', { name: 'Appearance' })).toBeTruthy();
		expect(screen.queryByRole('heading', { name: 'Accounts and course access' })).toBeNull();
	});

	it('rejects a short new password before sending it', async () => {
		const update = vi.spyOn(transport, 'updateCredentials');
		renderApp('/settings#profile', { catalog, user: student });
		fireEvent.change(await screen.findByLabelText('New password', { selector: 'input' }), { target: { value: 'short' } });
		expect(screen.getByText(/Use at least 12 characters/).className).toContain('text-destructive');
		expect((screen.getByRole('button', { name: 'Update credentials' }) as HTMLButtonElement).disabled).toBe(true);
		expect(update).not.toHaveBeenCalled();
	});

	it('grants and revokes the subtitle permission for a student account only', async () => {
		const studentUser: LocalUser = { userId: 'u2', username: 'ana', isAdmin: false, createdAt: 2, canTranscribe: false, canUseAi: false, allowedCourseIds: null };
		vi.mocked(transport.listUsers!).mockResolvedValue([...users, studentUser]);
		const update = vi.spyOn(transport, 'updateUser').mockResolvedValue({ ...studentUser, canTranscribe: true });
		const access = vi.spyOn(transport, 'setUserCourseAccess').mockResolvedValue(null);
		renderApp('/settings#users', { catalog, user: admin });
		const edit = await screen.findByRole('button', { name: 'Edit ana' });
		expect(screen.queryByRole('checkbox', { name: 'Generate subtitles' })).toBeNull();
		fireEvent.click(edit);
		const permission = screen.getByRole('checkbox', { name: 'Generate subtitles' }) as HTMLInputElement;
		expect(permission.checked).toBe(false);
		fireEvent.click(permission);
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		await waitFor(() => expect(update).toHaveBeenCalledWith('u2', { canTranscribe: true }));
		expect(access).toHaveBeenCalledWith('u2', null);
	});

	it('keeps the subtitle permission checkbox in step with a refetched account', async () => {
		const studentUser: LocalUser = { userId: 'u2', username: 'ana', isAdmin: false, createdAt: 2, canTranscribe: false, canUseAi: false, allowedCourseIds: null };
		vi.mocked(transport.listUsers!).mockResolvedValue([...users, studentUser]);
		const { client } = renderApp('/settings#users', { catalog, user: admin });
		fireEvent.click(await screen.findByRole('button', { name: 'Edit ana' }));
		const permission = screen.getByRole('checkbox', { name: 'Generate subtitles' }) as HTMLInputElement;
		expect(permission.checked).toBe(false);
		vi.mocked(transport.listUsers!).mockResolvedValue([...users, { ...studentUser, canTranscribe: true }]);
		await act(async () => { await client.invalidateQueries({ queryKey: ['admin-users'] }); });
		await waitFor(() => expect(permission.checked).toBe(true));
	});

	it('creates accounts with no course access by default', async () => {
		const create = vi.spyOn(transport, 'createUser').mockResolvedValue({ userId: 'u3', username: 'bia', isAdmin: false, createdAt: 2, canTranscribe: false, canUseAi: false, allowedCourseIds: [] });
		renderApp('/settings#users', { catalog, user: admin });
		expect(screen.queryByRole('heading', { name: 'New account' })).toBeNull();
		fireEvent.click(await screen.findByRole('button', { name: 'Invite person' }));
		const form = (await screen.findByRole('heading', { name: 'New account' })).closest('form')!;
		expect((within(form).getByRole('checkbox', { name: /All courses/ }) as HTMLInputElement).checked).toBe(false);
		fireEvent.change(within(form).getByLabelText('Username'), { target: { value: 'bia' } });
		fireEvent.change(within(form).getByLabelText('Password (12+ characters)', { selector: 'input' }), { target: { value: 'a long passphrase' } });
		fireEvent.click(within(form).getByRole('checkbox', { name: 'Go' }));
		fireEvent.click(within(form).getByRole('button', { name: 'Create account' }));
		await waitFor(() => expect(create).toHaveBeenCalledWith('bia', 'a long passphrase', ['go']));
	});

	it('grants a student the use of AI with the account form', async () => {
		const bia: LocalUser = { userId: 'u3', username: 'bia', isAdmin: false, createdAt: 2, canTranscribe: false, canUseAi: false, allowedCourseIds: [] };
		vi.spyOn(transport, 'listUsers').mockResolvedValue([...users, bia]);
		vi.spyOn(transport, 'setUserCourseAccess').mockResolvedValue([]);
		const update = vi.spyOn(transport, 'updateUser').mockResolvedValue({ ...bia, canUseAi: true });
		renderApp('/settings#users', { catalog, user: admin });
		fireEvent.click(await screen.findByRole('button', { name: 'Edit bia' }));
		const allowed = screen.getByRole('checkbox', { name: 'Use AI' }) as HTMLInputElement;
		expect(allowed.checked).toBe(false);
		fireEvent.click(allowed);
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		await waitFor(() => expect(update).toHaveBeenCalledWith('u3', { canUseAi: true }));
		// Administrators always have it, so their form offers no choice.
		fireEvent.click(screen.getByRole('button', { name: 'Edit bia' }));
		fireEvent.click(screen.getByRole('button', { name: 'Edit admin' }));
		expect(screen.queryByRole('checkbox', { name: 'Use AI' })).toBeNull();
	});

	it('keeps the AI permission checkbox in step with a refetched account', async () => {
		const bia: LocalUser = { userId: 'u3', username: 'bia', isAdmin: false, createdAt: 2, canTranscribe: false, canUseAi: false, allowedCourseIds: [] };
		vi.mocked(transport.listUsers!).mockResolvedValue([...users, bia]);
		const { client } = renderApp('/settings#users', { catalog, user: admin });
		fireEvent.click(await screen.findByRole('button', { name: 'Edit bia' }));
		const allowed = screen.getByRole('checkbox', { name: 'Use AI' }) as HTMLInputElement;
		expect(allowed.checked).toBe(false);
		vi.mocked(transport.listUsers!).mockResolvedValue([...users, { ...bia, canUseAi: true }]);
		await act(async () => { await client.invalidateQueries({ queryKey: ['admin-users'] }); });
		await waitFor(() => expect(allowed.checked).toBe(true));
	});

	it('saves Pomodoro durations on blur and reports when storage refuses the write', async () => {
		renderApp('/settings#focus', { catalog, user: student });
		const input = await screen.findByLabelText('Focus (minutes)');
		fireEvent.change(input, { target: { value: '5' } });
		expect(pomodoro.get().settings.focusMinutes).not.toBe(5);
		fireEvent.change(input, { target: { value: '45' } });
		fireEvent.blur(input);
		expect(pomodoro.get().settings.focusMinutes).toBe(45);
		expect(await screen.findByText('Saved')).toBeTruthy();

		const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
		try {
			fireEvent.change(input, { target: { value: '50' } });
			fireEvent.blur(input);
			expect((await within(document.getElementById('focus')!).findByRole('alert')).textContent).toContain('Could not save.');
			expect(within(document.getElementById('focus')!).queryByText('Saved')).toBeNull();
		} finally {
			setItem.mockRestore();
		}
	});

	it('lets a cleared Pomodoro field be retyped without a leading zero', async () => {
		renderApp('/settings#focus', { catalog, user: student });
		const input = await screen.findByLabelText('Focus (minutes)') as HTMLInputElement;
		fireEvent.change(input, { target: { value: '' } });
		expect(input.value).toBe('');
		expect(input.getAttribute('aria-invalid')).toBe('true');
		fireEvent.change(input, { target: { value: '30' } });
		fireEvent.blur(input);
		expect(input.value).toBe('30');
		expect(pomodoro.get().settings.focusMinutes).toBe(30);
	});

	it('does not overwrite external Pomodoro changes on blur, pagehide, or unmount', async () => {
		saveSettings({ ...pomodoro.get().settings, focusMinutes: 25, shortMinutes: 5 });
		renderApp('/settings#focus', { catalog, user: student });
		const focusInput = (await screen.findByLabelText('Focus (minutes)')) as HTMLInputElement;
		const shortInput = screen.getByLabelText('Short break (minutes)') as HTMLInputElement;
		expect(focusInput.value).toBe('25');

		// Change settings elsewhere (e.g. topbar focus menu or another tab).
		act(() => { saveSettings({ ...pomodoro.get().settings, focusMinutes: 50, shortMinutes: 10 }); });
		expect(focusInput.value).toBe('50');
		expect(shortInput.value).toBe('10');

		// Focusing and blurring an untouched field must not restore the old value.
		fireEvent.focus(focusInput);
		fireEvent.blur(focusInput);
		expect(pomodoro.get().settings.focusMinutes).toBe(50);

		// pagehide and unmount must not overwrite untouched settings.
		window.dispatchEvent(new Event('pagehide'));
		cleanup();
		expect(pomodoro.get().settings.focusMinutes).toBe(50);
		expect(pomodoro.get().settings.shortMinutes).toBe(10);
	});
});

describe('course covers', () => {
	it('offers cover actions in the course admin menu', async () => {
		// Course management moved from the course page to its library card.
		renderApp('/library', { catalog: { ...catalog, nodes: [{ ...catalog.nodes[0], coverVersion: 3 }] } });
		fireEvent.click(await screen.findByRole('button', { name: 'Manage Rust' }));
		expect(await screen.findByRole('menuitem', { name: 'Change cover' })).toBeTruthy();
		expect(screen.getByRole('menuitem', { name: 'Remove cover' })).toBeTruthy();
	});
});
