'use strict';

const ALGOLIA = 'https://hn.algolia.com/api/v1/items/';
const OFFICIAL = 'https://hacker-news.firebaseio.com/v0/';
const PAGE_SIZE = 30;
const TIMEOUT = 20e3;
const TIMEOUT_IF_SAVED = 6e3; // give up sooner when there is a saved copy to show
const KEEP_THREADS = 200;
const HN = 'https://news.ycombinator.com/';
const LIST_MAX_AGE = 10 * 60e3;
const ITEM_MAX_AGE = 5 * 60e3;
const COLLAPSE_ABOVE = 40; // comments; longer threads start with replies folded

const $ = id => document.getElementById(id);

// ---------- Helpers ----------

// Builds an element. Strings become text nodes, so API data is never parsed as HTML.
function h(tag, props, ...children) {
	const el = Object.assign(document.createElement(tag), props);
	el.append(...children.flat().filter(c => c != null && c !== false));
	return el;
}

// Storage can throw (private mode, quota); the app works without it.
const load = (store, key) => {
	try { return JSON.parse(window[store].getItem(key)); } catch { return null; }
};
const save = (store, key, value) => {
	try { window[store].setItem(key, JSON.stringify(value)); } catch {}
};

async function getJson(url, timeout) {
	const abort = new AbortController();
	const timer = setTimeout(() => abort.abort(), timeout);
	try {
		const res = await fetch(url, { signal: abort.signal });
		if (!res.ok) throw new Error('HTTP ' + res.status);
		const data = await res.json();
		if (data && data.error) throw new Error('Bad response');
		return data;
	} finally {
		clearTimeout(timer);
	}
}

// Resolves to null for items that don't exist
const official = (path, timeout = 5e3) => getJson(OFFICIAL + path + '.json', timeout);

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function ago(seconds) {
	const mins = Math.max(0, Math.round(Date.now() / 60e3 - seconds / 60));
	if (mins < 1) return 'just now';
	if (mins < 60) return plural(mins, 'minute') + ' ago';
	if (mins < 60 * 24) return plural(Math.floor(mins / 60), 'hour') + ' ago';
	return plural(Math.floor(mins / 60 / 24), 'day') + ' ago';
}

function webUrl(url) {
	try {
		const u = new URL(url, HN);
		return /^https?:$/.test(u.protocol) ? u : null;
	} catch {
		return null;
	}
}

const isLocal = story => !story.url || /^item/i.test(story.url) || !webUrl(story.url);
const domain = story => isLocal(story) ? '' : webUrl(story.url).hostname.replace(/^www\./, '');

// Comment bodies arrive as HTML. Rebuild them from a short list of allowed tags.
const ALLOWED = new Set(['P', 'A', 'I', 'EM', 'B', 'STRONG', 'PRE', 'CODE', 'BR']);
function cleanHtml(html) {
	const copy = (from, to) => {
		for (const node of from.childNodes) {
			if (node.nodeType === Node.TEXT_NODE) {
				to.append(node.data);
			} else if (node.nodeType === Node.ELEMENT_NODE && !/^(SCRIPT|STYLE)$/.test(node.tagName)) {
				let target = to;
				if (ALLOWED.has(node.tagName)) {
					target = h(node.tagName);
					if (node.tagName === 'A') {
						const url = webUrl(node.getAttribute('href'));
						if (url) Object.assign(target, { href: url.href, target: '_blank', rel: 'noopener' });
					}
					to.append(target);
				}
				copy(node, target);
			}
		}
		return to;
	};
	const doc = new DOMParser().parseFromString(html || '', 'text/html');
	return copy(doc.body, h('div', { className: 'content' }));
}

// ---------- Story list ----------

// The list lives in sessionStorage so that coming back from an article
// restores every loaded page, even if the browser threw this page away.
// ids is the whole ranking; stories holds the details of the pages loaded so far.
let list = { ids: [], stories: [], page: 0, time: 0 };
let listRequest = 0; // newest request wins
let loading = false;
let appendedAt = 0;

function storyRow(story, i) {
	const local = isLocal(story);
	const meta = [story.user && `${plural(story.points || 0, 'point')} by ${story.user}`, ago(story.time)];
	return h('li', {},
		h('a', { className: 'story', href: local ? '#/item/' + story.id : webUrl(story.url).href },
			h('span', { className: 'muted' }, String(i + 1)),
			h('span', {},
				story.title,
				!local && h('span', { className: 'domain' }, domain(story)),
				h('span', { className: 'meta' }, meta.filter(Boolean).join(' · ')))),
		story.type !== 'job' && h('a', {
			className: 'comments-link',
			href: '#/item/' + story.id,
			ariaLabel: plural(story.comments_count || 0, 'comment'),
		}, h('span', {}, String(story.comments_count || 0))));
}

