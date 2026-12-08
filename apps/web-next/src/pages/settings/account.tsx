import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { PasswordField } from '@/components/password-field';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { getLocale, tr } from '@/lib/i18n';
import { transport, type User } from '@/lib/transport';
import { SettingsRow } from './rows';
import { keys } from '@/app/data';
import { safeStorage } from '@/app/preferences';

const AVATAR_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
const MAX_AVATAR_BYTES = 2 * 1024 * 1024;
const MIN_PASSWORD = 12;
const avatarKey = (userId: string) => `learnvault_avatar_${userId}`;

/** The avatar version busts the browser cache after an upload; it is per user and per browser. */
export function readAvatarVersion(userId: string): number {
	try {
		return Number(safeStorage()?.getItem(avatarKey(userId)) ?? 0) || 0;
	} catch {
		return 0;
	}
}

function writeAvatarVersion(userId: string, version: number) {
	try {
		if (version) safeStorage()?.setItem(avatarKey(userId), String(version));
		else safeStorage()?.removeItem(avatarKey(userId));
	} catch {
		// Without storage the avatar still shows until the next reload.
	}
}

/** Draws the chosen photo, centre-cropped, straight from the file: it never becomes a URL or markup. */
function PreviewCanvas({ file, label }: { file: File; label: string }) {
	const canvas = useRef<HTMLCanvasElement>(null);
	useEffect(() => {
		if (typeof createImageBitmap !== 'function') return;
		let live = true;
		createImageBitmap(file).then((bitmap) => {
			const context = canvas.current?.getContext('2d');
			if (live && context) {
				const side = Math.min(bitmap.width, bitmap.height);
				context.clearRect(0, 0, 160, 160);
				context.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, 160, 160);
			}
			bitmap.close();
		}).catch(() => { /* an unreadable image still uploads; the server validates it */ });
		return () => { live = false; };
	}, [file]);
	return <canvas ref={canvas} width={160} height={160} role="img" aria-label={label} className="size-20 rounded-full bg-muted" />;
}

/** Profile photo, validated in the browser before upload; the server stays the authority. */
export function AvatarSettings({ user }: { user: User }) {
	const input = useRef<HTMLInputElement>(null);
	const [version, setVersion] = useState(() => readAvatarVersion(user.userId));
	const [preview, setPreview] = useState<File | null>(null);
	const [failed, setFailed] = useState(false);
	const [message, setMessage] = useState('');

	const upload = useMutation({
		mutationFn: (file: File) => transport.uploadUserAvatar(file),
		onSuccess: ({ version: next }) => { writeAvatarVersion(user.userId, next); setVersion(next); setPreview(null); setFailed(false); setMessage(tr('Photo updated.', 'Foto atualizada.')); },
		onError: (error) => setMessage(error.message)
	});
	const remove = useMutation({
		mutationFn: () => transport.deleteUserAvatar(),
		onSuccess: () => { writeAvatarVersion(user.userId, 0); setVersion(0); setMessage(tr('Photo removed.', 'Foto removida.')); },
		onError: (error) => setMessage(error.message)
	});

	const choose = (event: ChangeEvent<HTMLInputElement>) => {
		const file = event.target.files?.[0];
		event.target.value = '';
		if (!file) return;
		if (!AVATAR_TYPES.includes(file.type.toLowerCase())) return setMessage(tr('Choose a PNG, JPEG or WebP image.', 'Escolha uma imagem PNG, JPEG ou WebP.'));
		if (file.size > MAX_AVATAR_BYTES) return setMessage(tr('The image is larger than 2 MiB. Choose a smaller one.', 'A imagem tem mais de 2 MiB. Escolha uma menor.'));
		setMessage('');
		setPreview(file);
	};

	const src = version && !failed ? transport.userAvatarUrl(version) : '';
	const initials = user.username.slice(0, 2).toUpperCase();
	return (
		<div className="flex flex-wrap items-center gap-x-4 gap-y-2 py-4">
			{preview ? <PreviewCanvas file={preview} label={tr('Preview of the new photo', 'Prévia da nova foto')} /> : src ? <img src={src} alt={tr(`Photo of ${user.username}`, `Foto de ${user.username}`)} onError={() => setFailed(true)} className="size-16 rounded-full object-cover" /> : <span aria-hidden="true" className="grid size-16 place-items-center rounded-full bg-[#45505C] text-[22px] font-medium text-white">{initials}</span>}
			<div className="min-w-0 flex-1 basis-48">
				<p className="text-sm font-medium">{tr('Photo', 'Foto')}</p>
				<p className="text-sm text-muted-foreground">{tr('PNG, JPEG or WebP up to 2 MB. Without a photo, your initials show.', 'PNG, JPG ou WebP até 2 MB. Sem foto, usamos suas iniciais.')}</p>
			</div>
			<div className="flex flex-wrap gap-2">
				<input ref={input} type="file" accept={AVATAR_TYPES.join(',')} onChange={choose} className="sr-only" id="avatar-file" tabIndex={-1} aria-hidden="true" />
				{preview ? (
					<>
						<Button disabled={upload.isPending} onClick={() => upload.mutate(preview)}>{upload.isPending ? tr('Saving…', 'Salvando…') : tr('Save photo', 'Salvar foto')}</Button>
						<Button variant="outline" onClick={() => setPreview(null)}>{tr('Cancel', 'Cancelar')}</Button>
					</>
				) : (
					<>
						<Button variant="outline" onClick={() => input.current?.click()}>{version ? tr('Change photo', 'Trocar foto') : tr('Add photo', 'Adicionar foto')}</Button>
						{version > 0 && <Button variant="ghost" disabled={remove.isPending} onClick={() => remove.mutate()}>{tr('Remove photo', 'Remover foto')}</Button>}
					</>
				)}
			</div>
			<p role="status" aria-live="polite" className="basis-full text-sm text-muted-foreground empty:hidden">{message}</p>
		</div>
	);
}

