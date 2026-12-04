import type { FirebaseError } from 'firebase/app';
import {
	collection,
	deleteDoc,
	deleteField,
	doc,
	increment,
	onSnapshot,
	orderBy,
	query,
	serverTimestamp,
	setDoc,
	Timestamp,
	updateDoc,
	writeBatch,
	type DocumentData,
	type QueryDocumentSnapshot,
	type Unsubscribe
} from 'firebase/firestore';

import { getFirebaseClient } from '$lib/firebase/client';
import type {
	BalanceReconciliation,
	BalanceReconciliationInput,
	ClientInput,
	ClientRecord,
	ExpenseInput,
	ExpensePartner,
	ExpenseRecord,
	MutationDelta,
	MutationKind,
	PartnerKey,
	PartnerShares,
	PaymentInput,
	PaymentRecord,
	ProjectInput,
	ProjectRecord,
	ProjectStatus,
	VaultDataSnapshot,
	VaultMutation,
	VaultSummary,
	VaultTotals
} from '$lib/types/vault';
import { MAX_EXPENSE_TAGS, MAX_PAYMENT_TAGS, MAX_TAG_LENGTH, MAX_VAULT_TAGS } from '$lib/types/vault';
import { formatPaise, isValidPaise } from '$lib/utils/money';
import { isDateKey } from '$lib/utils/dates';

const MAX_TEXT_LENGTH = 1_000;
const MAX_NAME_LENGTH = 120;
const MAX_CONTACT_LENGTH = 320;

function asString(value: unknown, fallback = ''): string {
	return typeof value === 'string' ? value : fallback;
}

function asBoolean(value: unknown, fallback = false): boolean {
	return typeof value === 'boolean' ? value : fallback;
}

function asPaise(value: unknown): number {
	return isValidPaise(value) ? value : 0;
}

function asDate(value: unknown): Date | null {
	return value instanceof Timestamp ? value.toDate() : null;
}

function asPartner(value: unknown): PartnerKey {
	return value === 'b' ? 'b' : 'a';
}

function asExpensePartner(value: unknown): ExpensePartner {
	return value === 'both' ? 'both' : asPartner(value);
}

function asPartnerShares(value: unknown, totalPaise: number): PartnerShares | undefined {
	if (value === null || typeof value !== 'object' || Array.isArray(value)) {
		return undefined;
	}

	const shares = value as Record<string, unknown>;
	if (!isValidPaise(shares.a) || !isValidPaise(shares.b) || shares.a <= 0 || shares.b <= 0) {
		return undefined;
	}

	if (BigInt(shares.a) + BigInt(shares.b) !== BigInt(totalPaise)) {
		return undefined;
	}

	return { a: shares.a, b: shares.b };
}

function asTags(value: unknown, maximum = MAX_EXPENSE_TAGS): string[] {
	if (!Array.isArray(value)) {
		return [];
	}

	const seen = new Set<string>();
	const tags: string[] = [];

	for (const entry of value) {
		if (typeof entry !== 'string') {
			continue;
		}

		const tag = cleanText(entry, MAX_TAG_LENGTH);
		if (!tag) {
			continue;
		}

		const key = tag.toLowerCase();
		if (seen.has(key)) {
			continue;
		}

		seen.add(key);
		tags.push(tag);

		if (tags.length >= maximum) {
			break;
		}
	}

	return tags;
}

function cleanText(value: string, maximum: number): string {
	return value.trim().replace(/\s+/g, ' ').slice(0, maximum);
}

function assertText(value: string, label: string, maximum = MAX_TEXT_LENGTH, required = false): string {
	const clean = cleanText(value, maximum);

	if (required && !clean) {
		throw new Error(`Enter ${label}.`);
	}

	return clean;
}

function assertDate(value: string): string {
	if (!isDateKey(value)) {
		throw new Error('Choose a valid date.');
	}

	return value;
}

function assertPartner(value: PartnerKey): PartnerKey {
	if (value !== 'a' && value !== 'b') {
		throw new Error('Choose which partner received or paid this amount.');
	}

	return value;
}

function assertExpensePartner(value: ExpensePartner): ExpensePartner {
	if (value === 'both') {
		return value;
	}

	return assertPartner(value);
}

function assertPositivePaise(value: number): number {
	if (!isValidPaise(value) || value <= 0) {
		throw new Error('Enter an amount greater than ₹0.');
	}

	return value;
}

