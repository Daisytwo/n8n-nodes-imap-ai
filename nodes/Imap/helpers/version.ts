import type { INode } from 'n8n-workflow';

/**
 * Version of the node in the workflow. Saved workflows keep theirs and thereby their output.
 * Version 1 is that of 0.4.0. New nodes get version 4, and new triggers version 3.
 */
export function nodeVersion(ctx: { getNode(): INode }): number {
	return ctx.getNode().typeVersion ?? 2;
}
