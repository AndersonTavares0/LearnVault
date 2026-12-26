import { createHashRouter, Navigate, Outlet, useLocation, useOutletContext, useRouteError, type RouteObject } from 'react-router';
import { Suspense, type ReactNode } from 'react';
import { ErrorCard } from '@/components/query-failure';
import { useLocale } from '@/hooks/use-locale';
import { usePageTitle } from '@/hooks/use-page-title';
import { tr } from '@/lib/i18n';
import { PageLoadError } from '@/lib/lazy-page';
import { href, locationFromHash } from '@/lib/router';
import { defaultRoute } from '@/lib/session';
import { transportKind } from '@/lib/transport';
import { AppShell } from './shell';
import { pages } from './pages';
import { RouteError } from './route-error';

/** Strips the leading `#` so a legacy hash can be used as a router path. */
const toPath = (hash: string) => hash.replace(/^#/, '');

/**
 * Old links must keep working: `#/player/<course>/<lesson>` becomes the course route,
 * `#/statistics` and `#/focus` become `#/progress`. A loose file (`#/player/<path>`) opens the library.
 */
function LegacyRedirect() {
	const { pathname, search } = useLocation();
	const legacy = locationFromHash(`#${pathname}${search}`, defaultRoute(transportKind));
	if (legacy.route === 'statistics') return <Navigate to="/progress" replace />;
	if (legacy.route === 'player' && legacy.courseId && legacy.lessonPath) {
		return <Navigate to={toPath(href('course', legacy.courseId, legacy.lessonPath, legacy.positionSeconds))} replace />;
	}
	return <Navigate to={transportKind === 'desktop' ? '/' : '/login'} replace />;
}

function TitledPage({ en, ptBr, children }: { en: string; ptBr: string; children: ReactNode }) {
	useLocale();
	usePageTitle(tr(en, ptBr));
	return children;
}

/**
 * One boundary for every screen. Navigation is a transition, so the current screen stays until the next
 * chunk is ready; the fallback only shows on the first load.
 */
function PageBoundary() {
	useLocale();
	return (
		<Suspense fallback={<p role="status" className="text-muted-foreground">{tr('Loading…', 'Carregando…')}</p>}>
			<Outlet context={useOutletContext()} />
		</Suspense>
	);
}

/** After an upgrade the old chunks are gone: keep the shell and offer a reload. Other errors go to RouteError. */
function PageLoadFailure() {
	useLocale();
	const title = tr('This page did not load', 'Esta página não carregou');
	usePageTitle(title);
	const error = useRouteError();
	if (!(error instanceof PageLoadError)) throw error;
	return (
		<ErrorCard
			heading="h1"
			title={title}
			message={tr('LearnVault may have been updated, or the connection dropped. Trying again reloads the app.', 'O LearnVault pode ter sido atualizado ou a conexão caiu. Tentar de novo recarrega o aplicativo.')}
			detail={error.message}
			retry={() => window.location.reload()}
		/>
	);
}

export const routes: RouteObject[] = [
	...(transportKind === 'http' ? [{
		element: <PageBoundary />,
		errorElement: <PageLoadFailure />,
		children: [{ path: '/login', element: <TitledPage en="Sign in" ptBr="Entrar"><pages.login /></TitledPage> }]
	}] : []),
	{
		element: <AppShell />,
		errorElement: <RouteError />,
		children: [{
			element: <PageBoundary />,
			errorElement: <PageLoadFailure />,
			children: [
				{ index: true, element: <TitledPage en="My learning" ptBr="Início"><pages.home /></TitledPage> },
				{ path: 'library', element: <TitledPage en="Library" ptBr="Biblioteca"><pages.home mode="library" /></TitledPage> },
				{ path: 'home', element: <Navigate to="/" replace /> },
				{ path: 'course/:courseId/*', element: <pages.course /> },
				{ path: 'progress', element: <TitledPage en="Your progress" ptBr="Seu progresso"><pages.progress /></TitledPage> },
				{ path: 'review', element: <TitledPage en="Review" ptBr="Revisão"><pages.review /></TitledPage> },
				{ path: 'notes', element: <TitledPage en="Notes" ptBr="Notas"><pages.notes /></TitledPage> },
				{ path: 'history', element: <TitledPage en="Watch history" ptBr="Histórico de aulas"><pages.history /></TitledPage> },
				{ path: 'you', element: <TitledPage en="You" ptBr="Você"><pages.you /></TitledPage> },
				{ path: 'settings', element: <TitledPage en="Settings" ptBr="Configurações"><pages.settings /></TitledPage> }
			]
		}]
	},
	{ path: '*', element: <LegacyRedirect /> }
];

export const createRouter = () => createHashRouter(routes);
