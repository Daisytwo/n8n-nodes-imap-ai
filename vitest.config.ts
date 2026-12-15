import { defineConfig } from 'vitest/config';
// Resolve the same CommonJS entry point that n8n uses to load community packages.
export default defineConfig({
	test: {
		coverage: {
			provider: 'v8',
			include: ['nodes/**/*.ts', 'credentials/**/*.ts'],
			reporter: ['text'],
			thresholds: { lines: 90 },
		},
	},
	resolve: { alias: { 'n8n-workflow': require.resolve('n8n-workflow') } },
});
