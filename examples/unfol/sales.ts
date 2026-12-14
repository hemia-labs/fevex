import { composeViewToolName, dataViewFilename } from './data-views';

export const salesAgentName = 'sales-dashboard';
export const dashboardFilename = 'dashboard.unfol.json';
export const isMonth = (value: unknown): value is string =>
  typeof value === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(value);

export type SalesData = { total: number; daily: { date: string; amount: number }[] };
export type DashboardReference = {
  kind?: 'data';
  viewId?: string;
  revision?: number;
  runId: string;
  toolCallId: string;
  artifactId: string;
  lastLoadedMonth: string | null;
};
export const salesDataShape = {
  total: { type: 'number' },
  daily: { type: 'array', items: { type: 'object', properties: {
    date: { type: 'string' },
    amount: { type: 'number' },
  } } },
} as const;

export const salesCapability = {
  components: {
    Stack: { acceptsChildren: true },
    Heading: { props: { text: { type: 'string' } } },
    MonthPicker: { props: { value: { type: 'string', editable: true } }, events: ['change'] },
    SalesTotal: { props: { amount: { type: 'number' } } },
    DailySalesChart: { props: { points: salesDataShape.daily } },
  },
  actions: {
    'sales.loadMonth': {
      description: 'Fetch sales for the selected month and update the total and daily chart.',
      args: { month: { type: 'string' } },
      updates: ['data.total', 'data.daily'],
    },
  },
} as const;

const monthPicker = {
  type: 'MonthPicker',
  bind: { value: 'state.month' },
  on: { change: { action: 'sales.loadMonth', args: { month: { from: 'state.month' } } } },
};
export const requiredSalesNodes = [
  { type: 'Stack' },
  { type: 'Heading' },
  monthPicker,
  { type: 'SalesTotal', bind: { amount: 'data.total' } },
  { type: 'DailySalesChart', bind: { points: 'data.daily' } },
];

export function isSalesData(value: unknown, month: string): value is SalesData {
  if (!value || typeof value !== 'object' || !('total' in value) || !('daily' in value)) return false;
  return Number.isFinite(value.total) && Array.isArray(value.daily) && value.daily.every((point) => {
    if (!point || typeof point.date !== 'string' || !Number.isFinite(point.amount)) return false;
    const date = new Date(point.date);
    return /^\d{4}-\d{2}-\d{2}$/.test(point.date) && point.date.startsWith(`${month}-`)
      && Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === point.date;
  });
}

export function readDashboardEvent(event: {
  runId: string;
  payload: {
    toolName?: string;
    toolCallId?: string;
    descriptor: { filename: string; mimeType: string; artifactId: string; metadata?: Record<string, unknown> };
  };
}): DashboardReference | undefined {
  const { toolName, toolCallId, descriptor } = event.payload;
  if (!toolCallId || descriptor.mimeType !== 'application/json') return;
  const card = { runId: event.runId, toolCallId, artifactId: descriptor.artifactId, lastLoadedMonth: null };
  if (toolName === 'create_view' && descriptor.filename === dashboardFilename) return card;
  if (toolName === composeViewToolName && descriptor.filename === dataViewFilename) {
    return { ...card, kind: 'data', ...dataViewRevision(descriptor) };
  }
}

export function dataViewRevision({ artifactId, metadata }: { artifactId: string; metadata?: Record<string, unknown> }) {
  const { viewId, revision } = metadata ?? {};
  if (typeof viewId === 'string' && typeof revision === 'number' && Number.isSafeInteger(revision) && revision > 0) {
    return { viewId, revision };
  }
  return { viewId: artifactId, revision: 0 };
}
