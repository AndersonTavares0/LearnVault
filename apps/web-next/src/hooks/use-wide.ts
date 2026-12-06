import { useSyncExternalStore } from 'react';

/** True from `lg` up. Without matchMedia (tests, old engines) the desktop layout is assumed. */
export function useWide(): boolean {
	return useSyncExternalStore(
		(notify) => {
			if (typeof window.matchMedia !== 'function') return () => {};
			const query = window.matchMedia('(min-width: 1024px)');
			query.addEventListener?.('change', notify);
			return () => query.removeEventListener?.('change', notify);
		},
		() => typeof window.matchMedia !== 'function' || window.matchMedia('(min-width: 1024px)').matches,
		() => true
	);
}
