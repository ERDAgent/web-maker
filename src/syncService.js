// Background sync of saved creations and collections with the account
// server. The browser's local storage stays the working copy, so the app
// keeps working offline; this only reconciles it with the server whenever
// the user is signed in and online.
//
// Each creation carries a server revision. A push names the revision it was
// based on, and the server refuses it if the creation changed elsewhere in
// the meantime. In that case the remote version wins the original id and the
// local version is kept as a "(conflict copy)", so no edit is ever dropped.

import { api, ApiError } from './account';
import { generateRandomId } from './utils';

const STATE_KEY = 'wmSyncState';
const DELETES_KEY = 'wmSyncDeletes';
// Local storage keys that must never be treated as a creation id.
const RESERVED = new Set([
	'items',
	'collections',
	'code',
	'user',
	'wmAccount',
	STATE_KEY,
	DELETES_KEY
]);
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

const ls = window.localStorage;
function read(key, fallback) {
	try {
		const value = JSON.parse(ls.getItem(key));
		return value === null || value === undefined ? fallback : value;
	} catch (e) {
		return fallback;
	}
}
const write = (key, value) => ls.setItem(key, JSON.stringify(value));

const emptyState = userId => ({
	userId,
	cursor: 0,
	revs: {},
	collections: { rev: 0, json: null }
});

let user = null;
let handlers = {};
let timer = null;
let running = false;
let rerun = false;
let lastRunAt = 0;
let interval = null;
// Creations the server refused for size, so they aren't re-sent every run.
const refused = new Set();

function setStatus(status, error) {
	syncService.status = status;
	syncService.error = error || null;
	if (status === 'idle') syncService.lastSyncedAt = Date.now();
	if (handlers.onStatus) handlers.onStatus();
}

function isItemId(id, index) {
	if (typeof id !== 'string' || !ID_RE.test(id) || RESERVED.has(id)) {
		return false;
	}
	// A key that already holds something other than a creation is off limits.
	return ls.getItem(id) === null || !!index[id];
}

function writeLocal(id, data, index) {
	write(id, data);
	if (!index[id]) {
		index[id] = true;
		write('items', index);
	}
}

function removeLocal(id, index) {
	ls.removeItem(id);
	if (index[id]) {
		delete index[id];
		write('items', index);
	}
	const collections = read('collections', {});
	let touched = false;
	Object.keys(collections).forEach(cId => {
		const items = collections[cId] && collections[cId].items;
		if (Array.isArray(items) && items.includes(id)) {
			collections[cId].items = items.filter(i => i !== id);
			touched = true;
		}
	});
	if (touched) write('collections', collections);
	return touched;
}

/**
 * Reconciles one remote record with the local copy.
 */
function applyRemote(remote, state, index, report) {
	const id = remote.id;
	if (!isItemId(id, index)) return;
	const known = state.revs[id];
	if (known && known.rev === remote.rev) return;
	const local = index[id] ? read(id, null) : null;
	const dirty = !!local && (!known || (local.updatedOn || 0) !== known.u);

	if (remote.deleted) {
		if (!local) {
			delete state.revs[id];
		} else if (dirty) {
			// Deleted elsewhere but edited here: the edit wins. Marking the
			// revision as seen lets the next push bring the creation back.
			state.revs[id] = { rev: remote.rev, u: -1 };
			rerun = true;
		} else {
			if (removeLocal(id, index)) report.collections = true;
			delete state.revs[id];
			report.removed.push(id);
		}
		return;
	}

	const same = !!local && JSON.stringify(local) === JSON.stringify(remote.data);
	if (dirty && !same) {
		const copyId = generateRandomId();
		const copy = {
			...local,
			id: copyId,
			title: `${local.title || 'Untitled'} (conflict copy)`,
			updatedOn: Date.now()
		};
		// A linked gist stays with the original.
		delete copy.gistId;
		delete copy.gistUrl;
		writeLocal(copyId, copy, index);
		report.conflicts.push({ id, copyId, title: copy.title });
		rerun = true;
	}
	if (!same) {
		writeLocal(id, remote.data, index);
		report.changed.push(id);
	}
	state.revs[id] = { rev: remote.rev, u: remote.data.updatedOn || 0 };
}

function mergeCollections(remote, local) {
	const out = { ...remote };
	Object.keys(local).forEach(id => {
		if (!out[id]) {
			out[id] = local[id];
			return;
		}
		const items = new Set([
			...(remote[id].items || []),
			...(local[id].items || [])
		]);
		out[id] = { ...remote[id], ...local[id], items: Array.from(items) };
	});
	return out;
}

async function syncCollections(state, report) {
	const remote = await api('GET', '/docs/collections');
	const local = read('collections', {});
	const localJson = JSON.stringify(local);
	const synced = state.collections;
	const dirty =
		synced.json === null ? localJson !== '{}' : localJson !== synced.json;
	const remoteChanged = remote.rev !== synced.rev && !!remote.data;

	let next = local;
	if (remoteChanged) {
		next = dirty ? mergeCollections(remote.data, local) : remote.data;
		if (JSON.stringify(next) !== localJson) {
			write('collections', next);
			report.collections = true;
		}
	}
	const nextJson = JSON.stringify(next);
	if (dirty && nextJson !== JSON.stringify(remote.data)) {
		const res = await api('PUT', '/docs/collections', {
			baseRev: remote.rev,
			data: next
		});
		state.collections = { rev: res.rev, json: nextJson };
	} else {
		state.collections = { rev: remote.rev, json: nextJson };
	}
}