function assertEstimatePaise(value: number): number {
	if (!isValidPaise(value) || value < 0) {
		throw new Error('Enter an estimated price of ₹0 or more.');
	}

	return value;
}

function assertActorEmail(actorEmail: string): string {
	const email = actorEmail.trim();

	if (!email) {
		throw new Error('Your account did not provide an email address.');
	}

	return email;
}

function cleanTags(
	tags: string[],
	label: string,
	maximum: number,
	verb = 'Pick',
	required = true
): string[] {
	const seen = new Set<string>();
	const result: string[] = [];

	for (const raw of tags) {
		const tag = cleanText(typeof raw === 'string' ? raw : '', MAX_TAG_LENGTH);
		if (!tag) {
			continue;
		}

		const key = tag.toLowerCase();
		if (seen.has(key)) {
			continue;
		}

		seen.add(key);
		result.push(tag);
	}

	if (!result.length) {
		if (required) {
			throw new Error(`${verb} at least one ${label}.`);
		}

		return [];
	}

	if (result.length > maximum) {
		throw new Error(`Use at most ${maximum} ${label}s.`);
	}

	return result;
}

function emptyDelta(): MutationDelta {
	return {
		earned: 0,
		spent: 0,
		aReceived: 0,
		bReceived: 0,
		aSpent: 0,
		bSpent: 0
	};
}

function paymentDelta(before: PaymentRecord | null, after: PaymentInput | null): MutationDelta {
	const delta = emptyDelta();
	const previousAmount = before?.amountPaise ?? 0;
	const nextAmount = after?.amountPaise ?? 0;
	const previousPartner = before?.partner;
	const nextPartner = after?.partner;

	delta.earned = nextAmount - previousAmount;
	delta.aReceived = (nextPartner === 'a' ? nextAmount : 0) - (previousPartner === 'a' ? previousAmount : 0);
	delta.bReceived = (nextPartner === 'b' ? nextAmount : 0) - (previousPartner === 'b' ? previousAmount : 0);
	return delta;
}

type ExpenseAllocation = {
	amountPaise: number;
	partner: ExpensePartner;
	partnerShares?: PartnerShares;
};

function expenseShares(expense: ExpenseAllocation | null): PartnerShares {
	if (!expense) {
		return { a: 0, b: 0 };
	}

	if (expense.partner === 'both') {
		return expense.partnerShares ?? { a: 0, b: 0 };
	}

	return {
		a: expense.partner === 'a' ? expense.amountPaise : 0,
		b: expense.partner === 'b' ? expense.amountPaise : 0
	};
}

function expenseDelta(before: ExpenseRecord | null, after: ExpenseInput | null): MutationDelta {
	const delta = emptyDelta();
	const previousAmount = before?.amountPaise ?? 0;
	const nextAmount = after?.amountPaise ?? 0;
	const previousShares = expenseShares(before);
	const nextShares = expenseShares(after);

	delta.spent = nextAmount - previousAmount;
	delta.aSpent = nextShares.a - previousShares.a;
	delta.bSpent = nextShares.b - previousShares.b;
	return delta;
}

function cleanPaymentInput(input: PaymentInput): PaymentInput {
	const clientId = cleanText(input.clientId, 160);
	const clientName = assertText(input.clientName, 'a client', MAX_NAME_LENGTH, true);

	if (!clientId) {
		throw new Error('Choose a client for this payment.');
	}

	const projectId = input.projectId ? cleanText(input.projectId, 160) : '';
	const projectName = input.projectName ? cleanText(input.projectName, MAX_NAME_LENGTH) : '';

	if (projectId && !projectName) {
		throw new Error('That project is missing its name. Refresh and try again.');
	}

	return {
		clientId,
		clientName,
		projectId: projectId || null,
		projectName: projectId ? projectName : null,
		amountPaise: assertPositivePaise(input.amountPaise),
		partner: assertPartner(input.partner),
		// Optional: received money may go uncategorised, unlike a spend.
		tags: cleanTags(input.tags ?? [], 'tag', MAX_PAYMENT_TAGS, 'Pick', false),
		occurredOn: assertDate(input.occurredOn),
		note: assertText(input.note, 'a note')
	};
}

