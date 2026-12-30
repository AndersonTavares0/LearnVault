import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { transport, type Catalog } from '@/lib/transport';
import { admin, renderApp } from '@/test/render-app';
import { canEncrypt, isEncryptedBackupName, passwordStrength } from './backup';

const catalog: Catalog = { complete: true, looseFiles: [], nodes: [] };

// The page stacks every section, so other sections' alerts (unmocked lists) must not match.
const inBackup = () => within(document.getElementById('backup')!);

beforeEach(() => { vi.spyOn(transport, 'automaticBackup').mockResolvedValue({ enabled: true, keep: 7, lastBackupAt: null, lastBackupName: null, lastError: null }); });
afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

describe('backup helpers', () => {
	it('rates length first and requires a match to encrypt', () => {
		expect(passwordStrength('short')).toBe('short');
		expect(passwordStrength('exactly12chr')).toBe('fair');
		expect(passwordStrength('Correct-Horse-9-Battery')).toBe('strong');
		expect(canEncrypt('exactly12chr', 'exactly12chr')).toBe(true);
		expect(canEncrypt('exactly12chr', 'exactly12chR')).toBe(false);
		expect(canEncrypt('short', 'short')).toBe(false);
	});

	it('recognises encrypted backups by extension', () => {
		expect(isEncryptedBackupName('learnvault-backup-1.LVBACKUP')).toBe(true);
		expect(isEncryptedBackupName('learnvault-backup-1.sqlite')).toBe(false);
	});
});

