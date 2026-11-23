/**
 * Every mapped C9 operation, one mapping file per area. Operations of areas not listed here
 * (audit queries) answer NOT_FOUND, "not available yet", until the package that builds their
 * service adds its mapping (PLAN 8.10).
 */
import type { OperationMap } from '../types';
import { accessOperations } from './access';
import { adaptationOperations } from './adaptation';
import { answerOperations } from './answers';
import { approvalOperations } from './approvals';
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
import { platformOperations } from './platform';
import { reportOperations } from './reports';
import { portfolioOperations } from './portfolio';
import { repositoryOperations } from './repositories';
import { runOperations } from './runs';

export const MAPPED_OPERATIONS: OperationMap = {
  ...platformOperations,
  ...identityOperations,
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
  ...answerOperations,
  ...automationOperations,
  ...automationGenerationOperations,
  ...runOperations,
  ...approvalOperations,
  ...reportOperations,
  ...portfolioOperations,
  ...operatorOperations,
};
