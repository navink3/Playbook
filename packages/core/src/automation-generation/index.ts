/**
 * Automation generation (WP-33, C9 generateAutomation and listAutomationRecommendations): draft
 * automations proposed from a recipe of an adapted playbook or a description, each checked by the
 * C5 validator before anyone sees it, and the recipes a company's linked data makes possible.
 */
export {
  GENERATION_PURPOSE,
  GENERATION_SOURCES,
  MAX_DESCRIPTION_LENGTH,
  MAX_GENERATION_SOURCES,
  type AutomationRecommendation,
  type GenerateAutomationInput,
  type GeneratedAutomation,
  type GenerationSource,
  type ListAutomationRecommendationsInput,
} from './model.js';
export { generateAutomation, listAutomationRecommendations } from './services.js';
export {
  GENERATION_INSTRUCTIONS,
  GENERATION_OUTPUT_SCHEMA,
  MAX_ASSUMPTIONS,
  type GenerationOutput,
} from './prompt.js';
export { basedOnFor, bindingForLink, requirementIdsOf, resolveTemplate } from './recipe.js';
export { GENERATION_SOURCE_READERS } from './sources.js';
