// Web Maker account server: invite-only password sign-in, creation sync and
// the real-time collab relay, in one small process. See README.md.

import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { WebSocketServer } from 'ws';
import * as Y from 'yjs';
import * as syncProtocol from 'y-protocols/sync';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';

// ---------- Config ----------

const env = process.env;
const PORT = Number(env.PORT || 8787);
const HOST = env.HOST || '127.0.0.1';
const DATA_DIR = path.resolve(env.DATA_DIR || './data');
// The one origin the app is served from, e.g. https://code.ericrose.dev
const PUBLIC_ORIGIN = (env.PUBLIC_ORIGIN || `http://localhost:${PORT}`).replace(
	/\/$/,
	''
);
const APP_PATH = env.APP_PATH || '/create/';
const COLLAB_ENABLED = env.COLLAB !== 'off';
const IS_HTTPS = PUBLIC_ORIGIN.startsWith('https://');
const IS_LOCAL = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(
	PUBLIC_ORIGIN
);
if (!IS_HTTPS && !IS_LOCAL) {
	console.error('PUBLIC_ORIGIN must be https (or localhost for development).');
	process.exit(1);
}

const SESSION_DAYS = 90;
const INVITE_DAYS = 7;
const MIN_PASSWORD = 10;
const USERNAME_RE = /^[a-z0-9][a-z0-9_-]{1,31}$/;
const MAX_ITEM_BYTES = 5 * 1024 * 1024;
const MAX_ITEMS_PER_USER = 2000;
const MAX_DOC_BYTES = 512 * 1024;
const PAGE_SIZE = 100;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const DOC_NAMES = new Set(['collections']);
const ROOM_RE = /^[A-Za-z0-9_-]{8,64}$/;
const MAX_ROOMS = 50;
const MAX_CONNS_PER_ROOM = 12;
const MAX_WS_PAYLOAD = 2 * 1024 * 1024;

// The `__Host-` prefix makes browsers refuse the cookie unless it is Secure,
// host-only and Path=/. That matters because the preview origin is a sibling
// subdomain: without it, code running in a preview could plant its own
// session cookie for the whole parent domain.
const COOKIE_PREFIX = IS_HTTPS ? '__Host-' : '';
const SESSION_COOKIE = `${COOKIE_PREFIX}wm_session`;

// ---------- Storage ----------

fs.mkdirSync(path.join(DATA_DIR, 'backups'), { recursive: true });
const db = new DatabaseSync(path.join(DATA_DIR, 'webmaker.db'));
db.exec(`
	PRAGMA journal_mode = WAL;
	PRAGMA foreign_keys = ON;
	CREATE TABLE IF NOT EXISTS users (
		id INTEGER PRIMARY KEY,
		username TEXT UNIQUE NOT NULL,
		name TEXT,
		pass_hash TEXT,
		disabled INTEGER NOT NULL DEFAULT 0,
		rev INTEGER NOT NULL DEFAULT 0,
		created_at INTEGER NOT NULL
	);
	CREATE TABLE IF NOT EXISTS sessions (
		token_hash TEXT PRIMARY KEY,
		user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
		created_at INTEGER NOT NULL,
		expires_at INTEGER NOT NULL
	);
	CREATE TABLE IF NOT EXISTS invites (
		token_hash TEXT PRIMARY KEY,
		user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
		expires_at INTEGER NOT NULL
	);
	CREATE TABLE IF NOT EXISTS items (
		user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
		id TEXT NOT NULL,
		rev INTEGER NOT NULL,
		deleted INTEGER NOT NULL DEFAULT 0,
		data TEXT,
		PRIMARY KEY (user_id, id)
	);
	CREATE INDEX IF NOT EXISTS items_by_rev ON items (user_id, rev);
	CREATE TABLE IF NOT EXISTS docs (
		user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
		name TEXT NOT NULL,
		rev INTEGER NOT NULL,
		data TEXT NOT NULL,
		PRIMARY KEY (user_id, name)
	);
`);

