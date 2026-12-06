import { useEffect, useState, type FormEvent } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router';
import { CircleAlert, Info, Moon, Sun } from 'lucide-react';
import { useStore } from '@/hooks/use-store';
import { appearanceStore, resolveTheme, updateAppearance } from '@/lib/appearance';
import { safeStorage } from '@/app/preferences';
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

const REMEMBERED_KEY = 'learnvault-remembered-username';

// Opt-in convenience: only the username is ever stored, never the password or a token (docs/design/security.md).
function readRemembered(): string {
	try { return safeStorage()?.getItem(REMEMBERED_KEY) ?? ''; } catch { return ''; }
}
function writeRemembered(value: string | null) {
	try { if (value) safeStorage()?.setItem(REMEMBERED_KEY, value); else safeStorage()?.removeItem(REMEMBERED_KEY); } catch { /* storage blocked: nothing to remember */ }
}

export function LoginPage() {
	const locale = useLocale();
	const look = useStore(appearanceStore);
	const session = useSession();
	const signIn = useSignIn();
	const navigate = useNavigate();
	const location = useLocation();
	const [remembered] = useState(readRemembered);
	const [username, setUsername] = useState(remembered);
	const [password, setPassword] = useState('');
	const [remember, setRemember] = useState(remembered !== '');
	const [hasStored, setHasStored] = useState(remembered !== '');
	const destination = safeDestination(location.state);

	useEffect(() => {
		if (remembered) document.getElementById('password')?.focus();
	}, [remembered]);

	if (session.data?.user) return <Navigate to={destination} replace />;

	const dark = resolveTheme(look.theme) === 'dark';

	function forget() {
		writeRemembered(null);
		setHasStored(false);
		setRemember(false);
		setUsername('');
		document.getElementById('username')?.focus();
	}

	function submit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (signIn.isPending) return;
		signIn.mutate({ username, password }, {
			onSuccess: () => {
				writeRemembered(remember ? username : null);
				navigate(destination, { replace: true });
			},
			onSettled: () => setPassword('')
		});
	}

	const error = signIn.error?.message || session.data?.error;
	const expired = location.state?.sessionExpired === true;
	const fieldLabel = 'text-sm font-medium text-foreground';
	// Ledger-style field: underline only, 48px tall, keeps the Input's focus ring.
	const fieldLine = 'h-12 rounded-lg border border-border-strong bg-background px-3.5 text-base shadow-none focus-visible:border-foreground focus-visible:ring-3 focus-visible:ring-ring/25 dark:bg-background';
	const footerButton = 'inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-md px-2 text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none';
	return (
		<div className="flex min-h-dvh flex-col gap-6 px-4 py-6 sm:px-6">
			<main id="main" className="mx-auto flex w-full max-w-[25rem] min-w-0 flex-1 flex-col justify-center gap-6">
				<p className="text-center font-heading text-[1.75rem] font-semibold tracking-[-0.02em]">LearnVault</p>
				<form onSubmit={submit} className="space-y-5 sm:rounded-xl sm:border sm:border-border sm:bg-card sm:p-8 sm:shadow-sm">
					<div className="space-y-2">
						<h1 className="font-heading text-[1.625rem] leading-8 font-semibold tracking-[-0.02em]">{tr('Sign in', 'Entrar')}</h1>
						<p className="text-[15px] leading-[22px] text-muted-foreground">{tr("Use the account created by this server's administrator.", 'Use a conta criada pelo administrador deste servidor.')}</p>
					</div>
					{expired && !error && (
						<p role="status" className="flex items-start gap-3 rounded-lg bg-info-tint p-3 text-sm text-info">
							<Info aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
							{sessionExpiredNotice()}
						</p>
					)}
					<div aria-live="polite">
						{error && (
							<p id="login-error" role="alert" className="flex items-start gap-3 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">
								<CircleAlert aria-hidden="true" className="mt-0.5 size-5 shrink-0" />
								<span>{error}</span>
							</p>
						)}
					</div>
					<div className="space-y-2">
						<Label htmlFor="username" className={fieldLabel}>{tr('Username', 'Usuário')}</Label>
						<Input id="username" name="username" className={fieldLine} autoComplete="username" autoCapitalize="none" spellCheck={false} required value={username} onChange={(event) => setUsername(event.target.value)} aria-describedby={error ? 'login-error' : undefined} />
					</div>
					<PasswordField id="password" label={tr('Password', 'Senha')} labelClassName={fieldLabel} className={cn(fieldLine, 'pr-12')} autoComplete="current-password" required value={password} onChange={(event) => setPassword(event.target.value)} aria-describedby={error ? 'login-error' : undefined} />
					<label htmlFor="remember" className="flex min-h-11 cursor-pointer items-center justify-between gap-4 text-sm">
						<span>{tr('Remember username on this device', 'Lembrar usuário neste aparelho')}</span>
						<input id="remember" type="checkbox" checked={remember} onChange={(event) => setRemember(event.target.checked)} className="peer sr-only" />
						<span aria-hidden="true" className="relative h-6 w-11 shrink-0 rounded-full border border-[var(--track)] bg-[var(--study-rule)] transition-colors motion-reduce:transition-none peer-checked:border-primary peer-checked:bg-primary peer-focus-visible:ring-2 peer-focus-visible:ring-ring peer-focus-visible:ring-offset-2 peer-focus-visible:ring-offset-background peer-checked:[&>span]:translate-x-5">
							<span className="absolute top-0.5 left-0.5 size-4 rounded-full bg-background shadow-sm transition-transform motion-reduce:transition-none" />
						</span>
					</label>
					<Button type="submit" size="lg" className="h-12 w-full" disabled={signIn.isPending}>
						{signIn.isPending ? tr('Signing in…', 'Entrando…') : tr('Sign in', 'Entrar')}
					</Button>
				</form>
			</main>
			<footer className="mx-auto flex w-full max-w-[25rem] flex-wrap items-center justify-between gap-x-4 text-[13px] text-muted-foreground">
				<span className="min-w-0 truncate">{window.location.host}</span>
				<div className="flex flex-wrap items-center">
					<div role="group" aria-label={tr('Language', 'Idioma')} className="flex items-center">
						{LOCALES.map((value) => (
							<button key={value} type="button" lang={value} aria-pressed={locale === value} onClick={() => setLocale(value)} className={cn(footerButton, locale === value && 'font-semibold text-foreground')}>
								{LOCALE_LABELS[value]}
							</button>
						))}
					</div>
					<button type="button" className={footerButton} onClick={() => updateAppearance({ theme: dark ? 'light' : 'dark' }, safeStorage())}>
						{dark ? <Sun aria-hidden="true" className="size-4" /> : <Moon aria-hidden="true" className="size-4" />}
						<span className="sr-only">{dark ? tr('Switch to the light theme', 'Usar o tema claro') : tr('Switch to the dark theme', 'Usar o tema escuro')}</span>
					</button>
					{hasStored && <button type="button" className={footerButton} onClick={forget}>{tr('Forget this device', 'Esquecer neste aparelho')}</button>}
				</div>
			</footer>
		</div>
	);
}
