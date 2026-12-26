import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { refreshLibrary } from '@/lib/library-refresh';
import { tr } from '@/lib/i18n';
import { resolveSession, type SessionBootstrap } from '@/lib/session';
import { studySyncSupported } from '@/lib/player';
import { flushDeletes } from '@/lib/undo';
import { STUDY_NOT_AVAILABLE, transport, transportKind, type MediaBookmark, type MissionId, type NewPdfAnnotation, type PdfAnnotationColor, type RewardSummary, type StudyProgress } from '@/lib/transport';

/** Query keys shared by every screen; invalidating one refreshes all its readers. */
export const keys = {
	session: ['session'] as const,
	catalog: ['catalog'] as const,
	recent: ['recent'] as const,
	favorites: ['favorites'] as const,
	rewards: ['rewards'] as const
};

export function useSession() {
	return useQuery({ queryKey: keys.session, queryFn: ({ client }) => resolveSession(() => transport.me(), transportKind, client.getQueryData<SessionBootstrap>(keys.session)?.user), staleTime: Infinity, retry: false });
}

export function useCatalog(enabled = true) {
	// The server revalidates the catalog by ETag; a short staleTime keeps navigation instant
	// while every mutation and every finished index run still invalidates the query.
	return useQuery({ queryKey: keys.catalog, queryFn: () => transport.catalog(), enabled, staleTime: 30_000 });
}

// The history covers the whole user: every page of the authorized study state, so a course of
// more than 100 lessons still shows all its progress. Pages are 500; the guard bounds a broken cursor.
const STATE_PAGE = 500;
const MAX_STATE_PAGES = 100;

async function loadStudyState(): Promise<StudyProgress[]> {
	const items: StudyProgress[] = [];
	let cursor: string | null = null;
	for (let page = 0; page < MAX_STATE_PAGES; page++) {
		const result = await transport.studyState(cursor, STATE_PAGE);
		items.push(...result.items);
		if (!result.nextCursor) break;
		cursor = result.nextCursor;
	}
	return items;
}

export function useRecent(enabled = true) {
	return useQuery({
		queryKey: keys.recent,
		enabled: enabled && studySyncSupported,
		// Every write patches this cache, so opening a screen does not walk all the pages again.
		staleTime: 30_000,
		queryFn: async (): Promise<StudyProgress[]> => {
			try {
				return await loadStudyState();
			} catch (cause) {
				// Study sync can be off on the server; the library still works without it.
				if ((cause as { code?: string } | null)?.code === STUDY_NOT_AVAILABLE) return [];
				throw cause;
			}
		}
	});
}

export function useFavorites(enabled = true) {
	return useQuery({ queryKey: keys.favorites, enabled: enabled && studySyncSupported, queryFn: () => transport.listFavorites() });
}

/** Streak, weekly goal and missions in one call (the study summary is part of it). */
export function useRewards(enabled = true) {
	return useQuery({ queryKey: keys.rewards, enabled: enabled && studySyncSupported, queryFn: () => transport.rewardSummary() });
}

export function useToggleCourseFavorite() {
	const client = useQueryClient();
	return useMutation({
		mutationFn: ({ courseId, favorite }: { courseId: string; favorite: boolean }) => transport.setCourseFavorite(courseId, favorite),
		onSuccess: () => client.invalidateQueries({ queryKey: keys.favorites })
	});
}

/** Refreshes the local courses and every remote source (see `refreshLibrary`). */
export function useRescan() {
	const client = useQueryClient();
	return useMutation({
		mutationKey: ['manual-rescan'],
		mutationFn: (options?: { onProgress?: (message: string) => void }) => refreshLibrary(transport, options?.onProgress),
		onSuccess: () => Promise.all([client.invalidateQueries({ queryKey: keys.catalog }), client.invalidateQueries({ queryKey: keys.recent })]),
		onSettled: () => { if (transportKind === 'http') void client.invalidateQueries({ queryKey: ['indexing'] }); }
	});
}

/** Desktop opens the native folder picker; the server registers the path or discovered folder. */
export function useImportCourse() {
	const client = useQueryClient();
	return useMutation({
		mutationFn: async (input?: string | { path?: string; folder?: string }) => {
			if (transportKind === 'desktop') await transport.importCourse();
			else if (typeof input === 'string') await transport.importCoursePath(input.trim());
			else await transport.importCoursePath(input?.path?.trim() ?? '', input?.folder?.trim());
			for (let attempt = 0; ; attempt += 1) {
				try {
					await transport.rescan();
					break;
				} catch (error) {
					if (error instanceof Error && error.name === 'RescanBusyError' && attempt < 15) {
						await new Promise((resolve) => setTimeout(resolve, 200));
						continue;
					}
					throw error;
				}
			}
		},
		onSuccess: () => Promise.all([client.invalidateQueries({ queryKey: keys.catalog }), client.invalidateQueries({ queryKey: keys.recent })])
	});
}

