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

	it('is a single column with the headline and no decorative panel, images or external sources', async () => {
		renderApp('/login', { user: null });
		await screen.findByRole('heading', { name: 'Sign in' });
		expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Study what you already own.');
		expect(document.querySelector('[data-testid="brand-panel"], .cover-plate')).toBeNull();
		expect(document.body.querySelectorAll('img, svg:not([aria-hidden="true"]), [src], [style*="url("]').length).toBe(0);
		expect(document.querySelector('footer')!.textContent).toContain('Read only: your files are never changed.');
	});
});
