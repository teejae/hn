# HackerWeb Lite

A small, readable Hacker News client. Plain HTML, CSS and JavaScript: no build
step, no dependencies and no server code.

## Run

```
python3 -m http.server 8000
```

Then open <http://localhost:8000>. To deploy, put these files on any static host.

## Data

- Stories, ranking and polls: [official Hacker News API](https://github.com/HackerNews/API)
- Comments: [Algolia HN Search API](https://hn.algolia.com/api), which returns a
  whole thread in one request. Top-level comments are put in Hacker News's order.

Algolia leaves out replies under flagged or deleted comments.

## Offline

`sw.js` keeps the app's own files, so it opens without a connection (https or
localhost only). `app.js` keeps the last story list and the 200 comment threads
opened most recently. Linked articles are not saved.

## Credits

A from-scratch rewrite of [HackerWeb](https://github.com/cheeaun/hackerweb) by
Lim Chee Aun ([MIT](http://cheeaun.mit-license.org/)). The design and icons come
from the original. Not affiliated with Hacker News or Y Combinator.
