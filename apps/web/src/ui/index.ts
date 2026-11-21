/**
 * The Hub design system (WP-04): the app frame and the components every screen uses.
 * Screen text comes from TERMS, STATUS_LABELS and STEP_KIND_LABELS in @hub/contracts.
 */

/** Joins class names, letting later Tailwind classes override earlier ones. */
export { cn } from './cn';

/** British English formatting for dates, numbers, quantities, units and industries. */
export {
  formatDate,
  formatDateTime,
  formatNumber,
  formatQuantity,
  industryLabel,
  unitLabel,
} from './format';

/** Buttons, and links styled as buttons. */
export { Button, ButtonLink, buttonVariants } from './primitives/button';
export type { ButtonProps, ButtonLinkProps, ButtonVariants } from './primitives/button';

/** Form controls: labelled field, field set, inputs, drop-downs, checkboxes and radio buttons. */
export {
  Checkbox,
  Field,
  FieldIssues,
  Fieldset,
  Input,
  RadioGroup,
  Select,
  Textarea,
  describedBy,
} from './primitives/form-controls';
export type {
  CheckboxProps,
  FieldProps,
  FieldsetProps,
  InputProps,
  RadioGroupProps,
  RadioOption,
  SelectProps,
  TextareaProps,
} from './primitives/form-controls';

/** Badges for basis, AI involvement, visibility and statuses, in screen words. */
export {
  AiBadge,
  Badge,
  BasisBadge,
  NeedsApprovalAgainBadge,
  StatusBadge,
  VisibilityBadge,
  badgeVariants,
} from './primitives/badge';
export type {
  BadgeProps,
  BadgeTone,
  StatusBadgeProps,
  StatusKind,
  StatusOf,
  Visibility,
} from './primitives/badge';

/** Tables: dense primitives and a DataTable driven by column definitions. */
export {
  DataTable,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
} from './primitives/table';
export type { DataTableColumn, DataTableProps } from './primitives/table';

/** Overlays: a centred dialog and a side panel. */
export { Dialog, DialogClose, SidePanel } from './primitives/dialog';
export type { DialogProps, SidePanelProps } from './primitives/dialog';

/** Short notifications in the corner of the screen. */
export { ToastProvider, useToast } from './primitives/toast';
export type { ToastMessage, ToastTone } from './primitives/toast';

/** A list of events in time order. */
export { Timeline } from './primitives/timeline';
export type { TimelineItem, TimelineTone } from './primitives/timeline';

/** Plain-language display of a HubErrorShape, and helpers to read errors. */
export {
  ErrorMessage,
  errorMessage,
  issueMessage,
  toHubErrorShape,
} from './primitives/error-message';
export type { ErrorMessageProps } from './primitives/error-message';

/** Empty, loading and error states for any area of a screen. */
export { EmptyState, ErrorState, LoadingState } from './primitives/states';
export type { EmptyStateProps, ErrorStateProps, LoadingStateProps } from './primitives/states';

/** The app frame: navigation from the screen map, organisation switcher, page header. */
export { AppShell } from './shell/app-shell';
export type { AppShellProps } from './shell/app-shell';
export { OrganisationSwitcher } from './shell/organisation-switcher';
export type { OrganisationOption, OrganisationSwitcherProps } from './shell/organisation-switcher';
export { PageHeader, Panel, Section } from './shell/page-header';
export type { Breadcrumb, PageHeaderProps } from './shell/page-header';
/** Navigation helpers and the single list of shipped work packages. */
export {
  NAV_SECTION_LABELS,
  activeNavItemId,
  buildNavigation,
  isScreenShipped,
  matchScreen,
} from './shell/navigation';
export type { NavGroup, NavItem } from './shell/navigation';
export { SHIPPED_PACKAGES } from './shell/shipped-packages';

/** An editable form generated from an entry type, for every field kind. */
export { SchemaForm } from './schema-form/schema-form';
export type {
  SchemaFormLabels,
  SchemaFormPickers,
  SchemaFormProps,
} from './schema-form/schema-form';
/** Helpers behind SchemaForm: field paths, tidying values and locating fields for issues. */
export {
  fromPointer,
  isEmpty,
  locateField,
  tidyData,
  tidyFieldValue,
  toPointer,
} from './schema-form/values';

/** A read-only entry with its author, basis and sources. */
export { AuthorLine, EntryView, SourceItem } from './entry-view/entry-view';
export type { EntryViewProps } from './entry-view/entry-view';
/** A plain-language outline of an automation workflow. */
export { AutomationSummary } from './entry-view/automation-summary';
