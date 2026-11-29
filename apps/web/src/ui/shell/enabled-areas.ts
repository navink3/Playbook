import { SCREEN_AREAS, type ScreenArea } from '@playbook/contracts';

/**
 * The product areas whose screens appear in the navigation. Every area is on; leaving one out hides
 * its screens from the navigation without removing them.
 */
export const ENABLED_AREAS: readonly ScreenArea[] = SCREEN_AREAS;
