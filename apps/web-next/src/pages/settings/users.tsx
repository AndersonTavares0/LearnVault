import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useSession } from '@/app/data';
import { PasswordField } from '@/components/password-field';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { getLocale, tr } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { courseIdOf, transport, type CatalogNode, type LocalUser } from '@/lib/transport';

/** Opens the inline form with the first field ready to type in. */
const focusOnMount = (node: HTMLInputElement | null) => { node?.focus(); node?.scrollIntoView?.({ block: 'center' }); };

const usersKey = ['admin-users'] as const;
const ROW_GRID = 'grid grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,1.3fr)_4.5rem] items-center gap-x-4 px-5';

/** Course access for one account: everything, or exactly the ticked courses. */
function AccessPicker({ id, courses, unrestricted, selected, onChange }: { id: string; courses: CatalogNode[]; unrestricted: boolean; selected: string[]; onChange: (next: { unrestricted: boolean; selected: string[] }) => void }) {
	// A long list of checkboxes pushes the rest of the form off the screen, so the ticked
	// courses live in a bounded box with a filter once there are more than a handful.
	const [filter, setFilter] = useState('');
	const query = filter.trim().toLowerCase();
	const visible = query ? courses.filter((course) => course.title.toLowerCase().includes(query)) : courses;
	const toggle = (courseId: string, checked: boolean) => onChange({ unrestricted, selected: checked ? [...selected, courseId] : selected.filter((item) => item !== courseId) });
	return (
		<fieldset className="min-w-0 space-y-2">
			<legend className="text-sm font-medium">{tr('Course access', 'Acesso a cursos')}</legend>
			<label className="flex min-h-11 items-center gap-3 text-sm">
				<input type="checkbox" className="size-5 accent-[var(--primary)]" checked={unrestricted} onChange={(event) => onChange({ unrestricted: event.target.checked, selected })} />
				{tr('All courses, including ones added later', 'Todos os cursos, inclusive os adicionados depois')}
			</label>
			{!unrestricted && (
				<div className="space-y-2 rounded-lg bg-muted/50 p-2">
					<div className="flex flex-wrap items-center gap-x-2 gap-y-1">
						{courses.length > 8 && (
							<Input value={filter} onChange={(event) => setFilter(event.target.value)} placeholder={tr('Filter courses', 'Filtrar cursos')} aria-label={tr('Filter courses', 'Filtrar cursos')} className="h-9 min-w-0 flex-1 basis-[10rem]" />
						)}
						<p className="ms-auto shrink-0 pe-1 text-xs text-muted-foreground tabular-nums">{tr(`${selected.length} of ${courses.length} selected`, `${selected.length} de ${courses.length} selecionados`)}</p>
					</div>
					<ul className="grid max-h-56 gap-1 overflow-y-auto overscroll-contain pe-1 scroll-py-1 [scrollbar-color:var(--border)_transparent] [scrollbar-width:thin] sm:grid-cols-2">
						{visible.map((course) => {
							const courseId = courseIdOf(course);
							return (
								<li key={courseId}>
									<label htmlFor={`${id}-${courseId}`} className="flex min-h-11 items-center gap-3 rounded-lg px-1 text-sm hover:bg-accent/40">
										<input id={`${id}-${courseId}`} type="checkbox" className="size-5 shrink-0 accent-[var(--primary)]" checked={selected.includes(courseId)} onChange={(event) => toggle(courseId, event.target.checked)} />
										<span className="truncate">{course.title}</span>
									</label>
								</li>
							);
						})}
					</ul>
					{visible.length === 0 && <p className="px-1 text-sm text-muted-foreground">{tr('No course matches that filter.', 'Nenhum curso corresponde a esse filtro.')}</p>}
				</div>
			)}
		</fieldset>
	);
}

/**
 * Local accounts and per-course access (server only). New accounts start with no course
 * access, so nothing is shared by accident (docs/design/security.md).
 */
