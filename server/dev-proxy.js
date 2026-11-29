// Local testing only: serves the built app (run the gulp build first, so
// ../create exists) and the account server on ONE origin, the way Caddy does
// in production. Starts server.js itself.
//
//   node server/dev-proxy.js            -> http://localhost:4399/create/
//
// Make a test account (prints a one-time link to open in the browser):
//   DATA_DIR=server/data-dev PUBLIC_ORIGIN=http://localhost:4399 \
//     node server/server.js invite alice
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const PORT = Number(process.env.PORT || 4399);
const API_PORT = PORT + 1;
const DATA_DIR = process.env.DATA_DIR || path.join(here, 'data-dev');

fs.mkdirSync(DATA_DIR, { recursive: true });
const api = spawn(process.execPath, [path.join(here, 'server.js')], {
	stdio: 'inherit',
	env: {
		...process.env,
		PORT: String(API_PORT),
		HOST: '127.0.0.1',
		DATA_DIR,
		PUBLIC_ORIGIN: `http://localhost:${PORT}`
	}
});
process.on('exit', () => api.kill());
process.on('SIGTERM', () => process.exit(0));
process.on('SIGINT', () => process.exit(0));

const TYPES = {
	'.html': 'text/html; charset=utf-8',
	'.js': 'text/javascript; charset=utf-8',
	'.css': 'text/css; charset=utf-8',
	'.json': 'application/json',
	'.svg': 'image/svg+xml',
	'.png': 'image/png',
	'.ttf': 'font/ttf'
};

const server = http.createServer((req, res) => {
	if (req.url.startsWith('/api/')) {
		const upstream = http.request(
			{ port: API_PORT, method: req.method, path: req.url, headers: req.headers },
			up => {
				res.writeHead(up.statusCode, up.headers);
				up.pipe(res);
			}
		);
		upstream.on('error', () => res.writeHead(502).end());
		req.pipe(upstream);
		return;
	}
	let file = path.join(root, decodeURIComponent(req.url.split('?')[0]));
	if (!file.startsWith(root)) return res.writeHead(403).end();
	if (fs.existsSync(file) && fs.statSync(file).isDirectory()) {
		file = path.join(file, 'index.html');
	}
	if (!fs.existsSync(file)) return res.writeHead(404).end('Not found');
	res.writeHead(200, {
		'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream',
		'Cache-Control': 'no-store'
	});
	fs.createReadStream(file).pipe(res);
});

server.on('upgrade', (req, socket, head) => {
	const up = net.connect(API_PORT, '127.0.0.1', () => {
		up.write(
			`${req.method} ${req.url} HTTP/1.1\r\n` +
				Object.entries(req.headers)
					.map(([k, v]) => `${k}: ${v}\r\n`)
					.join('') +
				'\r\n'
		);
		up.write(head);
		socket.pipe(up).pipe(socket);
	});
	up.on('error', () => socket.destroy());
	socket.on('error', () => up.destroy());
});

server.listen(PORT, '127.0.0.1', () =>
	console.log(`app + api on http://localhost:${PORT}/create/`)
);
