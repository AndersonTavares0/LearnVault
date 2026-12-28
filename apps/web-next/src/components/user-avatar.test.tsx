import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setLocale } from '@/lib/i18n';
import * as transportModule from '@/lib/transport';
import { desktopLocalUser } from '@/lib/session';
import { UserAvatar, userDisplayLabel, writeAvatarVersion } from './user-avatar';

const { transport } = transportModule;

const user = { userId: 'u1', username: 'ana', displayName: 'Ana Silva' };

afterEach(() => {
	setLocale('en');
	localStorage.clear();
	cleanup();
	vi.restoreAllMocks();
});

describe('UserAvatar', () => {
	it('shows the desktop library name in the active language', () => {
		vi.spyOn(transportModule, 'transportKind', 'get').mockReturnValue('desktop');
		expect(userDisplayLabel(desktopLocalUser)).toBe('Local library');
		setLocale('pt-BR');
		expect(userDisplayLabel(desktopLocalUser)).toBe('Biblioteca local');
	});

	it('uses a user-scoped avatar URL when no local version is stored and falls back to initials on error', () => {
		const url = vi.spyOn(transport, 'userAvatarUrl').mockImplementation((version, userId) => {
			const params = new URLSearchParams();
			if (userId) params.set('u', userId);
			if (version) params.set('v', String(version));
			return `/api/user/avatar?${params.toString()}`;
		});
		const { container } = render(<UserAvatar user={user} />);
		const img = container.querySelector('img');
		expect(url).toHaveBeenCalledWith(undefined, 'u1');
		expect(img?.getAttribute('src')).toBe('/api/user/avatar?u=u1');
		fireEvent.error(img!);
		expect(container.querySelector('img')).toBeNull();
		expect(container.querySelector('[data-initial="AN"]')).toBeTruthy();
	});

	it('falls back immediately to initials when the avatar is removed', () => {
		vi.spyOn(transport, 'userAvatarUrl').mockImplementation((version, userId) => `/api/user/avatar?u=${userId ?? ''}${version ? `&v=${version}` : ''}`);
		const { container } = render(<UserAvatar user={user} />);
		expect(container.querySelector('img')).toBeTruthy();
		act(() => writeAvatarVersion(user.userId, 0));
		expect(container.querySelector('img')).toBeNull();
		expect(container.querySelector('[data-initial="AN"]')).toBeTruthy();
	});

	it('skips the avatar request when the server reports avatarVersion: null and uses the server version when present', () => {
		const url = vi.spyOn(transport, 'userAvatarUrl').mockImplementation((version, userId) => `/api/user/avatar?u=${userId ?? ''}${version ? `&v=${version}` : ''}`);
		const { container, rerender } = render(<UserAvatar user={{ ...user, avatarVersion: null }} />);
		expect(container.querySelector('img')).toBeNull();
		expect(container.querySelector('[data-initial="AN"]')).toBeTruthy();
		expect(url).not.toHaveBeenCalled();

		rerender(<UserAvatar user={{ ...user, avatarVersion: 77 }} />);
		expect(container.querySelector('img')?.getAttribute('src')).toBe('/api/user/avatar?u=u1&v=77');
	});

	it('prefers the server avatarVersion (including null) over a stale localStorage version (D4)', () => {
		writeAvatarVersion(user.userId, 55);
		const url = vi.spyOn(transport, 'userAvatarUrl').mockImplementation((version, userId) => `/api/user/avatar?u=${userId ?? ''}${version ? `&v=${version}` : ''}`);
		const { container, rerender } = render(<UserAvatar user={{ ...user, avatarVersion: null }} />);
		expect(container.querySelector('img')).toBeNull();
		expect(container.querySelector('[data-initial="AN"]')).toBeTruthy();
		expect(url).not.toHaveBeenCalled();

		rerender(<UserAvatar user={{ ...user, avatarVersion: 88 }} />);
		expect(container.querySelector('img')?.getAttribute('src')).toBe('/api/user/avatar?u=u1&v=88');
	});
});
