import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { keys } from '@/app/data';
import { pages } from '@/app/pages';
import { routes } from '@/app/router';
import { PLAYBACK_PREFERENCES_KEY } from '@/lib/player-preferences';
import type { Catalog, RewardSummary, StudyFavorites, StudyProgress, User } from '@/lib/transport';

// Screens are separate chunks; loading them first keeps every render synchronous.
await Promise.all(Object.values(pages).map((page) => page.preload()));

export const admin: User = { userId: 'u1', username: 'admin', role: 'admin', isAdmin: true, mustChangeCredentials: false, canTranscribe: true, canUseAi: true };

/** Renders the real routes with query data seeded, so no test touches the network. */
export function renderApp(path: string, seed: { user?: User | null; catalog?: Catalog | null; recent?: StudyProgress[] | null; favorites?: StudyFavorites; rewards?: RewardSummary } = {}) {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, refetchOnWindowFocus: false, networkMode: 'always' } } });
	client.setQueryData(keys.session, { user: seed.user === undefined ? admin : seed.user, error: '' });
	if (seed.catalog !== null) client.setQueryData(keys.catalog, seed.catalog ?? { complete: true, looseFiles: [], nodes: [] });
	if (seed.recent !== null) client.setQueryData(keys.recent, seed.recent ?? []);
	client.setQueryData(keys.favorites, seed.favorites ?? { courseIds: [], mediaIds: [] });
	client.setQueryData(PLAYBACK_PREFERENCES_KEY, { videoSpeed: 1, audioSpeed: 1, subtitleLanguage: '' });
	if (seed.rewards) client.setQueryData(keys.rewards, seed.rewards);
	const router = createMemoryRouter(routes, { initialEntries: [path] });
	render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>);
	return { router, client };
}
