import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, TriangleAlert, Upload } from 'lucide-react';
import { useRef, useState, type FormEvent } from 'react';
import { keys } from '@/app/data';
import { PasswordField } from '@/components/password-field';
import { QueryFailure } from '@/components/query-failure';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { Button, buttonVariants } from '@/components/ui/button';
import { getLocale, tr } from '@/lib/i18n';
import { href } from '@/lib/router';
import { transport } from '@/lib/transport';
import { cn } from '@/lib/utils';
import { SettingsGroup, SettingsRow } from './rows';
import { SwitchCard } from './switch-card';

export const MIN_BACKUP_PASSWORD = 12;

export type PasswordStrength = 'short' | 'fair' | 'strong';

/** Length first, variety second: a hint for the admin, never a gate (only the minimum length is enforced). */
export function passwordStrength(password: string): PasswordStrength {
	const length = [...password].length;
	if (length < MIN_BACKUP_PASSWORD) return 'short';
	const kinds = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((kind) => kind.test(password)).length;
	return length >= 20 || (length >= 16 && kinds >= 3) ? 'strong' : 'fair';
}

const strengthText = (strength: PasswordStrength) => ({
	short: tr('Too short: use at least 12 characters.', 'Curta demais: use pelo menos 12 caracteres.'),
	fair: tr('Acceptable. Longer is stronger; a few random words work well.', 'Aceitável. Quanto mais longa, melhor; algumas palavras aleatórias funcionam bem.'),
	strong: tr('Strong.', 'Forte.'),
})[strength];

/** Encrypted backups carry the `.lvbackup` extension; only those need a password to restore. */
export const isEncryptedBackupName = (name: string) => name.toLowerCase().endsWith('.lvbackup');

/** True when both fields hold the same password of acceptable length. */
export const canEncrypt = (password: string, confirm: string) => passwordStrength(password) !== 'short' && password === confirm;

function EncryptedDownload() {
	const [enabled, setEnabled] = useState(false);
	const [password, setPassword] = useState('');
	const [confirm, setConfirm] = useState('');
	const download = useMutation({ mutationFn: () => transport.downloadEncryptedBackup!(password), onSuccess: () => { setPassword(''); setConfirm(''); } });
	const strength = passwordStrength(password);
	const mismatch = confirm !== '' && confirm !== password;
	return (
		<>
			<SwitchCard role="switch" label={tr('Encrypt with a password', 'Criptografar com senha')} help={tr('Protects the file if it is copied or stored elsewhere.', 'Protege o arquivo se ele for copiado ou guardado em outro lugar.')} checked={enabled} onChange={setEnabled} />
			{enabled && (
				<form className="max-w-xl space-y-4 py-4" onSubmit={(event: FormEvent) => { event.preventDefault(); if (canEncrypt(password, confirm)) download.mutate(); }}>
					<p className="flex gap-2 text-sm"><TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />{tr('This password cannot be recovered. If you lose it, the backup cannot be opened by anyone, including us.', 'Esta senha não pode ser recuperada. Se você a perder, ninguém conseguirá abrir o backup, nem nós.')}</p>
					<PasswordField id="backup-password" label={tr('Backup password (12+ characters)', 'Senha do backup (12+ caracteres)')} autoComplete="new-password" value={password} onChange={(event) => setPassword(event.target.value)} />
					{password !== '' && <p role="status" className="text-sm text-muted-foreground">{strengthText(strength)}</p>}
					<PasswordField id="backup-password-confirm" label={tr('Confirm password', 'Confirmar senha')} autoComplete="new-password" value={confirm} onChange={(event) => setConfirm(event.target.value)} />
					{mismatch && <p role="alert" className="text-sm text-destructive">{tr('The passwords do not match.', 'As senhas não coincidem.')}</p>}
					<Button type="submit" variant="outline" disabled={!canEncrypt(password, confirm) || download.isPending}><Download />{download.isPending ? tr('Encrypting…', 'Criptografando…') : tr('Download encrypted backup (.lvbackup)', 'Baixar backup criptografado (.lvbackup)')}</Button>
					{download.error && <p role="alert" className="text-sm text-destructive">{download.error.message}</p>}
				</form>
			)}
		</>
	);
}

type DetectedBackupFormat = 'sqlite' | 'lvbackup' | 'invalid';