function cleanExpenseInput(input: ExpenseInput): ExpenseInput {
	const clientId = input.clientId ? cleanText(input.clientId, 160) : null;
	const clientName = input.clientName ? cleanText(input.clientName, MAX_NAME_LENGTH) : null;
	const amountPaise = assertPositivePaise(input.amountPaise);
	const partner = assertExpensePartner(input.partner);
	let partnerShares: PartnerShares | undefined;

	if (partner === 'both') {
		const a = assertPositivePaise(input.partnerShares?.a ?? 0);
		const b = assertPositivePaise(input.partnerShares?.b ?? 0);
		if (BigInt(a) + BigInt(b) !== BigInt(amountPaise)) {
			throw new Error('Both partners’ amounts must add up to the total expense.');
		}
		partnerShares = { a, b };
	}

	return {
		clientId: clientId || null,
		clientName: clientId && clientName ? clientName : null,
		amountPaise,
		partner,
		...(partnerShares ? { partnerShares } : {}),
		tags: cleanTags(input.tags, 'tag', MAX_EXPENSE_TAGS),
		occurredOn: assertDate(input.occurredOn),
		note: assertText(input.note, 'a note')
	};
}

function cleanProjectInput(input: ProjectInput): ProjectInput {
	const clientId = cleanText(input.clientId, 160);
	const clientName = assertText(input.clientName, 'a client', MAX_NAME_LENGTH, true);

	if (!clientId) {
		throw new Error('Choose a client for this project.');
	}

	return {
		name: assertText(input.name, 'a project name', MAX_NAME_LENGTH, true),
		clientId,
		clientName,
		estimatedPaise: assertEstimatePaise(input.estimatedPaise),
		note: assertText(input.note, 'a note')
	};
}

/**
 * Payments keep `tags` absent when empty. Two reasons: an untagged payment then
 * stays writable against a rule set published before payments could be tagged,
 * and Firestore never stores an empty array we would have to explain.
 */
function paymentTagFields(tags: string[], hadTags: boolean): Record<string, unknown> {
	if (tags.length) {
		return { tags };
	}

	return hadTags ? { tags: deleteField() } : {};
}

function ensureVaultTotals(vault: VaultSummary): VaultTotals {
	const totals = vault.totals;
	const values = [
		totals.earned,
		totals.spent,
		totals.a.received,
		totals.a.spent,
		totals.b.received,
		totals.b.spent
	];

	if (!values.every(isValidPaise)) {
		throw new Error('Tandem totals are invalid. Refresh the app before recording money.');
	}

	return totals;
}

function mutationSummary(kind: MutationKind, amountPaise: number, clientName: string | null, tags?: string[]): string {
	const amount = formatPaise(amountPaise);
	const who = clientName ? ` · ${clientName}` : '';
	const what = tags?.length ? ` · ${tags.join(' / ')}` : '';
	const subject = `${who}${what}`;

	switch (kind) {
		case 'payment-create':
			return `Payment added · ${amount}${subject}`;
		case 'payment-update':
			return `Payment updated · ${amount}${subject}`;
		case 'payment-delete':
			return `Payment removed · ${amount}${subject}`;
		case 'expense-create':
			return `Expense added · ${amount}${subject}`;
		case 'expense-update':
			return `Expense updated · ${amount}${subject}`;
		case 'expense-delete':
			return `Expense removed · ${amount}${subject}`;
	}
}

function updateVaultTotals(
	batch: ReturnType<typeof writeBatch>,
	vaultId: string,
	mutationId: string,
	delta: MutationDelta
): void {
	const { db } = getFirebaseClient();
	const vaultRef = doc(db, 'vaults', vaultId);

	batch.update(vaultRef, {
		'totals.earned': increment(delta.earned),
		'totals.spent': increment(delta.spent),
		'totals.a.received': increment(delta.aReceived),
		'totals.b.received': increment(delta.bReceived),
		'totals.a.spent': increment(delta.aSpent),
		'totals.b.spent': increment(delta.bSpent),
		updatedAt: serverTimestamp(),
		lastMutationId: mutationId
	});
}

function setMutation(
	batch: ReturnType<typeof writeBatch>,
	vaultId: string,
	mutationId: string,
	kind: MutationKind,
	recordType: 'payment' | 'expense',
	recordId: string,
	delta: MutationDelta,
	actorEmail: string,
	summary: string
): void {
	const { db } = getFirebaseClient();
	const mutationRef = doc(db, 'vaults', vaultId, 'mutations', mutationId);

	batch.set(mutationRef, {
		id: mutationId,
		kind,
		recordType,
		recordId,
		delta,
		actorEmail,
		summary,
		createdAt: serverTimestamp()
	});
}