/** Username and password change; the server issues a new session and ends the others. */
export function CredentialsForm({ user }: { user: User }) {
	const client = useQueryClient();
	const navigate = useNavigate();
	const [current, setCurrent] = useState('');
	const [username, setUsername] = useState(user.username);
	const [password, setPassword] = useState('');
	const save = useMutation({
		mutationFn: () => transport.updateCredentials(username.trim(), password, current),
		onSuccess: (updated) => {
			client.setQueryData(keys.session, { user: updated, error: '' });
			setCurrent('');
			setPassword('');
			// Replacing the temporary password opens the library the banner kept shut.
			if (user.mustChangeCredentials && !updated.mustChangeCredentials) navigate('/', { replace: true });
		}
	});
	const tooShort = password.length > 0 && [...password].length < MIN_PASSWORD;
	const submit = (event: FormEvent) => {
		event.preventDefault();
		if (!tooShort && !save.isPending) save.mutate();
	};
	return (
		<form onSubmit={submit} className="divide-y divide-[var(--study-rule)]">
			<SettingsRow label={tr('Username', 'Usuário')} help={tr('Used to sign in.', 'Usado para entrar.')} htmlFor="new-username">
				<Input id="new-username" autoComplete="username" autoCapitalize="none" spellCheck={false} required value={username} onChange={(event) => setUsername(event.target.value)} className="w-full font-mono sm:w-60" />
			</SettingsRow>
			<SettingsRow label={tr('Current password', 'Senha atual')} help={tr('Needed to change the username or password.', 'Necessária para trocar usuário ou senha.')}>
				<div className="w-full sm:w-60"><PasswordField id="current-password" label={tr('Current password', 'Senha atual')} labelClassName="sr-only" autoComplete="current-password" required value={current} onChange={(event) => setCurrent(event.target.value)} /></div>
			</SettingsRow>
			<SettingsRow label={tr('New password', 'Nova senha')} help={<span id="new-password-hint" className={tooShort ? 'text-destructive' : undefined}>{tr(`Use at least ${MIN_PASSWORD} characters. A passphrase is easier to remember.`, `Use ao menos ${MIN_PASSWORD} caracteres. Uma frase-senha é mais fácil de lembrar.`)}</span>}>
				<div className="w-full sm:w-60"><PasswordField id="new-password" label={tr('New password', 'Nova senha')} labelClassName="sr-only" autoComplete="new-password" required value={password} onChange={(event) => setPassword(event.target.value)} aria-describedby="new-password-hint" aria-invalid={tooShort || undefined} /></div>
			</SettingsRow>
			<div className="flex flex-wrap items-center justify-end gap-3 py-3.5">
				{save.error && <p role="alert" className="mr-auto text-sm text-destructive">{save.error.message}</p>}
				{save.isSuccess && <p role="status" className="mr-auto text-sm">{tr('Credentials updated. Your other sessions were signed out.', 'Credenciais atualizadas. Suas outras sessões foram encerradas.')}</p>}
				<Button type="submit" disabled={save.isPending || tooShort}>{save.isPending ? tr('Saving…', 'Salvando…') : tr('Update credentials', 'Atualizar credenciais')}</Button>
			</div>
		</form>
	);
}

