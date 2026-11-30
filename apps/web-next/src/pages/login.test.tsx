import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { keys } from '@/app/data';
import { setLocale } from '@/lib/i18n';
import { renderApp } from '@/test/render-app';

afterEach(() => {
	cleanup();
	setLocale('en');
});

describe('Login page', () => {
	it('shows the labelled form in the main landmark', async () => {
		renderApp('/login', { user: null });
		expect((await screen.findByRole('heading', { name: 'Sign in' })).closest('main')).toBeTruthy();
		expect(screen.getByLabelText('Username')).toBeTruthy();
		expect(screen.getByLabelText('Password', { selector: 'input' })).toBeTruthy();
		expect(screen.getByRole('button', { name: 'Sign in' })).toBeTruthy();
	});

	it('shows the expired-session notice', async () => {
		const { router } = renderApp('/login', { user: null });
		await router.navigate('/login', { state: { sessionExpired: true } });
		expect((await screen.findByRole('status')).textContent).toBeTruthy();
	});

	it('shows the inline error as an alert linked to the fields', async () => {
		const { client } = renderApp('/login', { user: null });
		await screen.findByRole('heading', { name: 'Sign in' });
		act(() => client.setQueryData(keys.session, { user: null, error: 'Wrong username or password' }));
		expect((await screen.findByRole('alert')).textContent).toContain('Wrong username or password');
		expect(screen.getByLabelText('Username').getAttribute('aria-describedby')).toBe('login-error');
	});

	it('switches language', async () => {
		renderApp('/login', { user: null });
		fireEvent.click(await screen.findByRole('button', { name: 'Português (Brasil)' }));
		expect(await screen.findByRole('heading', { name: 'Entrar' })).toBeTruthy();
	});

	it('keeps the decorative brand panel hidden from assistive tech and offline', async () => {
		renderApp('/login', { user: null });
		const container = document.body;
		await screen.findByRole('heading', { name: 'Sign in' });
		const panel = container.querySelector('[data-testid="brand-panel"]')!;
		expect(panel.getAttribute('aria-hidden')).toBe('true');
		expect(container.querySelectorAll('img, [src], [style*="url("]').length).toBe(0);
	});

	it('gives the six decorative covers distinct hues and centres the shelf', async () => {
		renderApp('/login', { user: null });
		await screen.findByRole('heading', { name: 'Sign in' });
		const panel = document.querySelector('[data-testid="brand-panel"]')!;
		const slots = [...panel.querySelectorAll('.cover-plate')].map((el) => el.className.match(/cover-g\d/)?.[0]);
		expect(new Set(slots).size).toBe(6);
		expect(panel.querySelector('.grid')!.className).toContain('mx-auto');
	});
});
