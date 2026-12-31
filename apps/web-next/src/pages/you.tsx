import { ChartNoAxesColumn, ChevronRight, DatabaseBackup, FolderInput, LogOut, Moon, NotebookPen, Palette, Settings, Sun, UserRound, UsersRound, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { useSession } from '@/app/data';
import { safeStorage } from '@/app/preferences';
import { useSignOutFlow } from '@/app/sign-out';
import { UserAvatar, userDisplayLabel } from '@/components/user-avatar';
import { useLocale } from '@/hooks/use-locale';
import { useStore } from '@/hooks/use-store';
import { appearanceStore, resolveTheme, updateAppearance } from '@/lib/appearance';
import { tr } from '@/lib/i18n';
import { transportKind } from '@/lib/transport';

const ROW = 'flex min-h-12 w-full py-2 items-center gap-3 border-b border-[var(--study-rule)] px-4 text-left text-base last:border-b-0 hover:bg-[var(--sheet-soft)] focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none focus-visible:ring-inset';

function Row({ icon: Icon, children, to, onClick, value }: { icon: LucideIcon; children: ReactNode; to?: string; onClick?: () => void; value?: string }) {
	const body = (
		<>
			<Icon className="size-4.5 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
			<span className="min-w-0 flex-1 wrap-anywhere">{children}</span>
			{value && <span className="text-sm text-muted-foreground">{value}</span>}
			{to && <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />}
		</>
	);
	return to ? <Link to={to} className={ROW}>{body}</Link> : <button type="button" onClick={onClick} className={ROW}>{body}</button>;
}

function Group({ title, children }: { title: string; children: ReactNode }) {
	return (
		<section className="flex flex-col gap-2">
			<h2 className="text-base font-semibold">{title}</h2>
			<div className="overflow-hidden rounded-[var(--radius-lg)] border border-[var(--study-rule)] bg-card">{children}</div>
		</section>
	);
}

/**
 * "Você": the fifth tab of the phone bar (Mobile board, rule 01). Notes, history and settings live
 * here, together with the account controls the phone top bar no longer carries.
 */
export function YouPage() {
	useLocale();
	const user = useSession().data?.user;
	const look = useStore(appearanceStore);
	const { requestSignOut, dialog } = useSignOutFlow(user?.userId ?? '');
	const dark = resolveTheme(look.theme) === 'dark';
	const name = userDisplayLabel(user);
	const handle = user?.displayName?.trim() && user?.username ? `@${user.username}` : '';
	return (
		<div className="flex flex-col gap-6">
			<header className="flex items-center gap-3">
				<UserAvatar user={user} size="md" className="bg-[var(--brand)] text-[var(--brand-fg)] dark:bg-[var(--brand)] dark:text-[var(--brand-fg)]" />
				<div className="flex min-w-0 flex-col">
					<h1 className="study-page-title truncate">{tr('You', 'Você')}</h1>
					<p className="truncate text-sm text-muted-foreground">{name}{handle && ` · ${handle}`}{user?.isAdmin && ` · ${tr('Administrator', 'Administrador')}`}</p>
				</div>
			</header>
			<Group title={tr('Study', 'Estudo')}>
				<Row icon={ChartNoAxesColumn} to="/progress">{tr('Progress', 'Progresso')}</Row>
				<Row icon={NotebookPen} to="/notes">{tr('Notes', 'Notas')}</Row>
			</Group>
			<Group title={tr('Account', 'Conta')}>
				<Row icon={UserRound} to="/settings#profile">{tr('Profile', 'Perfil')}</Row>
				<Row icon={Palette} to="/settings#appearance">{tr('Appearance', 'Aparência')}</Row>
				<Row icon={dark ? Sun : Moon} onClick={() => updateAppearance({ theme: dark ? 'light' : 'dark' }, safeStorage())}>{dark ? tr('Switch to the light theme', 'Usar o tema claro') : tr('Switch to the dark theme', 'Usar o tema escuro')}</Row>
				<Row icon={Settings} to="/settings">{tr('Settings', 'Configurações')}</Row>
				{transportKind === 'http' && <Row icon={LogOut} onClick={requestSignOut}>{tr('Sign out', 'Sair')}</Row>}
			</Group>
			{user?.isAdmin && transportKind === 'http' && (
				<Group title={tr('Server', 'Servidor')}>
					<Row icon={UsersRound} to="/settings#users">{tr('Users', 'Usuários')}</Row>
					<Row icon={FolderInput} to="/settings#sources">{tr('Remote sources', 'Fontes remotas')}</Row>
					<Row icon={DatabaseBackup} to="/settings#backup">{tr('Backup', 'Backup')}</Row>
				</Group>
			)}
			{dialog}
		</div>
	);
}
