# RSSuperx

A dark, signal-clean RSS inbox that lives in your Chrome toolbar. New items show up as a badge number, clicking an item opens it and clears it, and nothing you have already seen ever comes back.

No accounts. No servers. No analytics. Everything is stored locally in your browser.

## Features

- **Live unread badge** with a generated toolbar icon that shifts from graphite to a full-colour signal gradient when new items arrive.
- **Click-to-clear inbox** — opening an item marks it read and removes it from the list instantly.
- **Seen memory** — dismissed and cleared items are remembered per feed, so old posts never resurface.
- **Preview drawer** — read the feed summary, copy the link, or dismiss without leaving the popup.
- **Undo** — dismiss all, remove feed, import and reset are all reversible for 10 seconds.
- **Feed health** — green / red / grey status dots with the exact error and last-checked time on hover.
- **Auto naming** — leave the name blank and the feed's own title is used; rename any feed inline.
- **Search, filter and sort** — by text, by feed, newest / oldest / by feed / A–Z. Your view is remembered.
- **Conditional requests** — ETag and Last-Modified support means unchanged feeds cost almost no bandwidth.
- **Four themes** — Midnight, Graphite, Daylight and Terminal, plus a compact density mode.
- **Adjustable polling** — 1, 5, 15, 30 or 60 minutes, applied immediately.
- **Backups** — export/import a JSON file containing feeds, seen history and settings.

## Install

1. Download this repository (**Code → Download ZIP**) and extract it to a permanent folder.
2. Open `chrome://extensions`.
3. Enable **Developer mode** (top right).
4. Click **Load unpacked** and select the folder containing `manifest.json`.
5. Pin RSSuperx from the puzzle-piece menu.

The toolbar icon is drawn at runtime, so the extension works immediately with no image assets.

## Usage

**Add a feed** — open the **Feeds** tab, paste a direct RSS/Atom URL, optionally name it, press **Add**. Existing items are marked as seen, so only future posts notify you.

**Read** — the **Inbox** tab lists unread items. Click a title to open and clear it. Use `i` to preview, `×` to dismiss without opening.

**Tune** — the **Settings** tab holds theme, density, polling interval, tab behaviour, confirmations, labels, timestamps, library stats and data tools.

**Keyboard** — `/` jumps to search, `Esc` closes the drawer or toast.

## Icon assets

Open `icons.html` in a browser to launch the Icon Studio: a live mark with palette, gradient angle, corner radius, glyph scale, arc thickness, dot radius, glow, rotation, sheen, arc count, background, grain and 16 px simplification — all applied instantly, with reset, randomize and PNG export at 16 / 32 / 48 / 128 / 512.

To use static PNGs as well, create `icons/`, drop the four exported files in, and merge the copied snippet into `manifest.json`.

## Files

| File | Purpose |
| --- | --- |
| `manifest.json` | Manifest V3 declaration |
| `background.js` | Polling, parsing, seen memory, badge and runtime icon |
| `popup.html` | Popup structure and theme system |
| `popup.js` | Inbox, feeds, settings, undo, backups |
| `icons.html` / `icons.js` | Optional Icon Studio and PNG export |

## Permissions

- `storage` — feeds, items, seen history and settings, locally.
- `alarms` — wakes the worker on your chosen interval.
- `<all_urls>` — required to fetch feeds from any site you subscribe to.

## Troubleshooting

**A feed shows a red dot** — hover it. `HTTP 404` means the URL moved, `Not an RSS/Atom feed` means you pasted a page instead of a feed, `Timed out` or `Could not fetch feed` usually means the site is blocking or offline.

**Nothing new appears** — check the interval in Settings and press the refresh button in the header for an immediate pass.

**Lost your library after moving the folder** — unpacked extension storage is tied to the extension ID. Export a backup before moving, then import it afterwards.
