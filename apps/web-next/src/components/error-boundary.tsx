import { Component, type ErrorInfo, type ReactNode } from 'react';
import { ErrorCard } from '@/components/query-failure';
import { tr } from '@/lib/i18n';

/** Keeps one broken part of a screen from taking the whole route down; Try again remounts its children. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
	state: { error: Error | null } = { error: null };
	static getDerivedStateFromError(error: Error) { return { error }; }
	componentDidCatch(error: Error, info: ErrorInfo) { console.error(error, info.componentStack); }
	render() {
		const { error } = this.state;
		if (!error) return this.props.children;
		return <ErrorCard title={tr('This part failed to load', 'Esta parte não carregou')} message="" detail={error.message || String(error)} retry={() => this.setState({ error: null })} className="max-w-md min-h-0" />;
	}
}
