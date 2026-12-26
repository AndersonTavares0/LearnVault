import type { StudyProgress } from './transport';
import { tr } from './i18n';

export type SaveResult =
	| { kind: 'saved'; progress: StudyProgress }
	| { kind: 'stale' }
	| { kind: 'error'; message: string }
	| { kind: 'queued' };

/**
 * Creates a position saver that serializes requests and coalesces multiple
 * updates while a request is in flight.
 *
 * This avoids two common race conditions in the player:
 * 1. Two parallel `recordPosition` requests where the older response arrives
 *    last, overwriting the progress with a stale position.
 * 2. Several `timeupdate` events firing successive requests, creating unnecessary
 *    load on the server.
 *
 * Only one request is sent at a time. If new positions arrive during the flight,
 * only the last one is kept and sent as soon as the previous one finishes. An internal
 * numeric sequence discards stale responses in case a parallel request slips through.
 */
export function createPositionSaver(save: (mediaId: string, position: number) => Promise<StudyProgress>) {
	let saving = false;
	const queued = new Map<string, number>();
	let sequence = 0;
	const applied = new Map<string, number>();

	async function run(mediaId: string, position: number): Promise<SaveResult> {
		let current: { mediaId: string; position: number } | null = { mediaId, position };
		let result: SaveResult = { kind: 'stale' };
		saving = true;
		try {
			while (current !== null) {
				sequence += 1;
				const id = sequence;
				const targetMediaId = current.mediaId;
				let stepResult: SaveResult;
				try {
					const progress = await save(targetMediaId, current.position);
					const lastApplied = applied.get(targetMediaId) ?? 0;
					if (id >= lastApplied) {
						applied.set(targetMediaId, id);
						stepResult = { kind: 'saved', progress };
					} else {
						stepResult = { kind: 'stale' };
					}
				} catch (cause) {
					const lastApplied = applied.get(targetMediaId) ?? 0;
					stepResult = id < lastApplied
						? { kind: 'stale' }
						: { kind: 'error', message: cause instanceof Error ? cause.message : tr('Error saving progress.', 'Erro ao salvar progresso.') };
				}
				if (targetMediaId === mediaId) result = stepResult;
				// Always drain per mediaId so switching lessons never drops or overwrites an earlier lesson's queued position.
				const next = queued.entries().next();
				if (next.done) {
					current = null;
				} else {
					const [nextMediaId, nextPosition] = next.value;
					queued.delete(nextMediaId);
					current = { mediaId: nextMediaId, position: nextPosition };
				}
			}
		} finally {
			saving = false;
		}
		return result;
	}

	return {
		get saving() {
			return saving;
		},
		request(mediaId: string, position: number): Promise<SaveResult> {
			if (saving) {
				queued.set(mediaId, position);
				return Promise.resolve({ kind: 'queued' });
			}
			return run(mediaId, position);
		},
		reset() {
			queued.clear();
		}
	};
}