describe('backup settings', () => {
	it('shows the last automatic copy and explains a failure', async () => {
		vi.spyOn(transport, 'automaticBackup').mockResolvedValue({ enabled: true, keep: 7, lastBackupAt: 1_800_000_000, lastBackupName: 'learnvault-auto-1800000000-ab12.sqlite', lastError: 'backup_failed' });
		renderApp('/settings#backup', { catalog, user: admin });
		expect(await screen.findByText('learnvault-auto-1800000000-ab12.sqlite')).toBeTruthy();
		expect(inBackup().getByText(/last 7 copies/)).toBeTruthy();
		expect(inBackup().getByRole('alert').textContent).toContain('tries again every hour');
	});

	it('says when automatic backup is turned off', async () => {
		vi.spyOn(transport, 'automaticBackup').mockResolvedValue({ enabled: false, keep: 7, lastBackupAt: null, lastBackupName: null, lastError: null });
		renderApp('/settings#backup', { catalog, user: admin });
		expect(await screen.findByText('Turned off in the server configuration.')).toBeTruthy();
	});

	it('keeps plain .sqlite separate from the optional encrypted backup subsection and requires matching passwords for .lvbackup', async () => {
		const download = vi.spyOn(transport, 'downloadEncryptedBackup').mockResolvedValue();
		renderApp('/settings#backup', { catalog, user: admin });
		expect(await screen.findByRole('link', { name: /Download backup/ })).toBeTruthy();
		const encryptedSection = screen.getByRole('region', { name: 'Encrypted backup (optional)' });
		expect(encryptedSection.contains(screen.getByRole('link', { name: /Download backup/ }))).toBe(false);
		fireEvent.click(screen.getByRole('switch', { name: /Encrypt with a password/ }));
		fireEvent.change(screen.getByLabelText('Backup password (12+ characters)'), { target: { value: 'a long enough pass' } });
		fireEvent.change(screen.getByLabelText('Confirm password'), { target: { value: 'different' } });
		expect(inBackup().getByRole('alert').textContent).toContain('do not match');
		const button = screen.getByRole('button', { name: /Download encrypted backup/ }) as HTMLButtonElement;
		expect(button.disabled).toBe(true);
		fireEvent.change(screen.getByLabelText('Confirm password'), { target: { value: 'a long enough pass' } });
		expect(button.disabled).toBe(false);
		fireEvent.click(button);
		await waitFor(() => expect(download).toHaveBeenCalledWith('a long enough pass'));
	});

	it('sniffs magic bytes, keeps .sqlite password-free, clears password on file switch, and rejects invalid files before confirming', async () => {
		const restore = vi.spyOn(transport, 'restoreBackup').mockResolvedValue({ safetyCopy: 'learnvault.rollback.1.bak' });
		const replaceSpy = vi.fn();
		const origLocation = window.location;
		Object.defineProperty(window, 'location', {
			configurable: true,
			value: { ...origLocation, replace: replaceSpy }
		});
		try {
			renderApp('/settings#backup', { catalog, user: admin });
			const input = await screen.findByLabelText('Choose backup file…');
			const open = screen.getByRole('button', { name: /Restore from this backup/ }) as HTMLButtonElement;

			// Unrecognized file is rejected immediately without opening the confirm dialog.
			fireEvent.change(input, { target: { files: [new File(['not a learnvault backup'], 'notes.txt')] } });
			expect((await inBackup().findByRole('alert')).textContent).toBe('This file is not a LearnVault backup.');
			expect(open.disabled).toBe(true);
			fireEvent.click(open);
			expect(screen.queryByRole('alertdialog')).toBeNull();

			// Valid encrypted .lvbackup prompts for a password.
			fireEvent.change(input, { target: { files: [new File(['LVBACKUP1\npayload'], 'b.lvbackup')] } });
			const pwInput = (await screen.findByLabelText('Backup password')) as HTMLInputElement;
			expect(inBackup().queryByRole('alert')).toBeNull();
			expect(open.disabled).toBe(true);
			fireEvent.change(pwInput, { target: { value: 'secret-passphrase' } });
			expect(open.disabled).toBe(false);

			// Switching to a plain .sqlite file hides and clears the password state.
			fireEvent.change(input, { target: { files: [new File(['SQLite format 3\0data'], 'b.sqlite')] } });
			await waitFor(() => expect(screen.queryByLabelText('Backup password')).toBeNull());
			expect(screen.getByText('b.sqlite').getAttribute('role')).toBe('status');
			await waitFor(() => expect(open.disabled).toBe(false));

			// Switching back to .lvbackup leaves the password empty.
			fireEvent.change(input, { target: { files: [new File(['LVBACKUP1\npayload'], 'b.lvbackup')] } });
			const freshPw = (await screen.findByLabelText('Backup password')) as HTMLInputElement;
			expect(freshPw.value).toBe('');
			fireEvent.change(freshPw, { target: { value: 'pw' } });
			fireEvent.click(open);
			expect(restore).not.toHaveBeenCalled();
			expect(await screen.findByText(/replaces all study data, accounts and settings/)).toBeTruthy();
			fireEvent.click(screen.getByRole('button', { name: 'Replace and restore' }));
			await waitFor(() => expect(restore).toHaveBeenCalledWith(expect.objectContaining({ name: 'b.lvbackup' }), 'pw'));
			expect(await screen.findByText(/learnvault\.rollback\.1\.bak/)).toBeTruthy();
			fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
			expect(replaceSpy).toHaveBeenCalledWith('#/login');
		} finally {
			Object.defineProperty(window, 'location', { configurable: true, value: origLocation });
		}
	});

	it('restores a plain .sqlite backup without a password and keeps the form on error', async () => {
		vi.spyOn(transport, 'restoreBackup').mockRejectedValue(new Error('Wrong password, or the file is damaged or has been changed.'));
		renderApp('/settings#backup', { catalog, user: admin });
		fireEvent.change(await screen.findByLabelText('Choose backup file…'), { target: { files: [new File(['SQLite format 3\0data'], 'b.sqlite')] } });
		const open = screen.getByRole('button', { name: /Restore from this backup/ }) as HTMLButtonElement;
		await waitFor(() => expect(open.disabled).toBe(false));
		fireEvent.click(open);
		fireEvent.click(await screen.findByRole('button', { name: 'Replace and restore' }));
		expect((await inBackup().findByRole('alert')).textContent).toContain('Wrong password');
		expect(screen.getByLabelText('Choose backup file…')).toBeTruthy();
	});
});
