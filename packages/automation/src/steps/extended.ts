/**
 * What createStepServices offers beyond C5 StepServices. Executors use these when the services
 * they are given have them, and work with plain StepServices otherwise (with fewer sources
 * recorded, and no roles in an email's recipients). See change request 028.
 */
import type { Binding, Recipients, SourceRef, StepServices } from '@hub/contracts';

export interface HubStepServices extends StepServices {
  /** readBinding, with the sources the value came from (C4 pointers). */
  readBindingWithSources(binding: Binding): Promise<{ value: unknown; sources: SourceRef[] }>;
  /** callTool, with the source of what came back (none for a simulated call). */
  callToolWithSources(
    connectionId: string,
    toolId: string,
    input: Record<string, unknown>,
  ): Promise<{ output: unknown; sources: SourceRef[] }>;
  /** The members a set of recipients names: everyone holding the roles, and the people named. */
  resolveRecipients(recipients: Recipients): Promise<string[]>;
  /** The source of a playbook entry the automation is based on, at the version used. */
  entrySource(entryId: string): SourceRef | null;
  /** The run the services act for. */
  readonly runId: string;
}

/** The services as HubStepServices, when they are; null for plain C5 StepServices. */
export function extended(services: StepServices): HubStepServices | null {
  const s = services as Partial<HubStepServices>;
  return typeof s.readBindingWithSources === 'function' &&
    typeof s.callToolWithSources === 'function' &&
    typeof s.resolveRecipients === 'function' &&
    typeof s.entrySource === 'function'
    ? (services as HubStepServices)
    : null;
}
