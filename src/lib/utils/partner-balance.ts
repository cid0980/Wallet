import type { BalanceReconciliation, PartnerKey, VaultTotals } from '$lib/types/vault';

/**
 * Individual balances are receipts minus expenses, plus explicit balance-only
 * reconciliations. Reconciliations move attribution between partners and must
 * never affect the combined total or the In/Out figures.
 */
export function partnerBalancesWithReconciliations(
	totals: VaultTotals,
	reconciliations: readonly BalanceReconciliation[]
): Record<PartnerKey, number> {
	const balances: Record<PartnerKey, number> = {
		a: totals.a.received - totals.a.spent,
		b: totals.b.received - totals.b.spent
	};

	for (const reconciliation of reconciliations) {
		if (
			reconciliation.fromPartner === reconciliation.toPartner ||
			!Number.isSafeInteger(reconciliation.amountPaise) ||
			reconciliation.amountPaise <= 0
		) {
			continue;
		}

		balances[reconciliation.fromPartner] -= reconciliation.amountPaise;
		balances[reconciliation.toPartner] += reconciliation.amountPaise;
	}

	return balances;
}
