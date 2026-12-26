import { Flame } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useLocation } from 'react-router';
import { useLocale } from '@/hooks/use-locale';
import { cn } from '@/lib/utils';
import { tr } from '@/lib/i18n';
import { studySyncSupported } from '@/lib/player';
import { MAX_WEEKLY_GOAL, MIN_WEEKLY_GOAL } from '@/lib/statistics';
import { transport, transportKind } from '@/lib/transport';
import { useCatalog, useRewards, useSession, useSetDailyFocusGoal, useSetWeeklyGoal } from '@/app/data';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { PageHeader } from '@/app/shell';
import { AboutSettings } from './about';
import { Segmented, SettingsGroup, SettingsRow, SettingsSelect } from './rows';
import { AppearanceSettings } from './appearance';
import { BackupSettings } from './backup';
import { AvatarSettings, CredentialsForm, ProfileNameForm, SessionsList } from './account';
import { FocusSettings } from './focus';
import { PlaybackSettings } from './playback';
import { SourceSettings } from './sources';
import { SyncSettings } from './sync';
import { UpdateSettings } from './updates';
import { UserSettings } from './users';



const serverIds = ['users', 'sources', 'backup', 'about'];

export function SettingsPage() {
	useLocale();
	const session = useSession();
	const location = useLocation();
	const user = session.data?.user;
	const server = transportKind === 'http';
	const admin = Boolean(user?.isAdmin);
	// Until the temporary password is replaced every other request answers 403, so only the sign-in details stay open.
	const locked = server && Boolean(user?.mustChangeCredentials);
	const catalog = useCatalog(!locked);
	// The account and source forms stay folded until their header button opens them.
	const [newUser, setNewUser] = useState(false);
	const [newSource, setNewSource] = useState(false);

	const allSections = [
		{ id: 'appearance', label: tr('Appearance', 'Aparência') },
		{ id: 'profile', label: tr('Profile', 'Perfil') },
		...(studySyncSupported ? [{ id: 'study', label: tr('Study habits', 'Hábitos de estudo') }] : []),
		{ id: 'playback', label: tr('Playback', 'Reprodução') },
		{ id: 'focus', label: tr('Focus timer', 'Timer de foco') },
		...(!server || admin ? [{ id: 'updates', label: tr('Updates', 'Atualizações') }] : []),
		...(!server ? [{ id: 'sync', label: tr('Sync', 'Sincronização') }] : []),
		...(server && admin ? [{ id: 'users', label: tr('Users', 'Usuários') }, { id: 'sources', label: tr('Remote sources', 'Fontes remotas') }, { id: 'backup', label: tr('Backup', 'Backup') }] : []),
		{ id: 'about', label: tr('About', 'Sobre') }
	];
	const sections = locked ? allSections.filter((section) => section.id === 'profile') : allSections;
	const [spied, setSpied] = useState('');
	const active = sections.some((section) => section.id === spied) ? spied : sections[0].id;
	const sectionKey = sections.map((section) => section.id).join();

	// Every section sits on one page; the nav scrolls to it and follows the section under the top edge.
	// `#/settings#focus` (Pomodoro dialog, update notice, avatar menu) scrolls to that section on arrival.
	useEffect(() => {
		const target = location.hash.slice(1);
		if (!target) return;
		const timer = setTimeout(() => document.getElementById(target)?.scrollIntoView?.({ block: 'start' }), 60);
		return () => clearTimeout(timer);
	}, [location.hash, sectionKey]);
	useEffect(() => {
		if (typeof IntersectionObserver === 'undefined') return;
		const seen = new Set<string>();
		const observer = new IntersectionObserver((entries) => {
			for (const entry of entries) { if (entry.isIntersecting) seen.add(entry.target.id); else seen.delete(entry.target.id); }
			const first = sectionKey.split(',').find((id) => seen.has(id));
			if (first) setSpied(first);
		}, { rootMargin: '-15% 0px -70% 0px' });
		for (const id of sectionKey.split(',')) { const element = document.getElementById(id); if (element) observer.observe(element); }
		return () => observer.disconnect();
	}, [sectionKey]);
	const goTo = (id: string) => {
		setSpied(id);
		document.getElementById(id)?.scrollIntoView?.({ block: 'start', behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
	};

	return (
		<div className="space-y-6">
		<PageHeader title={tr('Settings', 'Configurações')} />
		<div className="lg:grid lg:grid-cols-[216px_minmax(0,1fr)] lg:gap-12">
			{/* Buttons, not `#id` links: the hash belongs to the router. */}
			<nav aria-label={tr('Settings sections', 'Seções dos ajustes')} className="mb-6 lg:sticky lg:top-6 lg:mb-0 lg:self-start">
				<div className="space-y-2 lg:hidden">
					<p aria-hidden="true" className="text-sm font-medium">{tr('Settings section', 'Seção dos ajustes')}</p>
					<SettingsSelect label={tr('Settings section', 'Seção dos ajustes')} options={sections.map((section) => ({ value: section.id, label: section.label }))} value={active} onChange={goTo} className="w-full" />
				</div>
				<div className="hidden lg:block">
					{[{ title: tr('You', 'Você'), items: sections.filter((section) => !serverIds.includes(section.id)) }, { title: tr('Server · administrator', 'Servidor · administrador'), items: sections.filter((section) => serverIds.includes(section.id)) }].map((group, index) => group.items.length > 0 && (
						<ul key={group.title} className={cn('space-y-0.5', index > 0 && 'mt-5')} aria-label={group.title}>
							<li aria-hidden="true" className="px-3 pb-1 text-xs text-muted-foreground">{group.title}</li>
							{group.items.map((section) => (
								<li key={section.id}>
									<button type="button" aria-current={active === section.id ? 'page' : undefined} onClick={() => goTo(section.id)} className={cn('flex min-h-9 w-full items-center rounded-lg px-3 text-left text-sm whitespace-nowrap transition-colors hover:bg-muted', active === section.id ? 'bg-card font-medium text-foreground shadow-[0_0_0_1px_var(--border)]' : 'text-secondary-foreground hover:text-foreground')}>
										{section.label}
									</button>
								</li>
							))}
						</ul>
					))}
				</div>
			</nav>
			<div className="min-w-0 max-w-[720px] space-y-7">
			<Section id="appearance" title={tr('Appearance', 'Aparência')} description={tr('Language, colour and what My learning shows. Kept in this browser only.', 'Idioma, cor e o que o Início mostra. Guardado só neste navegador.')}>
				<AppearanceSettings />
			</Section>
			{server && user && (
				<Section id="profile" title={tr('Profile', 'Perfil')} description={tr(`Signed in as ${user.displayName ? `${user.displayName} (@${user.username})` : user.username}${admin ? ' (administrator)' : ''}.`, `Conectado como ${user.displayName ? `${user.displayName} (@${user.username})` : user.username}${admin ? ' (administrador)' : ''}.`)}>
					<SettingsGroup>
						{!locked && <AvatarSettings user={user} />}
						{!locked && typeof transport.updateProfile === 'function' && <ProfileNameForm user={user} />}
						<CredentialsForm user={user} />
					</SettingsGroup>
					{!locked && <SessionsList />}
				</Section>
			)}
			{!server && <Section id="profile" title={tr('Profile', 'Perfil')} description={tr('Local library on this device. There is no account to sign in to.', 'Biblioteca local neste dispositivo. Não há conta para entrar.')} />}
			{!locked && studySyncSupported && (
				<Section id="study" title={tr('Study habits', 'Hábitos de estudo')} description={tr('Your weekly goal and streak are personal to your account. A missed week never resets your badges.', 'Sua meta semanal e sequência são pessoais da sua conta. Uma semana sem estudar nunca zera seus emblemas.')}>
					<WeeklyGoal />
				</Section>
			)}
			{!locked && (<>
			<Section id="playback" title={tr('Playback', 'Reprodução')} description={tr('Speeds follow your account; everything else is kept in this browser.', 'As velocidades seguem sua conta; o restante fica guardado neste navegador.')}>
				<PlaybackSettings userId={user?.userId} />
			</Section>
			<Section id="focus" title={tr('Focus timer', 'Timer de foco')} description={tr('Block lengths, alarm and automation for the Pomodoro timer.', 'Duração dos blocos, alarme e automação do timer Pomodoro.')}>
				<FocusSettings />
			</Section>
			{(!server || admin) && (
				<Section id="updates" title={tr('Updates', 'Atualizações')} description={tr('Check for a newer version of LearnVault.', 'Verifique se há uma versão mais nova do LearnVault.')}>
					<UpdateSettings />
				</Section>
			)}
			{!server && (
				<Section id="sync" title={tr('Sync', 'Sincronização')} description={tr('Keep progress, notes and flashcards in step with a LearnVault server. Changes made offline wait on this device until the next sync.', 'Mantenha progresso, notas e flashcards em dia com um servidor LearnVault. Alterações feitas sem conexão esperam neste dispositivo até a próxima sincronização.')}>
					<SyncSettings />
				</Section>
			)}
			{server && admin && (
				<>
					<Section id="users" title={tr('Accounts and course access', 'Contas e acesso a cursos')} actions={<Button variant="outline" aria-expanded={newUser} onClick={() => setNewUser(true)}>{tr('Invite person', 'Convidar pessoa')}</Button>} description={tr('Each account has its own progress, notes, flashcards and favourites.', 'Cada conta tem seu próprio progresso, notas, flashcards e favoritos.')}>
						<UserSettings courses={catalog.data?.nodes ?? []} creating={newUser} onCreatingChange={setNewUser} />
					</Section>
					<Section id="sources" title={tr('Remote sources', 'Fontes remotas')} actions={<Button variant="outline" aria-expanded={newSource} onClick={() => setNewSource(true)}>{tr('Add source', 'Adicionar fonte')}</Button>} description={tr('Read-only WebDAV or SMB folders outside this machine.', 'Pastas WebDAV ou SMB somente leitura fora desta máquina.')}>
						<SourceSettings adding={newSource} onAddingChange={setNewSource} />
					</Section>
					<Section id="backup" title={tr('Backup', 'Backup')} description={tr('Download a consistent copy of the database (progress, notes, accounts), optionally encrypted, or restore one. Course files are not included.', 'Baixe uma cópia consistente do banco (progresso, notas, contas), com criptografia opcional, ou restaure uma. Os arquivos dos cursos não entram.')}>
						<BackupSettings />
					</Section>
				</>
			)}
			<Section id="about" title={tr('About', 'Sobre')}>
				<AboutSettings />
			</Section>
			</>)}
			</div>
		</div>
		</div>
	);
}

const GOAL_DAYS = Array.from({ length: MAX_WEEKLY_GOAL - MIN_WEEKLY_GOAL + 1 }, (_, index) => String(index + MIN_WEEKLY_GOAL));

/** Study days per week; Progress shows this goal against the week. */
function WeeklyGoal() {
	const rewards = useRewards();
	const setGoal = useSetWeeklyGoal();
	const setDailyGoal = useSetDailyFocusGoal();
	const [dailyDraft, setDailyDraft] = useState<string | null>(null);
	const [dailySaved, setDailySaved] = useState(false);
	const savedTimer = useRef<number | null>(null);
	const dailySeq = useRef(0);
	const lastSubmittedDaily = useRef<number | null>(null);
	const commitDailyRef = useRef<() => void>(() => {});
	const dailyGoal = rewards.data ? (rewards.data.dailyFocusMinutes ?? rewards.data.missions.find((mission) => mission.id === 'focus-fifty')?.target ?? 50) : null;
	const dailyValue = dailyGoal === null ? '' : (dailyDraft ?? String(dailyGoal));
	const parsedDaily = Number(dailyValue);
	const dailyValid = dailyGoal !== null && /^\d+$/.test(dailyValue) && Number.isInteger(parsedDaily) && parsedDaily >= 5 && parsedDaily <= 600;
	const saveDaily = (minutes: number) => {
		lastSubmittedDaily.current = minutes;
		const seq = ++dailySeq.current;
		setDailyGoal.mutate(minutes, {
			onSuccess: (saved) => {
				if (dailySeq.current !== seq) return;
				lastSubmittedDaily.current = saved;
				setDailyDraft((current) => (current === String(minutes) ? String(saved) : current));
				setDailySaved(true);
				if (savedTimer.current !== null) window.clearTimeout(savedTimer.current);
				savedTimer.current = window.setTimeout(() => setDailySaved(false), 3000);
			},
			onError: () => {
				if (dailySeq.current === seq) lastSubmittedDaily.current = null;
			}
		});
	};
	const commitDaily = () => {
		if (dailyGoal === null) return;
		if (!dailyValid) {
			setDailyDraft(String(lastSubmittedDaily.current ?? dailyGoal));
			return;
		}
		if (parsedDaily !== (lastSubmittedDaily.current ?? dailyGoal)) saveDaily(parsedDaily);
	};
	useEffect(() => { commitDailyRef.current = commitDaily; });
	useEffect(() => {
		const flush = () => commitDailyRef.current();
		window.addEventListener('pagehide', flush);
		return () => {
			window.removeEventListener('pagehide', flush);
			flush();
			if (savedTimer.current !== null) window.clearTimeout(savedTimer.current);
		};
	}, []);
	if (rewards.isPending && !rewards.data) return <p role="status" className="text-sm text-muted-foreground">{tr('Loading weekly goal…', 'Carregando meta semanal…')}</p>;
	if (rewards.error && !rewards.data) return <p role="alert" className="text-sm text-destructive">{rewards.error.message}</p>;
	if (!rewards.data) return null;
	const goal = rewards.data.weeklyGoal;
	const study = rewards.data.study;
	const activeThisWeek = Math.min(study.weekActiveDays, goal);
	const pace = goal <= 2
		? tr('Light cadence — great for busy weeks.', 'Ritmo leve — ideal para semanas corridas.')
		: goal <= 4
			? tr('Balanced cadence — keeps momentum steady.', 'Ritmo equilibrado — mantém a constância.')
			: tr('High consistency — builds a daily study habit.', 'Alta consistência — cria hábito diário.');
		return (
		<SettingsGroup>
			<Segmented label={tr('Weekly goal, in study days', 'Meta semanal, em dias de estudo')} help={pace} options={GOAL_DAYS} value={String(goal)} text={(value) => value} disabled={setGoal.isPending} equalRow onChange={(value) => setGoal.mutate(Number(value))} />
			<SettingsRow label={tr('This week', 'Nesta semana')} help={<span className="inline-flex items-center gap-1.5"><Flame className="size-3.5" aria-hidden="true" />{study.currentStreak === 1 ? tr('1 day in a row', '1 dia seguido') : tr(`${study.currentStreak} days in a row`, `${study.currentStreak} dias seguidos`)}</span>}>
				<p className="text-2xl font-semibold tabular-nums">{activeThisWeek}/{goal} <span className="text-sm font-medium text-muted-foreground">{tr('days', 'dias')}</span></p>
				<div aria-hidden="true" className="flex w-24 gap-1">
					{Array.from({ length: goal }, (_, index) => (
						<span key={index} className={cn('h-1.5 flex-1 rounded-full', index < activeThisWeek ? 'bg-ink-blue' : 'bg-[var(--segment)]')} />
					))}
				</div>
				{setGoal.isError && <p role="alert" className="basis-full text-sm text-destructive">{setGoal.error instanceof Error ? setGoal.error.message : tr('Could not save weekly goal.', 'Não foi possível salvar a meta semanal.')}</p>}
				{setGoal.isSuccess && <p role="status" className="basis-full text-sm font-medium">{tr(`Weekly goal set to ${setGoal.data} study days.`, `Meta semanal definida para ${setGoal.data} dias de estudo.`)}</p>}
			</SettingsRow>
			<SettingsRow label={tr('Daily focus goal', 'Meta diária de foco')} help={tr('Minutes per day shown on Progress and daily mission (5–600 min).', 'Minutos por dia exibidos em Progresso e na missão diária (5–600 min).')}>
				<div className="flex flex-wrap items-center gap-2">
					{dailySaved && !setDailyGoal.isError && <span role="status" className="text-xs font-medium text-muted-foreground">{tr('Saved', 'Salvo')}</span>}
					<Input
						type="number"
						min={5}
						max={600}
						step={5}
						value={dailyValue}
						aria-label={tr('Daily focus goal in minutes', 'Meta diária de foco em minutos')}
						onChange={(event) => {
							setDailyDraft(event.target.value);
						}}
						onKeyDown={(event) => {
							if (event.key === 'Enter') {
								event.preventDefault();
								commitDaily();
							}
						}}
						onBlur={commitDaily}
						className="w-24"
					/>
					<span className="text-xs text-muted-foreground">min</span>
				</div>
				{setDailyGoal.isError && (
					<p role="alert" className="basis-full text-sm text-destructive">
						{setDailyGoal.error instanceof Error ? setDailyGoal.error.message : tr('Could not save daily focus goal.', 'Não foi possível salvar a meta diária de foco.')}{' '}
						{dailyValid && <button type="button" onClick={() => saveDaily(parsedDaily)} className="font-medium underline underline-offset-2">{tr('Try again', 'Tentar novamente')}</button>}
					</p>
				)}
			</SettingsRow>
		</SettingsGroup>
	);
}

function Section({ id, title, description, actions, children }: { id: string; title: string; description?: string; actions?: ReactNode; children?: ReactNode }) {
	return (
		<section id={id} aria-labelledby={`${id}-heading`} className="scroll-mt-6 space-y-3">
			<div className="space-y-1">
				<div className="flex items-center justify-between gap-3">
					<h2 id={`${id}-heading`} className="text-base font-semibold">{title}</h2>
					{actions}
				</div>
				{description && <p className="max-w-[65ch] text-sm text-muted-foreground">{description}</p>}
			</div>
			{children}
		</section>
	);
}
