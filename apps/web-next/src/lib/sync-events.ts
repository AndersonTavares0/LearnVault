import { transportKind } from './transport';

/** Tauri event emitted by the desktop after a background sync pulls server changes. */
export const SYNC_PULLED_EVENT = 'learnvault-sync-pulled';

/** Subscribes to background sync pulls on desktop; returns a cleanup function. */
export async function subscribeToSyncPulled(
	onPulled: () => void,
	desktop = transportKind === 'desktop'
): Promise<() => void> {
	if (!desktop) return () => undefined;
	try {
		const { listen } = await import('@tauri-apps/api/event');
		return await listen(SYNC_PULLED_EVENT, () => onPulled());
	} catch {
		return () => undefined;
	}
}