const q = {
	userByName: db.prepare('SELECT * FROM users WHERE username = ?'),
	userById: db.prepare('SELECT * FROM users WHERE id = ?'),
	allUsers: db.prepare(
		`SELECT u.username, u.name, u.disabled, u.pass_hash IS NOT NULL AS active,
		 (SELECT COUNT(*) FROM items i WHERE i.user_id = u.id AND i.deleted = 0) AS creations
		 FROM users u ORDER BY u.username`
	),
	insertUser: db.prepare(
		'INSERT INTO users (username, name, created_at) VALUES (?, ?, ?)'
	),
	setPassword: db.prepare('UPDATE users SET pass_hash = ? WHERE id = ?'),
	setName: db.prepare('UPDATE users SET name = ? WHERE id = ?'),
	setDisabled: db.prepare('UPDATE users SET disabled = ? WHERE id = ?'),
	insertInvite: db.prepare(
		'INSERT INTO invites (token_hash, user_id, expires_at) VALUES (?, ?, ?)'
	),
	inviteByHash: db.prepare('SELECT * FROM invites WHERE token_hash = ?'),
	deleteInvites: db.prepare('DELETE FROM invites WHERE user_id = ?'),
	purgeInvites: db.prepare('DELETE FROM invites WHERE expires_at < ?'),
	deleteUserSessions: db.prepare('DELETE FROM sessions WHERE user_id = ?'),
	deleteOtherSessions: db.prepare(
		'DELETE FROM sessions WHERE user_id = ? AND token_hash != ?'
	),
	bumpRev: db.prepare(
		'UPDATE users SET rev = rev + 1 WHERE id = ? RETURNING rev'
	),
	insertSession: db.prepare(
		'INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)'
	),
	sessionByHash: db.prepare('SELECT * FROM sessions WHERE token_hash = ?'),
	extendSession: db.prepare(
		'UPDATE sessions SET expires_at = ? WHERE token_hash = ?'
	),
	deleteSession: db.prepare('DELETE FROM sessions WHERE token_hash = ?'),
	purgeSessions: db.prepare('DELETE FROM sessions WHERE expires_at < ?'),
	itemsSince: db.prepare(
		'SELECT id, rev, deleted, data FROM items WHERE user_id = ? AND rev > ? ORDER BY rev LIMIT ?'
	),
	item: db.prepare(
		'SELECT id, rev, deleted, data FROM items WHERE user_id = ? AND id = ?'
	),
	liveItemCount: db.prepare(
		'SELECT COUNT(*) AS n FROM items WHERE user_id = ? AND deleted = 0'
	),
	upsertItem: db.prepare(
		`INSERT INTO items (user_id, id, rev, deleted, data) VALUES (?, ?, ?, ?, ?)
		 ON CONFLICT (user_id, id) DO UPDATE SET rev = excluded.rev, deleted = excluded.deleted, data = excluded.data`
	),
	doc: db.prepare('SELECT rev, data FROM docs WHERE user_id = ? AND name = ?'),
	upsertDoc: db.prepare(
		`INSERT INTO docs (user_id, name, rev, data) VALUES (?, ?, ?, ?)
		 ON CONFLICT (user_id, name) DO UPDATE SET rev = excluded.rev, data = excluded.data`
	)
};

function transaction(fn) {
	db.exec('BEGIN IMMEDIATE');
	try {
		const result = fn();
		db.exec('COMMIT');
		return result;
	} catch (e) {
		db.exec('ROLLBACK');
		throw e;
	}
}

const sha256 = s => crypto.createHash('sha256').update(s).digest('hex');
const randomToken = () => crypto.randomBytes(32).toString('base64url');

// ---------- Admin commands ----------