function setMore(text, disabled) {
	$('more').textContent = text;
	$('more').disabled = disabled;
	$('more').hidden = list.page > 0 && list.page * PAGE_SIZE >= list.ids.length;
}

async function fetchStory(id, timeout) {
	const item = await official('item/' + id, timeout);
	if (!item || item.deleted || item.dead) return null;
	const job = item.type === 'job';
	return {
		id: item.id,
		type: item.type,
		title: item.title,
		url: item.url,
		time: item.time,
		user: job ? null : item.by,
		points: item.score,
		comments_count: item.descendants || 0,
	};
}

function notice(text) {
	$('notice').textContent = text;
	$('notice').hidden = !text;
}

function showList(saved) {
	list = saved;
	$('stories').replaceChildren(...list.stories.map(storyRow));
}

async function loadPage(page) {
	const request = ++listRequest;
	const offline = load('localStorage', 'lite:offline');
	const timeout = page === 1 && offline ? TIMEOUT_IF_SAVED : TIMEOUT;
	loading = true;
	notice('');
	setMore('Loading…', true);
	try {
		const ids = page === 1 ? await official('topstories', timeout) : list.ids;
		const found = await Promise.all(ids.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE).map(id => fetchStory(id, timeout)));
		if (request !== listRequest) return;
		if (page === 1) {
			list = { ids, stories: [], page: 0, time: Date.now() };
			$('stories').replaceChildren();
		}
		const fresh = found.filter(Boolean);
		const start = list.stories.length;
		list.stories.push(...fresh);
		list.page = page;
		appendedAt = performance.now();
		$('stories').append(...fresh.map((s, i) => storyRow(s, start + i)));
		save('sessionStorage', 'lite:stories', list);
		save('localStorage', 'lite:offline', list);
		setMore('More…', false);
	} catch {
		if (request !== listRequest) return;
		if (page === 1 && !list.stories.length && offline) {
			showList(offline);
			if (route === '/') window.scrollTo(0, scrolls[route] || 0);
		}
		if (page === 1 && list.stories.length) {
			notice(`Couldn’t refresh. Showing stories from ${ago(list.time / 1000)}.`);
			setMore('More…', false);
		} else {
			setMore('Couldn’t load stories. Tap to try again.', false);
		}
	} finally {
		if (request === listRequest) loading = false;
	}
}

function initList() {
	const saved = load('sessionStorage', 'lite:stories');
	const nav = performance.getEntriesByType('navigation')[0];
	const cameBack = nav && nav.type === 'back_forward';
	if (saved && saved.stories.length && (cameBack || Date.now() - saved.time < LIST_MAX_AGE)) {
		showList(saved);
		setMore('More…', false);
	} else {
		loadPage(1);
	}
}

$('more').addEventListener('click', () => { if (!loading) loadPage(list.page + 1); });
// New stories appear right where More was. Drop the tail end of a double tap
// so that it can't open a story that just slid under the finger.
$('stories').addEventListener('click', e => {
	if (appendedAt && performance.now() - appendedAt < 500) e.preventDefault();
});
$('refresh').addEventListener('click', () => {
	window.scrollTo(0, 0);
	loadPage(1);
});

// ---------- Item ----------

const items = new Map(); // id -> { data, time }
let shownItem = null;

// Algolia returns a whole thread in one quick request, but oldest first. The
// official API knows the ranking, so use it to order the top-level comments.
async function fetchThread(id, timeout) {
	const [thread, item] = await Promise.all([
		getJson(ALGOLIA + id, timeout),
		official('item/' + id).catch(() => null), // only costs us the ranking
	]);
	const parts = await Promise.all(((item && item.parts) || []).map(part => official('item/' + part).catch(() => null)));
	const convert = c => ({
		id: c.id,
		user: c.author,
		time: c.created_at_i,
		content: c.text,
		deleted: !c.author,
		comments: (c.children || []).map(convert),
	});
	const { comments, ...story } = convert(thread);
	const expected = item ? item.descendants || 0 : 0;
	if (!comments.length && expected) throw new Error('Not indexed yet');
	if (item && item.kids) {
		const rank = new Map(item.kids.map((kid, i) => [kid, i]));
		const of = c => rank.has(c.id) ? rank.get(c.id) : Infinity;
		comments.sort((a, b) => of(a) < of(b) ? -1 : of(a) > of(b) ? 1 : 0);
	}
	return {
		...story,
		title: thread.title,
		url: thread.url,
		points: item ? item.score : thread.points,
		poll: parts.length ? parts.filter(Boolean).map(p => ({ item: p.text, points: p.score || 0 })) : null,
		comments_count: expected || countComments(comments),
		comments,
	};
}