function newMutationId(vaultId: string): string {
	const { db } = getFirebaseClient();
	return doc(collection(db, 'vaults', vaultId, 'mutations')).id;
}

export function toClientRecord(snapshot: QueryDocumentSnapshot<DocumentData>): ClientRecord {
	const data = snapshot.data();
	return {
		id: snapshot.id,
		name: asString(data.name, 'Untitled client'),
		contact: asString(data.contact),
		notes: asString(data.notes),
		isArchived: asBoolean(data.isArchived),
		createdAt: asDate(data.createdAt),
		updatedAt: asDate(data.updatedAt),
		createdBy: asString(data.createdBy),
		updatedBy: asString(data.updatedBy)
	};
}

export function toProjectRecord(snapshot: QueryDocumentSnapshot<DocumentData>): ProjectRecord {
	const data = snapshot.data();
	return {
		id: snapshot.id,
		name: asString(data.name, 'Untitled project'),
		clientId: asString(data.clientId),
		clientName: asString(data.clientName, 'Unknown client'),
		estimatedPaise: asPaise(data.estimatedPaise),
		status: data.status === 'done' ? 'done' : 'active',
		note: asString(data.note),
		createdAt: asDate(data.createdAt),
		updatedAt: asDate(data.updatedAt),
		createdBy: asString(data.createdBy),
		updatedBy: asString(data.updatedBy)
	};
}

export function toPaymentRecord(snapshot: QueryDocumentSnapshot<DocumentData>): PaymentRecord {
	const data = snapshot.data();
	return {
		id: snapshot.id,
		clientId: asString(data.clientId),
		clientName: asString(data.clientName, 'Unknown client'),
		projectId: typeof data.projectId === 'string' && data.projectId ? data.projectId : null,
		projectName: typeof data.projectName === 'string' && data.projectName ? data.projectName : null,
		amountPaise: asPaise(data.amountPaise),
		partner: asPartner(data.partner),
		// Payments were untagged before this field existed: absent means none.
		tags: asTags(data.tags, MAX_PAYMENT_TAGS),
		occurredOn: asString(data.occurredOn),
		note: asString(data.note),
		createdAt: asDate(data.createdAt),
		updatedAt: asDate(data.updatedAt),
		createdBy: asString(data.createdBy),
		updatedBy: asString(data.updatedBy),
		lastMutationId: asString(data.lastMutationId)
	};
}

export function toExpenseRecord(snapshot: QueryDocumentSnapshot<DocumentData>): ExpenseRecord {
	const data = snapshot.data();
	const tags = asTags(data.tags);
	const amountPaise = asPaise(data.amountPaise);
	const partner = asExpensePartner(data.partner);
	const partnerShares = partner === 'both' ? asPartnerShares(data.partnerShares, amountPaise) : undefined;
	// Records saved before spending tags carried one fixed category.
	const legacyTags = tags.length ? tags : asString(data.category) ? [asString(data.category)] : ['Other'];

	return {
		id: snapshot.id,
		clientId: typeof data.clientId === 'string' ? data.clientId : null,
		clientName: typeof data.clientName === 'string' ? data.clientName : null,
		amountPaise,
		partner,
		...(partnerShares ? { partnerShares } : {}),
		tags: legacyTags,
		occurredOn: asString(data.occurredOn),
		note: asString(data.note),
		createdAt: asDate(data.createdAt),
		updatedAt: asDate(data.updatedAt),
		createdBy: asString(data.createdBy),
		updatedBy: asString(data.updatedBy),
		lastMutationId: asString(data.lastMutationId)
	};
}

export function toBalanceReconciliation(snapshot: QueryDocumentSnapshot<DocumentData>): BalanceReconciliation {
	const data = snapshot.data();
	return {
		id: snapshot.id,
		fromPartner: asPartner(data.fromPartner),
		toPartner: asPartner(data.toPartner),
		amountPaise: asPaise(data.amountPaise),
		occurredOn: asString(data.occurredOn),
		note: asString(data.note),
		createdAt: asDate(data.createdAt),
		createdBy: asString(data.createdBy)
	};
}

