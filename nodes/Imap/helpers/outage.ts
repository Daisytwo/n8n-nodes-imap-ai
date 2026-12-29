import { NodeOperationError, type ITriggerFunctions } from 'n8n-workflow';

type State = { since: number; rejected: number; reported: boolean };
/** Newer versions of n8n can save a failed execution while the workflow stays active. */
type Reporting = { saveFailedExecution?: (error: NodeOperationError) => void };

const minute = 60 * 1000;

/**
 * Reports a lasting outage once, so that it does not go unnoticed and starts the error workflow.
 * All folders of a trigger share one, because they usually fail for the same reason.
 */
export class Outage {
	private readonly folders = new Map<string, State>();
	private readonly reasons = new Set<string>();

	constructor(private readonly ctx: ITriggerFunctions) {}

	recovered(folder: string) {
		this.folders.delete(folder);
		if (!this.folders.size) this.reasons.clear();
	}

	/** Returns the time to wait before the next attempt. */
	failed(folder: string, reason: string, rejected: boolean, failures: number): number {
		const state = this.folders.get(folder) ?? { since: Date.now(), rejected: 0, reported: false };
		this.folders.set(folder, state);
		state.rejected = rejected ? state.rejected + 1 : 0;
		if (!state.reported && (state.rejected >= 3 || Date.now() - state.since >= 5 * minute)) {
			state.reported = true;
			if (!this.reasons.has(reason)) this.report(reason, rejected);
			this.reasons.add(reason);
		}
		// Many failed logins in a short time can lock an account.
		return rejected
			? Math.min(30 * minute, (minute / 2) * 2 ** Math.min(6, state.rejected - 1))
			: Math.min(minute, 1000 * 2 ** Math.min(6, failures));
	}

	private report(reason: string, rejected: boolean) {
		const { ctx } = this;
		if (ctx.getMode() === 'manual') return;
		const error = new NodeOperationError(ctx.getNode(), reason, {
			description:
				'The trigger keeps trying. New messages are reported as soon as it is connected again.',
		});
		const { saveFailedExecution } = ctx as Reporting;
		if (saveFailedExecution) saveFailedExecution.call(ctx, error);
		// Older versions of n8n restart the workflow instead, which only helps against a refusal.
		else if (rejected) ctx.emitError(error);
		else ctx.logger.error(reason);
	}
}
