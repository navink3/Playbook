export {
  OPPORTUNITY_PURPOSE,
  explainOpportunity,
  getOpportunity,
  listSuggestedLinks,
  scanOpportunities,
  type GetOpportunityInput,
  type OpportunityExplanation,
  type ScanOpportunitiesInput,
} from './services.js';
export { byFit, matchCandidate, matchNeed, opportunityOf, wordsOf } from './match.js';
export { needsOf } from './load.js';
export {
  FITS,
  MAX_SCANNED_PLAYBOOKS,
  type Candidate,
  type Caution,
  type CompanyInventory,
  type DataKind,
  type Fit,
  type MatchStatus,
  type Need,
  type NeedCounts,
  type NeedMatch,
  type Opportunity,
  type OpportunitySummary,
  type PlaybookNeeds,
  type RecipeFit,
  type RequirementFit,
  type SuggestedLink,
} from './model.js';