export function UserSettings({ courses, creating = false, onCreatingChange }: { courses: CatalogNode[]; creating?: boolean; onCreatingChange?: (open: boolean) => void }) {
	const client = useQueryClient();
	const session = useSession();
	const currentUserId = session.data?.user?.userId ?? '';
	const users = useQuery({ queryKey: usersKey, queryFn: () => transport.listUsers?.() ?? Promise.resolve([]) });
	const [message, setMessage] = useState('');
	const [username, setUsername] = useState('');
	const [password, setPassword] = useState('');
	const [access, setAccess] = useState({ unrestricted: false, selected: [] as string[] });
	const [removing, setRemoving] = useState<LocalUser | null>(null);
	const refresh = () => client.invalidateQueries({ queryKey: usersKey });

	const create = useMutation({
		mutationFn: () => transport.createUser!(username.trim(), password, access.unrestricted ? null : access.selected),
		onSuccess: (created) => { setUsername(''); setPassword(''); setAccess({ unrestricted: false, selected: [] }); setMessage(tr(`Account “${created.username}” created.`, `Conta “${created.username}” criada.`)); onCreatingChange?.(false); return refresh(); }
	});
	const remove = useMutation({
		mutationFn: (user: LocalUser) => transport.deleteUser!(user.userId),
		onSuccess: (_, user) => { setRemoving(null); setMessage(tr(`Account “${user.username}” removed.`, `Conta “${user.username}” removida.`)); return refresh(); }
	});
	const submit = (event: FormEvent) => {
		event.preventDefault();
		if (!create.isPending) create.mutate();
	};
	const error = users.error ?? create.error ?? remove.error;

	return (
		<div className="space-y-6">
			{error && <p role="alert" className="text-sm text-destructive">{error.message}</p>}
			<p role="status" aria-live="polite" className="text-sm empty:hidden">{message}</p>
			<div className="overflow-hidden rounded-xl border border-[var(--study-rule)] bg-card">
				<div aria-hidden="true" className={cn(ROW_GRID, 'hidden border-b border-[var(--study-rule)] py-3 text-xs text-muted-foreground sm:grid')}>
					<span>{tr('Person', 'Pessoa')}</span><span>{tr('Role', 'Papel')}</span><span>{tr('Course access', 'Acesso a cursos')}</span><span />
				</div>
				<ul className="divide-y divide-[var(--study-rule)]">
					{(users.data ?? []).map((user) => <UserRow key={user.userId} user={user} isSelf={user.userId === currentUserId} courses={courses} onSaved={(text) => { setMessage(text); void refresh(); }} onRemove={() => setRemoving(user)} />)}
				</ul>
			</div>

			{creating && (
			<form onSubmit={submit} aria-label={tr('New account', 'Nova conta')} className="space-y-4 rounded-xl border border-[var(--study-rule)] bg-card p-5">
					<h3 className="text-base font-semibold">{tr('New account', 'Nova conta')}</h3>
					<div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
						<div className="space-y-2">
							<Label htmlFor="new-user-name">{tr('Username', 'Usuário')}</Label>
							<Input id="new-user-name" ref={focusOnMount} autoComplete="off" autoCapitalize="none" spellCheck={false} required value={username} onChange={(event) => setUsername(event.target.value)} />
						</div>
						<PasswordField id="new-user-password" label={tr('Password (12+ characters)', 'Senha (12+ caracteres)')} autoComplete="new-password" required minLength={12} value={password} onChange={(event) => setPassword(event.target.value)} />
					</div>
					<AccessPicker id="new-user-access" courses={courses} unrestricted={access.unrestricted} selected={access.selected} onChange={setAccess} />
					<div className="flex flex-wrap gap-2">
						<Button type="submit" disabled={create.isPending}>{create.isPending ? tr('Creating…', 'Criando…') : tr('Create account', 'Criar conta')}</Button>
						<Button type="button" variant="ghost" onClick={() => onCreatingChange?.(false)}>{tr('Cancel', 'Cancelar')}</Button>
					</div>
				</form>
			)}

			<AlertDialog open={removing !== null} onOpenChange={(open) => !open && setRemoving(null)}>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>{tr(`Remove the account “${removing?.username}”?`, `Remover a conta “${removing?.username}”?`)}</AlertDialogTitle>
						<AlertDialogDescription>{tr('They are signed out and can no longer sign in. Their study records stay in the database but are no longer reachable from any account. Course files are not touched.', 'A pessoa é desconectada e não consegue mais entrar. Os registros de estudo ficam no banco, mas não podem mais ser acessados por nenhuma conta. Os arquivos dos cursos não são tocados.')}</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel>{tr('Cancel', 'Cancelar')}</AlertDialogCancel>
						<AlertDialogAction variant="destructive" disabled={remove.isPending} onClick={() => removing && remove.mutate(removing)}>{tr('Remove account', 'Remover conta')}</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</div>
	);
}

