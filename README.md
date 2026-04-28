# X Stats Collector

Local-only web app for collecting public X post metrics from specified usernames and exporting the on-screen results to CSV.

## Requirements

- Node.js 18 or newer.
- An X API bearer token with access to the search or timeline endpoints you plan to use.

## Quick Start

Clone the repository and enter the app directory:

```powershell
git clone https://github.com/SyedShad/X-Stats-Collector.git
cd X-Stats-Collector
```

Start the local server:

```powershell
npm start
```

Open:

```text
http://127.0.0.1:4317
```

You can change the port with `PORT`:

```powershell
$env:PORT = "4321"
npm start
```

No build step or database is required. The app is a small local Node.js server that serves static files from `public/` and calls the X API from your machine.

## Token Handling

Paste the bearer token into the app for a single run, or set it before starting the server:

```powershell
$env:X_BEARER_TOKEN = "YOUR_TOKEN_VALUE_ONLY"
```

The app does not write the token to disk, localStorage, URLs, logs, or CSV exports.

## Usage

- Enter one or more usernames, separated by commas or new lines.
- Enter at least one match criterion: words to match, a mention to match, or quote-source accounts.
- Keep `Accurate timeline scan for long posts/articles` checked when you need to catch terms that appear deep inside long posts.
- Quote-source matching is optional because it uses extra API requests. Enable it only when you need to include quote posts from specific source accounts.
- Use `Recent search` for roughly the last 7 days.
- Use `Full archive` only if your X API plan supports it.
- Keep `Max pages per query` at `1` for low API usage; raise it only when you need deeper pagination.
- Keep `Exclude replies/comments` checked to search only original posts and article-style long posts.
- Click `Export CSV` after results appear.

## What Gets Exported

CSV exports include the matched username, post URL, post text, creation time, public metrics returned by the X API, quote-source details when enabled, the match reason, and the post ID.

## API Access Notes

X API access varies by plan. Recent search usually covers roughly the last 7 days, while full-archive search requires a plan that includes archive access. Rate limits also vary by endpoint and plan, so larger username lists or deeper pagination can take longer or hit rate limits sooner.

## Privacy Notes

This app is intended to run on your own machine. It serves the UI on `127.0.0.1`, sends requests directly from the local server to X, and keeps collected results in memory until you export them.

Do not commit bearer tokens, exported CSV files, spreadsheets, or local output folders to a public repository.
