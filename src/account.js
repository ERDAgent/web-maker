// Optional accounts for this self-hosted install (see server/README.md).
// The app asks its own origin whether an account server is there. Without
// one, everything below stays switched off and the app is local-only.

const API = '/api';
const CACHE_KEY = 'wmAccount';

export const account = {
	available: false,
	collab: false,
	user: null
};

export class ApiError extends Error {
	constructor(status, body) {
		super((body && body.error) || `Request failed (${status})`);
		this.status = status;
		this.body = body;
	}
}

/**
 * Calls the account server. Rejects with ApiError on a non-2xx answer and
 * with the browser's own TypeError when the network is unreachable.
 */
export async function api(method, path, body) {
	const res = await fetch(API + path, {
		method,
		credentials: 'same-origin',
		headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
		body: body === undefined ? undefined : JSON.stringify(body)
	});
	let json = null;
	try {
		json = await res.json();
	} catch (e) {}
	if (!res.ok) throw new ApiError(res.status, json);
	return json;
}

function apply(config) {
	account.available = true;
	account.collab = !!config.collab;
	account.user = config.user || null;
}

export async function initAccount() {
	if (window.IS_EXTENSION) return account;
	try {
		const config = await api('GET', '/config');
		if (config && config.accounts === true) {
			apply(config);
			window.localStorage.setItem(CACHE_KEY, JSON.stringify(config));
		}
	} catch (e) {
		if (e instanceof ApiError) {
			// No account server on this origin.
			window.localStorage.removeItem(CACHE_KEY);
		} else {
			// Offline: keep showing the last known state. Nothing can sync
			// until the server is reachable again anyway.
			try {
				const cached = JSON.parse(window.localStorage.getItem(CACHE_KEY));
				if (cached && cached.accounts === true) apply(cached);
			} catch (err) {}
		}
	}
	return account;
}

function signedIn(result) {
	account.user = result.user;
	window.localStorage.setItem(
		CACHE_KEY,
		JSON.stringify({
			accounts: true,
			collab: account.collab,
			user: account.user
		})
	);
	return account.user;
}

export async function login(username, password) {
	return signedIn(await api('POST', '/auth/login', { username, password }));
}

/** Looks up a one-time invite or password-reset link. */
export function getInvite(token) {
	return api('GET', `/auth/invite?token=${encodeURIComponent(token)}`);
}

/** Sets the password an invite or reset link is for, and signs in. */
export async function acceptInvite(token, password, name) {
	return signedIn(await api('POST', '/auth/invite', { token, password, name }));
}

export function changePassword(current, next) {
	return api('POST', '/auth/password', { current, next });
}

export async function logout() {
	await api('POST', '/auth/logout', {});
	account.user = null;
	window.localStorage.removeItem(CACHE_KEY);
}

/** WebSocket base url for collab rooms, or '' when collab can't be used. */
export function getCollabUrl() {
	if (!account.available || !account.collab || !account.user) return '';
	const scheme = window.location.protocol === 'https:' ? 'wss' : 'ws';
	return `${scheme}://${window.location.host}${API}/collab`;
}
