import { WifiOff } from 'lucide-react';
import { useSyncExternalStore } from 'react';
import { Banner } from '@/components/banner';
import { useStore } from '@/hooks/use-store';
import { tr } from '@/lib/i18n';
import { progressOutbox } from '@/lib/progress-outbox';
import { transportKind } from '@/lib/transport';

const subscribe = (listener: () => void) => {
	window.addEventListener('online', listener);
	window.addEventListener('offline', listener);
	return () => { window.removeEventListener('online', listener); window.removeEventListener('offline', listener); };
};

/** Browser lost its connection: say where progress waits and how much of it is queued. Server build only. */
export function OfflineBanner() {
	const online = useSyncExternalStore(subscribe, () => navigator.onLine, () => true);
	const queued = useStore(progressOutbox).length;
	if (online || transportKind !== 'http') return null;
	return (
		<Banner tone="warn" icon={WifiOff} label={tr('Connection', 'Conexão')}
			actions={queued > 0 && <span className="text-xs">{tr(`${queued} queued`, `${queued} na fila`)}</span>}>
			{tr('No connection to the server. Progress is kept on this device and sent when it is back. Keep this page open until your notes and cards are saved.', 'Sem conexão com o servidor. O progresso fica guardado neste dispositivo e é enviado quando voltar. Mantenha esta página aberta até salvar suas notas e cartões.')}
		</Banner>
	);
}
