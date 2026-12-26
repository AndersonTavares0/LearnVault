import { Link } from 'react-router';
import { Button } from '@/components/ui/button';
import { tr } from '@/lib/i18n';
import { cn } from '@/lib/utils';

/** A page that did not open, in the shape of EmptyState: calm title, what is safe, the way back, the detail folded away. */
export function ErrorCard({ title, message, detail, retry, className, heading: Heading = 'h2' }: { title: string; message: string; detail?: string; retry: () => void; className?: string; heading?: 'h1' | 'h2' }) {
	return (
		<div role="alert" className={cn('mx-auto flex w-full max-w-[28rem] flex-col items-center gap-3 py-12 text-center sm:py-16', className)}>
			<Heading className="font-heading text-[1.375rem] leading-tight font-medium text-balance">{title}</Heading>
			<p className="text-sm leading-relaxed text-muted-foreground">{message} {tr('Your progress was not affected.', 'Seu progresso não foi afetado.')}</p>
			<div className="flex flex-wrap justify-center gap-2 pt-2">
				<Button render={<Link to="/" />}>{tr('Back to Home', 'Voltar ao Início')}</Button>
				<Button variant="outline" onClick={retry}>{tr('Try again', 'Tentar de novo')}</Button>
			</div>
			{detail && (
				<details className="mt-1 max-w-full text-xs text-muted-foreground">
					<summary className="inline-flex min-h-6 cursor-pointer list-none items-center rounded-sm before:mr-1.5 before:text-2xs before:content-['▸'] touch:min-h-11">{tr('Technical details', 'Detalhes técnicos')}</summary>
					<pre className="mt-2 max-w-full overflow-x-auto rounded-lg bg-[var(--segment)] p-3 text-left font-mono whitespace-pre-wrap">{detail}</pre>
				</details>
			)}
		</div>
	);
}

/**
 * A query that failed. `page` is the whole-screen card from the board; the default is the compact line a panel can carry
 * beside the content it could still show.
 */
export function QueryFailure({ message, retry, page = false }: { message: string; retry: () => void; page?: boolean }) {
	if (page) return <ErrorCard title={tr('This page did not open', 'Esta página não abriu')} message={message} detail={message} retry={retry} />;
	return <div className="space-y-3">
		<p role="alert" className="text-destructive">{message}</p>
		<Button variant="outline" onClick={retry}>{tr('Try again', 'Tentar de novo')}</Button>
	</div>;
}
