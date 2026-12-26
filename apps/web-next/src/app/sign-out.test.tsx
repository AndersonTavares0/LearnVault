import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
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
});
