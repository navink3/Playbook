/**
 * Every mapped C9 operation, one mapping file per area. An operation without a mapping answers
 * NOT_FOUND, "not available yet" (PLAN 8.10); since the audit log (D-01), every C9 operation has
 * one.
 */
import type { OperationMap } from '../types';
import { accessOperations } from './access';
import { adaptationOperations } from './adaptation';
import { answerOperations } from './answers';
import { approvalOperations } from './approvals';
import { auditOperations } from './audit';
import { authoringOperations } from './authoring';
import { automationGenerationOperations } from './automation-generation';
import { automationOperations } from './automations';
import { brainOperations } from './brain';
import { changeRequestOperations } from './change-requests';
import { connectionOperations } from './connections';
import { datasetOperations } from './datasets';
import { discoveryOperations } from './discovery';
import { exchangeOperations } from './exchange';
import { forkOperations } from './forks';
import { identityOperations } from './identity';
import { industryOperations } from './industry';
import { notificationOperations } from './notifications';
import { operatorOperations } from './operators';
import { opportunityOperations } from './opportunities';
import { reviewOperations } from './reviews';
import { platformOperations } from './platform';
import { reportOperations } from './reports';
import { portfolioOperations } from './portfolio';
import { repositoryOperations } from './repositories';
import { runOperations } from './runs';

export const MAPPED_OPERATIONS: OperationMap = {
  ...platformOperations,
  ...identityOperations,
  ...auditOperations,
  ...accessOperations,
  ...repositoryOperations,
  ...forkOperations,
  ...changeRequestOperations,
  ...brainOperations,
  ...industryOperations,
  ...datasetOperations,
  ...connectionOperations,
  ...authoringOperations,
  ...discoveryOperations,
  ...notificationOperations,
  ...exchangeOperations,
  ...adaptationOperations,
  ...opportunityOperations,
  ...reviewOperations,
  ...answerOperations,
  ...automationOperations,
  ...automationGenerationOperations,
  ...runOperations,
  ...approvalOperations,
  ...reportOperations,
  ...portfolioOperations,
  ...operatorOperations,
};
