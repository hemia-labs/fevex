export const erpReviewWorkflow = 'unfol-erp-review';
export const erpAgentWorkflow = 'unfol-erp-agent-review';
export const erpPlanningAgent = 'unfol-erp-planner';
export const erpVerificationAgent = 'unfol-erp-verifier';
export const erpListPendingTool = 'erp_list_pending';
export const erpCreateReviewTool = 'erp_create_review_view';
export const erpGetAssignmentsTool = 'erp_get_assignments';
export const erpReviewDecision = 'erp.review.decided';

export type Selection = { orderId: string; assigneeId: string; expectedVersion: number };
export type Proposal = {
  orderId: string;
  expectedVersion: number;
  proposedAssigneeId: string;
  eligibleAssigneeIds: string[];
};
export type ReviewStatus = 'pending' | 'confirmed' | 'dismissed' | 'empty';
export type AssignmentResult = Selection & { status: 'applied' | 'unchanged' | 'conflict'; version: number };
export type ReviewOutcome = {
  status: 'confirmed' | 'dismissed' | 'empty';
  assignments: AssignmentResult[];
  permissionDenied?: true;
  verification?: { status: 'verified'; summary: string } | { status: 'unavailable' };
};
export const erpScopes = ['pending', 'overdueToday'] as const;
export const erpRules = ['preferCurrentEligible', 'leastLoadedEligible'] as const;
export type ErpPreparation = { scope: typeof erpScopes[number]; rule: typeof erpRules[number] };
export const defaultErpPreparation: ErpPreparation = { scope: 'pending', rule: 'preferCurrentEligible' };

export type ErpTool = {
  id: string;
  name: string;
  version: number;
  definition: typeof erpToolDefinition;
};

export const erpToolDefinition = {
  schemaVersion: '1.0',
  view: { id: 'assignment-review', version: 1 },
  prepare: defaultErpPreparation,
  review: { allowEdit: true, requireApproval: true },
  apply: 'orders.reassign',
  verify: 'orders.getAssignments',
} as const;

export type ErpReview = {
  id: string;
  runId: string;
  retryOf?: string;
  prepare: ErpPreparation;
  tool?: Pick<ErpTool, 'id' | 'name' | 'version'>;
  agent?: { provider: 'openai'; model: string; consulted: boolean };
  status: ReviewStatus;
  revision: number;
  proposals: Proposal[];
  selections: Selection[];
  spec: unknown;
  generations: number;
  runStatus: string;
  outcome?: ReviewOutcome;
  erp: {
    orders: { orderId: string; assigneeId: string; version: number }[];
    writes: (Selection & { key: string; version: number })[];
    requests: (Selection & { key: string; attempts: number; result: AssignmentResult })[];
  };
};

const selectionShape = { type: 'array', items: { type: 'object', properties: {
  orderId: { type: 'string' }, assigneeId: { type: 'string' }, expectedVersion: { type: 'number' },
} } } as const;
const proposalsShape = { type: 'array', items: { type: 'object', properties: {
  orderId: { type: 'string' }, expectedVersion: { type: 'number' }, proposedAssigneeId: { type: 'string' },
  eligibleAssigneeIds: { type: 'array', items: { type: 'string' } },
} } } as const;

export const reviewComponents = {
  Stack: { acceptsChildren: true },
  AssignmentPicker: { props: { proposals: proposalsShape, selections: { ...selectionShape, editable: true } }, events: ['change'] },
  Button: { props: { text: { type: 'string' } }, events: ['press'] },
} as const;
export const reviewDataShape = { proposals: proposalsShape };
const selectionArgs = { selections: { from: 'state.selections' } };
const picker = {
  type: 'AssignmentPicker',
  bind: { proposals: 'data.proposals', selections: 'state.selections' },
  on: { change: { action: 'review.saveDraft', args: selectionArgs } },
};
const confirm = { type: 'Button', on: { press: { action: 'review.confirm', args: selectionArgs } } };
const dismiss = { type: 'Button', on: { press: { action: 'review.dismiss', args: {} } } };
export const reviewCatalog = {
  components: reviewComponents,
  actions: {
    'review.saveDraft': { description: 'Save edited assignments in the pending draft.', args: { selections: selectionShape } },
    'review.confirm': { description: 'Submit the approved assignments to the ERP workflow.', args: { selections: selectionShape } },
    'review.dismiss': { description: 'Discard the pending review.', args: {} },
  },
  required: [picker, confirm, dismiss],
};
export const simulatedReviewSpec = {
  schemaVersion: '1.0',
  id: 'assignment-review',
  state: { selections: [] },
  root: {
    type: 'Stack',
    children: [picker, { ...confirm, props: { text: 'Confirmar reasignaciones' } }, { ...dismiss, props: { text: 'Descartar revisión' } }],
  },
};

export function hasEmptyReviewState(spec: unknown): boolean {
  if (!spec || typeof spec !== 'object' || !('state' in spec)) return false;
  const { state } = spec;
  if (!state || typeof state !== 'object' || !('selections' in state)) return false;
  return Array.isArray(state.selections) && state.selections.length === 0;
}