function toMutationDelta(value: unknown): MutationDelta {
	const delta = value as Partial<MutationDelta> | undefined;
	return {
		earned: typeof delta?.earned === 'number' ? delta.earned : 0,
		spent: typeof delta?.spent === 'number' ? delta.spent : 0,
		aReceived: typeof delta?.aReceived === 'number' ? delta.aReceived : 0,
		bReceived: typeof delta?.bReceived === 'number' ? delta.bReceived : 0,
		aSpent: typeof delta?.aSpent === 'number' ? delta.aSpent : 0,
		bSpent: typeof delta?.bSpent === 'number' ? delta.bSpent : 0
	};
}

export function toVaultMutation(snapshot: QueryDocumentSnapshot<DocumentData>): VaultMutation {
	const data = snapshot.data();
	const kind = asString(data.kind) as MutationKind;
	return {
		id: snapshot.id,
		kind,
		recordType: data.recordType === 'expense' ? 'expense' : 'payment',
		recordId: asString(data.recordId),
		delta: toMutationDelta(data.delta),
		actorEmail: asString(data.actorEmail),
		summary: asString(data.summary, 'Tandem updated'),
		createdAt: asDate(data.createdAt)
	};
}

export function subscribeToVaultData(
	vaultId: string,
	onData: (snapshot: VaultDataSnapshot) => void,
	onError: (error: unknown) => void
): Unsubscribe {
	const { db } = getFirebaseClient();
	const clientMap = new Map<string, ClientRecord>();
	const projectMap = new Map<string, ProjectRecord>();
	const paymentMap = new Map<string, PaymentRecord>();
	const expenseMap = new Map<string, ExpenseRecord>();
	const mutationMap = new Map<string, VaultMutation>();
	const balanceReconciliationMap = new Map<string, BalanceReconciliation>();
	const cacheStates = new Map<string, boolean>();
	const pendingStates = new Map<string, boolean>();

	const emit = () => {
		onData({
			clients: [...clientMap.values()],
			projects: [...projectMap.values()],
			payments: [...paymentMap.values()],
			expenses: [...expenseMap.values()],
			mutations: [...mutationMap.values()],
			balanceReconciliations: [...balanceReconciliationMap.values()],
			// Keep the workspace marked as cache-backed until every collection has
			// reached the server and stopped reporting fromCache. One live query
			// must not make stale records from another query look fully synced.
			fromCache:
				cacheStates.size < 6 || [...cacheStates.values()].some(Boolean),
			pendingWrites: [...pendingStates.values()].some(Boolean)
		});
	};

	const attach = <T>(
		key: string,
		queryRef: ReturnType<typeof query>,
		target: Map<string, T>,
		parse: (snapshot: QueryDocumentSnapshot<DocumentData>) => T
	): Unsubscribe =>
		onSnapshot(
			queryRef,
			// The sync badge is driven by snapshot metadata. Without this option,
			// Firestore may suppress the cache-to-server transition when document
			// data is unchanged, leaving the UI stuck on "Offline".
			{ includeMetadataChanges: true },
			(snapshot) => {
				target.clear();
				for (const documentSnapshot of snapshot.docs) {
					target.set(documentSnapshot.id, parse(documentSnapshot as QueryDocumentSnapshot<DocumentData>));
				}
				cacheStates.set(key, snapshot.metadata.fromCache);
				pendingStates.set(key, snapshot.metadata.hasPendingWrites);
				emit();
			},
			onError
		);

	const unsubscribers = [
		attach(
			'clients',
			query(collection(db, 'vaults', vaultId, 'clients'), orderBy('updatedAt', 'desc')),
			clientMap,
			toClientRecord
		),
		attach(
			'projects',
			query(collection(db, 'vaults', vaultId, 'projects'), orderBy('updatedAt', 'desc')),
			projectMap,
			toProjectRecord
		),
		attach(
			'payments',
			query(collection(db, 'vaults', vaultId, 'payments'), orderBy('occurredOn', 'desc')),
			paymentMap,
			toPaymentRecord
		),
		attach(
			'expenses',
			query(collection(db, 'vaults', vaultId, 'expenses'), orderBy('occurredOn', 'desc')),
			expenseMap,
			toExpenseRecord
		),
		attach(
			'mutations',
			query(collection(db, 'vaults', vaultId, 'mutations'), orderBy('createdAt', 'desc')),
			mutationMap,
			toVaultMutation
		),
		attach(
			'balanceReconciliations',
			query(collection(db, 'vaults', vaultId, 'balanceReconciliations'), orderBy('occurredOn', 'desc')),
			balanceReconciliationMap,
			toBalanceReconciliation
		)
	];

	return () => {
		for (const unsubscribe of unsubscribers) {
			unsubscribe();
		}
	};
}

