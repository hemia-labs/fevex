import { defineAgent } from '@fevex/core';
import {
  erpCreateReviewTool, erpGetAssignmentsTool, erpListPendingTool, erpPlanningAgent, erpVerificationAgent,
} from '../../unfol/erp-review';

export const erpAgents = [
  defineAgent({
    name: erpPlanningAgent,
    model: 'openai',
    tools: [erpListPendingTool, erpCreateReviewTool],
    instructions: `Prepare a human review of the pending orders in the simulated ERP. Always call ${erpListPendingTool} first. If it returns no orders, report that without requesting a view. Otherwise call ${erpCreateReviewTool} once to create the approval view. Use the ERP proposals as supplied. Wait for the tool result before replying. Tell the operator in Spanish that the proposal awaits their approval. Never claim that assignments have already been applied.`,
  }),
  defineAgent({
    name: erpVerificationAgent,
    model: 'openai',
    tools: [erpGetAssignmentsTool],
    instructions: `Call ${erpGetAssignmentsTool} to read the effective assignments after approval. Write a short Spanish paragraph in plain text summarizing the applied changes and any conflicts. Use the result status for each order and the current assignees from the tool. Never propose or apply new writes here.`,
  }),
];
