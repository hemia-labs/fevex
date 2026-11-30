import { Database } from 'bun:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { defaultErpPreparation, type AssignmentResult, type ErpPreparation, type ErpReview, type Proposal, type Selection } from '../../unfol/erp-review';

const sampleOrders = [
  { orderId: 'A-17', dueInDays: -2, expectedVersion: 3, proposedAssigneeId: 'luis', eligibleAssigneeIds: ['luis', 'ana'] },
  { orderId: 'B-22', dueInDays: -1, expectedVersion: 2, proposedAssigneeId: 'marta', eligibleAssigneeIds: ['marta', 'luis'] },
  { orderId: 'C-31', dueInDays: 1, expectedVersion: 1, proposedAssigneeId: 'ana', eligibleAssigneeIds: ['ana', 'marta'] },
];

const nextOrders = [
  { orderId: 'D-41', dueInDays: -2, expectedVersion: 5, proposedAssigneeId: 'marta', eligibleAssigneeIds: ['marta', 'ana'] },
  { orderId: 'E-52', dueInDays: 0, expectedVersion: 2, proposedAssigneeId: 'luis', eligibleAssigneeIds: ['luis', 'marta'] },
  { orderId: 'F-63', dueInDays: -1, expectedVersion: 4, proposedAssigneeId: 'ana', eligibleAssigneeIds: ['ana', 'luis'] },
];

const erpCalendar = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Mexico_City', year: 'numeric', month: '2-digit', day: '2-digit',
});

export function erpToday(now = new Date()) {
  return erpCalendar.format(now);
}

