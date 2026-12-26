import { describe, expect, it } from 'vitest';
import { defaultRoute, desktopLocalUser, resolveSession } from './session';
import type { User } from './transport';

const user: User = { userId: 'u1', username: 'admin', role: 'admin', isAdmin: true, mustChangeCredentials: false };

describe('session bootstrap', () => {
	it('keeps the HTTP login reachable when the session probe fails', async () => {
		const session = await resolveSession(async () => {
			throw new Error('rede indisponível');
		});

		expect(session.user).toBeNull();
		expect(session.error).toBe('Could not connect to the service.');
	});

	it('keeps the user on screen when a later check fails', async () => {
		const session = await resolveSession(() => Promise.reject(new Error('503')), 'http', user);

		expect(session.user).toBe(user);
		expect(session.error).toBe('Could not connect to the service.');
	});

	it('uses the server session on HTTP', async () => {
		const session = await resolveSession(async () => user);

		expect(session.user).toBe(user);
		expect(session.error).toBe('');
	});

	it('uses the local identity on desktop without probing the server', async () => {
		let reads = 0;
		const session = await resolveSession(async () => {
			reads += 1;
			return null;
		}, 'desktop');

		expect(session.user).toMatchObject({ username: 'Biblioteca local', role: 'admin', mustChangeCredentials: false });
		expect(reads).toBe(0);
	});

	it('keeps the desktop local identity even without any imported course', () => {
		// The desktop home screen invites you to import a course; it cannot depend on
		// a prior configuration nor fall to the sign-in form.
		expect(desktopLocalUser.isAdmin).toBe(true);
	});
});

describe('build default route', () => {
	it('starts the HTTP build at login and the desktop build at home', () => {
		// The desktop has no session to start: a sign-in address makes no sense there.
		expect(defaultRoute('http')).toBe('login');
		expect(defaultRoute('desktop')).toBe('home');
	});
});
