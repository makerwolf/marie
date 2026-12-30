import type { UpdateOwnerView, UpdateState, UpdateStep } from '../../api/update';

/** The steps of an update in the order the host service reports them. */
export const UPDATE_STEPS: readonly Exclude<UpdateStep, 'done' | 'failed'>[] = ['downloading', 'backup', 'building', 'starting'];

export const POLL_UPDATE_MS = 3000;

/** The command for the host where no update service answers. */
export const HOST_COMMAND = 'sudo /opt/marie/current/deploy/proxmox/update.sh';
/** After a failed start the new source is already in place: the installed script finishes the update. */
export const FINISH_COMMAND = 'sudo /opt/marie/current/deploy/marie update';

export const stateFinal = (state: UpdateState | null): boolean => state !== null && (state.step === 'done' || state.step === 'failed');

/** An update is open: a request waits for the host service, or its state is not final. */
export const updateRunning = (view: UpdateOwnerView | undefined): boolean => view !== undefined && (view.request !== null || (view.state !== null && !stateFinal(view.state)));

/** The new source is in place although the update failed: the host names the release of that very update as installed. */
export const needsFinish = (error: string | null, tag: string | null, installed: string | null): boolean => error === 'update_failed' && tag !== null && tag === installed;

/** What the person runs on the host after a failure. A failed backup or build leaves the old release in place: the update runs again. */
export const commandAfterFailure = (error: string | null, tag: string | null, installed: string | null): string => (needsFinish(error, tag, installed) ? FINISH_COMMAND : HOST_COMMAND);

export type StepState = 'done' | 'running' | 'open' | 'failed';

/** The state of every step: before the current step done, the current one running, after it open. A failed update does not name its step, so none is marked then. */
export function stepStates(state: UpdateState | null): readonly { step: (typeof UPDATE_STEPS)[number]; state: StepState }[] {
  const at = state === null || state.step === 'failed' ? -1 : state.step === 'done' ? UPDATE_STEPS.length : UPDATE_STEPS.indexOf(state.step);
  return UPDATE_STEPS.map((step, index) => ({ step, state: index < at ? 'done' : index === at ? 'running' : 'open' }));
}
