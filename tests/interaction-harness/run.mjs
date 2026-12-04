import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

// Import the browser bundle only after DOM globals exist. This tests actual
// Svelte event/hydration-style updates, not merely string render output.
const dom = new JSDOM('<!doctype html><html><body><main id="test"></main></body></html>', {
	url: 'https://vault.test',
	pretendToBeVisual: true
});

for (const name of ['window', 'document', 'navigator', 'Element', 'HTMLElement', 'HTMLMediaElement', 'Node', 'Text', 'Comment', 'Document', 'Event', 'CustomEvent', 'MutationObserver', 'getComputedStyle']) {
	Object.defineProperty(globalThis, name, {
		configurable: true,
		value: name === 'getComputedStyle' ? dom.window.getComputedStyle.bind(dom.window) : dom.window[name]
	});
}

const { start } = await import('./out/entry.js');
const root = document.getElementById('test');
const { tick, stop, workspaceRoot: workspace, getCreatedExpenses, getCreatedBalanceReconciliations } = start(root);
await tick();

const group = (name) => root.querySelector(`[aria-label="${name}"]`);
const option = (name, text) => [...group(name).querySelectorAll('button, label')].find((element) => element.textContent.trim() === text);
const selectedTags = () => root.querySelector('#tag-selection').textContent;
const selectedProject = () => root.querySelector('#project-selection').textContent;

// A freshly added shared tag must select on its FIRST click, remain selected
// when another tag is chosen, and unselect on one click as well.
option('Spending tags', 'Office').click();
await tick();
assert.equal(selectedTags(), 'Office');
root.querySelector('button').click();
await tick();
const hosting = option('Spending tags', 'Hosting');
assert.ok(hosting, 'new tag appears without reopening the sheet');
hosting.click();
await tick();
assert.equal(selectedTags(), 'Office,Hosting');
assert.equal(hosting.querySelector('input').checked, true);
hosting.click();
await tick();
assert.equal(selectedTags(), 'Office');
assert.equal(hosting.querySelector('input').checked, false);

// Client A sees only A projects. Choosing B swaps options and resets A's
// selected project; selecting B never changes the client behind the scenes.
assert.ok(option('Project', 'Site'));
assert.ok(option('Project', 'Logo'));
assert.equal(option('Project', 'Site for B'), undefined);
option('Project', 'Site').click();
await tick();
assert.equal(selectedProject(), 'a-site');
option('Client', 'Client B').click();
await tick();
assert.equal(selectedProject(), '');
assert.equal(option('Project', 'Site'), undefined);
assert.equal(option('Project', 'Logo'), undefined);
assert.ok(option('Project', 'Site for B'));
option('Project', 'Site for B').click();
await tick();
assert.equal(selectedProject(), 'b-site');

// The real workspace expense form shows one amount for a single payer, and
// switches to two partner contributions plus their summed total for Both.
const addExpense = [...workspace.querySelectorAll('button')].find((button) => button.textContent.trim() === 'Add expense');
assert.ok(addExpense, 'workspace offers an Add expense action');
addExpense.click();
await tick();
await Promise.resolve();

assert.ok(workspace.querySelector('dialog'), 'expense composer opens in a sheet');
assert.ok(workspace.querySelector('[aria-label="Amount paid in rupees"]'), 'single-payer form shows one amount field');
assert.equal(workspace.querySelector('[aria-label="Amount from Cid Partner in rupees"]'), null);
assert.equal(workspace.querySelector('[aria-label="Amount from Partner Two in rupees"]'), null);

const paidBy = workspace.querySelector('[aria-label="Paid by"]');
assert.ok(paidBy, 'expense form includes the Paid by selector');
const bothOption = [...paidBy.querySelectorAll('button')].find((button) => button.textContent.trim() === 'Both');
assert.ok(bothOption, 'Both is an expense attribution option');
bothOption.click();
await tick();

const shareA = workspace.querySelector('[aria-label="Amount from Cid Partner in rupees"]');
const shareB = workspace.querySelector('[aria-label="Amount from Partner Two in rupees"]');
assert.ok(shareA, 'Both reveals the first partner contribution field');
assert.ok(shareB, 'Both reveals the second partner contribution field');
assert.equal(workspace.querySelector('[aria-label="Amount paid in rupees"]'), null, 'split mode hides the single amount field');

