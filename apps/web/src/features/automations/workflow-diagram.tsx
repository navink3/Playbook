'use client';

/**
 * The visual workflow (WP-32): the diagram layoutWorkflow lays out, drawn with React Flow
 * (decision record 0012). It is a picture of what the plain-language list beside it says in
 * words, so it is hidden from assistive technology, cannot be edited by dragging, and takes no
 * keyboard focus. The workflow is changed only in the step editor.
 */
import { useEffect, useMemo, useState } from 'react';
import {
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  type Edge,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { Badge, cn } from '../../ui';
import type { DiagramEdge, DiagramNode, WorkflowDiagram } from './diagram-layout';
import { RISK_TEXT, STEP_STATUS_LABELS, STEP_STATUS_TONES } from './labels';

type BoxData = { node: DiagramNode };
type BoxNode = Node<BoxData>;

const hidden = { opacity: 0, pointerEvents: 'none' } as const;

function Handles() {
  return (
    <>
      <Handle id="in" type="target" position={Position.Top} isConnectable={false} style={hidden} />
      <Handle
        id="out"
        type="source"
        position={Position.Bottom}
        isConnectable={false}
        style={hidden}
      />
      <Handle
        id="right-in"
        type="target"
        position={Position.Right}
        isConnectable={false}
        style={hidden}
      />
      <Handle
        id="right-out"
        type="source"
        position={Position.Right}
        isConnectable={false}
        style={hidden}
      />
      <Handle
        id="left-in"
        type="target"
        position={Position.Left}
        isConnectable={false}
        style={hidden}
      />
      <Handle
        id="left-out"
        type="source"
        position={Position.Left}
        isConnectable={false}
        style={hidden}
      />
    </>
  );
}

function StatusLine({ node }: { node: DiagramNode }) {
  if (node.status)
    return (
      <Badge tone={STEP_STATUS_TONES[node.status]} className="shrink-0">
        {STEP_STATUS_LABELS[node.status]}
      </Badge>
    );
  if (node.risk === 'consequential')
    return (
      <Badge tone="caution" className="shrink-0">
        {RISK_TEXT.consequential}
      </Badge>
    );
  return null;
}

function StepBox({ data }: NodeProps<BoxNode>) {
  const node = data.node;
  return (
    <div
      className={cn(
        'flex h-full w-full flex-col justify-center gap-1 rounded-md border bg-surface px-3 py-2 text-left shadow-raised',
        node.status === 'failed' ? 'border-critical' : 'border-line-strong',
      )}
    >
      <Handles />
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-ink-muted">
          {node.number}. {node.kindLabel}
        </span>
        <StatusLine node={node} />
      </div>
      <span className="truncate text-sm font-medium text-ink">{node.label}</span>
    </div>
  );
}

function GroupBox({ data }: NodeProps<BoxNode>) {
  const node = data.node;
  return (
    <div
      className={cn(
        'h-full w-full rounded-lg border border-dashed bg-surface-muted/60 px-3 pt-2',
        node.status === 'failed' ? 'border-critical' : 'border-line-strong',
      )}
    >
      <Handles />
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-ink-muted">
          {node.number}. {node.kindLabel}
        </span>
        <StatusLine node={node} />
      </div>
      <span className="block truncate text-sm font-medium text-ink">{node.label}</span>
    </div>
  );
}

function TerminalBox({ data }: NodeProps<BoxNode>) {
  return (
    <div className="flex h-full w-full items-center justify-center rounded-full border border-accent/30 bg-accent-soft px-3 text-center text-sm font-medium text-accent-ink">
      <Handles />
      <span className="truncate">{data.node.label}</span>
    </div>
  );
}

const NODE_TYPES = { step: StepBox, group: GroupBox, start: TerminalBox, end: TerminalBox };

function toNode(node: DiagramNode): BoxNode {
  return {
    id: node.id,
    type: node.kind,
    position: { x: node.x, y: node.y },
    data: { node },
    width: node.width,
    height: node.height,
    draggable: false,
    selectable: false,
    connectable: false,
    focusable: false,
    deletable: false,
    ...(node.parentId ? { parentId: node.parentId, extent: 'parent' as const } : {}),
  };
}

const HANDLES: Record<DiagramEdge['kind'], { sourceHandle: string; targetHandle: string }> = {
  next: { sourceHandle: 'out', targetHandle: 'in' },
  jump: { sourceHandle: 'right-out', targetHandle: 'right-in' },
  path: { sourceHandle: 'right-out', targetHandle: 'right-in' },
  error: { sourceHandle: 'left-out', targetHandle: 'left-in' },
};

function toEdge(edge: DiagramEdge): Edge {
  const error = edge.kind === 'error';
  return {
    id: edge.id,
    source: edge.source,
    target: edge.target,
    ...HANDLES[edge.kind],
    type: edge.kind === 'next' ? 'straight' : 'smoothstep',
    ...(edge.label ? { label: edge.label } : {}),
    markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16 },
    style: error ? { strokeDasharray: '6 4', stroke: 'var(--color-critical)' } : {},
    labelStyle: { fontSize: 11 },
    selectable: false,
    focusable: false,
    deletable: false,
  };
}

/** Texts React Flow reads out; unused here, as the diagram is hidden from assistive technology. */
const ARIA_LABELS = {
  'node.a11yDescription.default': 'A step of the workflow.',
  'node.a11yDescription.keyboardDisabled': 'A step of the workflow.',
  'node.a11yDescription.ariaLiveMessage': () => '',
  'edge.a11yDescription.default': 'What comes next in the workflow.',
  'handle.ariaLabel': 'Connection point',
};

/** The workflow as a diagram. The list of steps beside it says the same in words. */
export function WorkflowDiagramView({
  diagram,
  className,
}: {
  diagram: WorkflowDiagram;
  className?: string;
}) {
  // Drawn in the browser only: React Flow measures the page to fit the diagram.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const nodes = useMemo(() => diagram.nodes.map(toNode), [diagram]);
  const edges = useMemo(() => diagram.edges.map(toEdge), [diagram]);
  const height = Math.min(Math.max(diagram.height + 48, 240), 720);
  return (
    <div
      aria-hidden="true"
      data-testid="workflow-diagram"
      className={cn('w-full overflow-hidden rounded-lg border border-line bg-canvas', className)}
      style={{ height }}
    >
      {mounted ? (
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={NODE_TYPES}
          fitView
          fitViewOptions={{ padding: 0.12, maxZoom: 1 }}
          minZoom={0.3}
          maxZoom={1.25}
          nodesDraggable={false}
          nodesConnectable={false}
          nodesFocusable={false}
          edgesFocusable={false}
          elementsSelectable={false}
          zoomOnScroll={false}
          zoomOnDoubleClick={false}
          panOnScroll={false}
          preventScrolling={false}
          disableKeyboardA11y
          ariaLabelConfig={ARIA_LABELS}
          proOptions={{ hideAttribution: true }}
        />
      ) : null}
    </div>
  );
}
