import { useMutation, useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { SettingsGroup, SettingsRow } from './rows';
import { tr } from '@/lib/i18n';
import { isCredentialsChange, transport, transportKind } from '@/lib/transport';
import { updateMessage, updateOutcome, updateReleaseUrl } from '@/lib/update';

const ERROR_CODE = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/;

/** Maps transport error identifiers to localized text; messages already localized pass through. */
function updateErrorText(error: Error | null): string | null {
	if (!error) return null;
	if (isCredentialsChange(error)) {
		return tr('Change your password on the server before checking for updates.', 'Troque sua senha no servidor antes de verificar atualizações.');
	}
	if (ERROR_CODE.test(error.message)) {
		return tr('Could not complete the update request. Try again.', 'Não foi possível concluir a solicitação de atualização. Tente novamente.');
	}
	return error.message || tr('Could not complete the update request. Try again.', 'Não foi possível concluir a solicitação de atualização. Tente novamente.');
}

/** Version, update check, desktop install and (server) update history. Admin-only on the server. */
export function UpdateSettings() {
	const status = useQuery({ queryKey: ['update'], queryFn: () => transport.checkUpdate(false), retry: false });
	const history = useQuery({ queryKey: ['update-history'], enabled: transportKind === 'http', queryFn: () => transport.updateHistory(), retry: false });
	const check = useMutation({ mutationFn: () => transport.checkUpdate(true), onSuccess: () => status.refetch() });
	const install = useMutation({ mutationFn: async () => { if (!transport.downloadUpdate || !(await transport.downloadUpdate())) throw new Error(tr('No update available to install right now.', 'Nenhuma atualização disponível para instalar agora.')); await transport.restartToUpdate?.(); } });
	const data = check.data ?? status.data;
	const outcome = data ? updateOutcome(data) : null;
	const releaseUrl = data ? updateReleaseUrl(data) : null;

	return (
		<div className="space-y-6">
			<SettingsGroup>
				<SettingsRow label={tr('Version', 'Versão')} help={data ? tr(`Installed version: ${data.current}`, `Versão instalada: ${data.current}`) : undefined}>
					{outcome !== 'disabled' && (
						<Button variant="outline" disabled={check.isPending} onClick={() => check.mutate()}>{check.isPending ? tr('Checking…', 'Verificando…') : tr('Check for updates', 'Verificar atualização')}</Button>
					)}
					{outcome === 'available' && transportKind === 'desktop' && (
						<Button disabled={install.isPending} onClick={() => install.mutate()}>{install.isPending ? tr('Downloading…', 'Baixando…') : tr('Update and restart', 'Atualizar e reiniciar')}</Button>
					)}
				</SettingsRow>
			</SettingsGroup>
			{data && (
				<p role="status" className="text-sm">
					{outcome === 'disabled' && transportKind === 'desktop' ? (
						<>{tr('This installation is updated manually. Download and install the latest Flatpak bundle from ', 'Esta instalação é atualizada manualmente. Baixe e instale o pacote Flatpak mais recente em ')}<a href="https://github.com/AndersonTavares0/LearnVault/releases/latest" target="_blank" rel="noopener noreferrer" className="font-medium underline underline-offset-4">GitHub Releases</a>.</>
					) : (
						<>{updateMessage(data)} {releaseUrl && <a href={releaseUrl} target="_blank" rel="noopener noreferrer" className="font-medium underline underline-offset-4">{tr('Release notes', 'Notas da versão')}</a>}</>
					)}
				</p>
			)}
			{(check.error || install.error) && <p role="alert" className="text-sm text-destructive">{updateErrorText(check.error ?? install.error)}</p>}
			{outcome === 'available' && data?.changelog && (
				<details>
					<summary className="min-h-11 cursor-pointer content-center text-sm font-medium">{tr('What’s new', 'Novidades')}</summary>
					{/* Text only: the changelog comes from the network and is never rendered as HTML. */}
					<pre className="mt-2 text-sm whitespace-pre-wrap">{data.changelog}</pre>
				</details>
			)}
			{(history.data?.length ?? 0) > 0 && (
				<details>
					<summary className="min-h-11 cursor-pointer content-center text-sm font-medium">{tr(`Update history (${history.data!.length})`, `Histórico de atualizações (${history.data!.length})`)}</summary>
					<ul className="mt-2 space-y-2 text-sm">
						{history.data!.map((entry, index) => (
							<li key={`${entry.timestamp}-${index}`}>
								<span className="font-medium">{entry.status === 'success' ? tr('Updated', 'Atualizado') : entry.status === 'rollback' ? tr('Rolled back', 'Revertido') : entry.status}</span>
								{' '}{entry.from} → {entry.to} · <time dateTime={entry.timestamp}>{entry.timestamp}</time>
								{entry.message && <p className="text-muted-foreground">{entry.message}</p>}
							</li>
						))}
					</ul>
				</details>
			)}
		</div>
	);
}
