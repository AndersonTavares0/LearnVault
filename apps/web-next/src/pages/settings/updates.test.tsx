import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setLocale } from '@/lib/i18n';
import { transport, type UpdateStatus } from '@/lib/transport';
import { UpdateSettings } from './updates';

const status: UpdateStatus = { current: '0.3.0', enabled: true, available: false, latest: null, releasedAt: null, url: null, changelog: null, checkedAt: '1', error: null };

function renderUpdates() {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
	render(<QueryClientProvider client={client}><UpdateSettings /></QueryClientProvider>);
}

afterEach(() => {
	cleanup();
	setLocale('en', null);
	vi.restoreAllMocks();
});

describe('update settings', () => {
	it('does not offer to check again when the installation does not support update checks', async () => {
		vi.spyOn(transport, 'updateHistory').mockResolvedValue([]);
		vi.spyOn(transport, 'checkUpdate').mockResolvedValue({ ...status, enabled: false });
		renderUpdates();

		expect(await screen.findByText('Installed version')).toBeTruthy();
		expect(await screen.findByText('0.3.0')).toBeTruthy();
		expect(screen.queryByRole('button', { name: 'Check for updates' })).toBeNull();
	});

	it('localizes the credential error of a forbidden update check in pt-BR', async () => {
		setLocale('pt-BR', null);
		vi.spyOn(transport, 'updateHistory').mockResolvedValue([]);
		vi.spyOn(transport, 'checkUpdate').mockResolvedValueOnce(status).mockRejectedValue(new Error('credentials_change_required'));
		renderUpdates();

		fireEvent.click(await screen.findByRole('button', { name: 'Verificar atualização' }));

		const alert = await screen.findByRole('alert');
		expect(alert.textContent).toBe('Troque sua senha no servidor antes de verificar atualizações.');
		expect(document.body.innerHTML).not.toContain('credentials_change_required');
	});

	it('falls back to a generic localized message for an unknown update error code', async () => {
		vi.spyOn(transport, 'updateHistory').mockResolvedValue([]);
		vi.spyOn(transport, 'checkUpdate').mockResolvedValueOnce(status).mockRejectedValue(new Error('update_gateway_unavailable'));
		renderUpdates();

		fireEvent.click(await screen.findByRole('button', { name: 'Check for updates' }));

		const alert = await screen.findByRole('alert');
		expect(alert.textContent).toBe('Could not complete the update request. Try again.');
		expect(document.body.innerHTML).not.toContain('update_gateway_unavailable');
	});

	it('keeps a message that is already localized', async () => {
		setLocale('pt-BR', null);
		vi.spyOn(transport, 'updateHistory').mockResolvedValue([]);
		vi.spyOn(transport, 'checkUpdate').mockResolvedValueOnce(status).mockRejectedValue(new Error('Não foi possível verificar a atualização.'));
		renderUpdates();

		fireEvent.click(await screen.findByRole('button', { name: 'Verificar atualização' }));

		expect((await screen.findByRole('alert')).textContent).toBe('Não foi possível verificar a atualização.');
	});

	it('describes Docker update outcomes in the selected language', async () => {
		setLocale('pt-BR', null);
		const entry = { timestamp: '2026-11-28T22:44:24Z', from: '0.9.6', to: '0.9.7', message: 'Raw Docker diagnostic' };
		vi.spyOn(transport, 'updateHistory').mockResolvedValue([
			{ ...entry, status: 'success' },
			{ ...entry, status: 'rollback' },
			{ ...entry, status: 'failed_pre_backup' },
		]);
		vi.spyOn(transport, 'checkUpdate').mockResolvedValue(status);
		renderUpdates();

		expect(await screen.findByText('Histórico de atualizações (3)')).toBeTruthy();
		expect(screen.getByText('Atualizado')).toBeTruthy();
		expect(screen.getByText('A versão anterior e seu backup foram restaurados.')).toBeTruthy();
		expect(screen.getByText('Falha no backup')).toBeTruthy();
		expect(screen.queryByText('Raw Docker diagnostic')).toBeNull();
	});
});