async function sniffBackupFormat(file: File): Promise<DetectedBackupFormat> {
	try {
		const buffer = await file.slice(0, 16).arrayBuffer();
		const header = new TextDecoder('latin1').decode(new Uint8Array(buffer));
		if (header.startsWith('LVBACKUP1\n')) return 'lvbackup';
		if (header.startsWith('SQLite format 3')) return 'sqlite';
		return 'invalid';
	} catch {
		return 'invalid';
	}
}

function Restore() {
	const client = useQueryClient();
	const [file, setFile] = useState<File | null>(null);
	const [format, setFormat] = useState<DetectedBackupFormat | null>(null);
	const [fileError, setFileError] = useState('');
	const [password, setPassword] = useState('');
	const [confirming, setConfirming] = useState(false);
	const pickSeq = useRef(0);
	const encrypted = format === 'lvbackup';
	const ready = file !== null && (format === 'sqlite' || format === 'lvbackup');
	const restore = useMutation({ mutationFn: () => transport.restoreBackup!(file!, encrypted ? password : undefined), onSettled: () => { setConfirming(false); setPassword(''); } });

	const onFilePick = async (picked: File | null) => {
		const seq = ++pickSeq.current;
		setFile(picked);
		setFormat(null);
		setFileError('');
		setPassword('');
		setConfirming(false);
		restore.reset();
		if (!picked) return;
		const detected = await sniffBackupFormat(picked);
		if (seq !== pickSeq.current) return;
		setFormat(detected);
		if (detected === 'invalid') {
			setFileError(tr('This file is not a LearnVault backup.', 'Este arquivo não é um backup do LearnVault.'));
		}
	};

	if (restore.isSuccess) {
		return (
			<div role="status" className="max-w-xl space-y-3 py-4 text-sm">
				<p className="font-medium">{tr('Backup restored. Everyone has been signed out.', 'Backup restaurado. Todos foram desconectados.')}</p>
				{restore.data.safetyCopy && <p className="text-muted-foreground">{tr(`A safety copy of the previous data was kept as ${restore.data.safetyCopy} in the server's data folder.`, `Uma cópia de segurança dos dados anteriores foi mantida como ${restore.data.safetyCopy} na pasta de dados do servidor.`)}</p>}
				<Button
					onClick={() => {
						client.setQueryData(keys.session, { user: null, error: '' });
						void client.invalidateQueries();
						window.location.replace(href('login'));
					}}
				>
					{tr('Sign in', 'Entrar')}
				</Button>
			</div>
		);
	}
	return (
		<div className="max-w-xl space-y-4 py-4">
			<div className="flex flex-wrap items-center gap-3">
				{/* The real file input stays focusable (sr-only); the outline label beside it is what sighted users see and click. */}
				<input id="backup-file" type="file" accept=".sqlite,.lvbackup" disabled={restore.isPending} aria-describedby="backup-file-name" className="peer sr-only" onChange={(event) => { void onFilePick(event.target.files?.[0] ?? null); }} />
				<label htmlFor="backup-file" className={cn(buttonVariants({ variant: 'outline' }), 'cursor-pointer peer-focus-visible:ring-3 peer-focus-visible:ring-ring peer-disabled:pointer-events-none peer-disabled:opacity-50')}><Upload />{tr('Choose backup file…', 'Escolher arquivo de backup…')}</label>
				<p id="backup-file-name" role="status" className="min-w-0 truncate text-sm text-muted-foreground">{file?.name ?? tr('No file chosen', 'Nenhum arquivo escolhido')}</p>
			</div>
			{encrypted && <PasswordField id="backup-restore-password" label={tr('Backup password', 'Senha do backup')} autoComplete="off" value={password} onChange={(event) => setPassword(event.target.value)} />}
			<Button variant="destructive" className="disabled:border disabled:border-[var(--study-rule)] disabled:bg-muted disabled:text-muted-foreground disabled:opacity-100" disabled={!ready || (encrypted && password === '') || restore.isPending} onClick={() => { if (ready) setConfirming(true); }}>{restore.isPending ? tr('Restoring…', 'Restaurando…') : tr('Restore from this backup…', 'Restaurar deste backup…')}</Button>
			{(fileError || restore.error) && <p role="alert" className="text-sm text-destructive">{fileError || restore.error?.message}</p>}
			<AlertDialog open={confirming} onOpenChange={(open) => !open && !restore.isPending && setConfirming(false)}>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>{tr('Replace everything on this server?', 'Substituir tudo neste servidor?')}</AlertDialogTitle>
						<AlertDialogDescription>{tr('This replaces all study data, accounts and settings on this server with the contents of the backup. A safety copy of the current data is kept in the server\'s data folder, and its file name is shown when the restore finishes. Everyone signs in again. Course files are not touched.', 'Isto substitui todos os dados de estudo, contas e configurações deste servidor pelo conteúdo do backup. Uma cópia de segurança dos dados atuais é mantida na pasta de dados do servidor, e o nome do arquivo aparece quando a restauração termina. Todos entram de novo. Os arquivos dos cursos não são tocados.')}</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel disabled={restore.isPending}>{tr('Cancel', 'Cancelar')}</AlertDialogCancel>
						<AlertDialogAction variant="destructive" disabled={restore.isPending} onClick={() => restore.mutate()}>{restore.isPending ? tr('Restoring…', 'Restaurando…') : tr('Replace and restore', 'Substituir e restaurar')}</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</div>
	);
}

