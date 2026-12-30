import { useQuery } from '@tanstack/react-query';
import { Suspense, useState } from 'react';
import { ErrorBoundary } from '@/components/error-boundary';
import { TabsContent } from '@/components/ui/tabs';
import { tr } from '@/lib/i18n';
import { lazyPage } from '@/lib/lazy-page';
import { accountFetch } from '@/lib/transport';
import type { AiPanelProps } from './ai-panel';

// The desktop app makes no network request, so its bundle carries neither the panel nor the question below.
const desktop = __LEARNVAULT_TRANSPORT__ === 'desktop';
const AiPanel = desktop ? null : lazyPage(() => import('./ai-panel').then((module) => module.AiPanel));

/** The host that would receive lesson text, or null when AI is not set up or this account may not ask. */
export function useAiHost(userId: string | undefined): string | null {
	const status = useQuery({
		queryKey: ['ai', userId],
		enabled: !desktop && Boolean(userId),
		staleTime: 60_000,
		queryFn: async () => {
			if (desktop) return null;
			const response = await accountFetch('/api/ai');
			if (!response.ok) throw new Error(`AI status ${response.status}`);
			const { available, host } = await response.json() as { available?: unknown; host?: unknown };
			return available === true && typeof host === 'string' ? host : null;
		}
	});
	return status.data ?? null;
}

/**
 * The AI tab of the lesson tools. The panel loads on the first visit and stays, so switching tabs keeps the
 * conversation; the caller's `key` drops it, and cancels what is running, when the lesson changes.
 */
export function AiTabContent({ active, ...panel }: { active: boolean } & AiPanelProps) {
	const [visited, setVisited] = useState(active);
	if (active && !visited) setVisited(true);
	return (
		<TabsContent value="ai" keepMounted={visited} className="max-w-[72ch] py-5">
			{AiPanel && visited && (
				<ErrorBoundary>
					<Suspense fallback={<p role="status" className="text-sm text-muted-foreground">{tr('Loading…', 'Carregando…')}</p>}>
						<AiPanel {...panel} />
					</Suspense>
				</ErrorBoundary>
			)}
		</TabsContent>
	);
}