// Threads you open are kept for reading offline. The Cache API has far more
// room than localStorage, but only exists on https and localhost.
const threadKey = id => new URL('saved-thread/' + id, location.href.split('#')[0]).href.replace(/\?.*/, '');

async function keepThread(id, entry) {
	try {
		const cache = await caches.open('threads');
		await cache.delete(threadKey(id)); // re-adding moves it to the end
		await cache.put(threadKey(id), new Response(JSON.stringify(entry)));
		const keys = await cache.keys();
		await Promise.all(keys.slice(0, -KEEP_THREADS).map(k => cache.delete(k)));
	} catch {}
}

async function keptThread(id) {
	try {
		return await (await (await caches.open('threads')).match(threadKey(id))).json();
	} catch {
		return null;
	}
}

const countComments = comments =>
	(comments || []).reduce((n, c) => n + 1 + countComments(c.comments), 0);

function commentMeta(comment, op) {
	const link = h('a', { href: HN + 'item?id=' + comment.id, target: '_blank', rel: 'noopener' }, ago(comment.time));
	const name = comment.deleted || !comment.user
		? h('span', {}, '[deleted]')
		: h('a', {
			className: 'user' + (comment.user === op ? ' op' : ''),
			href: HN + 'user?id=' + encodeURIComponent(comment.user), target: '_blank', rel: 'noopener',
		}, comment.user);
	return h('div', { className: 'meta' }, name, link, h('button', { className: 'toggle', ariaLabel: 'Open or close' }));
}

function setToggle(comment, open, hidden) {
	const button = comment.querySelector('.toggle');
	button.textContent = open ? '−' : '+' + hidden;
	button.ariaExpanded = String(open);
}

// A reply closes down to its name bar, along with everything under it
function replyNode(comment, op) {
	const node = h('div', { className: 'comment' },
		commentMeta(comment, op),
		!comment.deleted && cleanHtml(comment.content),
		(comment.comments || []).map(c => replyNode(c, op)));
	setToggle(node, true);
	return node;
}

// A top-level comment always shows its text; only its replies open and close
function threadNode(comment, op, open) {
	const count = countComments(comment.comments);
	const replies = count > 0 && h('details', { open },
		h('summary', {}, count === 1 ? '1 reply' : count + ' replies'),
		comment.comments.map(c => replyNode(c, op)));
	const node = h('div', { className: 'comment' },
		commentMeta(comment, op), !comment.deleted && cleanHtml(comment.content), replies);
	if (replies) {
		setToggle(node, open, count);
		replies.addEventListener('toggle', () => setToggle(node, replies.open, count));
	} else {
		node.querySelector('.toggle').style.visibility = 'hidden';
	}
	return node;
}

function toggleComment(comment) {
	const replies = comment.querySelector(':scope > details');
	let closedTo; // what should stay in view after closing
	let top = $('view-item').querySelector('header').offsetHeight;
	if (replies) {
		replies.open = !replies.open;
		if (!replies.open) closedTo = replies;
		top += comment.querySelector('.meta').offsetHeight; // its pinned bar
	} else if (!comment.parentNode.matches('.comments')) {
		const open = !comment.classList.toggle('closed');
		setToggle(comment, open, 1 + comment.querySelectorAll('.comment').length);
		if (!open) closedTo = comment;
		top += comment.closest('.comments > .comment').querySelector('.meta').offsetHeight;
	}
	// If that was scrolled off the top, bring it back so you carry on from there
	const above = closedTo ? closedTo.getBoundingClientRect().top - top : 0;
	if (above < 0) window.scrollBy(0, above);
}

$('item').addEventListener('click', e => {
	const comment = e.target.closest('.comment');
	if (!comment || e.target.closest('a, summary')) return;
	if (!e.target.closest('.meta') && String(getSelection())) return; // selecting text, not tapping
	toggleComment(comment);
});

function pollNode(poll) {
	const max = Math.max(1, ...poll.map(p => p.points));
	return h('ul', { className: 'poll' }, poll.map(p => h('li', {},
		`${p.item} `, h('span', { className: 'muted' }, plural(p.points, 'point')),
		h('meter', { max, value: p.points }))));
}

function renderItem(id, story, commentsNode) {
	const title = story ? story.title || '' : '';
	$('item-heading').textContent = title;
	document.title = title ? title + ' – HackerWeb' : 'HackerWeb';
	const hnUrl = HN + 'item?id=' + id;
	const link = { target: '_blank', rel: 'noopener' };
	$('item').replaceChildren(
		h('div', { className: 'post' },
			story && h('h2', {}, h('a', { href: isLocal(story) ? hnUrl : webUrl(story.url).href, ...link }, title)),
			story && h('div', { className: 'domain' }, domain(story)),
			h('div', { className: 'meta' },
				story && [
					story.user && `${plural(story.points || 0, 'point')} by ${story.user}`,
					ago(story.time),
					story.comments_count ? plural(story.comments_count, 'comment') : null,
				].filter(Boolean).join(' · ') + ' · ',
				h('a', { href: hnUrl, ...link }, 'View on HN')),
			story && story.content && cleanHtml(story.content),
			story && story.poll && pollNode(story.poll)),
		commentsNode);
}

