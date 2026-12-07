import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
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
});
