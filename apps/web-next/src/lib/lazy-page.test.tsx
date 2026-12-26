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

it('tries a refused chunk a second time', async () => {
	const load = vi.fn(async () => () => <p>Ready</p>).mockRejectedValueOnce(new TypeError('503'));
	const Page = lazyPage(load);
	render(<Suspense fallback={<p>Waiting</p>}><Page /></Suspense>);
	expect(await screen.findByText('Ready')).toBeTruthy();
	expect(load).toHaveBeenCalledTimes(2);
});

it('offers a reload when the chunk of a screen is gone', async () => {
	vi.spyOn(console, 'error').mockImplementation(() => {});
	const Missing = lazyPage(() => Promise.reject(new TypeError('Failed to fetch dynamically imported module')));
	await expect(Missing.preload()).rejects.toBeInstanceOf(PageLoadError);
	// The sign-in branch of the real routes, with its screen replaced by the missing one.
	const router = createMemoryRouter([{ ...routes[0], children: [{ path: '/', element: <Missing /> }] } as (typeof routes)[number]]);
	render(<RouterProvider router={router} />);
	expect(await screen.findByRole('heading', { name: 'This page did not load' })).toBeTruthy();
	expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
});
