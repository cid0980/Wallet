import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

const here = (name: string) => fileURLToPath(new URL(`./${name}`, import.meta.url));

export default defineConfig({
	plugins: [svelte()],
	resolve: {
		alias: [
			{ find: '$lib/services/vault-data', replacement: here('workspace-services.ts') },
			{ find: '$lib/stores/vault-data', replacement: here('workspace-stores.ts') },
			{ find: '$lib/stores/theme', replacement: here('workspace-theme.ts') },
			{ find: '$lib', replacement: fileURLToPath(new URL('../../src/lib', import.meta.url)) }
		]
	},
	build: {
		outDir: 'tests/interaction-harness/out',
		emptyOutDir: true,
		lib: { entry: fileURLToPath(new URL('./entry.ts', import.meta.url)), formats: ['es'], fileName: 'entry' },
		rollupOptions: { output: { inlineDynamicImports: true } }
	}
});
