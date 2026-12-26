import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { showToast, Toaster } from '@/components/ui/toaster';
import { deleteWithUndo, flushDeletes, pendingDeletes, setDeleteOwner } from './undo';

const settle = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));
const remove = (id: string, commit = vi.fn<() => Promise<unknown>>(() => Promise.resolve())) => {
	act(() => deleteWithUndo({ ids: [id], text: `${id} deleted`, failureText: `${id} is back`, commit }));
	return commit;
};
const hidden = () => [...pendingDeletes.get()];

beforeEach(() => {
	vi.useFakeTimers();
	render(<Toaster />);
	setDeleteOwner('u1');
});
afterEach(async () => {
	await act(() => flushDeletes());
	setDeleteOwner(null);
	setDeleteOwner('nobody');
	setDeleteOwner(null);
	cleanup();
	vi.useRealTimers();
});

describe('deleteWithUndo', () => {
	it('hides the item at once and sends the deletion when the toast closes', async () => {
		const commit = remove('a');
		await settle(7000);
		expect(hidden()).toEqual(['a']);
		expect(commit).not.toHaveBeenCalled();
		await settle(1500);
		expect(commit).toHaveBeenCalledOnce();
		expect(hidden()).toEqual([]);
		expect(screen.queryByText('a deleted')).toBeNull();
	});

	it('sends nothing after Undo', async () => {
		const commit = remove('a');
		await settle();
		fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
		expect(hidden()).toEqual([]);
		await settle(20_000);
		await act(() => flushDeletes());
		expect(commit).not.toHaveBeenCalled();
	});

	it('sends the deletion when its toast is closed by hand', async () => {
		const commit = remove('a');
		await settle();
		fireEvent.click(screen.getByLabelText('Close'));
		expect(commit).toHaveBeenCalledOnce();
	});

	it('waits while the pointer or the keyboard is on the toast', async () => {
		const commit = remove('a');
		await settle();
		const region = screen.getByRole('region', { name: 'Notifications' });
		fireEvent.mouseEnter(region);
		await settle(20_000);
		expect(commit).not.toHaveBeenCalled();
		fireEvent.keyDown(window, { key: 'F6' });
		fireEvent.mouseLeave(region);
		await settle(20_000);
		expect(document.activeElement).toBe(region);
		expect(commit).not.toHaveBeenCalled();
	});

	it('sends the first deletion when a second one starts', async () => {
		const first = remove('a');
		await settle(1000);
		const second = remove('b');
		await settle();
		expect(first).toHaveBeenCalledOnce();
		expect(second).not.toHaveBeenCalled();
		expect(hidden()).toEqual(['b']);
		fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
		await settle(20_000);
		expect(second).not.toHaveBeenCalled();
	});

	it('sends the deletion when another message takes the place of its toast', async () => {
		const commit = remove('a');
		await settle();
		act(() => { showToast({ text: 'Copied' }); });
		await settle();
		expect(commit).toHaveBeenCalledOnce();
		expect(screen.getByText('Copied')).toBeTruthy();
	});

	it('brings the item back and says so when the deletion fails', async () => {
		remove('a', vi.fn(() => Promise.reject(new Error('offline'))));
		await settle(8000);
		await settle();
		expect(hidden()).toEqual([]);
		expect(screen.getByText('a is back')).toBeTruthy();
	});

	it('reports the failure of the first only after the second can no longer be undone', async () => {
		remove('a', vi.fn(() => Promise.reject(new Error('offline'))));
		await settle();
		remove('b');
		await settle();
		expect(hidden()).toEqual(['b']);
		expect(screen.queryByText('a is back')).toBeNull();
		fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
		await settle();
		expect(screen.getByText('a is back')).toBeTruthy();
	});

	it('sends the deletion when the page goes away', async () => {
		const commit = remove('a');
		await act(async () => { window.dispatchEvent(new Event('pagehide')); });
		expect(commit).toHaveBeenCalledWith({ unloading: true });
		await settle();
		expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
	});

	it('never sends a deletion after its session ended, and tells only the same learner', async () => {
		const commit = remove('a');
		await settle();
		setDeleteOwner(null);
		expect(hidden()).toEqual([]);
		cleanup();
		render(<Toaster />);
		setDeleteOwner('u1');
		await settle();
		expect(screen.getByText('a is back')).toBeTruthy();

		setDeleteOwner(null);
		cleanup();
		render(<Toaster />);
		setDeleteOwner('u2');
		await settle(20_000);
		await act(() => flushDeletes());
		expect(screen.queryByText('a is back')).toBeNull();
		expect(commit).not.toHaveBeenCalled();
	});
});
