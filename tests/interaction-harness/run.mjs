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
const { tick, stop, workspaceRoot: workspace, getCreatedExpenses } = start(root);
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

await stop();
dom.window.close();
console.log('Interactions: new tags select in one click; projects follow the client; Both expenses sum both contributions.');
