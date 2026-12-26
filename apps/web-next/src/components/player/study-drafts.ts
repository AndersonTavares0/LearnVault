import { useCallback, useEffect } from 'react';
import { useSession } from '@/app/data';
import { useStore } from '@/hooks/use-store';
import { createStore } from '@/lib/store';

/**
 * Text the learner has not saved yet, kept outside the lesson so another lesson or an expired session
 * does not drop it. Memory only: study text never goes to browser storage (PRODUCT.md, "Privacy"), so
 * closing or reloading the page asks first. It belongs to one account; another one starts empty.
 */
export const studyDrafts = createStore<{ owner: string | null; values: Record<string, unknown> }>({ owner: null, values: {} });

const hasText = (draft: unknown) => Object.values(draft ?? {}).some((value) => typeof value === 'string' && value.trim() !== '');

/** Whether this lesson holds unsaved text. Every draft name ends in the lesson's media id. */
export const hasDraft = (mediaId: string) => Object.entries(studyDrafts.get().values).some(([name, draft]) => name.endsWith(`:${mediaId}`) && hasText(draft));

/** Whether any lesson holds unsaved text. */
export const hasDrafts = () => Object.values(studyDrafts.get().values).some(hasText);

const askBeforeLeaving = (event: BeforeUnloadEvent) => event.preventDefault();
// The listener is there only while it is needed: it keeps a page out of the browser's back/forward cache.
studyDrafts.subscribe(() => {
	if (hasDrafts()) window.addEventListener('beforeunload', askBeforeLeaving);
	else window.removeEventListener('beforeunload', askBeforeLeaving);
});

/** `useState` for a draft named `<kind>:<mediaId>`. `empty` must be a constant; setting it forgets the draft. */
export function useDraft<T>(name: string, empty: T) {
	const user = useSession().data?.user?.userId;
	const { owner, values } = useStore(studyDrafts);
	useEffect(() => {
		if (user && studyDrafts.get().owner !== user) studyDrafts.set({ owner: user, values: {} });
	}, [user]);
	const set = useCallback((next: T | ((current: T) => T)) => studyDrafts.update((state) => {
		// A save that ends after the account changed has nothing to update.
		if (!user || state.owner !== user) return state;
		const { [name]: current = empty, ...others } = state.values;
		const value = typeof next === 'function' ? (next as (current: T) => T)(current as T) : next;
		return { owner: user, values: value === empty ? others : { ...others, [name]: value } };
	}), [user, name, empty]);
	return [(owner === user ? values[name] ?? empty : empty) as T, set] as const;
}
