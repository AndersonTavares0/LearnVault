import { isRouteErrorResponse, useRouteError } from 'react-router';
import { ErrorCard } from '@/components/query-failure';
import { useLocale } from '@/hooks/use-locale';
import { usePageTitle } from '@/hooks/use-page-title';
import { tr } from '@/lib/i18n';

/** Route-level error boundary: one broken page must not blank the whole app. The technical detail stays folded behind a disclosure. */
export function RouteError() {
	useLocale();
	const title = tr('This page did not open', 'Esta página não abriu');
	usePageTitle(title);
	const error = useRouteError();
	console.error(error);
	const detail = error instanceof Error ? error.message : isRouteErrorResponse(error) ? `${error.status} ${error.statusText}` : '';
	return (
		<main id="main" className="flex min-h-dvh w-full items-center justify-center px-4 py-12">
			<ErrorCard heading="h1" title={title} message={tr('The course may have been removed, or you may not have access to it.', 'O curso pode ter sido removido ou você não tem acesso a ele.')} detail={detail} retry={() => window.location.reload()} />
		</main>
	);
}
