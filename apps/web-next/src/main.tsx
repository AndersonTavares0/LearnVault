import { CSPProvider } from '@base-ui/react/csp-provider';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { RouterProvider } from 'react-router/dom';
import { preloadPages } from './app/pages';
import { applyStoredPreferences } from './app/preferences';
import { createRouter } from './app/router';
import { installSessionGuard } from './lib/session-guard';
import './styles/app.css';

applyStoredPreferences();
installSessionGuard();
void preloadPages(window.location.hash);

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false } } });

createRoot(document.getElementById('app')!).render(
	<StrictMode>
		<CSPProvider disableStyleElements>
			<QueryClientProvider client={queryClient}>
				<RouterProvider router={createRouter()} />
			</QueryClientProvider>
		</CSPProvider>
	</StrictMode>
);