function dueDate(day: string, offset: number) {
  const date = new Date(day);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

type Order = ErpReview['erp']['orders'][number];
type RequestRow = { key: string; attempts: number; result: string; selection: string };
export class ErpResponseLost extends Error {}
export class ErpPermissionDenied extends Error {}

export class MockErp {
  readonly db: Database;

  constructor(path: string) {
    mkdirSync(dirname(path), { recursive: true });
    this.db = new Database(path, { create: true, strict: true });
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS blocked_erp_operators (owner TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS orders (
        scope TEXT NOT NULL, order_id TEXT NOT NULL, assignee_id TEXT NOT NULL,
        version INTEGER NOT NULL, eligible TEXT NOT NULL,
        PRIMARY KEY (scope, order_id)
      );
      CREATE TABLE IF NOT EXISTS saved_tool_batches (
        batch INTEGER PRIMARY KEY, scope TEXT NOT NULL UNIQUE
      );
      CREATE TABLE IF NOT EXISTS committed_requests (
        scope TEXT NOT NULL, key TEXT NOT NULL, selection TEXT NOT NULL,
        result TEXT NOT NULL, attempts INTEGER NOT NULL,
        PRIMARY KEY (scope, key)
      );
      CREATE TABLE IF NOT EXISTS reassignments (
        scope TEXT NOT NULL, key TEXT NOT NULL, order_id TEXT NOT NULL,
        assignee_id TEXT NOT NULL, expected_version INTEGER NOT NULL, version INTEGER NOT NULL,
        PRIMARY KEY (scope, key)
      );
    `);
    this.db.transaction(() => {
      if (!this.db.query("SELECT 1 FROM pragma_table_info('orders') WHERE name = 'due_on'").get()) {
        this.db.exec('ALTER TABLE orders ADD COLUMN due_on TEXT');
      }
    }).immediate();
  }

  preparePending(
    scope: string, empty: boolean, fresh = false, prepare = defaultErpPreparation, today = erpToday(),
  ): Proposal[] {
    return this.db.transaction(() => {
      let fixtures = empty ? [] : sampleOrders;
      if (fresh && !empty) {
        const { lastInsertRowid } = this.db.run('INSERT INTO saved_tool_batches (scope) VALUES (?)', [scope]);
        const offset = (Number(lastInsertRowid) - 1) * 30;
        fixtures = nextOrders.map((order) => ({
          ...order,
          orderId: order.orderId.replace(/\d+$/, (number) => String(Number(number) + offset)),
        }));
      }
      const insert = this.db.query(
        'INSERT INTO orders (scope, order_id, assignee_id, version, eligible, due_on) VALUES (?, ?, ?, ?, ?, ?)',
      );
      for (const row of fixtures) {
        insert.run(scope, row.orderId, row.proposedAssigneeId, row.expectedVersion,
          JSON.stringify(row.eligibleAssigneeIds), dueDate(today, row.dueInDays),
        );
      }
      return this.proposals(scope, prepare, today);
    }).immediate();
  }

  proposals(scope: string, prepare: ErpPreparation, today: string, onlyOrders?: ReadonlySet<string>): Proposal[] {
    const orders = this.db.query<Order & { eligible: string; dueOn: string | null }, [string]>(`
      SELECT order_id AS orderId, assignee_id AS assigneeId, version, eligible, due_on AS dueOn
      FROM orders WHERE scope = ? ORDER BY order_id
    `).all(scope);
    const workload = new Map<string, number>();
    for (const { assigneeId } of orders) workload.set(assigneeId, (workload.get(assigneeId) ?? 0) + 1);
    const load = (id: string) => workload.get(id) ?? 0;
    const proposals: Proposal[] = [];
    for (const { orderId, assigneeId, version, eligible, dueOn } of orders) {
      const matches = onlyOrders ? onlyOrders.has(orderId) : prepare.scope === 'pending' || (dueOn !== null && dueOn < today);
      if (!matches) continue;

      const eligibleAssigneeIds = JSON.parse(eligible) as string[];
      let proposedAssigneeId = eligibleAssigneeIds.includes(assigneeId) ? assigneeId : eligibleAssigneeIds[0]!;
      if (prepare.rule === 'leastLoadedEligible') {
        proposedAssigneeId = eligibleAssigneeIds.reduce((best, candidate) => {
          const difference = load(candidate) - load(best);
          return difference < 0 || (difference === 0 && candidate < best) ? candidate : best;
        });
        if (proposedAssigneeId !== assigneeId) {
          workload.set(assigneeId, load(assigneeId) - 1);
          workload.set(proposedAssigneeId, load(proposedAssigneeId) + 1);
        }
      }
      proposals.push({ orderId, expectedVersion: version, eligibleAssigneeIds, proposedAssigneeId });
    }
    return proposals;
  }

  canReassign(owner: string): boolean {
    return !this.db.query('SELECT 1 FROM blocked_erp_operators WHERE owner = ?').get(owner);
  }

  assign(scope: string, key: string, owner: string, selection: Selection, loseResponse: boolean): AssignmentResult {
    const { orderId, assigneeId, expectedVersion } = selection;
    const committed = this.db.transaction(() => {
      const recorded = this.db.query<RequestRow, [string, string]>(
        'SELECT selection, result FROM committed_requests WHERE scope = ? AND key = ?',
      ).get(scope, key);
      if (recorded) {
        const previous = JSON.parse(recorded.selection) as Selection;
        if (previous.orderId !== orderId || previous.assigneeId !== assigneeId || previous.expectedVersion !== expectedVersion) {
          throw new Error('ERP idempotency key was reused with different values.');
        }
        this.db.run('UPDATE committed_requests SET attempts = attempts + 1 WHERE scope = ? AND key = ?', [scope, key]);
        return { result: JSON.parse(recorded.result) as AssignmentResult, replayed: true };
      }

      if (!this.canReassign(owner)) throw new ErpPermissionDenied();
      const row = this.db.query<Order & { eligible: string }, [string, string]>(
        'SELECT assignee_id AS assigneeId, version, eligible FROM orders WHERE scope = ? AND order_id = ?',
      ).get(scope, orderId);
      if (!row) throw new Error('Order does not exist in the simulated ERP.');
      const result: AssignmentResult = { ...selection, version: row.version, status: 'conflict' };
      if (row.version === expectedVersion && (JSON.parse(row.eligible) as string[]).includes(assigneeId)) {
        result.status = 'unchanged';
        if (row.assigneeId !== assigneeId) {
          const update = this.db.run(
            'UPDATE orders SET assignee_id = ?, version = version + 1 WHERE scope = ? AND order_id = ? AND version = ?',
            [assigneeId, scope, orderId, expectedVersion],
          );
          if (update.changes !== 1) throw new Error('Order version changed inside the ERP transaction.');
          result.status = 'applied';
          result.version++;
          this.db.run('INSERT INTO reassignments VALUES (?, ?, ?, ?, ?, ?)', [scope, key, orderId, assigneeId, expectedVersion, result.version]);
        }
      }
      this.db.run('INSERT INTO committed_requests VALUES (?, ?, ?, ?, 1)', [scope, key, JSON.stringify(selection), JSON.stringify(result)]);
      return { result, replayed: false };
    }).immediate();

    if (loseResponse && committed.result.status === 'applied' && !committed.replayed) {
      throw new ErpResponseLost('The ERP committed the assignment before losing its response.');
    }
    return committed.result;
  }

  snapshot(scope: string, reviewId = scope): ErpReview['erp'] {
    const keys = `${reviewId}:*`;
    return {
      orders: this.db.query<Order, [string]>(
        'SELECT order_id AS orderId, assignee_id AS assigneeId, version FROM orders WHERE scope = ? ORDER BY order_id',
      ).all(scope),
      writes: this.db.query<ErpReview['erp']['writes'][number], [string, string]>(
        'SELECT key, order_id AS orderId, assignee_id AS assigneeId, expected_version AS expectedVersion, version FROM reassignments WHERE scope = ? AND key GLOB ? ORDER BY key',
      ).all(scope, keys),
      requests: this.db.query<RequestRow, [string, string]>(
        'SELECT key, attempts, result, selection FROM committed_requests WHERE scope = ? AND key GLOB ? ORDER BY key',
      ).all(scope, keys).map(({ key, attempts, selection, result }) => ({
        ...(JSON.parse(selection) as Selection), key, attempts, result: JSON.parse(result) as AssignmentResult,
      })),
    };
  }
}
