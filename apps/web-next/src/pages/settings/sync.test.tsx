import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PLAYBACK_PREFERENCES_KEY } from '@/lib/player-preferences';
import { transport, type SyncResult, type SyncState } from '@/lib/transport';
import { SyncSettings } from './sync';

const state = (patch: Partial<SyncState> = {}): SyncState => ({ deviceId: 'device-1', pullCursor: 0, serverUrl: '', signedIn: false, pending: 0, refusedUnmatched: 0, refusedForbidden: 0, refusedRejected: 0, refusedToken: 'none', lastError: null, lastResult: null, ...patch });
const SYNC_METHODS = ['syncState', 'syncConfigure', 'syncSignIn', 'syncSignOut', 'syncNow', 'syncDiscardRefused'] as const;

function renderSync() {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	render(<QueryClientProvider client={client}><SyncSettings /></QueryClientProvider>);
}

beforeEach(() => {
	transport.syncState = vi.fn().mockResolvedValue(state());
	transport.syncConfigure = vi.fn().mockResolvedValue(state({ serverUrl: 'https://lv.example' }));
	transport.syncSignIn = vi.fn().mockResolvedValue(state({ serverUrl: 'https://lv.example', signedIn: true }));
	transport.syncSignOut = vi.fn().mockResolvedValue(state({ serverUrl: 'https://lv.example' }));
	transport.syncNow = vi.fn().mockResolvedValue({ pushed: 0, pulled: 0, pending: 0, error: null });
});
afterEach(() => {
	cleanup();
	window.localStorage.clear();
	for (const method of SYNC_METHODS) delete transport[method];
});