const setInput = (input, value) => {
	input.value = value;
	input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
};
setInput(shareA, '2500');
setInput(shareB, '2500');
await tick();
assert.match(workspace.querySelector('.expense-split-total')?.textContent ?? '', /₹5,000/);

const spendingTags = workspace.querySelector('[aria-label="Spending tags"]');
const software = [...spendingTags.querySelectorAll('label')].find((label) => label.textContent.trim() === 'Software');
assert.ok(software, 'the expense tag is available in the form');
software.click();
await tick();
const submitExpense = workspace.querySelector('dialog form button[type="submit"]');
assert.ok(submitExpense && !submitExpense.disabled, 'a tagged split expense can be submitted');
submitExpense.click();
await new Promise((resolve) => setTimeout(resolve, 0));
await tick();

const [createdExpense] = getCreatedExpenses();
assert.ok(createdExpense, 'the form submits the split expense');
assert.equal(createdExpense.partner, 'both');
assert.equal(createdExpense.amountPaise, 500_000);
assert.deepEqual(createdExpense.partnerShares, { a: 250_000, b: 250_000 });

const expensesTab = [...workspace.querySelectorAll('.tabs button')].find((button) => button.textContent.trim() === 'Expenses');
assert.ok(expensesTab, 'workspace has an Expenses section');
expensesTab.click();
await tick();
assert.ok(
	workspace.textContent.includes('paid by Cid Partner (₹2,500) + Partner Two (₹2,500)'),
	'saved split expense names both partners and shows their contributions'
);

// Balance-only reconciliation is a separate append-only Settings action.
workspace.querySelector('[aria-label="Open settings for Test Vault"]').click();
await tick();
const reconciliationFrom = workspace.querySelector('[aria-label="Move balance from"]');
assert.ok(reconciliationFrom, 'Settings includes the balance-only reconciliation form');
[...reconciliationFrom.querySelectorAll('button')]
	.find((button) => button.textContent.includes('Partner Two'))
	.click();
await tick();

setInput(workspace.querySelector('[aria-label="Amount to reconcile in rupees"]'), '6630');
const reconciliationDate = workspace.querySelector('input[type="date"]');
setInput(reconciliationDate, '2026-11-30');
reconciliationDate.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
const reconciliationNote = workspace.querySelector('textarea[placeholder="Why the existing balances need reconciling"]');
setInput(reconciliationNote, 'Balance-only correction to cash held; not a cash transaction.');
await tick();
const saveReconciliation = [...workspace.querySelectorAll('button[type="submit"]')]
	.find((button) => button.textContent.includes('Save balance reconciliation'));
assert.ok(saveReconciliation && !saveReconciliation.disabled, 'a valid reconciliation can be saved');
saveReconciliation.click();
await new Promise((resolve) => setTimeout(resolve, 0));
await tick();

const [createdReconciliation] = getCreatedBalanceReconciliations();
assert.deepEqual(createdReconciliation, {
	fromPartner: 'b',
	toPartner: 'a',
	amountPaise: 663_000,
	occurredOn: '2026-11-30',
	note: 'Balance-only correction to cash held; not a cash transaction.'
});
assert.ok(workspace.textContent.includes('total In and Out did not change.'));
assert.ok(workspace.textContent.includes('Partner Two → Cid Partner'));

const historyTab = [...workspace.querySelectorAll('[aria-label="More sections"] button')]
	.find((button) => button.textContent.trim() === 'History');
assert.ok(historyTab, 'Settings shares the History section');
historyTab.click();
await tick();
const reconciliationHistoryRow = workspace.querySelector('[data-history-kind="balance-reconciliation"]');
assert.ok(reconciliationHistoryRow, 'the reconciliation appears in the main audit history');
assert.match(reconciliationHistoryRow.textContent, /Balance-only reconciliation/);
assert.match(reconciliationHistoryRow.textContent, /Not a cash transfer/);
assert.match(reconciliationHistoryRow.textContent, /not income or expense/);
assert.match(reconciliationHistoryRow.textContent, /₹6,630/);
assert.match(reconciliationHistoryRow.textContent, /not a cash transaction/);

await stop();
dom.window.close();
console.log('Interactions: tags select in one click; projects follow the client; split expenses sum correctly; balance-only reconciliations save and appear as non-cash history.');
