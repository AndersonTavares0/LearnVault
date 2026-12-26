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
	it('tries the avatar URL when no local version is stored and falls back to initials on error', () => {
		vi.spyOn(transport, 'userAvatarUrl').mockImplementation((version) => (version ? `/api/user/avatar?v=${version}` : '/api/user/avatar'));
		const { container } = render(<UserAvatar user={user} />);
		const img = container.querySelector('img');
		expect(img?.getAttribute('src')).toBe('/api/user/avatar');
		fireEvent.error(img!);
		expect(container.querySelector('img')).toBeNull();
		expect(container.querySelector('[data-initial="AN"]')).toBeTruthy();
	});

	it('falls back immediately to initials when the avatar is removed', () => {
		vi.spyOn(transport, 'userAvatarUrl').mockImplementation((version) => (version ? `/api/user/avatar?v=${version}` : '/api/user/avatar'));
		const { container } = render(<UserAvatar user={user} />);
		expect(container.querySelector('img')).toBeTruthy();
		act(() => writeAvatarVersion(user.userId, 0));
		expect(container.querySelector('img')).toBeNull();
		expect(container.querySelector('[data-initial="AN"]')).toBeTruthy();
	});
});
