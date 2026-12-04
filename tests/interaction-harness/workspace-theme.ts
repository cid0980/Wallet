import { writable } from 'svelte/store';

export type ThemePref = 'auto' | 'light' | 'dark';

export const themePref = writable<ThemePref>('light');
export const resolvedTheme = writable<'light' | 'dark'>('light');

export function setThemePref(pref: ThemePref): void {
	themePref.set(pref);
}
