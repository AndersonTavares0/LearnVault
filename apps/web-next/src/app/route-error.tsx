import { Link, useRouteError } from 'react-router';
import { Button } from '@/components/ui/button';
import { useLocale } from '@/hooks/use-locale';
import { usePageTitle } from '@/hooks/use-page-title';
import { tr } from '@/lib/i18n';

/** Route-level error boundary: one broken page must not blank the whole app. */
export function RouteError() {
	useLocale();
	const title = tr('This page hit a problem', 'Esta página teve um problema');
	usePageTitle(title);
	const error = useRouteError();
	// Details go to the console only; the page never renders raw error text.
	console.error(error);
	return (
		<main id="main" role="alert" className="flex min-h-dvh w-full items-center justify-center px-4 py-12">
			<div className="flex w-full max-w-xl flex-col items-center gap-2.5 rounded-[14px] border border-border bg-card px-6 py-12 text-center">
				<h1 className="font-reading text-[22px] leading-tight text-balance">{title}</h1>
				<p className="max-w-[23.75rem] text-[13px] text-secondary-foreground">{tr('Your courses and progress are safe. Reload the page, or go back to your library.', 'Seus cursos e progresso estão seguros. Recarregue a página ou volte para a biblioteca.')}</p>
				<div className="mt-1.5 flex flex-wrap justify-center gap-2">
					<Button render={<Link to="/" />}>{tr('Back to my learning', 'Voltar ao Início')}</Button>
					<Button variant="outline" onClick={() => window.location.reload()}>{tr('Reload', 'Recarregar')}</Button>
				</div>
			</div>
		</main>
	);
}