export async function createClient(vaultId: string, input: ClientInput, actorEmail: string): Promise<void> {
	const { db } = getFirebaseClient();
	const name = assertText(input.name, 'a client name', MAX_NAME_LENGTH, true);
	const actor = assertActorEmail(actorEmail);
	const clientRef = doc(collection(db, 'vaults', vaultId, 'clients'));

	await setDoc(clientRef, {
		name,
		contact: assertText(input.contact, 'a contact', MAX_CONTACT_LENGTH),
		notes: assertText(input.notes, 'notes'),
		isArchived: false,
		createdAt: serverTimestamp(),
		updatedAt: serverTimestamp(),
		createdBy: actor,
		updatedBy: actor
	});
}

export async function updateClient(
	vaultId: string,
	client: ClientRecord,
	input: ClientInput,
	actorEmail: string
): Promise<void> {
	const { db } = getFirebaseClient();
	const name = assertText(input.name, 'a client name', MAX_NAME_LENGTH, true);

	await updateDoc(doc(db, 'vaults', vaultId, 'clients', client.id), {
		name,
		contact: assertText(input.contact, 'a contact', MAX_CONTACT_LENGTH),
		notes: assertText(input.notes, 'notes'),
		updatedAt: serverTimestamp(),
		updatedBy: assertActorEmail(actorEmail)
	});
}

export async function setClientArchived(
	vaultId: string,
	client: ClientRecord,
	isArchived: boolean,
	actorEmail: string
): Promise<void> {
	const { db } = getFirebaseClient();
	await updateDoc(doc(db, 'vaults', vaultId, 'clients', client.id), {
		isArchived,
		updatedAt: serverTimestamp(),
		updatedBy: assertActorEmail(actorEmail)
	});
}

export async function createProject(vaultId: string, input: ProjectInput, actorEmail: string): Promise<void> {
	const { db } = getFirebaseClient();
	const clean = cleanProjectInput(input);
	const actor = assertActorEmail(actorEmail);
	const projectRef = doc(collection(db, 'vaults', vaultId, 'projects'));

	await setDoc(projectRef, {
		...clean,
		status: 'active',
		createdAt: serverTimestamp(),
		updatedAt: serverTimestamp(),
		createdBy: actor,
		updatedBy: actor
	});
}

export async function updateProject(
	vaultId: string,
	project: ProjectRecord,
	input: ProjectInput,
	actorEmail: string
): Promise<void> {
	const { db } = getFirebaseClient();
	const clean = cleanProjectInput(input);

	await updateDoc(doc(db, 'vaults', vaultId, 'projects', project.id), {
		...clean,
		updatedAt: serverTimestamp(),
		updatedBy: assertActorEmail(actorEmail)
	});
}

export async function setProjectStatus(
	vaultId: string,
	projectId: string,
	status: ProjectStatus,
	actorEmail: string
): Promise<void> {
	const { db } = getFirebaseClient();

	if (status !== 'active' && status !== 'done') {
		throw new Error('That project status is not valid.');
	}

	await updateDoc(doc(db, 'vaults', vaultId, 'projects', projectId), {
		status,
		updatedAt: serverTimestamp(),
		updatedBy: assertActorEmail(actorEmail)
	});
}

export async function deleteProject(vaultId: string, projectId: string, actorEmail: string): Promise<void> {
	const { db } = getFirebaseClient();
	assertActorEmail(actorEmail);
	await deleteDoc(doc(db, 'vaults', vaultId, 'projects', projectId));
}

export async function updateVaultTags(vaultId: string, tags: string[], actorEmail: string): Promise<void> {
	const { db } = getFirebaseClient();
	assertActorEmail(actorEmail);

	await updateDoc(doc(db, 'vaults', vaultId), {
		tags: cleanTags(tags, 'tag', MAX_VAULT_TAGS, 'Keep'),
		updatedAt: serverTimestamp()
	});
}

