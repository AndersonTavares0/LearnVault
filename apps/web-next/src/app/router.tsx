import { createHashRouter, Navigate, useLocation, type RouteObject } from 'react-router';
import { lazy, Suspense, type ReactNode } from 'react';
import { useLocale } from '@/hooks/use-locale';
import { usePageTitle } from '@/hooks/use-page-title';
import { tr } from '@/lib/i18n';
import { href, locationFromHash } from '@/lib/router';
import { defaultRoute } from '@/lib/session';
import { transportKind } from '@/lib/transport';
import { AppShell } from './shell';
import { RouteError } from './route-error';
import { HomePage } from '@/pages/home';
import { CourseRoute } from '@/pages/course';
import { LoginPage } from '@/pages/login';
import { HistoryPage } from '@/pages/history';
import { SettingsPage } from '@/pages/settings';
import { YouPage } from '@/pages/you';

const ProgressPage = lazy(() => import('@/pages/progress').then((module) => ({ default: module.ProgressPage })));
const NotesPage = lazy(() => import('@/pages/notes').then((module) => ({ default: module.NotesPage })));
const ReviewPage = lazy(() => import('@/pages/review').then((module) => ({ default: module.ReviewPage })));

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
	return (
		<Suspense fallback={<p role="status" className="text-muted-foreground">{tr('Loading…', 'Carregando…')}</p>}>
			{children}
		</Suspense>
	);
}

export const routes: RouteObject[] = [
	...(transportKind === 'http' ? [{ path: '/login', element: <TitledPage en="Sign in" ptBr="Entrar"><LoginPage /></TitledPage> }] : []),
	{
		element: <AppShell />,
		errorElement: <RouteError />,
		children: [
			{ index: true, element: <TitledPage en="My learning" ptBr="Início"><HomePage /></TitledPage> },
			{ path: 'library', element: <TitledPage en="Library" ptBr="Biblioteca"><HomePage mode="library" /></TitledPage> },
			{ path: 'home', element: <Navigate to="/" replace /> },
			{ path: 'course/:courseId/*', element: <CourseRoute /> },
			{ path: 'progress', element: <TitledPage en="Your progress" ptBr="Seu progresso"><ProgressPage /></TitledPage> },
			{ path: 'review', element: <TitledPage en="Review" ptBr="Revisão"><ReviewPage /></TitledPage> },
			{ path: 'notes', element: <TitledPage en="Notes" ptBr="Notas"><NotesPage /></TitledPage> },
			{ path: 'history', element: <TitledPage en="Watch history" ptBr="Histórico de aulas"><HistoryPage /></TitledPage> },
			{ path: 'you', element: <TitledPage en="You" ptBr="Você"><YouPage /></TitledPage> },
			{ path: 'settings', element: <TitledPage en="Settings" ptBr="Configurações"><SettingsPage /></TitledPage> }
		]
	},
	{ path: '*', element: <LegacyRedirect /> }
];

export const createRouter = () => createHashRouter(routes);