// There is no signup. People get in through a one-time link made here:
//   node server.js invite <username> [display name]
//   node server.js reset <username>      new link for a forgotten password
//   node server.js disable <username>    locks the account, keeps its data
//   node server.js enable <username>
//   node server.js list
function adminCommand([command, rawName, ...rest]) {
	const username = String(rawName || '').toLowerCase();
	const link = user => {
		const token = randomToken();
		q.deleteInvites.run(user.id);
		q.insertInvite.run(
			sha256(token),
			user.id,
			Date.now() + INVITE_DAYS * 86400000
		);
		return `${PUBLIC_ORIGIN}${APP_PATH}#invite=${token}`;
	};
	if (command === 'list') {
		q.allUsers.all().forEach(u => {
			const state = u.disabled ? 'disabled' : u.active ? 'active' : 'invited';
			console.log(`${u.username}\t${state}\t${u.creations} creations`);
		});
		return;
	}
	if (!USERNAME_RE.test(username)) {
		throw new Error(
			'Username must be 2-32 characters: lowercase letters, digits, - and _.'
		);
	}
	let user = q.userByName.get(username);
	if (command === 'invite') {
		if (user && user.pass_hash) {
			throw new Error(`${username} already has an account. Use "reset".`);
		}
		if (!user) {
			q.insertUser.run(username, rest.join(' ') || username, Date.now());
			user = q.userByName.get(username);
		}
		console.log(
			`Send ${username} this link. It works once and for ${INVITE_DAYS} days:\n${link(user)}`
		);
		return;
	}
	if (!user) throw new Error(`No such user: ${username}`);
	if (command === 'reset') {
		console.log(
			`Send ${username} this link. It works once and for ${INVITE_DAYS} days.\n` +
				`Their current password keeps working until they use it:\n${link(user)}`
		);
	} else if (command === 'disable' || command === 'enable') {
		q.setDisabled.run(command === 'disable' ? 1 : 0, user.id);
		if (command === 'disable') {
			q.deleteUserSessions.run(user.id);
			q.deleteInvites.run(user.id);
		}
		console.log(`${username} is now ${command}d.`);
	} else {
		throw new Error('Commands: invite, reset, disable, enable, list');
	}
}
if (process.argv.length > 2) {
	try {
		adminCommand(process.argv.slice(2));
		db.close();
		process.exit(0);
	} catch (e) {
		console.error(e.message);
		process.exit(1);
	}
}

// Daily snapshot into DATA_DIR/backups, newest 7 kept, so whatever backs up
// the data directory always gets a consistent copy of the database.
function backup() {
	try {
		const dir = path.join(DATA_DIR, 'backups');
		const file = path.join(
			dir,
			`webmaker-${new Date().toISOString().slice(0, 10)}.db`
		);
		if (!fs.existsSync(file)) {
			db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
		}
		const old = fs
			.readdirSync(dir)
			.filter(f => /^webmaker-\d{4}-\d\d-\d\d\.db$/.test(f))
			.sort()
			.slice(0, -7);
		old.forEach(f => fs.unlinkSync(path.join(dir, f)));
		q.purgeSessions.run(Date.now());
		q.purgeInvites.run(Date.now());
	} catch (e) {
		console.error('backup failed:', e.message);
	}
}
backup();
setInterval(backup, 6 * 3600 * 1000).unref();

// ---------- Passwords ----------

