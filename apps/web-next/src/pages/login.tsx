import { useEffect, useState, type FormEvent } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router';
import { Info, Moon, Sun } from 'lucide-react';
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
	const fieldLabel = 'text-[13px] font-medium text-foreground';
	const fieldLine = 'h-[42px] rounded-lg border border-border-strong bg-card px-3 text-sm shadow-none focus-visible:border-foreground focus-visible:ring-3 focus-visible:ring-ring/25 dark:bg-background';
	const footerButton = 'inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-md px-2 text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none';
	return (
		<div className="flex min-h-dvh flex-col gap-6 px-4 py-6 sm:px-6">
			<div className="flex flex-1 items-center justify-center">
			<main id="main" className="flex w-full max-w-[25rem] min-w-0 flex-col gap-3.5 rounded-[14px] border border-border bg-card px-6 py-8 sm:px-8">
				<h1 className="sr-only">{tr('Sign in', 'Entrar')}</h1>
				<p className="text-center font-reading text-xl font-medium">LearnVault</p>
				<p className="-mt-1 mb-1.5 text-center text-[13px] text-muted-foreground">{tr('Home server', 'Servidor de casa')} · {window.location.host}</p>
				<form onSubmit={submit} className="flex flex-col gap-3.5">
					{expired && !error && (
						<p role="status" className="flex items-start gap-3 rounded-[10px] bg-info-tint px-3.5 py-2.5 text-[13px] text-info">
							<Info aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
							{sessionExpiredNotice()}
						</p>
					)}
					<div aria-live="polite" className="empty:hidden">
						{error && <p id="login-error" role="alert" className="rounded-[10px] bg-destructive/10 px-3.5 py-2.5 text-[13px] text-destructive">{error}</p>}
					</div>
					<div className="space-y-1.5">
						<Label htmlFor="username" className={fieldLabel}>{tr('Username', 'Usuário')}</Label>
						<Input id="username" name="username" className={fieldLine} autoComplete="username" autoCapitalize="none" spellCheck={false} required value={username} onChange={(event) => setUsername(event.target.value)} aria-describedby={error ? 'login-error' : undefined} />
					</div>
					<PasswordField id="password" label={tr('Password', 'Senha')} labelClassName={fieldLabel} className={cn(fieldLine, 'pr-12')} autoComplete="current-password" required value={password} onChange={(event) => setPassword(event.target.value)} aria-invalid={error ? true : undefined} aria-describedby={error ? 'login-error' : undefined} />
					<label htmlFor="remember" className="flex min-h-11 cursor-pointer items-center gap-2 text-[13px]">
						<input id="remember" type="checkbox" checked={remember} onChange={(event) => setRemember(event.target.checked)} className="size-[15px] accent-primary" />
						{tr('Remember username on this device', 'Lembrar usuário neste aparelho')}
					</label>
					<Button type="submit" className="h-[42px] w-full text-[13px]" disabled={signIn.isPending}>
						{signIn.isPending ? tr('Signing in…', 'Entrando…') : tr('Sign in', 'Entrar')}
					</Button>
					{error && <p className="text-center text-xs text-muted-foreground">{tr('Forgot it? Ask the administrator to reset it.', 'Esqueceu? Peça ao administrador para redefinir.')}</p>}
				</form>
			</main>
			</div>
			<footer className="mx-auto flex w-full max-w-[25rem] flex-wrap items-center justify-center gap-x-4 text-[13px] text-muted-foreground">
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
