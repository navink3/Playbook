/**
 * Automation life cycle (C5 lifecycle, C7 automation.*, C9 Automations, WP-31): versioned
 * hub.automation entries, tested, approved and switched on before they can ever run live.
 */
export {
  AUTOMATION_TYPE_ID,
  activateAutomation,
  approveAutomation,
  createAutomation,
  explainAutomation,
  getAutomation,
  listAutomationVersions,
  listAutomations,
  pauseAutomation,
  retireAutomation,
  testRunAutomation,
  updateAutomation,
  updateAutomationSpec,
  validateAutomation,
  type AutomationExplanation,
  type AutomationValidation,
  type CreateAutomationInput,
  type ListAutomationsInput,
  type TestRunAutomationInput,
  type UpdateAutomationInput,
  type UpdateAutomationSpecInput,
} from './services.js';
export {
  NEEDS_APPROVAL_AGAIN_FROM,
  automationsAffectedBy,
  connectorToolsOf,
  returnAutomationsToDraft,
  returnAutomationsUsingConnection,
  type AffectedAutomation,
  type AffectedInput,
  type ConnectionChangeInput,
  type ReturnToDraftInput,
  type ReturnedToDraft,
} from './invalidate.js';
export { loadAutomation, type LifecycleResource } from './load.js';
export type { AutomationVersion, AutomationView, RunSummary } from './model.js';
