import { useSyncExternalStore } from 'react';

const QUERY = '(min-width: 1024px)';

function subscribe(notify: () => void) {
	if (typeof window.matchMedia !== 'function') return () => {};
	const query = window.matchMedia(QUERY);
	query.addEventListener?.('change', notify);
	return () => query.removeEventListener?.('change', notify);
}

const getSnapshot = () => typeof window.matchMedia !== 'function' || window.matchMedia(QUERY).matches;
const getServerSnapshot = () => true;

/** True from `lg` up. Without matchMedia (tests, old engines) the desktop layout is assumed. */
export function useWide(): boolean {
	return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