// scrypt with a per-password salt. Stored as scrypt$logN$r$p$salt$hash.
const SCRYPT = { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
function scrypt(password, salt) {
	return new Promise((resolve, reject) => {
		crypto.scrypt(password, salt, 32, SCRYPT, (err, key) =>
			err ? reject(err) : resolve(key)
		);
	});
}
async function hashPassword(password) {
	const salt = crypto.randomBytes(16);
	const key = await scrypt(password, salt);
	return `scrypt$15$8$1$${salt.toString('base64url')}$${key.toString('base64url')}`;
}
// Checked against when the username is unknown, so that answer takes as long
// as a real one and doesn't reveal which usernames exist.
const DUMMY_HASH = await hashPassword(randomToken());
async function verifyPassword(password, stored) {
	const parts = (stored || DUMMY_HASH).split('$');
	const key = await scrypt(password, Buffer.from(parts[4], 'base64url'));
	const match = crypto.timingSafeEqual(key, Buffer.from(parts[5], 'base64url'));
	return match && !!stored;
}
function checkNewPassword(password) {
	if (typeof password !== 'string' || password.length < MIN_PASSWORD) {
		throw new HttpError(
			400,
			`Password must be at least ${MIN_PASSWORD} characters.`
		);
	}
	if (password.length > 200) throw new HttpError(400, 'Password is too long.');
}

// Ten wrong passwords for one username pause sign-in to it for 15 minutes.
const failures = new Map();
const LOCK_AFTER = 10;
const LOCK_MS = 15 * 60000;
function assertNotLocked(username) {
	const f = failures.get(username);
	if (f && f.n >= LOCK_AFTER && Date.now() < f.until) {
		throw new HttpError(429, 'Too many attempts. Try again in 15 minutes.');
	}
}
function recordFailure(username) {
	const now = Date.now();
	let f = failures.get(username);
	if (!f || now > f.until) f = { n: 0, until: 0 };
	f.n += 1;
	f.until = now + LOCK_MS;
	failures.set(username, f);
	if (failures.size > 10000) failures.clear();
}

// ---------- Small HTTP helpers ----------

class HttpError extends Error {
	constructor(status, message) {
		super(message);
		this.status = status;
	}
}

function send(res, status, body, headers = {}) {
	const payload = body === undefined ? '' : JSON.stringify(body);
	res.writeHead(status, {
		'Content-Type': 'application/json; charset=utf-8',
		'Cache-Control': 'no-store',
		'X-Content-Type-Options': 'nosniff',
		...headers
	});
	res.end(payload);
}

function parseCookies(req) {
	const out = {};
	(req.headers.cookie || '').split(';').forEach(part => {
		const i = part.indexOf('=');
		if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
	});
	return out;
}

function cookie(name, value, maxAgeSeconds) {
	return [
		`${name}=${value}`,
		'Path=/',
		'HttpOnly',
		'SameSite=Lax',
		IS_HTTPS ? 'Secure' : '',
		`Max-Age=${maxAgeSeconds}`
	]
		.filter(Boolean)
		.join('; ');
}

function readBody(req, limit) {
	return new Promise((resolve, reject) => {
		let size = 0;
		const chunks = [];
		req.on('data', chunk => {
			size += chunk.length;
			if (size > limit) {
				reject(new HttpError(413, 'Too large'));
				req.destroy();
				return;
			}
			chunks.push(chunk);
		});
		req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
		req.on('error', reject);
	});
}

async function readJson(req, limit) {
	const text = await readBody(req, limit);
	try {
		return JSON.parse(text);
	} catch (e) {
		throw new HttpError(400, 'Invalid JSON');
	}
}

// Caddy is the only client, so the address it appends is the real one.
function clientIp(req) {
	const xff = String(req.headers['x-forwarded-for'] || '')
		.split(',')
		.pop()
		.trim();
	return xff || req.socket.remoteAddress || '';
}

// Fixed-window rate limit, in memory.
const buckets = new Map();
function rateLimit(key, max, windowMs = 60000) {
	const now = Date.now();
	let b = buckets.get(key);
	if (!b || now - b.start > windowMs) {
		b = { start: now, n: 0 };
		buckets.set(key, b);
	}
	b.n += 1;
	if (b.n > max) throw new HttpError(429, 'Too many requests');
}
setInterval(() => {
	const cutoff = Date.now() - 120000;
	for (const [k, b] of buckets) if (b.start < cutoff) buckets.delete(k);
}, 60000).unref();

// Requests that change anything must come from the app's own pages. The
// preview origin is same-site with the app, so SameSite cookies alone do not
// stop code running in a preview from calling this API.
function requireSameOrigin(req) {
	if (req.headers.origin !== PUBLIC_ORIGIN) {
		throw new HttpError(403, 'Bad origin');
	}
}

// ---------- Sessions ----------

function publicUser(u) {
	return { id: u.id, login: u.username, name: u.name || u.username, avatarUrl: '' };
}

function currentUser(req) {
	const token = parseCookies(req)[SESSION_COOKIE];
	if (!token) return null;
	const hash = sha256(token);
	const session = q.sessionByHash.get(hash);
	const now = Date.now();
	if (!session || session.expires_at < now) return null;
	const user = q.userById.get(session.user_id);
	if (!user || user.disabled) {
		q.deleteSession.run(hash);
		return null;
	}
	// Sliding expiry, written at most once a day.
	const fresh = now + SESSION_DAYS * 86400000;
	if (fresh - session.expires_at > 86400000) q.extendSession.run(fresh, hash);
	return user;
}

function requireUser(req) {
	const user = currentUser(req);
	if (!user) throw new HttpError(401, 'Not signed in');
	rateLimit(`u:${user.id}`, 600);
	return user;
}

function startSession(user) {
	const token = randomToken();
	const now = Date.now();
	q.insertSession.run(
		sha256(token),
		user.id,
		now,
		now + SESSION_DAYS * 86400000
	);
	return cookie(SESSION_COOKIE, token, SESSION_DAYS * 86400);
}

// ---------- Routes ----------

function putItem(user, id, body) {
	if (!body || typeof body.data !== 'object' || body.data === null) {
		throw new HttpError(400, 'Missing data');
	}
	const baseRev = Number(body.baseRev) || 0;
	const data = JSON.stringify({ ...body.data, id });
	return transaction(() => {
		const existing = q.item.get(user.id, id);
		if ((existing ? existing.rev : 0) !== baseRev) {
			return { status: 409, body: itemOut(existing) };
		}
		if (
			(!existing || existing.deleted) &&
			q.liveItemCount.get(user.id).n >= MAX_ITEMS_PER_USER
		) {
			throw new HttpError(507, 'Creation limit reached');
		}
		const { rev } = q.bumpRev.get(user.id);
		q.upsertItem.run(user.id, id, rev, 0, data);
		return { status: 200, body: { rev } };
	});
}

function deleteItem(user, id) {
	return transaction(() => {
		const existing = q.item.get(user.id, id);
		if (!existing || existing.deleted) return { rev: existing ? existing.rev : 0 };
		const { rev } = q.bumpRev.get(user.id);
		q.upsertItem.run(user.id, id, rev, 1, null);
		return { rev };
	});
}

function itemOut(row) {
	if (!row) return { rev: 0, deleted: true };
	return {
		id: row.id,
		rev: row.rev,
		deleted: !!row.deleted,
		data: row.deleted ? null : JSON.parse(row.data)
	};
}

async function handle(req, res) {
	const url = new URL(req.url, PUBLIC_ORIGIN);
	const p = url.pathname;
	const method = req.method;
	if (method !== 'GET' && method !== 'HEAD') requireSameOrigin(req);

	if (p === '/api/config' && method === 'GET') {
		const user = currentUser(req);
		return send(res, 200, {
			accounts: true,
			collab: COLLAB_ENABLED,
			user: user ? publicUser(user) : null
		});
	}

	if (p === '/api/auth/login' && method === 'POST') {
		rateLimit(`login:${clientIp(req)}`, 20);
		const body = await readJson(req, 10000);
		const username = String(body.username || '')
			.trim()
			.toLowerCase();
		assertNotLocked(username);
		const user = q.userByName.get(username);
		const ok = await verifyPassword(
			String(body.password || ''),
			user && !user.disabled ? user.pass_hash : null
		);
		if (!ok) {
			recordFailure(username);
			throw new HttpError(401, 'Wrong username or password.');
		}
		failures.delete(username);
		return send(
			res,
			200,
			{ user: publicUser(user) },
			{ 'Set-Cookie': startSession(user) }
		);
	}

	// One-time links from "node server.js invite|reset": the person picks
	// their own password, so nobody else ever knows it.
	if (p === '/api/auth/invite') {
		rateLimit(`login:${clientIp(req)}`, 20);
		const body = method === 'POST' ? await readJson(req, 10000) : null;
		const token = String(
			(body ? body.token : url.searchParams.get('token')) || ''
		);
		const invite = token && q.inviteByHash.get(sha256(token));
		const user = invite && q.userById.get(invite.user_id);
		if (!invite || invite.expires_at < Date.now() || !user || user.disabled) {
			throw new HttpError(404, 'This link has expired or was already used.');
		}
		if (method === 'GET') {
			return send(res, 200, {
				username: user.username,
				name: user.name || user.username,
				isReset: !!user.pass_hash
			});
		}
		if (method === 'POST') {
			checkNewPassword(body.password);
			const name = String(body.name || '')
				.trim()
				.slice(0, 60);
			q.setPassword.run(await hashPassword(body.password), user.id);
			if (name) q.setName.run(name, user.id);
			q.deleteInvites.run(user.id);
			// A reset also signs the account out everywhere else.
			q.deleteUserSessions.run(user.id);
			failures.delete(user.username);
			return send(
				res,
				200,
				{ user: publicUser(q.userById.get(user.id)) },
				{ 'Set-Cookie': startSession(user) }
			);
		}
	}

	if (p === '/api/auth/password' && method === 'POST') {
		const user = requireUser(req);
		rateLimit(`pw:${user.id}`, 10);
		const body = await readJson(req, 10000);
		if (!(await verifyPassword(String(body.current || ''), user.pass_hash))) {
			throw new HttpError(403, 'Current password is wrong.');
		}
		checkNewPassword(body.next);
		q.setPassword.run(await hashPassword(body.next), user.id);
		q.deleteOtherSessions.run(
			user.id,
			sha256(parseCookies(req)[SESSION_COOKIE])
		);
		return send(res, 200, {});
	}

	if (p === '/api/auth/logout' && method === 'POST') {
		const token = parseCookies(req)[SESSION_COOKIE];
		if (token) q.deleteSession.run(sha256(token));
		return send(res, 200, {}, { 'Set-Cookie': cookie(SESSION_COOKIE, '', 0) });
	}

	if (p === '/api/items' && method === 'GET') {
		const user = requireUser(req);
		const since = Math.max(0, Number(url.searchParams.get('since')) || 0);
		const rows = q.itemsSince.all(user.id, since, PAGE_SIZE + 1);
		const more = rows.length > PAGE_SIZE;
		const page = rows.slice(0, PAGE_SIZE);
		return send(res, 200, {
			items: page.map(itemOut),
			cursor: page.length ? page[page.length - 1].rev : since,
			more
		});
	}

	const itemMatch = p.match(/^\/api\/items\/([^/]+)$/);
	if (itemMatch) {
		const user = requireUser(req);
		const id = itemMatch[1];
		if (!ID_RE.test(id)) throw new HttpError(400, 'Bad id');
		if (method === 'PUT') {
			const body = await readJson(req, MAX_ITEM_BYTES);
			const result = putItem(user, id, body);
			return send(res, result.status, result.body);
		}
		if (method === 'DELETE') return send(res, 200, deleteItem(user, id));
	}

	const docMatch = p.match(/^\/api\/docs\/([^/]+)$/);
	if (docMatch && DOC_NAMES.has(docMatch[1])) {
		const user = requireUser(req);
		const name = docMatch[1];
		if (method === 'GET') {
			const row = q.doc.get(user.id, name);
			return send(
				res,
				200,
				row ? { rev: row.rev, data: JSON.parse(row.data) } : { rev: 0, data: null }
			);
		}
		if (method === 'PUT') {
			const body = await readJson(req, MAX_DOC_BYTES);
			if (!body || typeof body.data !== 'object' || body.data === null) {
				throw new HttpError(400, 'Missing data');
			}
			const result = transaction(() => {
				const row = q.doc.get(user.id, name);
				if ((row ? row.rev : 0) !== (Number(body.baseRev) || 0)) {
					return {
						status: 409,
						body: row
							? { rev: row.rev, data: JSON.parse(row.data) }
							: { rev: 0, data: null }
					};
				}
				const { rev } = q.bumpRev.get(user.id);
				q.upsertDoc.run(user.id, name, rev, JSON.stringify(body.data));
				return { status: 200, body: { rev } };
			});
			return send(res, result.status, result.body);
		}
	}

	throw new HttpError(404, 'Not found');
}

const server = http.createServer((req, res) => {
	handle(req, res).catch(err => {
		const status = err instanceof HttpError ? err.status : 500;
		if (status === 500) console.error(err);
		if (!res.headersSent) {
			send(res, status, { error: status === 500 ? 'Server error' : err.message });
		} else {
			res.end();
		}
	});
});

// ---------- Collab relay (y-websocket protocol) ----------

const MSG_SYNC = 0;
const MSG_AWARENESS = 1;
const rooms = new Map();

function getRoom(name) {
	let room = rooms.get(name);
	if (room) return room;
	if (rooms.size >= MAX_ROOMS) return null;
	const doc = new Y.Doc();
	const awareness = new awarenessProtocol.Awareness(doc);
	awareness.setLocalState(null);
	room = { name, doc, awareness, conns: new Map() };
	const broadcast = message => {
		room.conns.forEach((_, ws) => {
			if (ws.readyState === ws.OPEN) ws.send(message);
		});
	};
	doc.on('update', update => {
		const encoder = encoding.createEncoder();
		encoding.writeVarUint(encoder, MSG_SYNC);
		syncProtocol.writeUpdate(encoder, update);
		broadcast(encoding.toUint8Array(encoder));
	});
	awareness.on('update', ({ added, updated, removed }, origin) => {
		const changed = added.concat(updated, removed);
		const owned = room.conns.get(origin);
		if (owned) {
			added.forEach(id => owned.add(id));
			removed.forEach(id => owned.delete(id));
		}
		const encoder = encoding.createEncoder();
		encoding.writeVarUint(encoder, MSG_AWARENESS);
		encoding.writeVarUint8Array(
			encoder,
			awarenessProtocol.encodeAwarenessUpdate(awareness, changed)
		);
		broadcast(encoding.toUint8Array(encoder));
	});
	rooms.set(name, room);
	return room;
}

function joinRoom(ws, room) {
	room.conns.set(ws, new Set());
	ws.isAlive = true;
	ws.on('pong', () => {
		ws.isAlive = true;
	});

	ws.on('message', data => {
		try {
			const decoder = decoding.createDecoder(new Uint8Array(data));
			const type = decoding.readVarUint(decoder);
			if (type === MSG_SYNC) {
				const encoder = encoding.createEncoder();
				encoding.writeVarUint(encoder, MSG_SYNC);
				syncProtocol.readSyncMessage(decoder, encoder, room.doc, ws);
				if (encoding.length(encoder) > 1) {
					ws.send(encoding.toUint8Array(encoder));
				}
			} else if (type === MSG_AWARENESS) {
				awarenessProtocol.applyAwarenessUpdate(
					room.awareness,
					decoding.readVarUint8Array(decoder),
					ws
				);
			}
		} catch (e) {
			ws.close(1003);
		}
	});

	ws.on('close', () => {
		const owned = room.conns.get(ws);
		room.conns.delete(ws);
		if (owned) {
			awarenessProtocol.removeAwarenessStates(
				room.awareness,
				Array.from(owned),
				null
			);
		}
		// Rooms live only in memory and vanish with their last participant.
		if (room.conns.size === 0) {
			room.awareness.destroy();
			room.doc.destroy();
			rooms.delete(room.name);
		}
	});

	const encoder = encoding.createEncoder();
	encoding.writeVarUint(encoder, MSG_SYNC);
	syncProtocol.writeSyncStep1(encoder, room.doc);
	ws.send(encoding.toUint8Array(encoder));
	const states = room.awareness.getStates();
	if (states.size > 0) {
		const aw = encoding.createEncoder();
		encoding.writeVarUint(aw, MSG_AWARENESS);
		encoding.writeVarUint8Array(
			aw,
			awarenessProtocol.encodeAwarenessUpdate(
				room.awareness,
				Array.from(states.keys())
			)
		);
		ws.send(encoding.toUint8Array(aw));
	}
}

const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_WS_PAYLOAD });

