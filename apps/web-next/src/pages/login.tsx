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
	const fieldLabel = 'text-xs font-semibold tracking-wider text-muted-foreground uppercase';
	// Ledger-style field: underline only, 48px tall, keeps the Input's focus ring.
	const fieldLine = 'h-12 rounded-none border-0 border-b-[1.5px] border-border-strong bg-transparent px-0.5 text-base shadow-none dark:bg-transparent';
	return (
		<div className="ruled-paper flex min-h-dvh flex-col gap-8 px-4 py-6 sm:px-6">
			<header className="mx-auto flex w-full max-w-[68.75rem] items-center justify-between">
				<p className="font-heading text-[1.375rem] font-semibold tracking-[-0.02em]">LearnVault</p>
				<div role="group" aria-label={tr('Language', 'Idioma')} className="flex items-center text-sm">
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
			</header>
			<main id="main" className="mx-auto flex w-full min-w-0 flex-1 flex-col items-center justify-center gap-7">
				<div className="max-w-[35rem] text-center">
					<h1 className="font-heading text-3xl leading-[1.08] font-semibold tracking-[-0.03em] text-balance sm:text-5xl">{tr('Study what you already own.', 'Estude o que você já tem.')}</h1>
					<p className="mt-3 text-base leading-relaxed text-muted-foreground">{tr('Your courses stay in your folders. Nothing is copied, nothing leaves your network.', 'Seus cursos continuam nas suas pastas. Nada é copiado, nada sai da sua rede.')}</p>
				</div>
				<form onSubmit={submit} className="w-full max-w-[25rem] rounded-md border border-border bg-card shadow-sm">
					<h2 className="border-b-2 border-foreground px-7 py-3.5 font-heading text-lg font-semibold">{tr('Sign in', 'Entrar')}</h2>
					<div className="space-y-5 px-7 pt-6 pb-7">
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
						<div className="space-y-2">
							<Label htmlFor="username" className={fieldLabel}>{tr('Username', 'Usuário')}</Label>
							<Input id="username" name="username" className={fieldLine} autoComplete="username" autoCapitalize="none" spellCheck={false} required value={username} onChange={(event) => setUsername(event.target.value)} aria-describedby={error ? 'login-error' : undefined} />
						</div>
						<PasswordField id="password" label={tr('Password', 'Senha')} labelClassName={fieldLabel} className={cn(fieldLine, 'pr-12')} autoComplete="current-password" required value={password} onChange={(event) => setPassword(event.target.value)} aria-describedby={error ? 'login-error' : undefined} />
						<Button type="submit" size="lg" className="h-12 w-full" disabled={signIn.isPending}>
							{signIn.isPending ? tr('Signing in…', 'Entrando…') : tr('Sign in', 'Entrar')}
						</Button>
						<p className="text-xs text-muted-foreground">{tr('Use the account created by your server administrator.', 'Use a conta criada pelo administrador do servidor.')}</p>
					</div>
				</form>
			</main>
			<footer className="mx-auto flex w-full max-w-[68.75rem] flex-wrap justify-between gap-x-6 gap-y-1 text-xs text-muted-foreground">
				<span className="min-w-0 truncate">{window.location.host}</span>
				<span>{tr('Read only: your files are never changed.', 'Somente leitura: seus arquivos nunca são alterados.')}</span>
			</footer>
		</div>
	);
}
