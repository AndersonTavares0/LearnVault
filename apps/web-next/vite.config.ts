import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { normalizePath } from 'vite';
import { defineConfig } from 'vitest/config';

/** Every module the roots import statically, themselves included. */
function staticImports(roots: string[], info: (id: string) => { importedIds: string[] } | null) {
	const seen = new Set<string>();
	for (const queue = roots.map(normalizePath); queue.length;) {
		const id = normalizePath(queue.pop()!);
		if (seen.has(id)) continue;
		seen.add(id);
		queue.push(...(info(id)?.importedIds ?? []));
	}
	return seen;
}

// Mirrors apps/web/vite.config.ts: same transport switch, shell and asset layout. Output goes to
// local dist folders until the cutover (#340) points it at the server and desktop paths.
export default defineConfig(({ mode }) => {
	const desktop = mode === 'desktop' || process.env.VITE_TRANSPORT === 'desktop';
	let signIn: Set<string> | undefined;
	return {
		plugins: [
			// A watch rebuild starts a new module graph; recompute the sign-in closure from it.
			{ name: 'reset-signin-chunk', buildStart() { signIn = undefined; } },
			react(),
			tailwindcss(),
			{
				name: 'learnvault-server-entry',
				enforce: 'post',
				generateBundle(_options, bundle) {
					const shell = Object.values(bundle).find((entry) => entry.type === 'asset' && entry.fileName.endsWith('app.html'));
					if (shell?.type === 'asset' && typeof shell.source === 'string') this.emitFile({ type: 'asset', fileName: '200.html', source: shell.source });
				}
			},
			{
				name: 'learnvault-dev-shell',
				apply: 'serve',
				configureServer(server) {
					server.middlewares.use((request, _response, next) => {
						if (request.url?.split('?')[0] === '/') request.url = '/src/app.html';
						next();
					});
				}
			}
		],
		resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
		define: { __LEARNVAULT_TRANSPORT__: JSON.stringify(desktop ? 'desktop' : 'http') },
		server: {
			port: 5174,
			proxy: { '/api': { target: process.env.LEARNVAULT_API_TARGET ?? 'http://127.0.0.1:8090' } }
		},
		build: {
			outDir: desktop ? '../../crates/desktop/frontend-dist' : '../../crates/server/web/build',
			assetsDir: '_app/immutable',
			// The server CSP only allows fonts from 'self'; inlined `data:` fonts would be blocked.
			assetsInlineLimit: 0,
			emptyOutDir: true,
			// The desktop webview is current and the polyfill would add a network `fetch` to the offline bundle.
			// The page itself asks only for the entry and the styles; see `codeSplitting` below for why.
			modulePreload: { polyfill: !desktop, resolveDependencies: (_file, deps, { hostType }) => (hostType === 'html' ? [] : deps) },
			rolldownOptions: {
				input: { '200': 'src/app.html' },
				// Left on, this pass folds `core` and `shared` back together and sign-in downloads everything.
				experimental: { chunkOptimization: { avoidRedundantChunkLoads: false } },
				output: {
					codeSplitting: {
						// Two chunks for everything the screens have in common: what sign-in needs too, and the rest.
						// The server answers 503 once too many static files are being opened, so keep them few.
						groups: [{
							debugName: 'core-shared',
							name: (id, context) => {
								signIn ??= staticImports(['src/main.tsx', 'src/pages/login.tsx'].map((file) => normalizePath(fileURLToPath(new URL(file, import.meta.url)))), (module) => context.getModuleInfo(module) ?? context.getModuleInfo(module.replaceAll('/', '\\')));
								return signIn.has(normalizePath(id)) ? 'core' : 'shared';
							},
							minShareCount: 2
						}]
					}
				}
			}
		},
		test: { environment: 'jsdom' }
	};
});
