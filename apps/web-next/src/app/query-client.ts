import { QueryClient } from '@tanstack/react-query';

/**
 * The server is on this computer or the local network, and the desktop app has none at all, so what the browser
 * says about the internet decides nothing: requests always go out and fail with a message when they must, instead
 * of waiting in silence. That mode turns off the refetch on reconnect, which a phone back on the Wi-Fi still needs.
 */
export const createQueryClient = () => new QueryClient({
	defaultOptions: {
		queries: { retry: 1, refetchOnWindowFocus: false, networkMode: 'always', refetchOnReconnect: true },
		mutations: { networkMode: 'always' }
	}
});
