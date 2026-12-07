import { Component, type ErrorInfo, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { tr } from '@/lib/i18n';

/** Keeps one broken part of a screen from taking the whole route down; Retry remounts its children. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
	state = { failed: false };
	static getDerivedStateFromError() { return { failed: true }; }
	componentDidCatch(error: Error, info: ErrorInfo) { console.error(error, info.componentStack); }
	render() {
		if (!this.state.failed) return this.props.children;
		return (
			<div role="alert" className="mx-auto max-w-md space-y-3 rounded-xl border bg-card px-6 py-12 text-center">
				<p className="font-reading text-xl font-medium">{tr('This part failed to load', 'Esta parte não carregou')}</p>
				<p className="text-sm text-muted-foreground">{tr('Your progress was not affected.', 'Seu progresso não foi afetado.')}</p>
				<Button variant="outline" onClick={() => this.setState({ failed: false })}>{tr('Retry', 'Tentar novamente')}</Button>
			</div>
		);
	}
}
