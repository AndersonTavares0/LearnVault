import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { transport } from '@/lib/transport';
import { deleteWithUndo } from '@/lib/undo';
import { renderApp } from '@/test/render-app';

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

describe('sign-out flow', () => {
	it('explains when a pending deletion blocks sign-out instead of blaming the sign-out', async () => {
		const logout = vi.spyOn(transport, 'logout').mockResolvedValue(undefined);
		renderApp('/you');
		deleteWithUndo({
			ids: ['n1'],
			text: 'Note deleted',
			failureText: 'Could not delete the note. It is back in the list.',
			commit: () => Promise.reject(new Error('offline'))
		});

		fireEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
		const dialog = await screen.findByRole('alertdialog');
		expect(dialog.textContent).toContain('A pending deletion could not be saved');
		expect(dialog.textContent).not.toContain('did not confirm the sign-out');
		expect(logout).not.toHaveBeenCalled();

		fireEvent.click(screen.getByRole('button', { name: 'Sign out now' }));
		await waitFor(() => expect(logout).toHaveBeenCalledOnce());
	});

	it('leaves the account even when the learner changed page before the server answered', async () => {
		let answer!: () => void;
		vi.spyOn(transport, 'logout').mockReturnValue(new Promise<void>((resolve) => { answer = resolve; }));
		localStorage.setItem('learnvault_avatar_u1', 'x');
		const { router } = renderApp('/you');

		fireEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
		await waitFor(() => expect(transport.logout).toHaveBeenCalledOnce());
		await act(() => router.navigate('/'));
		answer();

		expect(await screen.findByLabelText('Username')).toBeTruthy();
		expect(router.state.location.pathname).toBe('/login');
		expect(screen.queryByText(/admin/)).toBeNull();
		expect(localStorage.getItem('learnvault_avatar_u1')).toBeNull();
	});
});
