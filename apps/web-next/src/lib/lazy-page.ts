import { lazy, type ComponentType } from 'react';

/** A screen whose chunk could not be fetched, as happens when the server was upgraded under an open tab. */
export class PageLoadError extends Error {}

/**
 * `React.lazy` with a `preload`. A preloaded screen renders at once instead of suspending first.
 * React remembers a failed render, so only a reload can recover from it: try twice before failing,
 * because a busy server answers 503 to a static file it could serve a moment later.
 */
export function lazyPage<Props>(load: () => Promise<ComponentType<Props>>) {
	type Module = { default: ComponentType<Props> };
	let loaded: Module | null = null;
	let loading: Promise<Module> | null = null;
	const retry = () => new Promise((resolve) => setTimeout(resolve, 500)).then(load);
	const preload = (): Promise<Module> => {
		if (loaded) return Promise.resolve(loaded);
		if (!loading) loading = load().catch(retry).then(
			(component) => (loaded = { default: component }),
			(cause: unknown) => { loading = null; throw new PageLoadError(cause instanceof Error ? cause.message : String(cause), { cause }); }
		);
		return loading;
	};
	// `lazy` reads a thenable that settles synchronously without suspending.
	const settled = { then: (resolve: (module: Module) => void) => resolve(loaded!) } as unknown as Promise<Module>;
	return Object.assign(lazy(() => (loaded ? settled : preload())), { preload });
}
