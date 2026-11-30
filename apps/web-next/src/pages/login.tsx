import { useState, type FormEvent } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router';
import { CircleAlert, Info } from 'lucide-react';
import { PasswordField } from '@/components/password-field';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useLocale } from '@/hooks/use-locale';
import { LOCALE_LABELS, LOCALES, setLocale, tr } from '@/lib/i18n';
import { sessionExpiredNotice } from '@/lib/session-guard';
import { useSession, useSignIn } from '@/app/data';
import { cn } from '@/lib/utils';
import { CoverArt } from '@/components/cover-art';

/** Returns a same-app path only, never an external URL (open-redirect guard). */
function safeDestination(state: unknown): string {
	const from = (state as { from?: unknown } | null)?.from;
	return typeof from === 'string' && from.startsWith('/') && !from.startsWith('//') && from !== '/login' ? from : '/';
}

export function LoginPage() {
	const locale = useLocale();
	const session = useSession();
	const signIn = useSignIn();
	const navigate = useNavigate();
	const location = useLocation();
	const [username, setUsername] = useState('');
	const [password, setPassword] = useState('');
	const destination = safeDestination(location.state);

	if (session.data?.user) return <Navigate to={destination} replace />;

	function submit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (signIn.isPending) return;
		signIn.mutate({ username, password }, {
			onSuccess: () => navigate(destination, { replace: true }),
			onSettled: () => setPassword('')
		});
	}

	const error = signIn.error?.message || session.data?.error;
	const expired = location.state?.sessionExpired === true;
	// Fixed, well-separated hues (cover-g0,1,3,5,7,8) instead of the hash, which repeated colours.
	const SHELF_SLOTS = [0, 1, 3, 5, 7, 8];
	const shelf = [tr('Languages', 'Idiomas'), tr('Mathematics', 'Matemática'), tr('Programming', 'Programação'), tr('Science', 'Ciências'), tr('History', 'História'), tr('Music', 'Música')];
	return (
		<div className="grid min-h-dvh bg-background lg:grid-cols-2">
			<section aria-hidden="true" className="hidden flex-col justify-between gap-8 overflow-hidden bg-panel p-14 lg:flex" data-testid="brand-panel">
				<p className="font-heading text-xl font-semibold">LearnVault</p>
				<div className="mx-auto grid w-full max-w-[35rem] grid-cols-3 items-start gap-4">
					{[0, 1, 2].map((column) => (
						<div key={column} className={cn('flex flex-col gap-4', column === 1 && 'mt-10', column === 2 && 'mt-4')}>
							{shelf.slice(column * 2, column * 2 + 2).map((title, row) => (
								<div key={title} className="relative aspect-[4/3] overflow-hidden rounded-lg border border-border"><CoverArt title={title} total={0} slot={SHELF_SLOTS[column * 2 + row]} /></div>
							))}
						</div>
					))}
				</div>
				<div className="max-w-[30rem] space-y-2">
					<p className="font-heading text-3xl leading-tight font-semibold tracking-[-0.02em]">{tr('Your courses, on your server.', 'Seus cursos, no seu servidor.')}</p>
					<p className="text-[0.9375rem] leading-relaxed text-muted-foreground">{tr('Pick up where you left off, take notes at the exact moment and review with flashcards. Nothing leaves your network.', 'Retome de onde parou, anote no momento exato da aula e revise com cartões. Nada sai da sua rede.')}</p>
				</div>
			</section>
			<main id="main" className="flex min-w-0 flex-col justify-between gap-8 px-4 py-6 sm:px-6">
				<div role="group" aria-label={tr('Language', 'Idioma')} className="flex items-center justify-end text-sm">
					{LOCALES.map((value, index) => (
						<span key={value} className="flex items-center">
							{index > 0 && <span aria-hidden="true" className="text-border-strong">/</span>}
							<button
								type="button"
								lang={value}
								aria-pressed={locale === value}
								onClick={() => setLocale(value)}
								className={cn(
									'min-h-11 rounded-md px-3 transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
									locale === value ? 'font-semibold text-foreground' : 'text-muted-foreground hover:text-foreground'
								)}
							>
								{LOCALE_LABELS[value]}
							</button>
						</span>
					))}
				</div>
				<form onSubmit={submit} className="mx-auto w-full max-w-sm space-y-5">
					<p className="font-heading text-xl font-semibold lg:hidden">LearnVault</p>
					<div className="space-y-1.5">
						<h1 className="font-heading text-3xl font-semibold tracking-[-0.02em]">{tr('Sign in', 'Entrar')}</h1>
						<p className="text-sm text-muted-foreground">{tr('Use the account created by your server administrator.', 'Use a conta criada pelo administrador do servidor.')}</p>
					</div>
					{expired && !error && (
						<p role="status" className="flex items-start gap-3 rounded-lg bg-info-tint p-3 text-sm text-info">
							<Info aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
							{sessionExpiredNotice()}
						</p>
					)}
					{error && (
						<p id="login-error" role="alert" className="flex items-start gap-3 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">
							<CircleAlert aria-hidden="true" className="mt-0.5 size-5 shrink-0" />
							<span>{error}</span>
						</p>
					)}
					<div className="space-y-1.5">
						<Label htmlFor="username">{tr('Username', 'Usuário')}</Label>
						<Input id="username" name="username" className="h-12" autoComplete="username" autoCapitalize="none" spellCheck={false} required value={username} onChange={(event) => setUsername(event.target.value)} aria-describedby={error ? 'login-error' : undefined} />
					</div>
					<PasswordField id="password" label={tr('Password', 'Senha')} className="h-12" autoComplete="current-password" required value={password} onChange={(event) => setPassword(event.target.value)} aria-describedby={error ? 'login-error' : undefined} />
					<Button type="submit" size="lg" className="h-12 w-full" disabled={signIn.isPending}>
						{signIn.isPending ? tr('Signing in…', 'Entrando…') : tr('Sign in', 'Entrar')}
					</Button>
				</form>
				<p className="mx-auto w-full max-w-sm truncate text-xs text-muted-foreground">{window.location.host}</p>
			</main>
		</div>
	);
}
