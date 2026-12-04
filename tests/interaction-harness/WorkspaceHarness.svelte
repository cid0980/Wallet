<script lang="ts">
	import type { User } from 'firebase/auth';
	import VaultWorkspace from '../../src/lib/components/app/VaultWorkspace.svelte';
	import type { VaultSummary } from '../../src/lib/types/vault';

	const vault: VaultSummary = {
		id: 'workspace-test',
		name: 'Test Vault',
		members: {
			a: { name: 'Cid Partner', email: 'cid@example.com' },
			b: { name: 'Partner Two', email: 'two@example.com' }
		},
		totals: {
			earned: 0,
			spent: 0,
			a: { received: 0, spent: 0 },
			b: { received: 0, spent: 0 }
		},
		tags: ['Software'],
		lastMutationId: null,
		createdAt: new Date('2026-12-04T00:00:00.000Z'),
		updatedAt: new Date('2026-12-04T00:00:00.000Z'),
		fromCache: false,
		pendingWrites: false
	};

	const user = { displayName: 'Cid Partner', email: 'cid@example.com', uid: 'test-user' } as User;
	const onSignOut = async (): Promise<null> => null;
</script>

<VaultWorkspace {vault} {user} {onSignOut} />
