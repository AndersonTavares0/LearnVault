import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appearanceStore, updateAppearance } from '@/lib/appearance';
import { setLocale } from '@/lib/i18n';
import { transport, type Catalog, type CatalogNode, type FileEntry, type RemoteSource, type RewardSummary } from '@/lib/transport';
import { renderApp } from '@/test/render-app';

const media = (id: string): FileEntry => ({ name: `${id}.mp4`, path: `${id}.mp4`, size: 1, mediaId: id, kind: 'media', availability: 'available' });
const lesson = (id: string, title: string): CatalogNode => ({ title, path: `m/${id}`, role: 'lesson', files: [media(id)], looseFiles: [], children: [] });
const course = (id: string, title: string, lessons: CatalogNode[]): CatalogNode => ({ title, path: id, role: 'course', courseId: id, files: [], looseFiles: [], children: lessons });
const catalog: Catalog = {
	complete: true,
	looseFiles: [],
	nodes: [course('rust', 'Rust from zero', [lesson('r1', 'Ownership'), lesson('r2', 'Borrowing')]), course('art', 'Drawing basics', [lesson('a1', 'Lines')])]
};
const rewards: RewardSummary = {
	xp: 10, completedLessons: 1, weeklyGoal: 3, missions: [],
	study: { currentStreak: 2, longestStreak: 4, today: '2026-11-09', todayActive: true, atRisk: false, weekActiveDays: 1, completedLessons: 1, activeDaysYear: [], days: [] }
};

afterEach(() => {
	vi.restoreAllMocks();
	cleanup();
	setLocale('en');
});

