import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { invalidateSyncedQueries } from '@/app/data';
import { ConfirmDelete } from '@/components/confirm-delete';
import { PasswordField } from '@/components/password-field';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { tr } from '@/lib/i18n';
import { transport, validSyncServerUrl, type SyncResult } from '@/lib/transport';

const syncKey = ['sync-state'] as const;
const lastAccountKey = 'learnvault.sync.lastAccount';

type LastAccount = { serverUrl: string; username: string };

function readLastAccount(): LastAccount | null {
	try {
		const raw = window.localStorage.getItem(lastAccountKey);
		if (!raw) return null;
		const parsed = JSON.parse(raw) as Partial<LastAccount>;
		return typeof parsed.serverUrl === 'string' && typeof parsed.username === 'string'
			? { serverUrl: parsed.serverUrl, username: parsed.username }
			: null;
	} catch {
		return null;
	}
}

function writeLastAccount(account: LastAccount) {
	try {
		window.localStorage.setItem(lastAccountKey, JSON.stringify(account));
	} catch {
		// Ignore storage quota or private browsing errors.
	}
}

function syncFailure(code: string): string {
	switch (code) {
		case 'not_configured': return tr('Set the server address first.', 'Defina o endereço do servidor primeiro.');
		case 'session_expired': return tr('Session expired. Sign in again.', 'Sessão expirada. Entre novamente.');
		case 'credentials_change_required': return tr('Change your password on the server before syncing.', 'Troque sua senha no servidor antes de sincronizar.');
		case 'sync_server_outdated': return tr('This server is too old for sync. Update the server; your queue is kept.', 'Este servidor é antigo demais para sincronizar. Atualize o servidor; sua fila foi mantida.');
		case 'sync_rejected': return tr('The server rejected some changes; they stay queued.', 'O servidor recusou algumas mudanças; elas continuam na fila.');
		case 'sync_in_progress': return tr('A sync is already running.', 'Já existe uma sincronização em andamento.');
		case 'sync_cancelled': return tr('The account or server changed during sync; the next sync starts over.', 'A conta ou o servidor mudou durante a sincronização; a próxima sincronização recomeça.');
		default: return tr('Sync failed. The queue is kept for the next attempt.', 'A sincronização falhou. A fila é mantida para a próxima tentativa.');
	}
}

function resultText(result: SyncResult): string {
	return tr(
		`Last sync: ${result.pushed} sent to server, ${result.pulled} received, ${result.pending} waiting.`,
		`Última sincronização: ${result.pushed} enviadas ao servidor, ${result.pulled} recebidas, ${result.pending} aguardando.`
	);
}

