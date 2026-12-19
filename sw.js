'use strict';

// Keeps the app's own files so it opens without a connection. Stories and
// comments are saved by app.js. The network is tried first, so a deploy shows
// up on the next load; the saved copy is for being offline or on a weak signal.
const CACHE = 'shell';
const FILES = ['./', 'style.css', 'app.js', 'manifest.json', 'favicon-32.png', 'icon-180.png', 'icon-196.png'];
const PATIENCE = 3000;
const urls = FILES.map(f => new URL(f, self.location).href);

self.addEventListener('install', e => {
	e.waitUntil(caches.open(CACHE).then(c => c.addAll(urls.map(u => new Request(u, { cache: 'reload' })))));
});

self.addEventListener('fetch', e => {
	const url = new URL(e.request.url);
	const key = url.origin + url.pathname;
	if (e.request.method !== 'GET' || !urls.includes(key)) return;

	const network = (async () => {
		const res = await fetch(key, { cache: 'no-cache' });
		if (!res.ok) throw new Error('HTTP ' + res.status);
		await (await caches.open(CACHE)).put(key, res.clone());
		return res;
	})();
	e.waitUntil(network.catch(() => {}));

	e.respondWith((async () => {
		const saved = await (await caches.open(CACHE)).match(key);
		if (!saved) return network;
		const tooSlow = new Promise(resolve => setTimeout(resolve, PATIENCE, saved));
		return Promise.race([network.catch(() => saved), tooSlow]);
	})());
});