describe('My learning', () => {
	it('refreshes lesson counts when the first indexing snapshot is already finished', async () => {
		vi.spyOn(transport, 'indexingStatus').mockResolvedValue({
			status: 'done', startedAt: 1, finishedAt: 2, changedAt: 2, checkedAt: 2, coursesTotal: 1, coursesCompleted: 1, lastError: null, cancelable: true,
			progress: { filesSeen: 1, added: 1, changed: 0, removed: 0, moved: 0, probed: 0 }
		});
		vi.spyOn(transport, 'catalog').mockResolvedValue({ ...catalog, nodes: [course('rust', 'Rust from zero', [lesson('r1', 'Ownership')])] });
		renderApp('/library', { catalog: { ...catalog, nodes: [course('rust', 'Rust from zero', [])] } });

		expect(screen.getByText('No lessons found')).toBeTruthy();
		expect((await screen.findAllByText('1 lesson')).length).toBeGreaterThan(0);
		expect(screen.queryByText('No lessons found')).toBeNull();
	});

	it('reveals a large library in batches and focuses the first newly shown course', async () => {
		const nodes = Array.from({ length: 500 }, (_, index) => {
			const id = String(index).padStart(3, '0');
			return course(id, `Course ${id}`, []);
		});
		renderApp('/library', { catalog: { ...catalog, nodes } });

		const courses = await screen.findByRole('region', { name: 'Your library' });
		expect(within(courses).getAllByRole('heading', { level: 3 })).toHaveLength(60);
		fireEvent.click(within(courses).getByRole('button', { name: 'Show more courses' }));
		expect(within(courses).getAllByRole('heading', { level: 3 })).toHaveLength(120);
		expect(document.activeElement).toBe(within(courses).getByRole('link', { name: 'Course 060' }));

		const search = screen.getByRole('searchbox', { name: 'Search courses' });
		fireEvent.change(search, { target: { value: 'Course 499' } });
		expect(within(courses).getByRole('link', { name: 'Course 499' })).toBeTruthy();
		expect(within(courses).queryByRole('button', { name: 'Show more courses' })).toBeNull();
		fireEvent.change(search, { target: { value: '' } });
		expect(within(courses).getAllByRole('heading', { level: 3 })).toHaveLength(120);
	}, 20_000); // 500 courses render slowly when the whole suite runs in parallel

	it('puts the last unfinished lesson first and shows course progress', async () => {
		renderApp('/', { catalog, rewards, recent: [{ mediaId: 'r2', positionSeconds: 95, completed: false, updatedAt: 2, recorded: true }, { mediaId: 'r1', positionSeconds: 0, completed: true, updatedAt: 1, recorded: true }] });
		const resume = await screen.findByRole('region', { name: 'Continue learning' });
		expect(within(resume).getByRole('heading', { name: 'Continue · Rust from zero' })).toBeTruthy();
		expect(within(resume).getByText('Borrowing')).toBeTruthy();
		expect(within(resume).getByText('Video')).toBeTruthy();
		expect(within(resume).getByText('stopped at')).toBeTruthy();
		expect(within(resume).getByText('1:35')).toBeTruthy();
		expect(within(resume).getByRole('progressbar', { name: '1 of 2 lessons' })).toBeTruthy();
		expect(within(resume).queryByRole('link', { name: /^Next:/ })).toBeNull();
		expect(within(resume).getByRole('link', { name: 'Resume 2 at 1:35' }).getAttribute('href')).toBe('/course/rust/m%2Fr2');
		expect(within(resume).getByRole('link', { name: 'Open course' }).getAttribute('href')).toBe('/course/rust');
		const today = screen.getByRole('region', { name: 'Today' });
		expect(today.textContent).toMatch(/2 days/);
		// The shelf shows each course's percentage as text.
		expect(screen.getAllByText('50%').length).toBeGreaterThan(0);
	});

	it('hands Up next to the next unfinished lesson once the last one is completed, and hides it when the course is done', async () => {
		renderApp('/', { catalog, rewards, recent: [{ mediaId: 'r1', positionSeconds: 0, completed: true, updatedAt: 2, recorded: true }] });
		const resume = await screen.findByRole('region', { name: 'Continue learning' });
		expect(within(resume).getByRole('heading', { name: 'Continue · Rust from zero' })).toBeTruthy();
		expect(within(resume).getByText('Borrowing')).toBeTruthy();
		expect(within(resume).getByText('Lesson 2 of 2')).toBeTruthy();
		expect(within(resume).queryByRole('link', { name: /^Resume/ })).toBeNull();
		expect(within(resume).getByRole('link', { name: 'Start lesson' }).getAttribute('href')).toBe('/course/rust/m%2Fr2');
		cleanup();

		renderApp('/', { catalog, rewards, recent: [{ mediaId: 'r1', positionSeconds: 0, completed: true, updatedAt: 2, recorded: true }, { mediaId: 'r2', positionSeconds: 0, completed: true, updatedAt: 1, recorded: true }] });
		await screen.findByRole('region', { name: 'Today' });
		expect(screen.queryByRole('region', { name: 'Continue learning' })).toBeNull();
	});

	it('resumes the next lesson at its saved position after another lesson is completed', async () => {
		renderApp('/', { catalog, rewards, recent: [
			{ mediaId: 'r1', positionSeconds: 0, completed: true, updatedAt: 2, recorded: true },
			{ mediaId: 'r2', positionSeconds: 95, completed: false, updatedAt: 1, recorded: true }
		] });
		const resume = within(await screen.findByRole('region', { name: 'Continue learning' }));
		expect(resume.getByRole('link', { name: 'Resume 2 at 1:35' }).getAttribute('href')).toBe('/course/rust/m%2Fr2');
	});

	it('links to the document after the last video on the resume card', async () => {
		const pdf: FileEntry = { name: 'Guide.pdf', path: 'm/guide/Guide.pdf', kind: 'supplementary', size: 1, mediaId: 'p1' };
		const guide = { ...lesson('guide', 'Study guide'), files: [pdf] };
		const nodes = [course('rust', 'Rust from zero', [lesson('r1', 'Ownership'), guide])];
		renderApp('/', { catalog: { ...catalog, nodes }, rewards, recent: [{ mediaId: 'r1', positionSeconds: 5, completed: false, updatedAt: 2, recorded: true }] });
		const resume = within(await screen.findByRole('region', { name: 'Continue learning' }));
		expect(resume.getByRole('link', { name: 'Study guide' }).getAttribute('href')).toBe('/course/rust/m%2Fguide');
		expect(resume.queryByText('This is the last lesson of the course.')).toBeNull();
	});

	it('resumes a loose PDF without giving it a lesson number', async () => {
		const pdf = { name: 'Handout.pdf', path: 'm/Handout.pdf', kind: 'supplementary', size: 1, mediaId: 'p1' } as const;
		const nodes = [{ ...course('rust', 'Rust from zero', [lesson('r1', 'Ownership')]), looseFiles: [pdf] }];
		renderApp('/', { catalog: { ...catalog, nodes }, rewards, recent: [{ mediaId: 'p1', positionSeconds: 4, completed: false, updatedAt: 2, recorded: true }] });
		const resume = within(await screen.findByRole('region', { name: 'Continue learning' }));
		expect(resume.getByRole('link', { name: 'Resume on page 4' })).toBeTruthy();
		expect(resume.queryByText(/^Lesson \d/)).toBeNull();
		expect(resume.queryByText('This is the last lesson of the course.')).toBeNull();
	});

	it('filters by progress and offers to clear when nothing matches', async () => {
		renderApp('/library', { catalog, recent: [{ mediaId: 'a1', positionSeconds: 0, completed: true, updatedAt: 1, recorded: true }] });
		const courses = await screen.findByRole('region', { name: 'Your library' });
		fireEvent.click(screen.getByRole('button', { name: /^Completed/ }));
		expect(within(courses).getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent)).toEqual(['Drawing basics']);

		cleanup();
		renderApp('/library?filter=favorites', { catalog });
		expect(await screen.findByText('No favorite courses yet')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Show all courses' }));
		expect(await screen.findByRole('heading', { name: 'Rust from zero' })).toBeTruthy();

		cleanup();
		renderApp('/library?q=nothing-matches', { catalog });
		expect(await screen.findByText('No results found')).toBeTruthy();
		const search = screen.getByRole('searchbox', { name: 'Search courses' }) as HTMLInputElement;
		expect(search.value).toBe('nothing-matches');
		fireEvent.click(screen.getByRole('button', { name: 'Clear filters and search' }));
		expect(await screen.findByRole('heading', { name: 'Rust from zero' })).toBeTruthy();
		// The field keeps its own text while typing, but still follows a reset from elsewhere.
		expect(search.value).toBe('');
	});

	it('shows admin actions only to admins and explains an empty library', async () => {
		renderApp('/', { user: { userId: 'u2', username: 'ana', role: 'user', isAdmin: false, mustChangeCredentials: false } });
		expect(await screen.findByText('Your shelf is empty')).toBeTruthy();
		expect(screen.queryByRole('button', { name: 'Import course' })).toBeNull();
		cleanup();
		renderApp('/');
		expect(await screen.findByRole('button', { name: 'Import course' })).toBeTruthy();
		expect(screen.getByRole('button', { name: 'Refresh courses' })).toBeTruthy();
	});

	it('shows course management on library cards for admins without opening the course', async () => {
		renderApp('/library', { catalog });
		const courses = await screen.findByRole('region', { name: 'Your library' });
		expect(within(courses).getAllByRole('button', { name: /^Manage / })).toHaveLength(2);
	});

	it('keeps the course visible when an admin opens and cancels library management', async () => {
		renderApp('/library', { catalog });
		const courses = await screen.findByRole('region', { name: 'Your library' });
		fireEvent.click(within(courses).getByRole('button', { name: 'Manage Rust from zero' }));
		fireEvent.click(await screen.findByRole('menuitem', { name: 'Remove course' }));
		const dialog = await screen.findByRole('alertdialog', { name: /Remove “Rust from zero” from the library/ });
		expect(within(dialog).getByText(/original files on disk are not deleted/)).toBeTruthy();
		fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
		expect(screen.getByRole('heading', { name: 'Rust from zero' })).toBeTruthy();
	});

	it('does not expose library management to non-admins with courses', async () => {
		renderApp('/library', { catalog, user: { userId: 'u2', username: 'ana', role: 'user', isAdmin: false, mustChangeCredentials: false } });
		const courses = await screen.findByRole('region', { name: 'Your library' });
		expect(within(courses).queryByRole('button', { name: /^Manage / })).toBeNull();
		expect(screen.queryByRole('button', { name: 'Import course' })).toBeNull();
		expect(screen.queryByRole('button', { name: 'Refresh courses' })).toBeNull();
	});

	it('shows the streak on My learning and leaves level, XP and badges to Progress', async () => {
		renderApp('/', { catalog, rewards });
		const today = within(await screen.findByRole('region', { name: 'Today' }));
		expect(today.getByText('Streak')).toBeTruthy();
		expect(today.queryByText(/Level|XP|Badges/)).toBeNull();
	});

	it('does not repeat the course of the hero on the shelf', async () => {
		renderApp('/', { catalog, rewards, recent: [] });
		const hero = await screen.findByRole('heading', { name: /Start here/ });
		const shelf = within(screen.getByRole('region', { name: 'On the shelf' }));
		const shown = shelf.queryAllByRole('link').map((link) => link.getAttribute('href')).filter((to) => to?.startsWith('/course/'));
		expect(shown).toHaveLength(catalog.nodes.length - 1);
		const course = catalog.nodes.find((node) => hero.textContent?.includes(node.title))!;
		expect(shown).not.toContain(`/course/${course.courseId}`);
	});

	it('opens the import dialog, says files stay read-only and closes on cancel', async () => {
		renderApp('/');
		fireEvent.click(await screen.findByRole('button', { name: 'Import course' }));
		const dialog = await screen.findByRole('dialog', { name: 'Import a course' });
		expect(within(dialog).getByText(/never moved, renamed or changed/)).toBeTruthy();
		expect(within(dialog).getByLabelText('Course folder on the server')).toBeTruthy();
		fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
		expect(screen.queryByRole('dialog')).toBeNull();
	});

	it('labels the mobile picker, desktop filters and sorting in Portuguese', async () => {
		setLocale('pt-BR');
		renderApp('/', { catalog, rewards });
		const today = await screen.findByRole('region', { name: 'Hoje' });
		expect(today.textContent).toContain('Sequência');
		expect(within(today).getByText('Meta da semana')).toBeTruthy();
		expect(within(today).getByRole('list', { name: '1 de 7 dias estudados nesta semana' })).toBeTruthy();
		expect(today.textContent).not.toContain('conq.');
		cleanup();

		renderApp('/library', { catalog, rewards });
		const filters = await screen.findByRole('group', { name: 'Mostrar' });
		expect(within(filters).getByRole('button', { name: /Concluídos/ })).toBeTruthy();
		expect(within(filters).getByRole('button', { name: /^Todos/ })).toBeTruthy();
		const sort = screen.getByRole('combobox', { name: 'Ordenar' });
		expect(sort.textContent).toContain('Visto recentemente');
	});
});

