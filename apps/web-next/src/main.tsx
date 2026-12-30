import { CSPProvider } from '@base-ui/react/csp-provider';
import { QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { RouterProvider } from 'react-router/dom';
import { expectsSignedIn, keys, prefetchStartup } from './app/data';
import { dataSettled, preloadPages } from './app/pages';
import { applyStoredPreferences } from './app/preferences';
import { createQueryClient } from './app/query-client';
import { createRouter } from './app/router';
import type { SessionBootstrap } from './lib/session';
import { installSessionGuard } from './lib/session-guard';
import './styles/app.css';

applyStoredPreferences();
installSessionGuard();
const client = createQueryClient();
// A failure here is reported by the screen, which asks again.
const session = prefetchStartup(client).catch(() => false);
const signedIn = async () => (await session) || Boolean(client.getQueryData<SessionBootstrap>(keys.session)?.user);
void preloadPages(window.location.hash, () => dataSettled(client), signedIn, expectsSignedIn());

createRoot(document.getElementById('app')!).render(
	<StrictMode>
		<CSPProvider disableStyleElements>
			<QueryClientProvider client={client}>
				<RouterProvider router={createRouter()} />
			</QueryClientProvider>
		</CSPProvider>
	</StrictMode>
);