/** The copy the server makes every day. Only the server's configuration turns it off or moves the folder. */
function AutomaticBackupRow() {
	const status = useQuery({ queryKey: ['automatic-backup'], queryFn: () => transport.automaticBackup!() });
	const data = status.data;
	if (status.isError && !data) return <div className="py-3.5"><QueryFailure message={status.error.message} retry={() => void status.refetch()} /></div>;
	return (
		<SettingsRow
			label={tr('Automatic backup', 'Backup automático')}
			help={data && !data.enabled
				? tr('Turned off in the server configuration.', 'Desligado na configuração do servidor.')
				: tr(`Every day with changes, keeping the last ${data?.keep ?? 7} copies on the server. They are on the server’s disk: if it is the same disk as the data, losing it loses the copies too.`, `Todo dia em que há mudanças, guardando as últimas ${data?.keep ?? 7} cópias no servidor. Elas ficam no disco do servidor: se for o mesmo disco dos dados, perdê-lo perde também as cópias.`)}
		>
			{data?.enabled && (
				<div className="min-w-0 space-y-1 text-sm sm:text-right">
					<p>{data.lastBackupAt === null
						? tr('No copy yet', 'Nenhuma cópia ainda')
						: new Date(data.lastBackupAt * 1000).toLocaleString(getLocale(), { dateStyle: 'medium', timeStyle: 'short' })}</p>
					{data.lastBackupName && <p className="font-mono text-xs break-all text-muted-foreground">{data.lastBackupName}</p>}
					{data.lastError && <p role="alert" className="text-destructive">{data.lastError === 'backup_inside_courses'
						? tr('The backup folder is inside a course folder. Choose another one in the server configuration.', 'A pasta de backup fica dentro de uma pasta de curso. Escolha outra na configuração do servidor.')
						: tr('The last attempt failed. Check the free space and the permissions of the backup folder. The server tries again every hour.', 'A última tentativa falhou. Verifique o espaço livre e as permissões da pasta de backup. O servidor tenta de novo a cada hora.')}</p>}
				</div>
			)}
		</SettingsRow>
	);
}

/** Admin-only backup tools of the server: plain or encrypted download, and restore. */
export function BackupSettings() {
	return (
		<div className="space-y-6">
			<SettingsGroup>
				<AutomaticBackupRow />
				<SettingsRow label={tr('Database copy', 'Cópia do banco')} help={tr('A single .sqlite file. Restores without a password.', 'Um único arquivo .sqlite. Restaura sem senha.')}>
					<a href="/api/admin/backup" download className={buttonVariants({ variant: 'outline' })}><Download />{tr('Download backup (.sqlite)', 'Baixar backup (.sqlite)')}</a>
				</SettingsRow>
			</SettingsGroup>
			<SettingsGroup title={tr('Encrypted backup (optional)', 'Backup criptografado (opcional)')} description={tr('Protects an exported .lvbackup file with a password.', 'Protege um arquivo .lvbackup exportado com senha.')}>
				<EncryptedDownload />
			</SettingsGroup>
			<SettingsGroup title={tr('Restore from a backup', 'Restaurar de um backup')} description={tr('Replaces the data on this server with a backup made by LearnVault.', 'Substitui os dados deste servidor por um backup feito pelo LearnVault.')}>
				<Restore />
			</SettingsGroup>
		</div>
	);
}