export function useSignIn() {
	const client = useQueryClient();
	return useMutation({
		mutationFn: ({ username, password }: { username: string; password: string }) => transport.login(username, password),
		onSuccess: (user) => {
			// An expired session leaves the last user's lists cached, and they count as fresh for a while.
			client.removeQueries({ predicate: (query) => query.queryKey[0] !== keys.session[0] });
			client.setQueryData(keys.session, { user, error: '' });
			announceSessionChange();
		}
	});
}

/** Written at sign-in and sign-out: the `storage` event makes the other tabs ask who is signed in. */
export const SESSION_CHANGED_KEY = 'learnvault:session-changed-at';
const announceSessionChange = () => {
	try { localStorage.setItem(SESSION_CHANGED_KEY, String(Date.now())); } catch { /* storage blocked: their next request finds out */ }
};

/** Signs out and drops every cached query so the next user starts clean (docs/design/security.md). */
export function useSignOut() {
	const client = useQueryClient();
	return useMutation({
		mutationFn: async () => {
			// The toast already said these items are gone; when the server disagrees, the learner stays to see them back.
			if (!await flushDeletes()) throw new Error(tr('A deletion could not be saved.', 'Não foi possível salvar uma exclusão.'));
			await transport.logout();
		},
		onSuccess: () => {
			client.clear();
			client.setQueryData(keys.session, { user: null, error: '' });
			announceSessionChange();
		}
	});
}

/** Marks a lesson done or not and patches the cached history, so progress updates at once. */
export function useSetLessonCompleted() {
	const client = useQueryClient();
	return useMutation({
		mutationFn: ({ mediaId, completed }: { mediaId: string; completed: boolean }) => transport.setCompleted(mediaId, completed),
		onSuccess: (updated) => {
			client.setQueryData<StudyProgress[]>(keys.recent, (items = []) => [updated, ...items.filter((item) => item.mediaId !== updated.mediaId)]);
			client.setQueryData(['progress', updated.mediaId], updated);
			void client.invalidateQueries({ queryKey: keys.rewards });
		}
	});
}

/** Marks several lessons completed or not in one batch without flooding the query cache. */
export function useSetLessonsCompleted() {
	const client = useQueryClient();
	return useMutation({
		mutationFn: async ({ mediaIds, completed }: { mediaIds: string[]; completed: boolean }) => {
			const updated = new Map<string, StudyProgress>();
			try {
				for (const mediaId of mediaIds) updated.set(mediaId, await transport.setCompleted(mediaId, completed));
			} finally {
				// When the batch stops halfway, the lessons already saved still show it.
				client.setQueryData<StudyProgress[]>(keys.recent, (items = []) => [...updated.values(), ...items.filter((item) => !updated.has(item.mediaId))]);
				for (const [mediaId, item] of updated) client.setQueryData(['progress', mediaId], item);
				void client.invalidateQueries({ queryKey: keys.rewards });
			}
		}
	});
}

export function useSetCourseOrder() {
	const client = useQueryClient();
	return useMutation({
		mutationFn: ({ courseId, parent, children }: { courseId: string; parent: string; children: string[] }) =>
			transport.setCourseOrder(courseId, parent, children),
		onSuccess: () => client.invalidateQueries({ queryKey: keys.catalog })
	});
}

export function useToggleLessonFavorite() {
	const client = useQueryClient();
	return useMutation({
		mutationFn: ({ mediaId, favorite }: { mediaId: string; favorite: boolean }) => transport.setLessonFavorite(mediaId, favorite),
		onSuccess: () => client.invalidateQueries({ queryKey: keys.favorites })
	});
}

/** Removes a course from the registry only; files on disk are never touched. */
export function useRemoveCourse() {
	const client = useQueryClient();
	return useMutation({
		mutationFn: (courseId: string) => transport.removeCourse(courseId),
		onSuccess: () => client.invalidateQueries({ queryKey: keys.catalog })
	});
}

export function useSetCourseDescription() {
	const client = useQueryClient();
	return useMutation({
		mutationFn: ({ courseId, description }: { courseId: string; description: string | null }) =>
			transport.setCourseDescription!(courseId, description),
		onSuccess: () => client.invalidateQueries({ queryKey: keys.catalog })
	});
}

export function useResetCourseOrder() {
	const client = useQueryClient();
	return useMutation({
		mutationFn: (courseId: string) => transport.resetCourseOrder(courseId),
		onSuccess: () => client.invalidateQueries({ queryKey: keys.catalog })
	});
}

export function useNotes(enabled = true) {
	return useQuery({ queryKey: ['notes'], enabled: enabled && studySyncSupported, queryFn: () => transport.listNotes() });
}

