import { useEffect, useState } from 'react';
import { hasDrafts, studyDrafts } from '@/components/player/study-drafts';
import { Button } from '@/components/ui/button';
import { usePageTitle } from '@/hooks/use-page-title';
import { tr } from '@/lib/i18n';

/** A new document is the only state sure to hold nothing of the previous account: caches, queues, timers, requests under way. */
function openNewAccount() {
	studyDrafts.set({ owner: null, values: {} });
	window.history.replaceState(null, '', '#/');
	window.location.reload();
}

/**
 * The browser's session now belongs to another account than the one this page was opened for. The page starts
 * again as the new account, unless the previous one left unsaved text: that is never shown, and never dropped
 * without asking (docs/design/security.md).
 */
export function AccountChanged({ username, retry }: { username: string; retry: () => void }) {
	const [drafts] = useState(hasDrafts);
	const title = tr('Another account is signed in', 'Outra conta está conectada');
	usePageTitle(title);
	useEffect(() => { if (!drafts) openNewAccount(); }, [drafts]);
	if (!drafts) return <p role="status" className="p-8 text-muted-foreground">{tr('Loading…', 'Carregando…')}</p>;
	return (
		<main id="main" className="grid min-h-dvh place-items-center px-5 py-12">
			<div role="alert" className="flex w-full max-w-[28rem] flex-col items-center gap-3 text-center">
				<h1 className="font-heading text-[1.375rem] leading-tight font-medium text-balance">{title}</h1>
				<p className="text-sm leading-relaxed text-pretty text-muted-foreground">
					{tr(`${username} signed in to this browser. This tab was open in a different account and still holds text that account did not save, so it is hidden here. To save it, open another tab, sign out and sign in to that account again: this tab then continues where it was.`, `${username} entrou neste navegador. Esta aba estava aberta em uma conta diferente e ainda guarda um texto que essa conta não salvou, por isso ele fica oculto aqui. Para salvá-lo, abra outra aba, saia e entre de novo naquela conta: esta aba continua de onde parou.`)}
				</p>
				<div className="flex flex-wrap justify-center gap-2 pt-2">
					<Button variant="outline" onClick={retry}>{tr('Check again', 'Verificar de novo')}</Button>
					<Button variant="destructive" onClick={openNewAccount}>{tr('Discard the text and continue', 'Descartar o texto e continuar')}</Button>
				</div>
			</div>
		</main>
	);
}
