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
	vi.spyOn(transport, 'focusSummary').mockResolvedValue({ todayMinutes: 25, weekMinutes: 50, weekSessions: 2, totalMinutes: 50, totalSessions: 2, completionRate: 1, bestDay: null, days: [{ day: '2026-11-09', minutes: 50, sessions: 2 }] });
	vi.spyOn(transport, 'listFocusSessions').mockResolvedValue([]);
});
afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

describe('progress', () => {
	it('shows the week, a finished course with its badge and the level', async () => {
		renderApp('/progress', { catalog, rewards, recent: [done('a'), done('b')] });
		const summary = within(await screen.findByRole('region', { name: 'Summary' }));
		expect(summary.getByText('1 of 3 days')).toBeTruthy();
		expect(summary.getByText('2 to go · streak 1 day, best 5')).toBeTruthy();
		expect(summary.getByText('Lessons finished').nextElementSibling?.textContent).toBe('2');
		expect(summary.getByText('Cards reviewed')).toBeTruthy();
		expect(screen.getByText('Week of Nov 9 to Nov 15')).toBeTruthy();
		expect(within(await screen.findByRole('list', { name: 'Study days this week' })).getAllByRole('listitem')).toHaveLength(7);
		expect(await screen.findAllByText('50 min')).not.toHaveLength(0);
		expect(within(await screen.findByRole('table', { name: 'Focus minutes by day', hidden: true })).getAllByRole('row')).toHaveLength(8);
		const earnedBadge = screen.getByText('First course finished').closest('li')!;
		expect(earnedBadge.textContent?.match(/earned/gi)).toHaveLength(1);
		expect(earnedBadge.className).toContain('bg-brand-tint');
		expect(earnedBadge.querySelector('svg')).toBeTruthy();
		const lockedBadge = screen.getByText('Three courses finished').closest('li')!;
		expect(lockedBadge.className).toContain('border-dashed');
		expect(lockedBadge.querySelector('svg')).toBeTruthy();
		expect(within(lockedBadge).getByText('Locked, 1 of 3')).toBeTruthy();
		expect(within(lockedBadge).getByText('1/3').getAttribute('aria-hidden')).toBe('true');
		expect(screen.getByRole('heading', { name: /^Level 2 · \S/ })).toBeTruthy();
		expect(screen.getByRole('heading', { name: /^Badges, \d+ of \d+$/ })).toBeTruthy();
	});

	it('shows a message instead of an empty chart, and no focus time as "0 min"', async () => {
		vi.spyOn(transport, 'focusSummary').mockResolvedValue({ todayMinutes: 0, weekMinutes: 0, weekSessions: 0, totalMinutes: 0, totalSessions: 0, completionRate: 0, bestDay: null, days: [] });
		renderApp('/progress', { catalog, rewards, recent: [{ ...done('a'), completed: false, positionSeconds: 90 }] });
		expect(await screen.findByText('No focus time yet')).toBeTruthy();
		expect(screen.getByRole('link', { name: 'Start a focus session' }).getAttribute('href')).toBe('/course/rust/c%2Fa');
		expect(screen.queryByRole('table', { name: 'Focus minutes by day', hidden: true })).toBeNull();
		expect(screen.getByText('0 min')).toBeTruthy();
	});

	it('waits for the first activity before showing study days, missions, level and badges', async () => {
		const fresh: RewardSummary = { ...rewards, xp: 0, completedLessons: 0, missions: rewards.missions.map((mission) => ({ ...mission, progress: 0 })), study: { ...rewards.study, currentStreak: 0, longestStreak: 0, weekActiveDays: 0, activeDaysYear: [] } };
		renderApp('/progress', { catalog, rewards: fresh });
		expect(await screen.findByRole('heading', { name: 'Weekly goal' })).toBeTruthy();
		expect(screen.getByRole('heading', { name: 'Watch history' })).toBeTruthy();
		for (const name of ['Study days', 'Today’s missions', /^Level/]) expect(screen.queryByRole('heading', { name })).toBeNull();
	});

	it('keeps the watch history when the rewards cannot be loaded', async () => {
		vi.spyOn(transport, 'rewardSummary').mockRejectedValue(new Error('offline'));
		renderApp('/progress', { catalog, recent: [done('a')] });
		expect(await screen.findByRole('list', { name: 'Watched lessons' })).toBeTruthy();
	});

	it('lists the courses under way in a compact table and the study days heatmap', async () => {
		renderApp('/progress', { catalog, rewards, recent: [done('a')] });
		const courses = within(await screen.findByRole('region', { name: 'Courses' }));
		const courseLink = courses.getByRole('link', { name: 'Rust' });
		expect(courseLink.getAttribute('href')).toBe('/course/rust');
		expect(courseLink.className).toContain('focus-visible:ring-');
		const row = courses.getByRole('row', { name: /Rust/ });
		expect(row.textContent).toContain('50%');
		expect(courses.getByRole('columnheader', { name: /Course/ })).toBeTruthy();
		expect(courses.getByText('1 in progress · 0 completed')).toBeTruthy();
		expect(screen.getByRole('heading', { name: 'Study days' })).toBeTruthy();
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

	it('shows the all-time total beside the period and switches the chart to months', async () => {
		vi.spyOn(transport, 'focusSummary').mockResolvedValue({ todayMinutes: 25, weekMinutes: 50, weekSessions: 2, totalMinutes: 200, totalSessions: 8, completionRate: 1, bestDay: null, days: [{ day: '2026-11-09', minutes: 50, sessions: 2 }] });
		vi.spyOn(transport, 'listFocusSessions').mockResolvedValue([
			{ id: 's1', kind: 'focus', plannedSeconds: 1500, actualSeconds: 1500, completed: true, startedAt: 1_794_000_000, endedAt: 1_794_001_500 }
		]);
		renderApp('/progress', { catalog, rewards });
		expect(await screen.findByText('Recent sessions')).toBeTruthy();
		expect(await screen.findByText('3 h 20 min in total')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Year' }));
		expect(screen.getByText('Last 12 months')).toBeTruthy();
		expect(screen.getByRole('table', { name: 'Focus minutes by month', hidden: true })).toBeTruthy();
	});

	it('uses singular card count when there is one card', async () => {
		vi.spyOn(transport, 'listFlashcards').mockResolvedValue([
			{ cardId: 'c1', mediaId: 'a', positionSeconds: null, front: 'Q', back: 'A', intervalDays: 1, nextDue: Math.floor(Date.now() / 1000) + 86400, lapses: 0, suspended: false, createdAt: 1, updatedAt: 1 }
		]);
		renderApp('/progress', { catalog, rewards });
		expect(await screen.findByText('1 card, 0 due')).toBeTruthy();
	});

	it('reports a focus summary failure instead of showing zero activity and can retry', async () => {
		const focus = vi.spyOn(transport, 'focusSummary')
			.mockRejectedValueOnce(new Error('focus unavailable'))
			.mockResolvedValue({ todayMinutes: 25, weekMinutes: 50, weekSessions: 2, totalMinutes: 50, totalSessions: 2, completionRate: 1, bestDay: null, days: [{ day: '2026-11-09', minutes: 50, sessions: 2 }] });
		renderApp('/progress', { catalog, rewards });
		expect((await screen.findByRole('alert')).textContent).toContain('Focus statistics could not be loaded.');
				fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
		await waitFor(() => expect(focus).toHaveBeenCalledTimes(2));
		expect(await screen.findAllByText('50 min')).not.toHaveLength(0);
	});
});
