import { expect, test } from 'bun:test';
import { erpToday, ErpPermissionDenied, ErpResponseLost, MockErp } from './mock-erp';

test('a revoked operator can reconcile a committed response but cannot make a new write', () => {
  const erp = new MockErp(':memory:');
  try {
    const scope = 'review';
    const owner = JSON.stringify(['demo', 'operator']);
    erp.preparePending(scope, false);
    const first = { orderId: 'A-17', assigneeId: 'ana', expectedVersion: 3 };
    const second = { orderId: 'B-22', assigneeId: 'luis', expectedVersion: 2 };

    expect(() => erp.assign(scope, 'review:A-17', owner, first, true)).toThrow(ErpResponseLost);
    erp.db.run('INSERT INTO blocked_erp_operators (owner) VALUES (?)', [owner]);
    expect(erp.assign(scope, 'review:A-17', owner, first, true)).toMatchObject({ status: 'applied', version: 4 });
    expect(() => erp.assign(scope, 'review:B-22', owner, second, false)).toThrow(ErpPermissionDenied);

    expect(erp.snapshot(scope).writes.map(({ orderId }) => orderId)).toEqual(['A-17']);
    expect(erp.snapshot(scope).requests).toMatchObject([{ orderId: 'A-17', attempts: 2 }]);
  } finally {
    erp.db.close();
  }
});

test('overdue dates use the ERP calendar and the rule recalculates workload for the selected orders', () => {
  const erp = new MockErp(':memory:');
  try {
    const prepare = { scope: 'overdueToday', rule: 'leastLoadedEligible' } as const;
    const today = erpToday(new Date('2026-03-01T02:00:00Z'));
    expect(today).toBe('2026-02-28');
    const proposals = erp.preparePending('next', false, true, prepare, today);
    expect(proposals.map(({ orderId, proposedAssigneeId }) => [orderId, proposedAssigneeId])).toEqual([
      ['D-41', 'ana'], ['F-63', 'luis'],
    ]);

    const tomorrow = erpToday(new Date('2026-03-01T06:00:00Z'));
    expect(tomorrow).toBe('2026-03-01');
    expect(erp.proposals('next', prepare, tomorrow).map(({ orderId }) => orderId)).toEqual(['D-41', 'E-52', 'F-63']);
    expect(erp.proposals('next', { ...prepare, rule: 'preferCurrentEligible' }, today)
      .map(({ proposedAssigneeId }) => proposedAssigneeId)).toEqual(['marta', 'ana']);
  } finally {
    erp.db.close();
  }
});
