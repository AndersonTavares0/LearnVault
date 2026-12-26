import { showToast } from '@/components/ui/toaster';
import { tr } from './i18n';
import { createStore } from './store';

/**
 * Delayed deletion with Undo. The item leaves the screen at once and the request goes out when the toast closes,
 * so Undo recreates nothing.
 *
 *   const hidden = useStore(pendingDeletes);
 *   const visible = notes.filter((note) => !hidden.has(note.noteId));
 *   deleteWithUndo({
 *     ids: [note.noteId],
 *     text: tr('Note deleted', 'Nota excluída'),
 *     failureText: tr('Could not delete the note. It is back in the list.', '…'),
 *     commit: async () => { await transport.deleteNote(note.noteId); client.setQueryData(…without the note…); }
 *   });
 *
 * - Every list and count that shows the item filters by `pendingDeletes`.
 * - `commit` may run after the page that asked is gone: use `transport` and the query client, not component state.
 *   It removes the item from the query cache before it resolves, because the id stops being hidden then.
 * - When `commit` rejects, the ids show again with `failureText`. With several ids, drop each deleted one from the
 *   cache as it goes and reject at the end, so only those that failed come back.
 * - A second deletion, `pagehide` and sign-out send the pending one. A session that ends any other way drops it,
 *   and the same learner is told on return.
 */
export type Deletion = { ids: string[]; text: string; failureText: string; commit: (options?: { unloading?: boolean }) => Promise<unknown> };

/** Ids deleted on screen and not yet confirmed by the server. */
export const pendingDeletes = createStore<ReadonlySet<string>>(new Set());

let waiting: (Deletion & { close?: () => void }) | null = null;
const sending = new Set<Promise<boolean>>();
/** The learner the deletions belong to; kept after the session ends, for the notice on return. */
let owner: string | null = null;
let signedIn = false;
const failures = new Set<string>();

const reveal = (ids: string[]) => pendingDeletes.update((current) => new Set([...current].filter((id) => !ids.includes(id))));

/** A failure waits while another deletion can still be undone: its toast would take that Undo away. */
function showFailures() {
	if (!signedIn || waiting || failures.size === 0) return;
	const shown = [...failures];
	// Kept until its toast closes: an expired session takes the toast off the screen before it is read.
	showToast({ text: shown.join(' '), onClose: () => shown.forEach((text) => failures.delete(text)) });
}

async function send({ ids, failureText, commit }: Deletion, unloading: boolean): Promise<boolean> {
	const sender = owner;
	try {
		await commit(unloading ? { unloading: true } : undefined);
		return true;
	} catch {
		if (sender === owner) failures.add(failureText);
		return false;
	} finally {
		reveal(ids);
		queueMicrotask(showFailures);
	}
}

function sendWaiting(unloading = false) {
	if (!waiting) return;
	const request = send(waiting, unloading);
	waiting = null;
	sending.add(request);
	void request.then(() => sending.delete(request));
}

export function deleteWithUndo(deletion: Deletion): void {
	sendWaiting();
	const current: typeof waiting = { ...deletion };
	waiting = current;
	pendingDeletes.update((ids) => new Set([...ids, ...deletion.ids]));
	current.close = showToast({
		text: deletion.text,
		action: {
			label: tr('Undo', 'Desfazer'),
			onClick: () => {
				if (waiting !== current) return;
				waiting = null;
				reveal(deletion.ids);
				queueMicrotask(showFailures);
			}
		},
		onClose: () => { if (waiting === current) sendWaiting(); }
	});
}

/** Sends what is pending and waits for every request under way; false when one failed. */
export async function flushDeletes(unloading = false): Promise<boolean> {
	const close = waiting?.close;
	sendWaiting(unloading);
	close?.();
	return (await Promise.all(sending)).every(Boolean);
}

/** The shell names the signed-in learner, and null when the session ends: nothing pending outlives it. */
export function setDeleteOwner(userId: string | null): void {
	signedIn = userId !== null;
	if (userId !== null) {
		if (userId !== owner) failures.clear();
		owner = userId;
		queueMicrotask(showFailures);
		return;
	}
	if (waiting) failures.add(waiting.failureText);
	waiting = null;
	pendingDeletes.set(new Set());
}

window.addEventListener('pagehide', () => void flushDeletes(true));
