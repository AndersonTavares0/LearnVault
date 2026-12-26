import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { transport } from '@/lib/transport';
import { UserAvatar, writeAvatarVersion } from './user-avatar';

const user = { userId: 'u1', username: 'ana', displayName: 'Ana Silva' };

afterEach(() => {
	localStorage.clear();
	cleanup();
	vi.restoreAllMocks();
});

describe('UserAvatar', () => {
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
});
