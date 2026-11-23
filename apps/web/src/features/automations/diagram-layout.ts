/**
 * Lays out an automation's workflow as a diagram (WP-32): a start box, one box per step in order
 * from top to bottom, for-each steps as a box holding their own steps, and an end box. Arrows
 * show what comes next: the next step, a jump, each path of a choose-a-path step, and where a
 * step goes if it fails. Pure, so it is tested without a browser; workflow-diagram.tsx draws it.
 */
import type { AutomationSpec, RiskClass, Step, StepRunStatus } from '@hub/contracts';
import { stepKindLabel } from './labels';

export const NODE_WIDTH = 288;
export const NODE_HEIGHT = 76;
export const TERMINAL_HEIGHT = 44;
export const GAP = 36;
export const GROUP_PADDING = 16;
export const GROUP_HEADER = 64;

export const START_ID = '__start';
export const END_ID = '__end';

export type DiagramNodeKind = 'start' | 'end' | 'step' | 'group';

export interface DiagramNode {
  id: string;
  kind: DiagramNodeKind;
  /** The step's number in the workflow, such as "3" or "4.1". */
  number?: string;
  /** The step's own name, or the start and end text. */
  label: string;
  /** The step kind's screen name (STEP_KIND_LABELS). */
  kindLabel?: string;
  risk?: RiskClass;
  status?: StepRunStatus;
  /** For steps inside a for-each: the for-each holding them. */
  parentId?: string;
  /** Position, relative to the parent when there is one. */
  x: number;
  y: number;
  width: number;
  height: number;
}

export type DiagramEdgeKind = 'next' | 'jump' | 'path' | 'error';

export interface DiagramEdge {
  id: string;
  source: string;
  target: string;
  kind: DiagramEdgeKind;
  label?: string;
}

export interface WorkflowDiagram {
  nodes: DiagramNode[];
  edges: DiagramEdge[];
  width: number;
  height: number;
}

export interface LayoutOptions {
  /** How the workflow starts, in words. */
  trigger?: string;
  risks?: Record<string, RiskClass>;
  /** For a run: how each step ended. */
  statuses?: Record<string, StepRunStatus>;
}

function heightOf(step: Step): number {
  if (step.kind !== 'for-each') return NODE_HEIGHT;
  const inner = step.config.steps;
  const content = inner.length * (NODE_HEIGHT + GAP) - (inner.length ? GAP : 0);
  return GROUP_HEADER + Math.max(content, 0) + GROUP_PADDING;
}

/** The text on a path out of a choose-a-path step. */
function pathLabel(label: string | undefined, index: number): string {
  return label?.trim() ? label.trim() : `Path ${index + 1}`;
}

/** Lays out the workflow: every node with its place, and every arrow between them. */
export function layoutWorkflow(spec: AutomationSpec, options: LayoutOptions = {}): WorkflowDiagram {
  const nodes: DiagramNode[] = [];
  const edges: DiagramEdge[] = [];
  const seen = new Set<string>();
  const edge = (source: string, target: string, kind: DiagramEdgeKind, label?: string) => {
    const id = `${source}->${target}:${kind}${label ? `:${label}` : ''}`;
    if (seen.has(id)) return;
    seen.add(id);
    edges.push({ id, source, target, kind, ...(label ? { label } : {}) });
  };

  const stepNode = (
    step: Step,
    number: string,
    x: number,
    y: number,
    parentId?: string,
  ): DiagramNode => ({
    id: step.id,
    kind: step.kind === 'for-each' ? 'group' : 'step',
    number,
    label: step.label,
    kindLabel: stepKindLabel(step.kind),
    ...(options.risks?.[step.id] ? { risk: options.risks[step.id] } : {}),
    ...(options.statuses?.[step.id] ? { status: options.statuses[step.id] } : {}),
    ...(parentId ? { parentId } : {}),
    x,
    y,
    width: step.kind === 'for-each' ? NODE_WIDTH + GROUP_PADDING * 2 : NODE_WIDTH,
    height: heightOf(step),
  });

  /** Arrows out of the steps of one list; `after` is where the last step leads (none inside a for-each). */
  const connect = (
    steps: readonly Step[],
    after: string | undefined,
    endId: string | undefined,
  ) => {
    steps.forEach((step, i) => {
      const following = steps[i + 1]?.id ?? after;
      const target = (id: string) => (id === 'end' ? endId : id);
      if (step.kind === 'branch') {
        step.config.cases.forEach((c, n) => {
          const to = target(c.goto);
          if (to) edge(step.id, to, 'path', pathLabel(c.label, n));
        });
        const otherwise = target(step.config.otherwise);
        if (otherwise) edge(step.id, otherwise, 'path', 'Otherwise');
      } else if (step.next) {
        const to = target(step.next);
        if (to) edge(step.id, to, to === following ? 'next' : 'jump');
      } else if (following) {
        edge(step.id, following, 'next');
      }
      const onError = step.onError?.then;
      if (onError && typeof onError === 'object') {
        const to = target(onError.goto);
        if (to) edge(step.id, to, 'error', 'If it fails');
      }
      if (step.kind === 'for-each') connect(step.config.steps, undefined, undefined);
    });
  };

  let y = 0;
  nodes.push({
    id: START_ID,
    kind: 'start',
    label: options.trigger ?? 'Starts',
    x: GROUP_PADDING,
    y,
    width: NODE_WIDTH,
    height: TERMINAL_HEIGHT,
  });
  y += TERMINAL_HEIGHT + GAP;
  spec.steps.forEach((step, i) => {
    const number = String(i + 1);
    const isGroup = step.kind === 'for-each';
    nodes.push(stepNode(step, number, isGroup ? 0 : GROUP_PADDING, y));
    if (step.kind === 'for-each') {
      let innerY = GROUP_HEADER;
      step.config.steps.forEach((inner, n) => {
        nodes.push(stepNode(inner, `${number}.${n + 1}`, GROUP_PADDING, innerY, step.id));
        innerY += NODE_HEIGHT + GAP;
      });
    }
    y += heightOf(step) + GAP;
  });
  nodes.push({
    id: END_ID,
    kind: 'end',
    label: 'Ends',
    x: GROUP_PADDING,
    y,
    width: NODE_WIDTH,
    height: TERMINAL_HEIGHT,
  });
  y += TERMINAL_HEIGHT;

  if (spec.steps[0]) edge(START_ID, spec.steps[0].id, 'next');
  else edge(START_ID, END_ID, 'next');
  connect(spec.steps, END_ID, END_ID);

  return { nodes, edges, width: NODE_WIDTH + GROUP_PADDING * 2, height: y };
}
