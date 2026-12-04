import type {
	BalanceReconciliationInput,
	ClientInput,
	ClientRecord,
	ExpenseInput,
	ExpenseRecord,
	PartnerKey,
	PaymentInput,
	PaymentRecord,
	ProjectInput,
	ProjectRecord,
	ProjectStatus,
	VaultSummary
} from '../../src/lib/types/vault';
import { vaultData } from './workspace-stores';

const createdExpenses: ExpenseInput[] = [];
const createdBalanceReconciliations: BalanceReconciliationInput[] = [];

export function resetCreatedRecords(): void {
	createdExpenses.length = 0;
	createdBalanceReconciliations.length = 0;
}

export function getCreatedExpenses(): ExpenseInput[] {
	return [...createdExpenses];
}

export function getCreatedBalanceReconciliations(): BalanceReconciliationInput[] {
	return [...createdBalanceReconciliations];
}

export async function createExpense(_vault: VaultSummary, input: ExpenseInput, actorEmail: string): Promise<void> {
	const saved: ExpenseInput = {
		...input,
		tags: [...input.tags],
		...(input.partnerShares ? { partnerShares: { ...input.partnerShares } } : {})
	};
	createdExpenses.push(saved);

	const now = new Date();
	const occurredOn = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
	vaultData.update((state) => ({
		...state,
		expenses: [
			{
				...saved,
				id: 'split-expense-test',
				occurredOn,
				createdAt: now,
				updatedAt: now,
				createdBy: actorEmail,
				updatedBy: actorEmail,
				lastMutationId: 'split-expense-mutation-test'
			},
			...state.expenses
		]
	}));
}

export async function createBalanceReconciliation(
	_vaultId: string,
	input: BalanceReconciliationInput,
	actorEmail: string
): Promise<void> {
	createdBalanceReconciliations.push(input);
	vaultData.update((state) => ({
		...state,
		balanceReconciliations: [
			{
				...input,
				id: 'balance-reconciliation-test',
				createdAt: new Date(),
				createdBy: actorEmail
			},
			...state.balanceReconciliations
		]
	}));
}

export async function createClient(_vaultId: string, _input: ClientInput, _actorEmail: string): Promise<void> {}
export async function createPayment(_vault: VaultSummary, _input: PaymentInput, _actorEmail: string): Promise<void> {}
export async function createProject(_vaultId: string, _input: ProjectInput, _actorEmail: string): Promise<void> {}
export async function deleteExpense(_vault: VaultSummary, _expense: ExpenseRecord, _actorEmail: string): Promise<void> {}
export async function deletePayment(_vault: VaultSummary, _payment: PaymentRecord, _actorEmail: string): Promise<void> {}
export async function deleteProject(_vaultId: string, _projectId: string, _actorEmail: string): Promise<void> {}
export async function setClientArchived(_vaultId: string, _client: ClientRecord, _archived: boolean, _actorEmail: string): Promise<void> {}
export async function setProjectStatus(_vaultId: string, _projectId: string, _status: ProjectStatus, _actorEmail: string): Promise<void> {}
export async function updateClient(_vaultId: string, _client: ClientRecord, _input: ClientInput, _actorEmail: string): Promise<void> {}
export async function updateExpense(_vault: VaultSummary, _expense: ExpenseRecord, _input: ExpenseInput, _actorEmail: string): Promise<void> {}
export async function updatePayment(_vault: VaultSummary, _payment: PaymentRecord, _input: PaymentInput, _actorEmail: string): Promise<void> {}
export async function updateProject(_vaultId: string, _project: ProjectRecord, _input: ProjectInput, _actorEmail: string): Promise<void> {}
export async function updateVaultMember(_vault: VaultSummary, _partner: PartnerKey, _name: string, _email: string, _actorEmail: string): Promise<void> {}
export async function updateVaultTags(_vaultId: string, _tags: string[], _actorEmail: string): Promise<void> {}

export function vaultDataErrorMessage(error: unknown): string {
	return error instanceof Error ? error.message : 'Test service error';
}