/** Friendly display name shown in greetings and account lists. */
export function ProfileNameForm({ user }: { user: User }) {
	const client = useQueryClient();
	const [draft, setDraft] = useState<string | null>(null);
	const value = draft ?? (user.displayName ?? '');
	const save = useMutation({
		mutationFn: (name: string | null) => transport.updateProfile!(name),
		onSuccess: (updated) => {
			setDraft(null);
			client.setQueryData(keys.session, { user: updated, error: '' });
			void client.invalidateQueries({ queryKey: ['admin-users'] });
		}
	});
	const normalizedDraft = value.trim();
	const currentName = (user.displayName ?? '').trim();
	const dirty = normalizedDraft !== currentName;
	return (
		<form
			onSubmit={(event) => {
				event.preventDefault();
				if (dirty && !save.isPending) save.mutate(normalizedDraft || null);
			}}
			className="divide-y divide-[var(--study-rule)]"
		>
			<SettingsRow label={tr('Display name', 'Nome de exibição')} help={tr('Shown in greetings and on your account instead of username. Optional.', 'Exibido nas saudações e na sua conta no lugar do usuário. Opcional.')} htmlFor="profile-display-name">
				<div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
					<Input
						id="profile-display-name"
						maxLength={80}
						placeholder={user.username}
						value={value}
						onChange={(event) => setDraft(event.target.value)}
						className="w-full sm:w-60"
					/>
					<Button type="submit" variant="outline" disabled={!dirty || save.isPending}>
						{save.isPending ? tr('Saving…', 'Salvando…') : tr('Save name', 'Salvar nome')}
					</Button>
				</div>
				{save.isError && <p role="alert" className="basis-full text-sm text-destructive">{save.error.message}</p>}
				{save.isSuccess && <p role="status" className="basis-full text-sm text-muted-foreground">{tr('Display name saved.', 'Nome de exibição salvo.')}</p>}
			</SettingsRow>
		</form>
	);
}

function summarizeUserAgent(ua: string | null): string {
	if (!ua) return tr('Browser session', 'Sessão de navegador');
	if (/Mobile|Android|iPhone|iPad/i.test(ua)) return tr('Mobile browser', 'Navegador móvel');
	if (/Edg\//.test(ua)) return 'Microsoft Edge';
	if (/Firefox\//.test(ua)) return 'Firefox';
	if (/Chrome\//.test(ua) && !/Chromium/.test(ua)) return 'Chrome';
	if (/Safari\//.test(ua) && !/Chrome/.test(ua)) return 'Safari';
	return ua.length > 48 ? `${ua.slice(0, 48)}…` : ua;
}

/** Active sessions owned by the signed-in user, with per-session revocation. */
export function SessionsList() {
	const client = useQueryClient();
	const sessions = useQuery({
		queryKey: ['account-sessions'],
		enabled: typeof transport.listSessions === 'function',
		queryFn: () => transport.listSessions!()
	});
	const revoke = useMutation({
		mutationFn: (sessionId: number) => transport.revokeSession!(sessionId),
		onSuccess: () => client.invalidateQueries({ queryKey: ['account-sessions'] })
	});
	const formatTime = (seconds: number | null) =>
		seconds ? new Date(seconds * 1000).toLocaleString(getLocale(), { dateStyle: 'short', timeStyle: 'short' }) : tr('Not recorded', 'Não registrado');

	if (sessions.isPending && !sessions.data) {
		return <p role="status" className="text-sm text-muted-foreground">{tr('Loading active sessions…', 'Carregando sessões ativas…')}</p>;
	}
	if (sessions.isError) {
		return <p role="alert" className="text-sm text-destructive">{sessions.error.message}</p>;
	}
	const items = sessions.data ?? [];
	if (items.length === 0) return null;

	return (
		<div className="overflow-hidden rounded-[14px] border border-[var(--study-rule)] bg-card">
			<div className="border-b border-[var(--study-rule)] px-5 py-3">
				<h3 className="text-sm font-semibold">{tr('Active sessions', 'Sessões ativas')}</h3>
				<p className="text-xs text-muted-foreground">{tr('Devices currently signed in to your account.', 'Dispositivos conectados à sua conta no momento.')}</p>
			</div>
			<ul className="divide-y divide-[var(--study-rule)]">
				{items.map((item) => (
					<li key={item.sessionId} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 text-sm">
						<div className="min-w-0 space-y-0.5">
							<p className="flex flex-wrap items-center gap-2 font-medium">
								<span>{summarizeUserAgent(item.userAgent)}</span>
								{item.isCurrent && (
									<span className="rounded-md bg-ink-blue-soft px-1.5 py-0.5 text-[11px] font-medium text-ink-blue-text">
										{tr('Current', 'Atual')}
									</span>
								)}
							</p>
							<p className="text-xs text-muted-foreground">
								{tr('Last active', 'Último acesso')}: {formatTime(item.lastSeenAt ?? item.createdAt)}
							</p>
						</div>
						{!item.isCurrent && typeof transport.revokeSession === 'function' && (
							<Button
								type="button"
								variant="outline"
								size="sm"
								disabled={revoke.isPending}
								onClick={() => revoke.mutate(item.sessionId)}
							>
								{tr('Sign out', 'Encerrar')}
							</Button>
						)}
					</li>
				))}
			</ul>
			{revoke.isError && <p role="alert" className="border-t border-[var(--study-rule)] px-5 py-2 text-sm text-destructive">{revoke.error.message}</p>}
		</div>
	);
}