/** Global search; disabled until the query has at least two characters. */
export function useSearch(query: string, enabled = true) {
	const ready = query.trim().length >= 2;
	return useQuery({
		queryKey: ['search', query],
		enabled: enabled && ready,
		retry: false,
		staleTime: 30_000,
		queryFn: () => transport.search(query)
	});
}

export function useFocusSummary(enabled = true) {
	return useQuery({ queryKey: ['focus-summary'], enabled: enabled && studySyncSupported, queryFn: () => transport.focusSummary() });
}

export function useFocusSessions(enabled = true, limit = 100) {
	return useQuery({
		queryKey: ['focus-sessions', limit],
		enabled: enabled && studySyncSupported && typeof transport.listFocusSessions === 'function',
		queryFn: () => transport.listFocusSessions(limit)
	});
}

export function useClaimMission() {
	const client = useQueryClient();
	return useMutation({ mutationFn: (missionId: MissionId) => transport.claimDailyMission(missionId), onSuccess: () => client.invalidateQueries({ queryKey: keys.rewards }) });
}

export function useSetWeeklyGoal() {
	const client = useQueryClient();
	return useMutation({
		mutationFn: (goal: number) => transport.setWeeklyGoal(goal),
		onSuccess: (weeklyGoal) => {
			client.setQueryData<RewardSummary>(keys.rewards, (current) => (current ? { ...current, weeklyGoal } : current));
			void client.invalidateQueries({ queryKey: keys.rewards });
		}
	});
}

export function useSetDailyFocusGoal() {
	const client = useQueryClient();
	return useMutation({
		mutationFn: (minutes: number) => transport.setDailyFocusGoal!(minutes),
		onSuccess: (dailyFocusMinutes) => {
			client.setQueryData<RewardSummary>(keys.rewards, (current) => (current ? { ...current, dailyFocusMinutes } : current));
			void client.invalidateQueries({ queryKey: keys.rewards });
		}
	});
}

/** Desktop opens the native image picker in Rust (no file crosses IPC); the server uploads the chosen file. */
export function useCourseCover() {
	const client = useQueryClient();
	const refresh = () => client.invalidateQueries({ queryKey: keys.catalog });
	return {
		change: useMutation({ mutationFn: ({ courseId, file }: { courseId: string; file?: File }) => transport.importCourseCover(courseId, file), onSuccess: refresh }),
		remove: useMutation({ mutationFn: (courseId: string) => transport.removeCourseCover(courseId), onSuccess: refresh })
	};
}

/** The reader's marks on one PDF; they are per owner, so the key includes the media. */
export function usePdfAnnotations(mediaId: string | null) {
	return useQuery({ queryKey: ['pdf-annotations', mediaId], enabled: Boolean(mediaId) && studySyncSupported, queryFn: () => transport.listPdfAnnotations(mediaId!) });
}

/** The owner's timestamp bookmarks for one lesson. */
export function useBookmarks(mediaId: string | null) {
	return useQuery({ queryKey: ['bookmarks', mediaId], enabled: Boolean(mediaId) && studySyncSupported, queryFn: () => transport.listBookmarks(mediaId!) });
}

export function useBookmarkMutations(mediaId: string | null) {
	const client = useQueryClient();
	const refresh = () => client.invalidateQueries({ queryKey: ['bookmarks', mediaId] });
	return {
		create: useMutation({ mutationFn: ({ positionSeconds, label }: { positionSeconds: number; label: string }) => transport.createBookmark(mediaId!, positionSeconds, label), onSuccess: (bookmark) => client.setQueryData<MediaBookmark[]>(['bookmarks', mediaId], (items = []) => [...items, bookmark]), onSettled: refresh }),
		remove: useMutation({ mutationFn: (bookmarkId: string) => transport.deleteBookmark(bookmarkId), onSuccess: (_, bookmarkId) => client.setQueryData<MediaBookmark[]>(['bookmarks', mediaId], (items = []) => items.filter((item) => item.bookmarkId !== bookmarkId)), onSettled: refresh })
	};
}

export function usePdfAnnotationMutations(mediaId: string | null) {
	const client = useQueryClient();
	const refresh = () => client.invalidateQueries({ queryKey: ['pdf-annotations', mediaId] });
	return {
		create: useMutation({ mutationFn: (input: NewPdfAnnotation) => transport.createPdfAnnotation(mediaId!, input), onSuccess: refresh }),
		update: useMutation({ mutationFn: ({ annotationId, ...change }: { annotationId: string; color?: PdfAnnotationColor; content?: string }) => transport.updatePdfAnnotation(annotationId, change), onSuccess: refresh }),
		remove: useMutation({ mutationFn: (annotationId: string) => transport.deletePdfAnnotation(annotationId), onSuccess: refresh })
	};
}