async function runOnce() {
	let state = read(STATE_KEY, null);
	if (!state || state.userId !== user.id) state = emptyState(user.id);
	const index = read('items', {});
	const report = { changed: [], removed: [], conflicts: [], collections: false };
	const save = () => write(STATE_KEY, state);

	// 1. Deletions made in this browser.
	for (const id of read(DELETES_KEY, [])) {
		if (ID_RE.test(id)) await api('DELETE', `/items/${id}`);
		delete state.revs[id];
		write(
			DELETES_KEY,
			read(DELETES_KEY, []).filter(d => d !== id)
		);
	}

	// 2. Everything that changed on the server since the last run.
	let more = true;
	while (more) {
		const page = await api('GET', `/items?since=${state.cursor}`);
		page.items.forEach(remote => applyRemote(remote, state, index, report));
		state.cursor = page.cursor;
		more = page.more;
		save();
	}

	// 3. Everything that changed in this browser.
	for (const id of Object.keys(index)) {
		if (!ID_RE.test(id) || RESERVED.has(id)) continue;
		const item = read(id, null);
		if (!item || typeof item !== 'object') continue;
		const known = state.revs[id];
		const u = item.updatedOn || 0;
		if (known && known.u === u) continue;
		if (refused.has(`${id}:${u}`)) continue;
		try {
			const res = await api('PUT', `/items/${id}`, {
				baseRev: known ? known.rev : 0,
				data: item
			});
			state.revs[id] = { rev: res.rev, u };
		} catch (e) {
			if (e instanceof ApiError && e.status === 409) {
				applyRemote({ ...e.body, id }, state, index, report);
			} else if (
				e instanceof ApiError &&
				(e.status === 413 || e.status === 507)
			) {
				refused.add(`${id}:${u}`);
				report.refused = e.status;
			} else {
				save();
				throw e;
			}
		}
		save();
	}

	// 4. Collections, kept as one small document.
	try {
		await syncCollections(state, report);
	} catch (e) {
		if (!(e instanceof ApiError && e.status === 409)) {
			save();
			throw e;
		}
		rerun = true;
	}
	save();
	return report;
}

async function run() {
	if (!user) return;
	if (running) {
		rerun = true;
		return;
	}
	running = true;
	rerun = false;
	lastRunAt = Date.now();
	setStatus('syncing');
	try {
		// One tab at a time, so two open tabs can't interleave their runs.
		const report =
			navigator.locks && navigator.locks.request
				? await navigator.locks.request('wm-sync', runOnce)
				: await runOnce();
		setStatus(
			report.refused ? 'error' : 'idle',
			report.refused === 413
				? 'A creation is too large to sync.'
				: report.refused
					? 'Your account has reached its creation limit.'
					: null
		);
		if (
			handlers.onChange &&
			(report.changed.length ||
				report.removed.length ||
				report.conflicts.length ||
				report.collections)
		) {
			handlers.onChange(report);
		}
	} catch (e) {
		if (e instanceof ApiError && e.status === 401) {
			setStatus('off');
			const onAuthLost = handlers.onAuthLost;
			syncService.stop();
			if (onAuthLost) onAuthLost();
			return;
		}
		setStatus(
			e instanceof ApiError ? 'error' : 'offline',
			e instanceof ApiError ? e.message : null
		);
	} finally {
		running = false;
	}
	if (rerun && user) syncService.schedule(500);
}

function onVisible() {
	if (document.visibilityState === 'visible' && Date.now() - lastRunAt > 30000) {
		syncService.schedule(0);
	}
}
const onOnline = () => syncService.schedule(0);

export const syncService = {
	// 'off' | 'syncing' | 'idle' | 'offline' | 'error'
	status: 'off',
	error: null,
	lastSyncedAt: null,

	/** Id of the account this browser's creations were last synced with. */
	getOwnerId() {
		const state = read(STATE_KEY, null);
		return state ? state.userId : null;
	},

	start(forUser, callbacks) {
		this.stop();
		user = forUser;
		handlers = callbacks || {};
		window.addEventListener('online', onOnline);
		document.addEventListener('visibilitychange', onVisible);
		interval = setInterval(onVisible, 120000);
		this.schedule(0);
	},

	stop() {
		user = null;
		handlers = {};
		clearTimeout(timer);
		clearInterval(interval);
		window.removeEventListener('online', onOnline);
		document.removeEventListener('visibilitychange', onVisible);
		this.status = 'off';
	},

	/** Asks for a sync soon. Safe to call when signed out: it does nothing. */
	schedule(delay = 1500) {
		if (!user) return;
		clearTimeout(timer);
		timer = setTimeout(run, delay);
	},

	/**
	 * Records that a creation was deleted here, so the deletion reaches the
	 * server on the next sync (even if that is after signing back in).
	 */
	noteRemoved(id) {
		const state = read(STATE_KEY, null);
		if (!state || !state.revs || !state.revs[id]) return;
		const deletes = read(DELETES_KEY, []);
		if (!deletes.includes(id)) write(DELETES_KEY, deletes.concat(id));
		this.schedule();
	}
};
