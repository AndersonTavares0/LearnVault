import { useSyncExternalStore } from 'react';

const QUERY = '(max-width: 639.98px)';

function subscribe(notify: () => void) {
	if (typeof window.matchMedia !== 'function') return () => {};
	const query = window.matchMedia(QUERY);
	query.addEventListener?.('change', notify);
	return () => query.removeEventListener?.('change', notify);
}

const getSnapshot = () => typeof window.matchMedia === 'function' && window.matchMedia(QUERY).matches;
const getServerSnapshot = () => false;

/** True below Tailwind's `sm`. Without matchMedia (tests, old engines) the larger layout is assumed. */
export function usePhone(): boolean {
	return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
