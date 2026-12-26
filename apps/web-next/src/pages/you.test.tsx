import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { transport } from '@/lib/transport';
import { renderApp } from '@/test/render-app';

afterEach(cleanup);

describe('phone tab bar and "Você"', () => {
	it('has five tabs; notes, history and settings sit behind You', () => {
		renderApp('/');
		const tabs = within(screen.getByRole('navigation', { name: 'Sections' }));
		expect(tabs.getAllByRole('link').map((link) => link.textContent)).toEqual(['My learning', 'Library', 'Review', 'Progress', 'You']);
		expect(tabs.getByRole('link', { name: 'You' }).getAttribute('href')).toBe('/you');
	});

	it('marks You as current on the pages it opens', () => {
		renderApp('/notes');
		const you = within(screen.getByRole('navigation', { name: 'Sections' })).getByRole('link', { name: 'You' });
		expect(you.className).toContain('text-primary');
	});

	it('lists the pages and account controls the phone bar does not carry', () => {
		renderApp('/you');
		expect(screen.getByRole('heading', { level: 1, name: 'You' })).toBeTruthy();
		const main = within(screen.getByRole('main'));
		for (const [name, href] of [['Progress', '/progress'], ['Notes', '/notes'], ['Watch history', '/history'], ['Profile', '/settings#profile'], ['Appearance', '/settings#appearance'], ['Settings', '/settings']] as const) {
			expect(main.getByRole('link', { name }).getAttribute('href')).toBe(href);
		}
		expect(main.getByRole('button', { name: 'Sign out' })).toBeTruthy();
		fireEvent.click(main.getByRole('button', { name: /theme/ }));
		expect(document.documentElement.dataset.theme).toBe('dark');
	});

	it('stays signed in and offers a retry until the server confirms the sign-out', async () => {
		const logout = vi.spyOn(transport, 'logout').mockRejectedValueOnce(new Error('offline')).mockResolvedValue(undefined);
		const { router } = renderApp('/you');
		fireEvent.click(within(screen.getByRole('main')).getByRole('button', { name: 'Sign out' }));
		const dialog = await screen.findByRole('alertdialog', { name: 'You are still signed in' });
		expect(router.state.location.pathname).toBe('/you');
		fireEvent.click(within(dialog).getByRole('button', { name: 'Try again' }));
		await vi.waitFor(() => expect(router.state.location.pathname).toBe('/login'));
		expect(logout).toHaveBeenCalledTimes(2);
	});
});
