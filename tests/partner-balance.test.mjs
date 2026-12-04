import assert from 'node:assert/strict';
import test from 'node:test';

import { partnerBalancesWithReconciliations } from '../src/lib/utils/partner-balance.ts';

const totalsAfterMissingFamilyExpense = {
	earned: 13_703_100,
	spent: 12_913_100,
	a: { received: 8_653_100, spent: 9_176_100 },
	b: { received: 5_050_000, spent: 3_737_000 }
};

const pugalToCid = {
	id: 'cash-reconciliation',
	fromPartner: 'b',
	toPartner: 'a',
	amountPaise: 663_000,
	occurredOn: '2026-11-30',
	note: 'Balance reconciliation to cash on hand',
	createdAt: new Date(),
	createdBy: 'cid@example.com'
};

test('balance-only reconciliation reaches the target without changing total cash flow', () => {
	const balances = partnerBalancesWithReconciliations(totalsAfterMissingFamilyExpense, [pugalToCid]);

	assert.equal(balances.a, 140_000);
	assert.equal(balances.b, 650_000);
	assert.equal(balances.a + balances.b, totalsAfterMissingFamilyExpense.earned - totalsAfterMissingFamilyExpense.spent);
});

test('a balance reconciliation does not affect the combined total', () => {
	const withoutAdjustment = partnerBalancesWithReconciliations(totalsAfterMissingFamilyExpense, []);
	const withAdjustment = partnerBalancesWithReconciliations(totalsAfterMissingFamilyExpense, [pugalToCid]);

	assert.equal(withoutAdjustment.a + withoutAdjustment.b, withAdjustment.a + withAdjustment.b);
});

test('invalid or same-partner adjustments are ignored', () => {
	const invalid = [
		{ ...pugalToCid, amountPaise: 0 },
		{ ...pugalToCid, amountPaise: 10.5 },
		{ ...pugalToCid, fromPartner: 'a', toPartner: 'a' }
	];

	assert.deepEqual(
		partnerBalancesWithReconciliations(totalsAfterMissingFamilyExpense, invalid),
		partnerBalancesWithReconciliations(totalsAfterMissingFamilyExpense, [])
	);
});
