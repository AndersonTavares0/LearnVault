import { useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { hasDrafts, studyDrafts } from '@/components/player/study-drafts';
import { tr } from '@/lib/i18n';
import { focusSync, pauseTimer, retryFocusSessions } from '@/lib/pomodoro-store';
import { progressOutbox } from '@/lib/progress-outbox';
import { flushDeletes } from '@/lib/undo';
import { useSignOut } from './data';
import { clearUserLocalData } from './preferences';

/**
 * Sign-out with its warning, shared by the desktop account menu and the phone "Você" page.
 * Unsynced focus sessions stay queued for this user; unsaved positions and text are dropped, so the
 * learner is asked first (docs/design/security.md). A sign-out the server did not confirm keeps the
 * session on screen, because the cookie still opens the account. Render `dialog` once next to the trigger.
 */
export function useSignOutFlow(userId: string): { requestSignOut: () => void; dialog: ReactNode } {
	const navigate = useNavigate();
	const signOut = useSignOut();
	const [unsynced, setUnsynced] = useState<{ sessions: number; positions: number; drafts: boolean } | null>(null);
	const [deleteFailed, setDeleteFailed] = useState(false);
	const leave = async () => {
		setDeleteFailed(false);
		if (!await flushDeletes()) {
			setDeleteFailed(true);
			return;
		}
		// Awaited here because callbacks given to mutate() are dropped when the learner moves to another page
		// before the server answers, which left the account on screen after its session had ended.
		try {
			await signOut.mutateAsync();
		} catch {
			return; // the dialog below reports it
		}
		pauseTimer(); // away from the desk, the block must not finish by itself
		clearUserLocalData(userId);
		studyDrafts.set({ owner: null, values: {} });
		navigate('/login', { replace: true });
	};
	const requestSignOut = () => {
		const counts = { sessions: focusSync.get().pending.length, positions: progressOutbox.get().length, drafts: hasDrafts() };
		if (counts.sessions > 0 || counts.positions > 0 || counts.drafts) setUnsynced(counts);
		else void leave();
	};
	const dialog = (<>
		<AlertDialog open={unsynced !== null} onOpenChange={(open) => !open && setUnsynced(null)}>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>{tr('Some study data is not saved yet', 'Alguns dados de estudo ainda não foram salvos')}</AlertDialogTitle>
					<AlertDialogDescription>
						{[
							unsynced?.sessions ? tr(`${unsynced.sessions} focus session(s) are waiting to reach the server. If you sign out now they stay in this browser and sync the next time you sign in here.`, `${unsynced.sessions} sessão(ões) de foco aguardam envio ao servidor. Se você sair agora, elas ficam neste navegador e sincronizam no próximo acesso por aqui.`) : '',
							unsynced?.positions ? tr('Your latest lesson position is not saved and will be discarded if you sign out now.', 'Sua posição mais recente na aula não foi salva e será descartada se você sair agora.') : '',
							unsynced?.drafts ? tr('Text you wrote in a lesson and did not save will be discarded.', 'O texto que você escreveu em uma aula e não salvou será descartado.') : ''
						].filter(Boolean).join(' ')}
					</AlertDialogDescription>
				</AlertDialogHeader>
				<AlertDialogFooter>
					<AlertDialogCancel onClick={() => void retryFocusSessions()}>{tr('Stay and sync', 'Ficar e sincronizar')}</AlertDialogCancel>
					<AlertDialogAction onClick={() => { setUnsynced(null); void leave(); }}>{tr('Sign out anyway', 'Sair mesmo assim')}</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
		<AlertDialog open={deleteFailed || signOut.isError} onOpenChange={(open) => { if (!open) { setDeleteFailed(false); signOut.reset(); } }}>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>{tr('You are still signed in', 'Você ainda está conectado')}</AlertDialogTitle>
					<AlertDialogDescription>
						{deleteFailed
							? tr('A pending deletion could not be saved, so the item was returned to the list and you stayed signed in. You can sign out now if you still want to leave.', 'Uma exclusão pendente não pôde ser salva, então o item voltou para a lista e você continuou conectado. Você pode sair agora se ainda quiser.')
							: tr('The server did not confirm the sign-out, so your account stays open in this browser. Try again before you leave a shared computer.', 'O servidor não confirmou a saída, então sua conta continua aberta neste navegador. Tente de novo antes de deixar um computador compartilhado.')}
					</AlertDialogDescription>
				</AlertDialogHeader>
				<AlertDialogFooter>
					<AlertDialogCancel>{tr('Stay signed in', 'Continuar conectado')}</AlertDialogCancel>
					<AlertDialogAction onClick={() => void leave()}>{deleteFailed ? tr('Sign out now', 'Sair agora') : tr('Try again', 'Tentar de novo')}</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	</>);
	return { requestSignOut, dialog };
}