function UserRow({ user, isSelf, courses, onSaved, onRemove }: { user: LocalUser; isSelf: boolean; courses: CatalogNode[]; onSaved: (message: string) => void; onRemove: () => void }) {
	const [access, setAccess] = useState({ unrestricted: user.allowedCourseIds === null, selected: user.allowedCourseIds ?? [] });
	const [displayName, setDisplayName] = useState(user.displayName ?? '');
	// The draft belongs to the account value it was edited from, so a refetched account updates it.
	const [transcribePermission, setTranscribePermission] = useState({ source: user.canTranscribe, value: user.canTranscribe });
	if (transcribePermission.source !== user.canTranscribe) setTranscribePermission({ source: user.canTranscribe, value: user.canTranscribe });
	const canTranscribe = transcribePermission.value;
	const [aiPermission, setAiPermission] = useState({ source: user.canUseAi, value: user.canUseAi });
	if (aiPermission.source !== user.canUseAi) setAiPermission({ source: user.canUseAi, value: user.canUseAi });
	const canUseAi = aiPermission.value;
	const [editing, setEditing] = useState(false);
	const save = useMutation({
		mutationFn: async () => {
			if (!user.isAdmin) {
				await transport.setUserCourseAccess!(user.userId, access.unrestricted ? null : access.selected);
			}
			const nextName = displayName.trim() || null;
			// Administrators always have every permission, so only a student account carries changes to them.
			const patch = {
				...(nextName !== (user.displayName ?? null) && { displayName: nextName }),
				...(!user.isAdmin && canTranscribe !== user.canTranscribe && { canTranscribe }),
				...(!user.isAdmin && canUseAi !== user.canUseAi && { canUseAi })
			};
			if (typeof transport.updateUser === 'function' && Object.keys(patch).length > 0) {
				await transport.updateUser(user.userId, patch);
			}
		},
		onSuccess: () => onSaved(tr(`Account “${user.username}” updated.`, `Conta “${user.username}” atualizada.`))
	});
	const toggleDisabled = useMutation({
		mutationFn: (disabled: boolean) => transport.updateUser!(user.userId, { disabled }),
		onSuccess: (updated) => onSaved(updated.disabled ? tr(`Account “${user.username}” disabled.`, `Conta “${user.username}” desativada.`) : tr(`Account “${user.username}” enabled.`, `Conta “${user.username}” reativada.`))
	});
	const summary = user.isAdmin || user.allowedCourseIds === null ? tr('All courses', 'Todos os cursos') : tr(`${user.allowedCourseIds.length} of ${courses.length} courses`, `${user.allowedCourseIds.length} de ${courses.length} cursos`);
	const lastSeenText = user.lastSeenAt ? new Date(user.lastSeenAt * 1000).toLocaleDateString(getLocale(), { dateStyle: 'short' }) : null;
	const canEdit = !user.isAdmin || typeof transport.updateUser === 'function';
	return (
		<li>
			<div className={cn(ROW_GRID, 'grid-cols-[minmax(0,1fr)_auto] gap-y-1 py-3 sm:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,1.3fr)_4.5rem]')}>
				<span className="flex min-w-0 items-center gap-3">
					<span aria-hidden="true" className="grid size-7.5 shrink-0 place-items-center rounded-full bg-[#45505C] text-2xs font-medium text-white">{(user.displayName?.trim() || user.username).slice(0, 2).toUpperCase()}</span>
					<span className="min-w-0">
						<span className="flex flex-wrap items-center gap-1.5">
							<span className="break-words text-sm font-medium">{user.displayName?.trim() || user.username}</span>
							{user.displayName?.trim() && <span className="text-xs text-muted-foreground">@{user.username}</span>}
							{user.disabled && (
								<span className="rounded bg-destructive/10 px-1.5 py-0.5 text-2xs font-medium text-destructive">
									{tr('Disabled', 'Desativada')}
								</span>
							)}
						</span>
						{lastSeenText && (
							<span className="block text-2xs text-muted-foreground">{tr('Last seen', 'Último acesso')}: {lastSeenText}</span>
						)}
					</span>
				</span>
				<span className="order-last col-span-2 text-xs text-muted-foreground sm:order-none sm:text-sm sm:col-span-1 sm:text-foreground">{user.isAdmin ? tr('Administrator', 'Administrador') : tr('Student', 'Aluno')}<span className="sm:hidden"> · {summary}</span></span>
				<span className="hidden text-sm sm:block">{summary}</span>
				{canEdit ? <Button variant="ghost" size="sm" className="justify-self-end" aria-expanded={editing} aria-label={tr(`Edit ${user.username}`, `Editar ${user.username}`)} onClick={() => setEditing((open) => !open)}>{tr('Edit', 'Editar')}</Button> : <span />}
			</div>
			{editing && canEdit && (
				<div className="space-y-3 border-t border-[var(--study-rule)] bg-muted/30 px-5 py-4">
					{typeof transport.updateUser === 'function' && (
						<div className="space-y-1.5">
							<Label htmlFor={`display-name-${user.userId}`}>{tr('Display name', 'Nome de exibição')}</Label>
							<Input
								id={`display-name-${user.userId}`}
								maxLength={80}
								placeholder={user.username}
								value={displayName}
								onChange={(event) => setDisplayName(event.target.value)}
								className="max-w-xs"
							/>
						</div>
					)}
					{!user.isAdmin && (
						<>
							<p className="text-sm font-medium">{tr(`Access for ${user.username}`, `Acesso de ${user.username}`)}</p>
							<AccessPicker id={`access-${user.userId}`} courses={courses} unrestricted={access.unrestricted} selected={access.selected} onChange={setAccess} />
						</>
					)}
					{!user.isAdmin && typeof transport.updateUser === 'function' && (
						<fieldset className="min-w-0 space-y-2">
							<legend className="text-sm font-medium">{tr('Permissions', 'Permissões')}</legend>
							<div className="flex flex-wrap gap-x-6">
								<label className="flex min-h-11 items-center gap-3 text-sm">
									<input type="checkbox" className="size-5 shrink-0 accent-[var(--primary)]" checked={canTranscribe} onChange={(event) => setTranscribePermission({ source: user.canTranscribe, value: event.target.checked })} />
									{tr('Generate subtitles', 'Gerar legendas')}
								</label>
								<label className="flex min-h-11 items-center gap-3 text-sm">
									<input type="checkbox" className="size-5 shrink-0 accent-[var(--primary)]" checked={canUseAi} onChange={(event) => setAiPermission({ source: user.canUseAi, value: event.target.checked })} />
									{tr('Use AI', 'Usar IA')}
								</label>
							</div>
						</fieldset>
					)}
					{(save.error || toggleDisabled.error) && <p role="alert" className="text-sm text-destructive">{(save.error ?? toggleDisabled.error)!.message}</p>}
					<div className="flex flex-wrap justify-end gap-2">
						{!user.isAdmin && <Button variant="outline" className="border-destructive/40 text-destructive hover:text-destructive" onClick={onRemove}>{tr('Remove account', 'Remover conta')}</Button>}
						{!isSelf && typeof transport.updateUser === 'function' && (
							<Button
								type="button"
								variant="outline"
								disabled={toggleDisabled.isPending}
								onClick={() => toggleDisabled.mutate(!user.disabled)}
							>
								{user.disabled ? tr('Enable account', 'Reativar conta') : tr('Disable account', 'Desativar conta')}
							</Button>
						)}
						<Button disabled={save.isPending} onClick={() => save.mutate()}>{tr('Save', 'Salvar')}</Button>
					</div>
				</div>
			)}
		</li>
	);
}