/** Server address, sign-in and the local queue. Desktop only: the section is registered there. */
export function SyncSettings() {
	const client = useQueryClient();
	const state = useQuery({ queryKey: syncKey, queryFn: () => transport.syncState!(), retry: false });
	const [draft, setDraft] = useState<string | null>(null);
	const [username, setUsername] = useState('');
	const [password, setPassword] = useState('');
	const [confirmAccountSwitch, setConfirmAccountSwitch] = useState(false);
	/** Token of the undelivered changes the open confirmation is about. */
	const [confirmDiscard, setConfirmDiscard] = useState<string | null>(null);
	const data = state.data;

	const url = draft ?? data?.serverUrl ?? '';
	const valid = validSyncServerUrl(url);

	const configure = useMutation({
		mutationFn: (value: string) => transport.syncConfigure!(value.trim()),
		onSuccess: (next) => { setDraft(null); client.setQueryData(syncKey, next); }
	});
	const signIn = useMutation({
		mutationFn: () => transport.syncSignIn!(username.trim(), password),
		onSuccess: (next) => {
			if (next.serverUrl) writeLastAccount({ serverUrl: next.serverUrl, username: username.trim().toLowerCase() });
			setConfirmAccountSwitch(false);
			client.setQueryData(syncKey, next);
		},
		// Never keep the password around after the attempt, successful or not.
		onSettled: () => setPassword('')
	});
	const signOut = useMutation({
		mutationFn: () => transport.syncSignOut!(),
		onSuccess: (next) => client.setQueryData(syncKey, next)
	});
	const syncNow = useMutation({
		mutationFn: () => transport.syncNow!(),
		onSuccess: () => Promise.all([state.refetch(), invalidateSyncedQueries(client)])
	});

	const discard = useMutation({
		mutationFn: (token: string) => transport.syncDiscardRefused!(token),
		onSuccess: (next) => client.setQueryData(syncKey, next),
		// The counts on screen may be stale: show the current ones before another try.
		onError: () => state.refetch()
	});

	if (!data) return state.error ? <p role="alert" className="text-sm text-destructive">{state.error.message}</p> : null;

	const error = state.error ?? configure.error ?? signIn.error ?? signOut.error ?? syncNow.error ?? discard.error;
	const refused = data.refusedUnmatched + data.refusedForbidden + data.refusedRejected;
	const queued = data.pending + refused;
	const saveServer = (event: FormEvent) => { event.preventDefault(); if (valid && !configure.isPending) configure.mutate(url); };
	const needsAccountConfirmation = (targetUser: string) => {
		if (queued <= 0) return false;
		const previous = readLastAccount();
		if (!previous) return false;
		return previous.serverUrl !== data.serverUrl || previous.username !== targetUser.trim().toLowerCase();
	};
	const submitSignIn = (event: FormEvent) => {
		event.preventDefault();
		if (!username.trim() || !password || signIn.isPending) return;
		if (needsAccountConfirmation(username) && !confirmAccountSwitch) {
			setConfirmAccountSwitch(true);
			return;
		}
		signIn.mutate();
	};

	return (
		<div className="max-w-xl space-y-6">
			<form onSubmit={saveServer} className="space-y-3">
				<div className="space-y-2">
					<Label htmlFor="sync-server-url">{tr('Server address', 'Endereço do servidor')}</Label>
					<Input id="sync-server-url" type="url" inputMode="url" autoComplete="url" spellCheck={false} placeholder="https://learnvault.example" value={url} aria-invalid={url !== '' && !valid} aria-describedby="sync-server-help" onChange={(event) => setDraft(event.target.value)} />
					<p id="sync-server-help" className="text-sm text-muted-foreground">{tr('The base address of your LearnVault server, with no path, query or login.', 'O endereço base do seu servidor LearnVault, sem caminho, parâmetros ou login.')}</p>
					{url !== '' && !valid && <p role="alert" className="text-sm text-destructive">{tr('Use http:// or https:// followed by the host only.', 'Use http:// ou https:// seguido apenas do host.')}</p>}
				</div>
				<Button type="submit" disabled={!valid || configure.isPending}>{configure.isPending ? tr('Saving…', 'Salvando…') : tr('Save address', 'Salvar endereço')}</Button>
			</form>

			{error && <p role="alert" className="text-sm text-destructive">{error.message}</p>}

			{data.serverUrl !== '' && !data.signedIn && (
				<form onSubmit={submitSignIn} className="space-y-3 border-t border-[var(--study-rule)] pt-5">
					<h3 className="text-sm font-semibold">{tr('Sign in to sync', 'Entre para sincronizar')}</h3>
					{data.pending > 0 && (
						<p className="text-sm text-muted-foreground">{tr(`${data.pending} change(s) waiting to upload.`, `${data.pending} alteração(ões) aguardando envio.`)}</p>
					)}
					<div className="grid gap-3 sm:grid-cols-2">
						<div className="space-y-2">
							<Label htmlFor="sync-username">{tr('Username', 'Usuário')}</Label>
							<Input id="sync-username" autoComplete="username" autoCapitalize="none" spellCheck={false} required value={username} onChange={(event) => { setUsername(event.target.value); setConfirmAccountSwitch(false); }} />
						</div>
						<PasswordField id="sync-password" label={tr('Password', 'Senha')} autoComplete="current-password" required value={password} onChange={(event) => setPassword(event.target.value)} />
					</div>
					{confirmAccountSwitch ? (
						<div role="alert" className="space-y-3 rounded-lg border border-destructive/40 bg-destructive/5 p-3">
							<p className="text-sm">{tr(
								`${queued} change(s) are waiting on this device from another account. Signing in will allow uploading them to ${username.trim()} on ${data.serverUrl}.`,
								`${queued} alteração(ões) aguardam neste dispositivo de outra conta. Entrar permitirá enviá-las para ${username.trim()} em ${data.serverUrl}.`
							)}</p>
							<div className="flex flex-wrap gap-2">
								<Button type="submit" disabled={signIn.isPending}>{tr('Confirm and sign in', 'Confirmar e entrar')}</Button>
								<Button type="button" variant="outline" onClick={() => setConfirmAccountSwitch(false)}>{tr('Cancel', 'Cancelar')}</Button>
							</div>
						</div>
					) : (
						<Button type="submit" disabled={!username.trim() || password === '' || signIn.isPending}>{signIn.isPending ? tr('Signing in…', 'Entrando…') : tr('Sign in', 'Entrar')}</Button>
					)}
				</form>
			)}

			{data.signedIn && (
				<div className="space-y-3 border-t border-[var(--study-rule)] pt-5">
					<p className="text-sm">{tr(`Signed in to ${data.serverUrl}.`, `Conectado a ${data.serverUrl}.`)}</p>
					<p className="text-sm text-muted-foreground">{data.pending === 0 ? tr('No changes waiting to upload.', 'Nenhuma alteração aguardando envio.') : tr(`${data.pending} change(s) waiting to upload.`, `${data.pending} alteração(ões) aguardando envio.`)}</p>
					<p role="status" aria-live="polite" className="text-sm empty:hidden">{syncNow.isPending ? tr('Syncing your changes…', 'Sincronizando suas alterações…') : ''}</p>
					{data.lastResult && !data.lastError && <p className="text-sm text-muted-foreground">{resultText(data.lastResult)}</p>}
					{data.lastError && <p role="alert" className="text-sm text-destructive">{syncFailure(data.lastError)}</p>}
					<div className="flex flex-wrap gap-2">
						<Button disabled={syncNow.isPending} onClick={() => syncNow.mutate()}>{tr('Sync now', 'Sincronizar agora')}</Button>
						<Button variant="outline" disabled={signOut.isPending} onClick={() => signOut.mutate()}>{signOut.isPending ? tr('Signing out…', 'Saindo…') : tr('Sign out', 'Sair')}</Button>
					</div>
					<p className="text-sm text-muted-foreground">{tr('Signing out keeps the queue on this device; it uploads after you sign in again.', 'Sair mantém a fila neste dispositivo; ela é enviada quando você entrar novamente.')}</p>
				</div>
			)}

			<p role="status" aria-live="polite" className="text-sm empty:hidden">{discard.isSuccess ? tr('Changes discarded.', 'Alterações descartadas.') : ''}</p>

			{refused > 0 && (
				<section aria-labelledby="sync-refused-title" className="space-y-3 border-t border-[var(--study-rule)] pt-5">
					<h3 id="sync-refused-title" className="text-sm font-semibold">{tr(`${refused} change(s) the last sync could not send`, `${refused} alteração(ões) que a última sincronização não conseguiu enviar`)}</h3>
					<ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
						{data.refusedUnmatched > 0 && <li>{tr(`${data.refusedUnmatched}: the server has no matching lesson for your account. The course may not be there, or your access to it ended. Each sync tries again, so they are sent if the lesson becomes available.`, `${data.refusedUnmatched}: o servidor não tem uma aula correspondente para a sua conta. O curso pode não estar lá, ou seu acesso a ele acabou. Cada sincronização tenta de novo, então elas são enviadas se a aula ficar disponível.`)}</li>}
						{data.refusedForbidden > 0 && <li>{tr(`${data.refusedForbidden}: your account has no access to the course. Each sync tries again, so they are sent if access returns.`, `${data.refusedForbidden}: sua conta não tem acesso ao curso. Cada sincronização tenta de novo, então elas são enviadas se o acesso voltar.`)}</li>}
						{data.refusedRejected > 0 && <li>{tr(`${data.refusedRejected}: the server does not accept them, because the content is invalid or another account already sent them.`, `${data.refusedRejected}: o servidor não as aceita, porque o conteúdo é inválido ou outra conta já as enviou.`)}</li>}
					</ul>
					<Button variant="outline" disabled={discard.isPending || syncNow.isPending} onClick={() => setConfirmDiscard(data.refusedToken)}>{tr('Discard these changes', 'Descartar estas alterações')}</Button>
					<ConfirmDelete
						open={confirmDiscard !== null}
						onOpenChange={(open) => { if (!open) setConfirmDiscard(null); }}
						title={tr('Discard these changes?', 'Descartar estas alterações?')}
						description={tr(
							`${refused} change(s) will never reach the server or your other devices, and a newer change from the server may replace them on this device. What you did stays on this device, and changes still waiting are kept. This cannot be undone.`,
							`${refused} alteração(ões) nunca chegarão ao servidor nem aos seus outros dispositivos, e uma alteração mais nova do servidor pode substituí-las neste dispositivo. O que você fez continua neste dispositivo, e as alterações que aguardam envio são mantidas. Não é possível desfazer.`
						)}
						label={tr('Discard', 'Descartar')}
						pending={discard.isPending}
						onConfirm={() => { discard.mutate(confirmDiscard!); setConfirmDiscard(null); }}
					/>
				</section>
			)}

			<div className="space-y-1.5 border-t border-[var(--study-rule)] pt-4 text-sm text-muted-foreground">
				<p>{tr('Progress, notes, bookmarks, flashcards, review undos and playback speeds are sent. Files are matched locally without sending paths or hashes; changes that cannot be sent stay queued until the server takes them or you discard them.', 'Progresso, notas, marcadores, flashcards, revisões desfeitas e velocidades de reprodução são enviados. Os arquivos são pareados localmente sem enviar caminhos ou hashes; as alterações que não puderam ser enviadas ficam na fila até o servidor aceitar ou você descartar.')}</p>
				<p>{tr('Favorites, PDF marks, focus sessions and goals are not synced.', 'Favoritos, marcações de PDF, sessões de foco e metas não são sincronizados.')}</p>
			</div>
		</div>
	);
}
