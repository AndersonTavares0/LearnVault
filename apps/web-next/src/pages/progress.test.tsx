import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { transport, type Catalog, type CatalogNode, type RewardSummary } from '@/lib/transport';
import { renderApp } from '@/test/render-app';

const lesson = (id: string): CatalogNode => ({ title: id, path: `c/${id}`, role: 'lesson', files: [{ name: `${id}.mp4`, path: `c/${id}.mp4`, size: 1, mediaId: id, kind: 'media', availability: 'available' }], looseFiles: [], children: [] });
const catalog: Catalog = { complete: true, looseFiles: [], nodes: [{ title: 'Rust', path: 'c', role: 'course', courseId: 'rust', files: [], looseFiles: [], children: [lesson('a'), lesson('b')] }] };
const days = ['2026-11-09', '2026-11-10', '2026-11-11', '2026-11-12', '2026-11-13', '2026-11-14', '2026-11-15'].map((day, index) => ({ day, active: index === 0 }));
const rewards: RewardSummary = {
	xp: 150, completedLessons: 2, weeklyGoal: 3,
	missions: [{ id: 'lesson', progress: 1, target: 1, claimed: false }, { id: 'focus-two', progress: 0, target: 2, claimed: false }],
	study: { currentStreak: 1, longestStreak: 5, today: '2026-11-09', todayActive: true, atRisk: false, weekActiveDays: 1, completedLessons: 2, activeDaysYear: [], days }
};
const done = (mediaId: string) => ({ mediaId, completed: true, positionSeconds: 0, updatedAt: 1_794_200_000, recorded: true });

beforeEach(() => {
	vi.spyOn(transport, 'focusSummary').mockResolvedValue({ todayMinutes: 25, weekMinutes: 50, weekSessions: 2, totalMinutes: 50, totalSessions: 2, completionRate: 1, bestDay: null, days: [] });
	vi.spyOn(transport, 'listFocusSessions').mockResolvedValue([]);
});
afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

describe('progress', () => {
	it('shows the week, a finished course with its badge and the level', async () => {
		renderApp('/progress', { catalog, rewards, recent: [done('a'), done('b')] });
		const week = within(await screen.findByRole('region', { name: 'This week' }));
		expect(week.getByText('1 of 3 days')).toBeTruthy();
		expect(week.getByText(/2 more days to reach your weekly goal\. Streak: 1 day\./)).toBeTruthy();
		expect(screen.getByText('Lessons completed').nextElementSibling?.textContent).toBe('2');
		expect(within(week.getByRole('list', { name: 'Study days this week' })).getAllByRole('listitem')).toHaveLength(7);
		expect((await screen.findByText('50m')).parentElement?.textContent).toContain('of focus this week.');
		expect(within(await screen.findByRole('table', { name: 'Focus minutes by day', hidden: true })).getAllByRole('row')).toHaveLength(8);
		const earnedBadge = screen.getByText('First course finished').closest('li')!;
		expect(earnedBadge.textContent?.match(/earned/gi)).toHaveLength(1);
		expect(earnedBadge.className).toContain('bg-card');
		expect(earnedBadge.querySelector('svg')).toBeTruthy();
		const lockedBadge = screen.getByText('Three courses finished').closest('li')!;
		expect(lockedBadge.className).toContain('border-dashed');
		expect(lockedBadge.querySelector('svg')).toBeTruthy();
		expect(within(lockedBadge).getByText('Locked, 1 of 3')).toBeTruthy();
		expect(within(lockedBadge).getByText('1/3').getAttribute('aria-hidden')).toBe('true');
		expect(screen.getByText(/Level 2 · \S/)).toBeTruthy();
		expect(screen.getByRole('heading', { name: /^Badges, \d+ of \d+$/ })).toBeTruthy();
	});

	it('lists the courses under way with their progress, resume target, watch history link, focus ring, and study days heatmap', async () => {
		renderApp('/progress', { catalog, rewards, recent: [done('a')] });
		const courses = within(await screen.findByRole('region', { name: 'Courses' }));
		const courseLink = courses.getByRole('link', { name: 'Rust' });
		expect(courseLink.getAttribute('href')).toBe('/course/rust');
		expect(courseLink.className).toContain('focus-visible:ring-');
		expect(courses.getByRole('link', { name: 'Watch history' }).getAttribute('href')).toBe('/history');
		expect(courses.getByRole('link', { name: 'Resume' }).getAttribute('href')).toBe('/course/rust/c%2Fa');
		expect(courses.getByText('50% complete · 1 lesson left')).toBeTruthy();
		expect(courses.getByText('Courses in progress').nextElementSibling?.textContent).toBe('1');
		expect(courses.getByText('Courses completed').nextElementSibling?.textContent).toBe('0');
		const heatmapPanel = screen.getByRole('heading', { name: 'Study days' }).closest('section')?.parentElement;
		expect(heatmapPanel?.className).toContain("[&_[data-level='0']]:border-[var(--border-strong)]/60");
		expect(await screen.findByText('No focus time yet')).toBeTruthy();
		expect(screen.getByRole('link', { name: 'Start a focus session' })).toBeTruthy();
	});

	it('says so when no course is under way', async () => {
		renderApp('/progress', { catalog, rewards });
		expect(await screen.findByText(/No course under way/)).toBeTruthy();
	});

	it('offers to claim only a finished mission', async () => {
		const claim = vi.spyOn(transport, 'claimDailyMission').mockResolvedValue(true);
		renderApp('/progress', { catalog, rewards });
		const button = await screen.findByRole('button', { name: 'Claim 30 XP' });
		expect(screen.getAllByRole('button', { name: /^Claim/ })).toHaveLength(1);
		fireEvent.click(button);
		await waitFor(() => expect(claim).toHaveBeenCalledWith('lesson'));
	});

	it('labels the all-time total separately and updates the chart from session history', async () => {
		vi.spyOn(transport, 'focusSummary').mockResolvedValue({ todayMinutes: 25, weekMinutes: 50, weekSessions: 2, totalMinutes: 200, totalSessions: 8, completionRate: 1, bestDay: null, days: [] });
		vi.spyOn(transport, 'listFocusSessions').mockResolvedValue([
			{ id: 's1', kind: 'focus', plannedSeconds: 1500, actualSeconds: 1500, completed: true, startedAt: 1_794_000_000, endedAt: 1_794_001_500 }
		]);
		renderApp('/progress', { catalog, rewards });
		expect(await screen.findByText('Recent sessions')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'All time' }));
		expect(screen.getByText('3h 20m', { exact: true })).toBeTruthy();
		expect(screen.getByText('All-time focus')).toBeTruthy();
	});

	it('reports a focus summary failure instead of showing zero activity and can retry', async () => {
		const focus = vi.spyOn(transport, 'focusSummary')
			.mockRejectedValueOnce(new Error('focus unavailable'))
			.mockResolvedValue({ todayMinutes: 25, weekMinutes: 50, weekSessions: 2, totalMinutes: 50, totalSessions: 2, completionRate: 1, bestDay: null, days: [] });
		renderApp('/progress', { catalog, rewards });
		expect((await screen.findByRole('alert')).textContent).toContain('Focus statistics could not be loaded.');
		expect(screen.queryByText('0m of focus this week. Only the Pomodoro timer counts here.')).toBeNull();
		fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
		await waitFor(() => expect(focus).toHaveBeenCalledTimes(2));
		expect(await screen.findByText('50m')).toBeTruthy();
	});
});
