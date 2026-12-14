import { defineConfig } from 'vitest/config';
// Resolve the same CommonJS entry point that n8n uses to load community packages.
export default defineConfig({
	resolve: { alias: { 'n8n-workflow': require.resolve('n8n-workflow') } },
});