export async function updateVaultMember(vault: VaultSummary, partner: PartnerKey, name: string, email: string, actorEmail: string): Promise<void> {
	const { db } = getFirebaseClient();
	assertActorEmail(actorEmail);

	const cleanName = assertText(name, 'partner name', 80, true);
	const cleanEmail = assertText(email, 'partner email', 320, true);

	if (cleanEmail === actorEmail) {
		throw new Error('A partner cannot edit their own email from the app. Sign in as the other partner to change it, or use the Firebase console.');
	}

	const opposite = partner === 'a' ? 'b' : 'a';
	const currentOpposite = vault.members[opposite];
	if (cleanEmail === currentOpposite.email) {
		throw new Error('That email is already used by the other partner.');
	}

	await updateDoc(doc(db, 'vaults', vault.id), {
		members: {
			a: partner === 'a' ? { name: cleanName, email: cleanEmail } : vault.members.a,
			b: partner === 'b' ? { name: cleanName, email: cleanEmail } : vault.members.b
		},
		updatedAt: serverTimestamp()
	});
}

export async function createPayment(vault: VaultSummary, input: PaymentInput, actorEmail: string): Promise<void> {
	ensureVaultTotals(vault);
	const { db } = getFirebaseClient();
	const clean = cleanPaymentInput(input);
	const actor = assertActorEmail(actorEmail);
	const paymentRef = doc(collection(db, 'vaults', vault.id, 'payments'));
	const mutationId = newMutationId(vault.id);
	const delta = paymentDelta(null, clean);
	const batch = writeBatch(db);

	const { tags, ...paymentCore } = clean;

	batch.set(paymentRef, {
		...paymentCore,
		...paymentTagFields(tags, false),
		createdAt: serverTimestamp(),
		updatedAt: serverTimestamp(),
		createdBy: actor,
		updatedBy: actor,
		lastMutationId: mutationId
	});
	setMutation(
		batch,
		vault.id,
		mutationId,
		'payment-create',
		'payment',
		paymentRef.id,
		delta,
		actor,
		mutationSummary('payment-create', clean.amountPaise, clean.clientName, tags)
	);
	updateVaultTotals(batch, vault.id, mutationId, delta);
	await batch.commit();
}

export async function updatePayment(
	vault: VaultSummary,
	payment: PaymentRecord,
	input: PaymentInput,
	actorEmail: string
): Promise<void> {
	ensureVaultTotals(vault);
	const { db } = getFirebaseClient();
	const clean = cleanPaymentInput(input);
	const actor = assertActorEmail(actorEmail);
	const mutationId = newMutationId(vault.id);
	const delta = paymentDelta(payment, clean);
	const batch = writeBatch(db);
	const paymentRef = doc(db, 'vaults', vault.id, 'payments', payment.id);
	const { tags, ...paymentCore } = clean;

	batch.update(paymentRef, {
		...paymentCore,
		...paymentTagFields(tags, (payment.tags ?? []).length > 0),
		updatedAt: serverTimestamp(),
		updatedBy: actor,
		lastMutationId: mutationId
	});
	setMutation(
		batch,
		vault.id,
		mutationId,
		'payment-update',
		'payment',
		payment.id,
		delta,
		actor,
		mutationSummary('payment-update', clean.amountPaise, clean.clientName, tags)
	);
	updateVaultTotals(batch, vault.id, mutationId, delta);
	await batch.commit();
}

export async function deletePayment(vault: VaultSummary, payment: PaymentRecord, actorEmail: string): Promise<void> {
	ensureVaultTotals(vault);
	const { db } = getFirebaseClient();
	const actor = assertActorEmail(actorEmail);
	const mutationId = newMutationId(vault.id);
	const delta = paymentDelta(payment, null);
	const batch = writeBatch(db);

	batch.delete(doc(db, 'vaults', vault.id, 'payments', payment.id));
	setMutation(
		batch,
		vault.id,
		mutationId,
		'payment-delete',
		'payment',
		payment.id,
		delta,
		actor,
		mutationSummary('payment-delete', payment.amountPaise, payment.clientName, payment.tags)
	);
	updateVaultTotals(batch, vault.id, mutationId, delta);
	await batch.commit();
}