server.on('upgrade', (req, socket, head) => {
	const refuse = status => {
		socket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
		socket.destroy();
	};
	try {
		const url = new URL(req.url, PUBLIC_ORIGIN);
		const match = url.pathname.match(/^\/api\/collab\/([^/]+)$/);
		if (!COLLAB_ENABLED || !match || !ROOM_RE.test(match[1])) {
			return refuse('404 Not Found');
		}
		// Browsers do not apply the same-origin policy to WebSockets, so the
		// origin has to be checked here.
		if (req.headers.origin !== PUBLIC_ORIGIN) return refuse('403 Forbidden');
		const user = currentUser(req);
		if (!user) return refuse('401 Unauthorized');
		const room = getRoom(match[1]);
		if (!room || room.conns.size >= MAX_CONNS_PER_ROOM) {
			return refuse('503 Service Unavailable');
		}
		wss.handleUpgrade(req, socket, head, ws => joinRoom(ws, room));
	} catch (e) {
		refuse('400 Bad Request');
	}
});

setInterval(() => {
	wss.clients.forEach(ws => {
		if (!ws.isAlive) return ws.terminate();
		ws.isAlive = false;
		ws.ping();
	});
}, 30000).unref();

server.listen(PORT, HOST, () => {
	console.log(
		`web-maker account server on ${HOST}:${PORT} for ${PUBLIC_ORIGIN}` +
			` (collab ${COLLAB_ENABLED ? 'on' : 'off'})`
	);
});

function shutdown() {
	wss.clients.forEach(ws => ws.close(1001));
	server.close(() => {
		db.close();
		process.exit(0);
	});
	setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