describe('sync settings', () => {
	it('refuses an address the Rust rule rejects and then opens the sign-in form', async () => {
		renderSync();
		const address = await screen.findByLabelText('Server address');
		for (const bad of ['lv.example', 'https://lv.example/course', 'https://user@lv.example', 'https://lv.example?x=1']) {
			fireEvent.change(address, { target: { value: bad } });
			expect(screen.getByRole('alert').textContent).toContain('Use http:// or https://');
			expect((screen.getByRole('button', { name: 'Save address' }) as HTMLButtonElement).disabled).toBe(true);
		}
		expect(transport.syncConfigure).not.toHaveBeenCalled();

		fireEvent.change(address, { target: { value: 'https://lv.example' } });
		fireEvent.click(screen.getByRole('button', { name: 'Save address' }));
		await waitFor(() => expect(transport.syncConfigure).toHaveBeenCalledWith('https://lv.example'));
		expect(await screen.findByRole('heading', { name: 'Sign in to sync' })).toBeTruthy();
	});

	it('signs in, never renders the password and shows the queue', async () => {
		transport.syncState = vi.fn().mockResolvedValue(state({ serverUrl: 'https://lv.example' }));
		transport.syncSignIn = vi.fn().mockResolvedValue(state({ serverUrl: 'https://lv.example', signedIn: true, pending: 2 }));
		renderSync();

		fireEvent.change(await screen.findByLabelText('Username'), { target: { value: 'ana' } });
		fireEvent.change(screen.getByLabelText('Password', { selector: 'input' }), { target: { value: 'segredo-secreto' } });
		fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));

		await waitFor(() => expect(transport.syncSignIn).toHaveBeenCalledWith('ana', 'segredo-secreto'));
		expect(await screen.findByText('Signed in to https://lv.example.')).toBeTruthy();
		expect(screen.getByText('2 change(s) waiting to upload.')).toBeTruthy();
		expect(screen.getByText(/Signing out keeps the queue on this device/)).toBeTruthy();
		expect(screen.queryByLabelText('Password', { selector: 'input' })).toBeNull();
		expect(document.body.innerHTML).not.toContain('segredo-secreto');
	});

	it('clears the password after a failed sign-in and keeps the error visible', async () => {
		transport.syncState = vi.fn().mockResolvedValue(state({ serverUrl: 'https://lv.example' }));
		transport.syncSignIn = vi.fn().mockRejectedValue(new Error('Usuário ou senha incorretos.'));
		renderSync();

		fireEvent.change(await screen.findByLabelText('Username'), { target: { value: 'ana' } });
		fireEvent.change(screen.getByLabelText('Password', { selector: 'input' }), { target: { value: 'senha-que-nao-fica' } });
		fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));

		await waitFor(() => expect((screen.getByLabelText('Password', { selector: 'input' }) as HTMLInputElement).value).toBe(''));
		expect(screen.getByRole('alert').textContent).toContain('Usuário ou senha incorretos.');
		expect(document.body.innerHTML).not.toContain('senha-que-nao-fica');
	});

	it('disables Sync now while a run is in flight and shows the outcome', async () => {
		let finish!: (result: SyncResult) => void;
		transport.syncNow = vi.fn(() => new Promise<SyncResult>((resolve) => { finish = resolve; }));
		transport.syncState = vi.fn()
			.mockResolvedValueOnce(state({ serverUrl: 'https://lv.example', signedIn: true, pending: 2 }))
			.mockResolvedValue(state({ serverUrl: 'https://lv.example', signedIn: true, pending: 0, lastResult: { pushed: 2, pulled: 1, pending: 0, error: null } }));
		renderSync();

		fireEvent.click(await screen.findByRole('button', { name: 'Sync now' }));
		expect(await screen.findByText('Syncing your changes…')).toBeTruthy();
		expect((screen.getByRole('button', { name: 'Sync now' }) as HTMLButtonElement).disabled).toBe(true);

		finish({ pushed: 2, pulled: 1, pending: 0, error: null });
		expect(await screen.findByText('Last sync: 2 sent to server, 1 received, 0 waiting.')).toBeTruthy();
		expect(screen.getByText('No changes waiting to upload.')).toBeTruthy();
		expect(screen.queryByText('Everything is synced.')).toBeNull();
		expect(screen.getByText(/Files are matched locally without sending paths or hashes/)).toBeTruthy();
		expect(screen.getByText(/Favorites, PDF marks, focus sessions and goals are not synced/)).toBeTruthy();
		expect((screen.getByRole('button', { name: 'Sync now' }) as HTMLButtonElement).disabled).toBe(false);
	});

	it('shows a failed run as an alert without dropping the queue', async () => {
		transport.syncState = vi.fn().mockResolvedValue(state({ serverUrl: 'https://lv.example', signedIn: true, pending: 5, lastError: 'session_expired', lastResult: { pushed: 0, pulled: 0, pending: 5, error: 'session_expired' } }));
		renderSync();

		expect(await screen.findByText('Session expired. Sign in again.')).toBeTruthy();
		expect(screen.getByText('5 change(s) waiting to upload.')).toBeTruthy();
		expect(screen.getByRole('alert').textContent).toContain('Session expired');
	});

	it('shows an outdated server alert without dropping the queue', async () => {
		transport.syncState = vi.fn().mockResolvedValue(state({ serverUrl: 'https://lv.example', signedIn: true, pending: 3, lastError: 'sync_server_outdated' }));
		renderSync();

		expect(await screen.findByText('This server is too old for sync. Update the server; your queue is kept.')).toBeTruthy();
		expect(screen.getByText('3 change(s) waiting to upload.')).toBeTruthy();
	});

	it('lists changes that could not be sent apart from the waiting ones and discards them after confirmation', async () => {
		const signedIn = { serverUrl: 'https://lv.example', signedIn: true, pending: 1 };
		transport.syncState = vi.fn().mockResolvedValue(state({ ...signedIn, refusedUnmatched: 4, refusedForbidden: 2, refusedRejected: 3, refusedToken: 'seen' }));
		transport.syncDiscardRefused = vi.fn().mockResolvedValue(state(signedIn));
		renderSync();

		expect(await screen.findByRole('heading', { name: '9 change(s) the last sync could not send' })).toBeTruthy();
		expect(screen.getByText('1 change(s) waiting to upload.')).toBeTruthy();
		expect(screen.getByText(/4: the server has no matching lesson/)).toBeTruthy();
		expect(screen.getByText(/2: your account has no access to the course/)).toBeTruthy();
		expect(screen.getByText(/3: the server does not accept them/)).toBeTruthy();

		fireEvent.click(screen.getByRole('button', { name: 'Discard these changes' }));
		expect(screen.getByRole('alertdialog').textContent).toContain('9 change(s) will never reach the server');
		fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
		expect(transport.syncDiscardRefused).not.toHaveBeenCalled();

		fireEvent.click(screen.getByRole('button', { name: 'Discard these changes' }));
		fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
		await waitFor(() => expect(transport.syncDiscardRefused).toHaveBeenCalledWith('seen'));
		expect(await screen.findByText('Changes discarded.')).toBeTruthy();
		expect(screen.queryByRole('heading', { name: /could not send/ })).toBeNull();
		expect(screen.getByText('1 change(s) waiting to upload.')).toBeTruthy();
	});

	it('shows why a discard failed and reloads the refused changes', async () => {
		const signedIn = { serverUrl: 'https://lv.example', signedIn: true };
		transport.syncState = vi.fn()
			.mockResolvedValueOnce(state({ ...signedIn, refusedRejected: 1 }))
			.mockResolvedValue(state({ ...signedIn, refusedRejected: 4 }));
		transport.syncDiscardRefused = vi.fn().mockRejectedValue(new Error('The refused changes are different now.'));
		renderSync();

		fireEvent.click(await screen.findByRole('button', { name: 'Discard these changes' }));
		fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
		expect((await screen.findByRole('alert')).textContent).toBe('The refused changes are different now.');
		expect(await screen.findByRole('heading', { name: '4 change(s) the last sync could not send' })).toBeTruthy();
		expect(screen.queryByText('Changes discarded.')).toBeNull();
	});

	it('refreshes cached study views after a sync pulls changes', async () => {
		let dueReads = 0;
		let preferenceReads = 0;
		const dueQuery = vi.fn(async () => ++dueReads);
		const preferenceQuery = vi.fn(async () => ({ videoSpeed: 1 + ++preferenceReads / 10, audioSpeed: 1, subtitleLanguage: '' }));
		function StudyViews() {
			const due = useQuery({ queryKey: ['flashcards', 'due'], queryFn: dueQuery, staleTime: Infinity });
			const preferences = useQuery({ queryKey: PLAYBACK_PREFERENCES_KEY, queryFn: preferenceQuery, staleTime: Infinity });
			return <p>{`${due.data ?? 0}:${preferences.data?.videoSpeed ?? 0}`}</p>;
		}
		transport.syncState = vi.fn().mockResolvedValue(state({ serverUrl: 'https://lv.example', signedIn: true }));
		const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
		render(<QueryClientProvider client={client}><StudyViews /><SyncSettings /></QueryClientProvider>);

		expect(await screen.findByText('1:1.1')).toBeTruthy();
		fireEvent.click(await screen.findByRole('button', { name: 'Sync now' }));
		expect(await screen.findByText('2:1.2')).toBeTruthy();
		expect(dueQuery).toHaveBeenCalledTimes(2);
		expect(preferenceQuery).toHaveBeenCalledTimes(2);
	});

	it('asks for confirmation before signing in to a different account with pending items', async () => {
		window.localStorage.setItem('learnvault.sync.lastAccount', JSON.stringify({ serverUrl: 'https://lv.example', username: 'ana' }));
		transport.syncState = vi.fn().mockResolvedValue(state({ serverUrl: 'https://lv.example', pending: 4 }));
		transport.syncSignIn = vi.fn().mockResolvedValue(state({ serverUrl: 'https://lv.example', signedIn: true, pending: 4 }));
		renderSync();

		expect(await screen.findByText('4 change(s) waiting to upload.')).toBeTruthy();
		fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'bia' } });
		fireEvent.change(screen.getByLabelText('Password', { selector: 'input' }), { target: { value: 'secret-pass' } });
		fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));

		expect(transport.syncSignIn).not.toHaveBeenCalled();
		expect(await screen.findByRole('alert')).toBeTruthy();
		expect(screen.getByText(/4 change\(s\) are waiting on this device from another account/)).toBeTruthy();

		fireEvent.click(screen.getByRole('button', { name: 'Confirm and sign in' }));
		await waitFor(() => expect(transport.syncSignIn).toHaveBeenCalledWith('bia', 'secret-pass'));
	});
});
