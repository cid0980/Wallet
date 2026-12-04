import { writable } from 'svelte/store';
import type { VaultDataState } from '../../src/lib/stores/vault-data';

export const vaultData = writable<VaultDataState>({
	status: 'ready',
	clients: [],
	projects: [],
	payments: [],
	expenses: [],
	mutations: [],
	balanceReconciliations: [],
	fromCache: false,
	pendingWrites: false,
	error: null
});

export function observeVaultData(): void {}