async function showItem(id) {
	const cached = items.get(id);
	const fresh = cached && Date.now() - cached.time < ITEM_MAX_AGE;
	if (shownItem === id && fresh) {
		document.title = cached.data.title + ' – HackerWeb';
		return; // still in the page, with its folds as you left them
	}
	shownItem = id;
	let entry = cached;
	let savedAt = 0; // set when falling back to a saved copy
	if (!fresh) {
		const known = list.stories.find(s => String(s.id) === id);
		renderItem(id, known, h('div', { className: 'status' }, 'Loading…'));
		const kept = await keptThread(id);
		try {
			entry = { data: await fetchThread(id, kept ? TIMEOUT_IF_SAVED : TIMEOUT), time: Date.now() };
			items.set(id, entry);
			keepThread(id, entry);
		} catch {
			entry = kept;
			savedAt = kept ? kept.time : 0;
		}
		if (shownItem !== id) return; // moved on to another story meanwhile
		if (!entry) {
			shownItem = null;
			renderItem(id, known, h('div', { className: 'status' }, 'Couldn’t load comments.',
				h('button', { onclick: () => showItem(id) }, 'Try again')));
			return;
		}
	}
	const story = entry.data;
	const comments = story.comments || [];
	const fold = countComments(comments) > COLLAPSE_ABOVE;
	renderItem(id, story, comments.length
		? h('div', { className: 'comments' }, comments.map(c => threadNode(c, story.user, !fold)))
		: h('div', { className: 'status' }, 'No comments.'));
	if (savedAt) {
		$('item').prepend(h('p', { className: 'notice' }, `Couldn’t connect. Showing the copy saved ${ago(savedAt / 1000)}.`));
	}
	if (route !== '/item/' + id) document.title = 'HackerWeb'; // loaded after leaving
	else if (!fresh && window.scrollY === 0) window.scrollTo(0, scrolls[route] || 0);
}

// ---------- Routing ----------

// Plain hash links and native scrolling. The only extra is remembering
// the scroll position of each route.
history.scrollRestoration = 'manual';
const scrolls = load('sessionStorage', 'lite:scrolls') || {};
let route = null;

function saveScroll() {
	if (route) scrolls[route] = window.scrollY;
	save('sessionStorage', 'lite:scrolls', scrolls);
}

function navigate() {
	const path = location.hash.slice(1) || '/';
	if (path === route) return;
	const item = path.match(/^\/item\/(\d+)$/);
	if (!item && path !== '/' && path !== '/about') {
		location.replace('#/');
		return;
	}
	saveScroll();
	// Lets the back link use real history, so swiping back keeps making sense
	if (route === '/' && !history.state) history.replaceState({ fromHome: true }, '');
	route = path;

	$('view-home').hidden = path !== '/';
	$('view-about').hidden = path !== '/about';
	$('view-item').hidden = !item;
	document.title = path === '/about' ? 'About – HackerWeb' : 'HackerWeb';
	if (item) showItem(item[1]);
	window.scrollTo(0, scrolls[path] || 0);
}

document.addEventListener('click', e => {
	if (e.target.closest('a.back') && history.state && history.state.fromHome) {
		e.preventDefault();
		history.back();
	}
});
window.addEventListener('hashchange', navigate);
window.addEventListener('pagehide', saveScroll);
// Coming back from an article: iOS puts the page at the top, so scroll again once shown
window.addEventListener('pageshow', () => {
	const y = scrolls[route] || 0;
	requestAnimationFrame(() => window.scrollTo(0, y));
});
document.addEventListener('visibilitychange', () => { if (document.hidden) saveScroll(); });

// ---------- Appearance ----------

const darkQuery = matchMedia('(prefers-color-scheme: dark)');
const themeMetas = [...document.querySelectorAll('meta[name=theme-color]')];
function applyTheme() {
	const theme = load('localStorage', 'lite:theme') || 'auto';
	const dark = theme === 'dark' || (theme === 'auto' && darkQuery.matches);
	document.documentElement.dataset.theme = dark ? 'dark' : 'light';
	themeMetas.forEach(m => { m.content = dark ? '#2c2c2e' : '#f8f8f8'; });
	$('appearance').querySelector(`[value=${theme}]`).checked = true;
}
$('appearance').addEventListener('change', e => {
	save('localStorage', 'lite:theme', e.target.value);
	applyTheme();
});
darkQuery.addEventListener('change', applyTheme);

applyTheme();
initList();
navigate();

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
