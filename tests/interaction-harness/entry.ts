import { mount, tick, unmount } from 'svelte';
import PickerHarness from './PickerHarness.svelte';
import WorkspaceHarness from './WorkspaceHarness.svelte';
import { getCreatedExpenses, resetCreatedExpenses } from './workspace-services';

export function start(target: HTMLElement) {
	resetCreatedExpenses();
	const app = mount(PickerHarness, { target });
	const workspaceRoot = target.ownerDocument.createElement('div');
	workspaceRoot.id = 'workspace-test';
	target.append(workspaceRoot);
	const workspaceApp = mount(WorkspaceHarness, { target: workspaceRoot });

	return {
		tick,
		workspaceRoot,
		getCreatedExpenses,
		stop: () => {
			unmount(workspaceApp);
			unmount(app);
			workspaceRoot.remove();
		}
	};
}
