import { useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { tr } from '@/lib/i18n';
import { focusSync, retryFocusSessions } from '@/lib/pomodoro-store';
import { progressOutbox } from '@/lib/progress-outbox';
import { useSignOut } from './data';
import { clearUserLocalData } from './preferences';

/**
 * Sign-out with its warning, shared by the desktop account menu and the phone "Você" page.
 * Unsynced focus sessions stay queued for this user; unsaved positions are dropped, so the
 * learner is asked first (docs/design/security.md). Render `dialog` once next to the trigger.
 */
export function useSignOutFlow(userId: string): { requestSignOut: () => void; dialog: ReactNode } {
	const navigate = useNavigate();
	const signOut = useSignOut();
	const [unsynced, setUnsynced] = useState<{ sessions: number; positions: number } | null>(null);
	const leave = () => signOut.mutate(undefined, { onSettled: () => { clearUserLocalData(userId); navigate('/login', { replace: true }); } });
	const requestSignOut = () => {
		const counts = { sessions: focusSync.get().pending.length, positions: progressOutbox.get().length };
		if (counts.sessions > 0 || counts.positions > 0) setUnsynced(counts);
		else leave();
	};
	const dialog = (
		<AlertDialog open={unsynced !== null} onOpenChange={(open) => !open && setUnsynced(null)}>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>{tr('Some study data is not saved yet', 'Alguns dados de estudo ainda não foram salvos')}</AlertDialogTitle>
					<AlertDialogDescription>
						{[
							unsynced?.sessions ? tr(`${unsynced.sessions} focus session(s) are waiting to reach the server. If you sign out now they stay in this browser and sync the next time you sign in here.`, `${unsynced.sessions} sessão(ões) de foco aguardam envio ao servidor. Se você sair agora, elas ficam neste navegador e sincronizam no próximo acesso por aqui.`) : '',
							unsynced?.positions ? tr('Your latest lesson position is not saved and will be discarded if you sign out now.', 'Sua posição mais recente na aula não foi salva e será descartada se você sair agora.') : ''
						].filter(Boolean).join(' ')}
					</AlertDialogDescription>
				</AlertDialogHeader>
				<AlertDialogFooter>
					<AlertDialogCancel onClick={() => void retryFocusSessions()}>{tr('Stay and sync', 'Ficar e sincronizar')}</AlertDialogCancel>
					<AlertDialogAction onClick={() => { setUnsynced(null); leave(); }}>{tr('Sign out anyway', 'Sair mesmo assim')}</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
	return { requestSignOut, dialog };
}
