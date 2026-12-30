import { cleanup, render, screen } from '@testing-library/react';
import { Suspense } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { routes } from '@/app/router';
import { lazyPage, PageLoadError } from './lazy-page';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it('renders a preloaded screen without showing the fallback', async () => {
	const Page = lazyPage(async () => () => <p>Ready</p>);
	await Page.preload();
	render(<Suspense fallback={<p>Waiting</p>}><Page /></Suspense>);
	expect(screen.getByText('Ready')).toBeTruthy();
});

it('shares one in-flight preload between route transitions', async () => {
	const load = vi.fn(async () => () => <p>Ready</p>);
	const Page = lazyPage(load);
	const first = Page.preload();
	const second = Page.preload();
	await Promise.all([first, second]);
	expect(first).toBe(second);
	expect(load).toHaveBeenCalledTimes(1);
});

it('retries after a failed preload instead of caching the failure forever', async () => {
	const load = vi.fn()
		.mockRejectedValueOnce(new TypeError('503'))
		.mockRejectedValueOnce(new TypeError('503'))
		.mockResolvedValue(() => <p>Ready</p>);
	const Page = lazyPage(load);
	await expect(Page.preload()).rejects.toBeInstanceOf(PageLoadError);
	await expect(Page.preload()).resolves.toBeTruthy();
	expect(load).toHaveBeenCalledTimes(3);
});

it('tries a refused chunk a second time', async () => {
	const load = vi.fn(async () => () => <p>Ready</p>).mockRejectedValueOnce(new TypeError('503'));
	const Page = lazyPage(load);
	render(<Suspense fallback={<p>Waiting</p>}><Page /></Suspense>);
	expect(await screen.findByText('Ready')).toBeTruthy();
	expect(load).toHaveBeenCalledTimes(2);
});

it.each(['sign-in', 'frame'])('offers a reload when a chunk is gone behind the %s boundary', async (boundary) => {
	vi.spyOn(console, 'error').mockImplementation(() => {});
	const Missing = lazyPage(() => Promise.reject(new TypeError('Failed to fetch dynamically imported module')));
	await expect(Missing.preload()).rejects.toBeInstanceOf(PageLoadError);
	// The real route, with its content replaced by the missing screen.
	const shell = routes.flatMap((route) => route.children ?? []).find((route) => route.children?.some((child) => child.children?.some((page) => page.path === 'course/:courseId/*')));
	const route = boundary === 'sign-in' ? { ...routes[0], children: [{ path: '/', element: <Missing /> }] } : { ...shell, path: '/', element: <Suspense><Missing /></Suspense>, children: [] };
	const router = createMemoryRouter([route as (typeof routes)[number]]);
	render(<RouterProvider router={router} />);
	expect(await screen.findByRole('heading', { name: 'This page did not load' })).toBeTruthy();
	expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
});
