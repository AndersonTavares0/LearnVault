import { useMutation, useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { SettingsGroup, SettingsRow } from './rows';
import { getLocale, tr } from '@/lib/i18n';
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

function historyOutcome(status: string): { label: string; detail?: string } {
	switch (status) {
		case 'success':
			return { label: tr('Updated', 'Atualizado') };
		case 'rollback':
			return { label: tr('Rolled back', 'Revertido'), detail: tr('The previous version and your backup were restored.', 'A versão anterior e seu backup foram restaurados.') };
		case 'failed_pre_backup':
			return { label: tr('Backup failed', 'Falha no backup'), detail: tr('Check space and write permissions in the data folder. The installed version was kept.', 'Confira o espaço e as permissões de gravação na pasta de dados. A versão instalada foi mantida.') };
		case 'failed_download':
			return { label: tr('Image download failed', 'Falha ao baixar a imagem'), detail: tr('Check access to the image registry and try again.', 'Confira o acesso ao registro de imagens e tente novamente.') };
		case 'failed_verification':
			return { label: tr('Image verification failed', 'Falha ao verificar a imagem'), detail: tr('See the updater logs for the signature check. The installed version was kept.', 'Consulte os logs do atualizador para ver a verificação da assinatura. A versão instalada foi mantida.') };
		default:
			return { label: tr('Unknown update result', 'Resultado da atualização desconhecido'), detail: tr('See the updater logs for details.', 'Consulte os logs do atualizador para mais detalhes.') };
	}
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
	const historyEntries = history.data ?? [];
	const historyDate = new Intl.DateTimeFormat(getLocale(), { dateStyle: 'medium', timeStyle: 'short' });

	return (
		<div className="space-y-6">
			<SettingsGroup>
				<SettingsRow label={tr('Installed version', 'Versão instalada')} help={data ? <><span className="font-mono">{data.current}</span>{outcome === 'error' && <> · {updateMessage(data)}</>}</> : undefined}>
					{outcome !== 'disabled' && (
						<Button variant="outline" disabled={check.isPending} onClick={() => check.mutate()}>{check.isPending ? tr('Checking…', 'Verificando…') : tr('Check for updates', 'Verificar atualização')}</Button>
					)}
					{outcome === 'available' && transportKind === 'desktop' && (
						<Button disabled={install.isPending} onClick={() => install.mutate()}>{install.isPending ? tr('Downloading…', 'Baixando…') : tr('Update and restart', 'Atualizar e reiniciar')}</Button>
					)}
				</SettingsRow>
			</SettingsGroup>
			{data && outcome !== 'error' && (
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
			{historyEntries.length > 0 && (
				<details>
					<summary className="min-h-11 cursor-pointer content-center text-sm font-medium">{tr(`Update history (${historyEntries.length})`, `Histórico de atualizações (${historyEntries.length})`)}</summary>
					<ul className="mt-2 space-y-2 text-sm">
						{historyEntries.map((entry, index) => {
							const { label, detail } = historyOutcome(entry.status);
							const time = Date.parse(entry.timestamp);
							return (
								<li key={`${entry.timestamp}-${index}`}>
									<span className="font-medium">{label}</span>
									{' '}{entry.from} → {entry.to}
									{Number.isFinite(time) && <> · <time dateTime={entry.timestamp}>{historyDate.format(time)}</time></>}
									{detail && <p className="text-muted-foreground">{detail}</p>}
								</li>
							);
						})}
					</ul>
				</details>
			)}
		</div>
	);
}