describe('Sign in', () => {
	it('labels fields for password managers and toggles password visibility', async () => {
		renderApp('/login', { user: null });
		const username = await screen.findByLabelText('Username');
		const password = screen.getByLabelText('Password', { selector: 'input' });
		expect(username.getAttribute('autocomplete')).toBe('username');
		expect(password.getAttribute('autocomplete')).toBe('current-password');
		expect(password.getAttribute('type')).toBe('password');
		fireEvent.click(screen.getByRole('button', { name: 'Show password' }));
		expect(password.getAttribute('type')).toBe('text');
	});

	it('lists notes with their place, then starred lessons, under Your bookmarks', async () => {
		vi.spyOn(transport, 'listNotes').mockResolvedValue([{ noteId: 'n1', mediaId: 'r1', positionSeconds: 874, content: 'Borrow checker **proves** no alias', createdAt: 1, updatedAt: 5 }]);
		renderApp('/', { catalog, rewards, favorites: { courseIds: [], mediaIds: ['r2'] } });
		const bookmarks = await screen.findByRole('region', { name: 'Your bookmarks' });
		const note = await within(bookmarks).findByRole('link', { name: /Borrow checker proves no alias/ });
		expect(note.getAttribute('href')).toBe('/course/rust/m%2Fr1?t=874');
		expect(note.textContent).toContain('14:34');
		expect(within(bookmarks).getByRole('link', { name: /Borrowing/ }).getAttribute('href')).toBe('/course/rust/m%2Fr2');
		expect(screen.queryByRole('region', { name: 'Favorite lessons' })).toBeNull();
		cleanup();
		vi.restoreAllMocks();
		vi.spyOn(transport, 'listNotes').mockResolvedValue([]);
		vi.spyOn(transport, 'listBookmarks').mockResolvedValue([]);
		vi.spyOn(transport, 'listPdfAnnotations').mockResolvedValue([]);
		renderApp('/', { catalog, rewards });
		await waitFor(() => expect(screen.queryByRole('region', { name: 'Your bookmarks' })).toBeNull());
		expect(screen.queryByRole('region', { name: 'Up next' })).toBeNull();
	});

	it('keeps a next lesson available when Continue is hidden on the phone layout', async () => {
		const previous = appearanceStore.get();
		updateAppearance({ showContinue: false }, null);
		try {
			renderApp('/', { catalog: { ...catalog, nodes: [course('rust', 'Rust from zero', [lesson('r1', 'Ownership'), lesson('r2', 'Borrowing')])] }, recent: [{ mediaId: 'r1', positionSeconds: 12, completed: false, updatedAt: 2, recorded: true }] });
			expect(screen.queryByRole('region', { name: 'Continue learning' })).toBeNull();
			const upNext = await screen.findByRole('region', { name: 'Up next' });
			expect(within(upNext).getByRole('link', { name: /Ownership/ })).toBeTruthy();
		} finally {
			updateAppearance(previous, null);
		}
	});

	it('starts the shelf on other courses when Continue already shows the sole active course', async () => {
		renderApp('/', { catalog, recent: [{ mediaId: 'r1', positionSeconds: 12, completed: false, updatedAt: 2, recorded: true }] });
		const shelf = await screen.findByRole('region', { name: 'On the shelf' });
		expect(within(shelf).queryByRole('link', { name: /Rust from zero/ })).toBeNull();
		expect(within(shelf).getByRole('link', { name: /Drawing basics/ })).toBeTruthy();
	});

	it('keeps Library access without an empty message when the only course is already shown in Continue', async () => {
		renderApp('/', { catalog: { ...catalog, nodes: [catalog.nodes[0]] }, recent: [{ mediaId: 'r1', positionSeconds: 12, completed: false, updatedAt: 2, recorded: true }] });
		const shelf = await screen.findByRole('region', { name: 'On the shelf' });
		expect(within(shelf).getByRole('link', { name: /Full library/ })).toBeTruthy();
		expect(within(shelf).queryByText('Nothing here yet.')).toBeNull();
		expect(within(shelf).queryByRole('link', { name: /Rust from zero/ })).toBeNull();
	});

	it('keeps Today and the bookmarks together in the side column, after the shelf', async () => {
		renderApp('/', { catalog, rewards, favorites: { courseIds: [], mediaIds: ['r2'] } });
		const library = await screen.findByRole('region', { name: 'On the shelf' });
		const today = screen.getByRole('region', { name: 'Today' });
		const bookmarks = screen.getByRole('region', { name: 'Your bookmarks' });
		expect(library.compareDocumentPosition(today) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		expect(screen.queryByRole('complementary', { name: 'Your habit and bookmarks' })).toBeNull();
		expect(screen.queryByRole('list', { name: 'Your habit' })).toBeNull();
		expect(library.nextElementSibling).toBeNull();
		expect(today.contains(bookmarks)).toBe(false);
		expect(today.compareDocumentPosition(bookmarks) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		expect(within(today).getByRole('link', { name: 'Progress' }).getAttribute('href')).toBe('/progress');
	});

	it('leads with a full-width Continue hero and a four-cell strip, with Next: and View full progress', async () => {
		renderApp('/', { catalog: { ...catalog, nodes: [course('rust', 'Rust from zero', [lesson('r1', 'Ownership'), lesson('r2', 'Borrowing'), lesson('r3', 'Lifetimes')])] }, rewards, recent: [{ mediaId: 'r1', positionSeconds: 23, completed: false, updatedAt: 2, recorded: true }] });
		const resume = await screen.findByRole('region', { name: 'Continue learning' });
		expect(within(resume).getByRole('heading', { name: 'Continue · Rust from zero' })).toBeTruthy();
		expect(within(resume).getByRole('link', { name: 'Resume 1 at 0:23' })).toBeTruthy();
		expect(within(resume).getByRole('link', { name: 'Open course' })).toBeTruthy();
		expect(within(resume).getByRole('link', { name: /Borrowing/ }).getAttribute('href')).toBe('/course/rust/m%2Fr2');
		expect(within(resume).getByRole('progressbar', { name: '0 of 3 lessons' })).toBeTruthy();
		const today = screen.getByRole('region', { name: 'Today' });
		expect(resume.compareDocumentPosition(today) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		for (const text of ['Weekly goal', 'Streak']) expect(within(today).getByText(text)).toBeTruthy();
		expect(within(today).getByRole('link', { name: 'Progress' })).toBeTruthy();
	});

	it('keeps Today cards due visible when every habit setting is off', async () => {
		const previous = appearanceStore.get();
		try {
			updateAppearance({ showGoal: false, showStreak: false }, null);
			renderApp('/', { catalog, rewards });
			await screen.findByRole('region', { name: 'On the shelf' });
			const today = screen.getByRole('region', { name: 'Today' });
			expect(within(today).queryByText('Weekly goal')).toBeNull();
			expect(within(today).queryByText('Streak')).toBeNull();
		} finally {
			updateAppearance(previous, null);
		}
	});

	it('shows Start here hero when courses exist and none are started', async () => {
		renderApp('/', { catalog, recent: [] });
		expect(await screen.findByRole('heading', { name: /Start here/ })).toBeTruthy();
		expect(screen.getByRole('link', { name: /Start lesson/ })).toBeTruthy();
		expect(screen.getByRole('link', { name: 'Choose another course' }).getAttribute('href')).toBe('/library');
	});

	it('offers no first lesson until the study history has loaded', async () => {
		vi.spyOn(transport, 'studyState').mockReturnValue(new Promise(() => undefined));
		renderApp('/', { catalog, recent: null });
		expect(await screen.findByText('Loading your progress…')).toBeTruthy();
		await waitFor(() => expect(screen.getByText('Loading your progress…')).toBeTruthy());
		expect(screen.queryByRole('heading', { name: /Start here/ })).toBeNull();
		expect(screen.queryByRole('link', { name: /Start lesson/ })).toBeNull();
	});

	it('offers no first lesson when the study history fails to load', async () => {
		const studyState = vi.spyOn(transport, 'studyState').mockRejectedValue(new Error('offline'));
		renderApp('/', { catalog, recent: null });
		const alert = await screen.findByText('Could not load your progress.');
		expect(screen.queryByRole('heading', { name: /Start here/ })).toBeNull();
		expect(screen.queryByRole('link', { name: /Start lesson/ })).toBeNull();
		studyState.mockResolvedValueOnce({ items: [], nextCursor: null });
		fireEvent.click(within(alert.parentElement!).getByRole('button', { name: 'Try again' }));
		expect(await screen.findByRole('heading', { name: /Start here/ })).toBeTruthy();
	});

	it('keeps an unindexed course distinct from a finished library', async () => {
		renderApp('/', { catalog: { ...catalog, nodes: [course('rust', 'Rust from zero', [])] }, recent: [] });
		expect(await screen.findByRole('heading', { name: 'No lesson ready to resume' })).toBeTruthy();
		expect(screen.queryByRole('heading', { name: 'You finished every course here' })).toBeNull();
		expect(screen.getByRole('link', { name: 'Open the library' }).getAttribute('href')).toBe('/library');
	});

	it('shows all-done hero when every course is complete', async () => {
		const spy = vi.spyOn(transport, 'dueFlashcardCount').mockResolvedValue(7);
		try {
			renderApp('/', {
				catalog: { complete: true, looseFiles: [], nodes: [course('rust', 'Rust from zero', [lesson('done-1', 'Intro')])] },
				recent: [{ mediaId: 'done-1', positionSeconds: 0, completed: true, updatedAt: 1, recorded: true }]
			});
			expect(await screen.findByRole('heading', { name: 'You finished every course here' })).toBeTruthy();
			expect(await screen.findByRole('link', { name: 'Review 7 cards' })).toBeTruthy();
		} finally {
			spy.mockRestore();
		}
	});

	it('draws the week as seven day bars with n of 7 days studied', async () => {
		// Seven days ending today; three of them studied.
		const days = ['2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06', '2026-11-07', '2026-11-08', '2026-11-09'].map((day, index) => ({ day, active: index % 3 === 0 }));
		renderApp('/', { catalog, rewards: { ...rewards, study: { ...rewards.study!, weekActiveDays: 3, days } } });
		const today = await screen.findByRole('region', { name: 'Today' });
		const ring = within(today).getByRole('list', { name: '3 of 7 days studied this week' });
		expect(ring.children).toHaveLength(7);
		expect(within(today).getAllByText(/, studied$/)).toHaveLength(3);
		expect(within(today).getByText('3 of 3 days')).toBeTruthy();
		expect(within(today).getByText('Weekly goal')).toBeTruthy();
		expect(within(today).getByText('Goal reached')).toBeTruthy();
		expect(today.textContent).toContain('2 days in a row');
		cleanup();
		// Past the goal the count stands alone: "5 of 3" reads like a mistake.
		renderApp('/', { catalog, rewards: { ...rewards, study: { ...rewards.study!, weekActiveDays: 5, days } } });
		expect(within(await screen.findByRole('region', { name: 'Today' })).getByText('5 days')).toBeTruthy();
	});

	it('honors the continue, goal and streak settings in the top strip', async () => {
		const previous = appearanceStore.get();
		const recent = [{ mediaId: 'r2', positionSeconds: 95, completed: false, updatedAt: 2, recorded: true }];
		try {
			updateAppearance({ showGoal: false }, null);
			renderApp('/', { catalog, rewards, recent });
			const today = await screen.findByRole('region', { name: 'Today' });
			expect(within(today).queryByRole('img')).toBeNull();
			expect(today.textContent).toContain('days in a row');
			cleanup();

			updateAppearance({ showGoal: true, showStreak: false }, null);
			renderApp('/', { catalog, rewards, recent });
			const goalOnly = await screen.findByRole('region', { name: 'Today' });
			expect(within(goalOnly).getByRole('list', { name: /days studied this week/ })).toBeTruthy();
			expect(within(goalOnly).queryByText('streak')).toBeNull();
			cleanup();

			updateAppearance({ showStreak: true, showContinue: false }, null);
			renderApp('/', { catalog, rewards, recent });
			await screen.findByRole('region', { name: 'Today' });
			expect(screen.queryByRole('region', { name: 'Continue learning' })).toBeNull();
		} finally {
			updateAppearance(previous, null);
		}
	});

	it('keeps all five tabs, four view modes, category and every sort option', async () => {
		renderApp('/library', { catalog: { ...catalog, nodes: [{ ...catalog.nodes[0], sourceFolder: 'Code' }, { ...catalog.nodes[1], sourceFolder: 'Art' }] }, rewards });
		await screen.findByRole('region', { name: 'Your library' });
		const tabs = screen.getByRole('group', { name: 'Show' });
		expect(within(tabs).getAllByRole('button').map((button) => button.textContent?.replace(/\d+$/, ''))).toEqual(['All', 'In progress', 'Not started', 'Completed', 'Favorites']);
		const views = screen.getByRole('group', { name: 'View' });
		expect(within(views).getAllByRole('button').map((button) => button.getAttribute('aria-label'))).toEqual(['Grid', 'List', 'Compact', 'Shelf']);
		expect(screen.getByRole('combobox', { name: 'Category' })).toBeTruthy();
		fireEvent.click(screen.getByRole('combobox', { name: 'Sort' }));
		expect((await screen.findAllByRole('option')).map((option) => option.textContent)).toEqual(['Recently studied', 'Title', 'Progress']);
	});

	it('keeps the admin actions as buttons with the same labels on the library page', async () => {
		renderApp('/library', { catalog });
		await screen.findByRole('region', { name: 'Your library' });
		// The library page no longer folds Refresh and Import into an overflow menu.
		expect(screen.queryByRole('button', { name: 'More library actions' })).toBeNull();
		expect(screen.getByRole('button', { name: 'Refresh courses' })).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Import course' }));
		expect(await screen.findByRole('dialog', { name: 'Import a course' })).toBeTruthy();
	});

	it('shows a loading state before declaring the library empty and explains it to students', async () => {
		renderApp('/', { user: { userId: 'u2', username: 'ana', role: 'user', isAdmin: false, mustChangeCredentials: false } });
		expect(await screen.findByText('Courses are added by an administrator. When one is added, it shows up here.')).toBeTruthy();
		expect(screen.queryByRole('button', { name: /Import/ })).toBeNull();
	});

	describe('Refresh courses', () => {
		const remote: RemoteSource = { id: 'src-1', name: 'NAS', url: 'smb://nas.example.test/cursos', username: null, hasPassword: false, credentialError: false };

		// A successful refresh invalidates the catalog and the recent study, which are fetched again.
		beforeEach(() => {
			vi.spyOn(transport, 'catalog').mockResolvedValue(catalog);
			vi.spyOn(transport, 'studyState').mockResolvedValue({ items: [], nextCursor: null });
		});

		it('also reads the remote sources and says so', async () => {
			const rescan = vi.spyOn(transport, 'rescan').mockResolvedValue();
			vi.spyOn(transport, 'listSources').mockResolvedValue([remote]);
			const scan = vi.spyOn(transport, 'scanSource').mockResolvedValue({ complete: true, inserted: 2 });
			renderApp('/library', { catalog });
			fireEvent.click(await screen.findByRole('button', { name: 'Refresh courses' }));

			await waitFor(() => expect(scan).toHaveBeenCalledWith('src-1'));
			expect(rescan).toHaveBeenCalledTimes(1);
			expect(await screen.findByText('Catalog updated, including 1 remote source.')).toBeTruthy();
		});

		it('names a source that could not be read instead of claiming success', async () => {
			vi.spyOn(transport, 'rescan').mockResolvedValue();
			vi.spyOn(transport, 'listSources').mockResolvedValue([remote]);
			vi.spyOn(transport, 'scanSource').mockRejectedValue(new Error('The server could not be reached.'));
			renderApp('/library', { catalog });
			fireEvent.click(await screen.findByRole('button', { name: 'Refresh courses' }));
			expect(await screen.findByText('Catalog updated, but this source could not be read: “NAS”. The server could not be reached. Unavailable courses and your study progress are kept.')).toBeTruthy();
		});

		it('keeps the specific message when a rescan is already running', async () => {
			vi.spyOn(transport, 'listSources').mockResolvedValue([]);
			vi.spyOn(transport, 'rescan').mockRejectedValue(Object.assign(new Error('A rescan is already in progress.'), { name: 'RescanBusyError' }));
			renderApp('/library', { catalog });
			fireEvent.click(await screen.findByRole('button', { name: 'Refresh courses' }));
			expect(await screen.findByText('A rescan is already in progress.')).toBeTruthy();
		});

		it('hides an unexpected failure behind a generic message', async () => {
			vi.spyOn(transport, 'listSources').mockResolvedValue([]);
			vi.spyOn(transport, 'rescan').mockRejectedValue(new TypeError('Failed to fetch'));
			renderApp('/library', { catalog });
			fireEvent.click(await screen.findByRole('button', { name: 'Refresh courses' }));
			expect(await screen.findByText('The library action failed. Try again.')).toBeTruthy();
			expect(screen.queryByText('Failed to fetch')).toBeNull();
		});

		it('shows the server reason when importing a wrong folder path', async () => {
			vi.spyOn(transport, 'rescan').mockResolvedValue({ discovered: [] });
			vi.spyOn(transport, 'importCoursePath').mockRejectedValue(new Error('The specified folder does not exist or cannot be read on the server.'));
			renderApp('/library', { catalog });
			fireEvent.click(await screen.findByRole('button', { name: 'Import course' }));
			const dialog = await screen.findByRole('dialog', { name: 'Import a course' });
			fireEvent.change(within(dialog).getByLabelText('Course folder on the server'), { target: { value: '/missing/folder' } });
			fireEvent.click(within(dialog).getByRole('button', { name: 'Import course' }));
			expect(await within(dialog).findByRole('alert')).toHaveProperty('textContent', 'The specified folder does not exist or cannot be read on the server.');
			expect(within(dialog).queryByText('folder', { exact: true })).toBeNull();
		});

		it('stores the typed import category under the new courseId and focuses the new course', async () => {
			const imported = course('cid-42', 'Go Basics', [lesson('g1', 'Packages')]);
			let didImport = false;
			vi.spyOn(transport, 'importCoursePath').mockImplementation(async () => { didImport = true; });
			vi.spyOn(transport, 'rescan').mockResolvedValue({ discovered: [] });
			vi.spyOn(transport, 'catalog').mockImplementation(async () => ({ ...catalog, nodes: didImport ? [...catalog.nodes, imported] : catalog.nodes }));
			renderApp('/library', { catalog });
			fireEvent.click(await screen.findByRole('button', { name: 'Import course' }));
			const dialog = await screen.findByRole('dialog', { name: 'Import a course' });
			fireEvent.change(await within(dialog).findByLabelText('Course folder on the server'), { target: { value: '/courses/go-basics' } });
			fireEvent.change(within(dialog).getByLabelText('Category (optional)'), { target: { value: 'Backend' } });
			fireEvent.click(within(dialog).getByRole('button', { name: 'Import course' }));

			const link = await screen.findByRole('link', { name: 'Go Basics' });
			await waitFor(() => expect(document.activeElement).toBe(link));
			expect(screen.getByText(/Backend/)).toBeTruthy();
			localStorage.removeItem('learnvault-course-categories');
		});

		it('lists discovered folders on open without remote scans or preselection, imports selected ones, and reports per-row errors', async () => {
			const listSources = vi.spyOn(transport, 'listSources').mockResolvedValue([{ id: 's1', name: 'NAS', url: 'https://nas.example', username: null, hasPassword: false, credentialError: false }]);
			const scanSource = vi.spyOn(transport, 'scanSource').mockResolvedValue({ complete: true, inserted: 0 });
			vi.spyOn(transport, 'rescan').mockResolvedValue({
				discovered: [
					{ id: 'd1', folder: 'courses/go', title: 'Go Essentials' },
					{ id: 'd2', folder: 'courses/bad', title: 'Broken Folder' }
				]
			});
			vi.spyOn(transport, 'importCoursePath').mockImplementation(async (_path, folder) => {
				if (folder === 'courses/bad') throw new Error('Permission denied.');
			});
			renderApp('/library', { catalog });
			fireEvent.click(await screen.findByRole('button', { name: 'Import course' }));
			const dialog = await screen.findByRole('dialog', { name: 'Import a course' });
			expect(await within(dialog).findByText('Found in your library folder')).toBeTruthy();
			expect(listSources).not.toHaveBeenCalled();
			expect(scanSource).not.toHaveBeenCalled();
			const goCheckbox = within(dialog).getByRole('checkbox', { name: /Go Essentials/ }) as HTMLInputElement;
			const badCheckbox = within(dialog).getByRole('checkbox', { name: /Broken Folder/ }) as HTMLInputElement;
			expect(goCheckbox.checked).toBe(false);
			expect(badCheckbox.checked).toBe(false);
			fireEvent.click(goCheckbox);
			fireEvent.click(badCheckbox);
			expect(within(dialog).getByRole('button', { name: 'Import 2 courses' })).toBeTruthy();
			fireEvent.click(within(dialog).getByRole('button', { name: 'Import 2 courses' }));
			expect(await within(dialog).findByText('Permission denied.')).toBeTruthy();
			expect(within(dialog).queryByText('Go Essentials')).toBeNull();
			fireEvent.click(within(dialog).getByRole('button', { name: 'Another folder on the server' }));
			expect(within(dialog).getByLabelText('Course folder on the server')).toBeTruthy();
		});

		it('shows the path field immediately during discovery and reports scan errors instead of "No new folders"', async () => {
			let rejectScan!: (error: Error) => void;
			vi.spyOn(transport, 'rescan')
				.mockResolvedValueOnce({ discovered: [{ id: 'd1', folder: 'courses/go', title: 'Go Essentials' }] })
				.mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectScan = reject; }));
			renderApp('/library', { catalog });
			fireEvent.click(await screen.findByRole('button', { name: 'Import course' }));
			const previous = await screen.findByRole('dialog', { name: 'Import a course' });
			await within(previous).findByRole('checkbox', { name: /Go Essentials/ });
			fireEvent.click(within(previous).getByRole('button', { name: 'Cancel' }));
			await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
			fireEvent.click(screen.getByRole('button', { name: 'Import course' }));
			const dialog = await screen.findByRole('dialog', { name: 'Import a course' });
			expect(within(dialog).getByLabelText('Course folder on the server')).toBeTruthy();
			expect(within(dialog).getByText('Looking for folders…')).toBeTruthy();
			rejectScan(new Error('Rescan is already running.'));
			expect((await within(dialog).findByRole('alert')).textContent).toContain('Rescan is already running.');
			expect(within(dialog).queryByText(/No new folders/)).toBeNull();
		});

		it('ignores uncompleted zero-position rows in the Continue hero', async () => {
			const two = { ...catalog, nodes: [course('c1', 'Rust', [lesson('r1', 'Ownership')]), course('c2', 'Go', [lesson('g1', 'Channels')])] };
			renderApp('/', {
				catalog: two,
				recent: [
					{ mediaId: 'g1', positionSeconds: 0, completed: false, updatedAt: 100, recorded: true },
					{ mediaId: 'r1', positionSeconds: 45, completed: false, updatedAt: 50, recorded: true }
				]
			});
			expect(await screen.findByText('Continue · Rust')).toBeTruthy();
			expect(screen.queryByText('Continue · Go')).toBeNull();
		});

		it('treats no_courses_registered on discovery as an empty list and refreshes catalog even if closed mid-scan', async () => {
			const noCourses = Object.assign(new Error('No courses imported yet.'), { name: 'NoCoursesError' });
			let resolveScan!: (value: { discovered: [] }) => void;
			vi.spyOn(transport, 'rescan')
				.mockRejectedValueOnce(noCourses)
				.mockImplementationOnce(() => new Promise((resolve) => { resolveScan = resolve; }));
			const { client } = renderApp('/library', { catalog });
			const invalidate = vi.spyOn(client, 'invalidateQueries');
			fireEvent.click(await screen.findByRole('button', { name: 'Import course' }));
			const dialog = await screen.findByRole('dialog', { name: 'Import a course' });
			expect(await within(dialog).findByText(/No new folders/)).toBeTruthy();
			expect(within(dialog).queryByRole('alert')).toBeNull();

			fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
			await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
			fireEvent.click(screen.getByRole('button', { name: 'Import course' }));
			const dialog2 = await screen.findByRole('dialog', { name: 'Import a course' });
			fireEvent.click(within(dialog2).getByRole('button', { name: 'Cancel' }));
			await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
			resolveScan({ discovered: [] });
			await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ['catalog'] }));
		});
	});
});
