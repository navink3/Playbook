/**
 * Automation generation (WP-33, C9 generateAutomation and listAutomationRecommendations): what a
 * request asks for, what a proposal returns, and the recommendations a company's linked data
 * makes possible.
 */
import type { AutomationView } from '../automations/index.js';

/** What generation calls are logged as in the AI call log. */
export const GENERATION_PURPOSE = 'automation.generate';

/** Where a proposal starts from (C9 AutomationGenerate `from`). */
export const GENERATION_SOURCES = ['recipe', 'description'] as const;
export type GenerationSource = (typeof GENERATION_SOURCES)[number];

/** Most sources one generation call places in the prompt (the AI gateway's limit). */
export const MAX_GENERATION_SOURCES = 200;

/** Longest description a person may give. */
export const MAX_DESCRIPTION_LENGTH = 5000;

export interface GenerateAutomationInput {
  /** A recipe of an adapted playbook, or a description in plain language. */
  from: GenerationSource;
  /**
   * The repository the draft automation goes into: for a recipe, the fork holding it (required);
   * for a description, any repository of the organisation, or its Company Brain when left out.
   */
  forkRepositoryId?: string;
  /** The hub.automation-recipe entry of the fork. Required for a recipe. */
  recipeEntryId?: string;
  /** What the automation should do. Required for a description; extra guidance for a recipe. */
  description?: string;
}

/** A proposal: a draft automation, what it does step by step, and what it assumes. */
export interface GeneratedAutomation {
  /** Always a draft, marked generated: a person tests and approves it before it can run. */
  automation: AutomationView;
  /** What the automation does, in plain language: a summary, its inputs and each step. */
  explanation: string[];
  /** What the proposal assumes that a person should check before approving it. */
  assumptions: string[];
  /** The workflow was proposed by AI (a description, or a recipe with no workflow template). */
  aiUsed: boolean;
  /** The AI call that proposed it, when AI was used. */
  aiCallId?: string;
}

/** A recipe of one of the organisation's forks, and whether its linked data makes it possible. */
export interface AutomationRecommendation {
  title: string;
  forkRepositoryId: string;
  /** The fork's name, so a list can say which playbook a recipe comes from. */
  forkName: string;
  recipeEntryId: string;
  /** Every data requirement the recipe needs is linked to company data that can be used. */
  ready: boolean;
  /** The requirements still to link, by title, essential ones first. */
  missing: string[];
  /** The same requirements, by entry id. */
  missingRequirementIds: string[];
  /** Parameters it uses that have no setting yet. They do not stop it being ready. */
  parametersNotSet: string[];
  /**
   * The recipe has a workflow template, so once ready it is built directly from the company's
   * data links, without AI. Without one, AI proposes the workflow from the recipe.
   */
  hasTemplate: boolean;
}

export interface ListAutomationRecommendationsInput {
  /** Defaults to the actor's organisation; any other is NOT_FOUND. */
  orgId?: string;
  /** Only the recipes of this fork. */
  forkRepositoryId?: string;
}
