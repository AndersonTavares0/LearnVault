import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { keys } from '@/app/data';
import { transport } from '@/lib/transport';
import { setLocale } from '@/lib/i18n';
import { admin, renderApp } from '@/test/render-app';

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

	it('has a functional h1 and no big headline, with visible labels and no version', async () => {
		renderApp('/login', { user: null });
		await screen.findByRole('heading', { name: 'Sign in' });
		expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
		expect(document.body.textContent).not.toContain('Study what you already own');
		expect(document.body.textContent).toContain("Use the account created by this server's administrator.");
		expect(document.querySelector('label[for="username"]')!.textContent).toBe('Username');
		expect(document.body.textContent).not.toMatch(/\bv?\d+\.\d+\.\d+\b/);
	});

	it('toggles the theme from the footer', async () => {
		renderApp('/login', { user: null });
		const before = await screen.findByRole('button', { name: /^Switch to the (dark|light) theme$/ });
		const name = before.textContent;
		fireEvent.click(before);
		await waitFor(() => expect(screen.getByRole('button', { name: /^Switch to the (dark|light) theme$/ }).textContent).not.toBe(name));
	});

	it('uses a single column with no images or external sources', async () => {
		renderApp('/login', { user: null });
		await screen.findByRole('heading', { name: 'Sign in' });
		expect(document.body.querySelectorAll('img, svg:not([aria-hidden="true"]), [src], [style*="url("]').length).toBe(0);
	});

	describe('remembered username', () => {
		const KEY = 'learnvault-remembered-username';
		const signInAs = async (name: string, remember: boolean) => {
			const login = vi.spyOn(transport, 'login').mockResolvedValue(admin);
			const view = renderApp('/login', { user: null });
			fireEvent.change(await screen.findByLabelText('Username'), { target: { value: name } });
			fireEvent.change(screen.getByLabelText('Password', { selector: 'input' }), { target: { value: 'secret-pw' } });
			const box = screen.getByLabelText('Remember username on this device') as HTMLInputElement;
			if (box.checked !== remember) fireEvent.click(box);
			fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
			await waitFor(() => expect(login).toHaveBeenCalled());
			return view;
		};
		beforeEach(() => localStorage.clear());
		afterEach(() => vi.restoreAllMocks());

		it('is off by default and saves only the username when checked', async () => {
			renderApp('/login', { user: null });
			expect((await screen.findByLabelText('Remember username on this device') as HTMLInputElement).checked).toBe(false);
			cleanup();
			await signInAs('ana', true);
			await waitFor(() => expect(localStorage.getItem(KEY)).toBe('ana'));
			expect(JSON.stringify({ ...localStorage })).not.toContain('secret-pw');
		});

		it('erases the value when signing in unchecked', async () => {
			localStorage.setItem(KEY, 'ana');
			await signInAs('ana', false);
			await waitFor(() => expect(localStorage.getItem(KEY)).toBeNull());
		});

		it('prefills, checks the box and focuses the password; Forget clears it', async () => {
			localStorage.setItem(KEY, 'ana');
			renderApp('/login', { user: null });
			expect((await screen.findByLabelText('Username') as HTMLInputElement).value).toBe('ana');
			expect((screen.getByLabelText('Remember username on this device') as HTMLInputElement).checked).toBe(true);
			expect(document.activeElement).toBe(screen.getByLabelText('Password', { selector: 'input' }));
			fireEvent.click(screen.getByRole('button', { name: 'Forget this device' }));
			expect(localStorage.getItem(KEY)).toBeNull();
			expect(screen.queryByRole('button', { name: 'Forget this device' })).toBeNull();
		});
	});
});