export async function createExpense(vault: VaultSummary, input: ExpenseInput, actorEmail: string): Promise<void> {
	ensureVaultTotals(vault);
	const { db } = getFirebaseClient();
	const clean = cleanExpenseInput(input);
	const actor = assertActorEmail(actorEmail);
	const expenseRef = doc(collection(db, 'vaults', vault.id, 'expenses'));
	const mutationId = newMutationId(vault.id);
	const delta = expenseDelta(null, clean);
	const batch = writeBatch(db);

	batch.set(expenseRef, {
		...clean,
		createdAt: serverTimestamp(),
		updatedAt: serverTimestamp(),
		createdBy: actor,
		updatedBy: actor,
		lastMutationId: mutationId
	});
	setMutation(
		batch,
		vault.id,
		mutationId,
		'expense-create',
		'expense',
		expenseRef.id,
		delta,
		actor,
		mutationSummary('expense-create', clean.amountPaise, clean.clientName, clean.tags)
	);
	updateVaultTotals(batch, vault.id, mutationId, delta);
	await batch.commit();
}

export async function createBalanceReconciliation(
	vaultId: string,
	input: BalanceReconciliationInput,
	actorEmail: string
): Promise<void> {
	const { db } = getFirebaseClient();
	const actor = assertActorEmail(actorEmail);
	const fromPartner = assertPartner(input.fromPartner);
	const toPartner = assertPartner(input.toPartner);
	if (fromPartner === toPartner) {
		throw new Error('Choose two different partners for a balance reconciliation.');
	}

	const amountPaise = assertPositivePaise(input.amountPaise);
	const occurredOn = assertDate(input.occurredOn);
	const note = assertText(input.note, 'a reconciliation note', MAX_TEXT_LENGTH, true);
	const reconciliationRef = doc(collection(db, 'vaults', vaultId, 'balanceReconciliations'));

	await setDoc(reconciliationRef, {
		fromPartner,
		toPartner,
		amountPaise,
		occurredOn,
		note,
		createdAt: serverTimestamp(),
		createdBy: actor
	});
}

export async function updateExpense(
	vault: VaultSummary,
	expense: ExpenseRecord,
	input: ExpenseInput,
	actorEmail: string
): Promise<void> {
	ensureVaultTotals(vault);
	const { db } = getFirebaseClient();
	const clean = cleanExpenseInput(input);
	const actor = assertActorEmail(actorEmail);
	const mutationId = newMutationId(vault.id);
	const delta = expenseDelta(expense, clean);
	const batch = writeBatch(db);
	const expenseRef = doc(db, 'vaults', vault.id, 'expenses', expense.id);

	batch.update(expenseRef, {
		...clean,
		partnerShares: clean.partnerShares ?? deleteField(),
		// Records saved before spending tags carried one fixed category field.
		category: deleteField(),
		updatedAt: serverTimestamp(),
		updatedBy: actor,
		lastMutationId: mutationId
	});
	setMutation(
		batch,
		vault.id,
		mutationId,
		'expense-update',
		'expense',
		expense.id,
		delta,
		actor,
		mutationSummary('expense-update', clean.amountPaise, clean.clientName, clean.tags)
	);
	updateVaultTotals(batch, vault.id, mutationId, delta);
	await batch.commit();
}

export async function deleteExpense(vault: VaultSummary, expense: ExpenseRecord, actorEmail: string): Promise<void> {
	ensureVaultTotals(vault);
	const { db } = getFirebaseClient();
	const actor = assertActorEmail(actorEmail);
	const mutationId = newMutationId(vault.id);
	const delta = expenseDelta(expense, null);
	const batch = writeBatch(db);

	batch.delete(doc(db, 'vaults', vault.id, 'expenses', expense.id));
	setMutation(
		batch,
		vault.id,
		mutationId,
		'expense-delete',
		'expense',
		expense.id,
		delta,
		actor,
		mutationSummary('expense-delete', expense.amountPaise, expense.clientName, expense.tags)
	);
	updateVaultTotals(batch, vault.id, mutationId, delta);
	await batch.commit();
}

export function vaultDataErrorMessage(error: unknown): string {
	const code = (error as Partial<FirebaseError>)?.code;

	switch (code) {
		case 'permission-denied':
			return 'Tandem could not save that change. Publish the current firestore.rules from the repository, then try again.';
		case 'unavailable':
			return 'Tandem is offline. Your change will save when a connection is available.';
		case 'failed-precondition':
			return 'This action needs a newer Tandem version. Refresh and try again.';
		case 'not-found':
			return 'That item no longer exists. Refresh and try again.';
		default:
			return error instanceof Error ? error.message : 'Tandem could not save that change.';
	}
}
