/**
 * The single list of work packages that have shipped. Navigation shows a screen only when its
 * owning package (SCREENS[].owner) is in this list, so unfinished areas stay hidden.
 * The integration step adds each package here when it merges.
 */
export const SHIPPED_PACKAGES: readonly `WP-${string}`[] = [
  'WP-00',
  'WP-04',
  'WP-07',
  'WP-12',
  'WP-13',
  'WP-18',
  'WP-19',
  'WP-20',
  'WP-21',
  'WP-22',
  'WP-24',
  'WP-27',
  'WP-32',
  'WP-34',
  'WP-35',
];
