import { Toast } from '@base-ui/react/toast';
import { XIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useLocale } from '@/hooks/use-locale';
import { tr } from '@/lib/i18n';
import { cn } from '@/lib/utils';

const manager = Toast.createToastManager();

/**
 * Reports a finished action, replacing the toast on screen. Returns a function that closes it.
 * For a deletion use `deleteWithUndo` (src/lib/undo.ts). Needs the shell's `<Toaster />` on screen.
 */
export function showToast({ text, action, onClose }: { text: string; action?: { label: string; onClick: () => void }; onClose?: () => void }): () => void {
	manager.close();
	const id = manager.add({
		title: text,
		onClose,
		actionProps: action && { children: action.label, onClick: () => { action.onClick(); manager.close(id); } }
	});
	return () => manager.close(id);
}

/** Mounted once, in the shell's content column. Base UI pauses the timer on hover and focus; F6 moves the keyboard here. */
export function Toaster({ className }: { className?: string }) {
	useLocale();
	return (
		<Toast.Provider toastManager={manager} timeout={8000} limit={1}>
			<Toast.Viewport aria-label={tr('Notifications', 'Notificações')} className={cn('fixed inset-x-5 z-[60] outline-none sm:right-auto sm:left-10 sm:w-96 lg:absolute lg:left-6 print:hidden', className)}>
				<ToastList />
			</Toast.Viewport>
		</Toast.Provider>
	);
}

function ToastList() {
	const { toasts } = Toast.useToastManager();
	return toasts.map((toast) => (
		<Toast.Root key={toast.id} toast={toast} swipeDirection={['down', 'left']} className="absolute inset-x-0 bottom-0 [transform:translate(var(--toast-swipe-movement-x),var(--toast-swipe-movement-y))] rounded-lg bg-foreground text-background shadow-lg transition-[opacity,transform] duration-150 ease-[var(--ease-out)] outline-none focus-visible:ring-3 focus-visible:ring-ring data-ending-style:pointer-events-none data-ending-style:opacity-0 data-starting-style:[transform:translateY(0.5rem)] data-starting-style:opacity-0">
			<Toast.Content className="flex items-center gap-1 py-1.5 pr-1.5 pl-4">
				<Toast.Title render={<p />} className="min-w-0 flex-1 py-1.5 text-sm leading-snug font-normal break-words" />
				<Toast.Action render={<Button variant="ghost" size="sm" className={cn(ON_TOAST, 'underline decoration-background/50 underline-offset-4')} />} />
				<Toast.Close render={<Button variant="ghost" size="icon-sm" className={ON_TOAST} />} aria-label={tr('Close', 'Fechar')}><XIcon /></Toast.Close>
			</Toast.Content>
		</Toast.Root>
	));
}

/** The sheet is the page's ink, so its buttons take the page's paper in both themes. */
const ON_TOAST = 'text-sm font-semibold text-background hover:bg-background/15 hover:text-background focus-visible:border-background focus-visible:ring-background/60 dark:hover:bg-background/15';
