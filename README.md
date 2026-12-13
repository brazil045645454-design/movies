# DirectLink Player

A tiny Stremio addon. Paste a direct video URL into a web page, and it plays in Stremio. Change the URL any time without reinstalling anything.

Use it only with videos you own or are authorized to access.

## What it supports

`.mkv`, `.mp4`, `.avi`, `.m3u8`, any direct HTTP/HTTPS video URL, Cloudflare R2 signed URLs and AWS S3 presigned URLs. The URL is stored and returned exactly as you paste it, including query parameters and signatures.

## Setup

You need Node.js 18 or newer (https://nodejs.org).

1. **Install dependencies**
   ```bash
   cd directlink-player
   npm install
   ```
2. **Start the server**
   ```bash
   npm start
   ```
3. **Open the config page:** http://localhost:7000
4. **Paste your video URL** (and optionally a title), then click **Save / Update Link**.
5. **Install the addon in Stremio.** Click **Install in Stremio** on the page, or in Stremio go to Addons, paste `http://localhost:7000/manifest.json` into the search box and install.
6. **Play it.** Click **Play in Stremio** on the page, or open Stremio, go to Discover, Movies, find the **DirectLink Player** catalog, open the title and pick the **Direct Link** stream.

## Changing the video

Open the config page, paste a new URL, click Save. That's it. No restart, no reinstall. If the new title doesn't show up in Stremio right away, restart Stremio or reopen the page. Stremio caches aggressively on some platforms.

## Things to know

- **Stremio and the server must reach each other.** `localhost` only works when Stremio runs on the same computer. For a phone or TV on the same Wi-Fi, use your computer's LAN IP (for example `http://192.168.1.20:7000/manifest.json`). Stremio on phones may refuse plain `http` addons from non-local addresses; if so, host it behind HTTPS.
- **Expired signed URLs.** For S3/R2 presigned links the addon reads the expiry from the URL. If it has expired, it returns no stream (the page status turns yellow). Generate a new link and save it.
- **`.mkv` and `.avi`** work in the Stremio desktop and mobile apps. Stremio Web can't play them, so the addon marks them as not web-ready.
- **The addon's stream URL is not secret.** Anyone who can reach your server can fetch the manifest and stream endpoint, and the stream response contains your video URL. Don't expose the server to the internet with a sensitive link saved. Presigned links with a short expiry are the safest option.
- **Protect the config page** if the server is reachable from the internet. Start it with a token:
  ```bash
  ADMIN_TOKEN=pick-a-long-random-string npm start
  ```
  The page then asks for the token before it will save anything. (This protects changes only, not the stream endpoint, see the previous point.)
- **Privacy.** The server never logs the video URL, and the status endpoint only reveals its host name.

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `7000` | Port to listen on |
| `HOST` | `0.0.0.0` | Set `127.0.0.1` to accept local connections only |
| `ADMIN_TOKEN` | none | If set, required to save or clear the link |
| `CONFIG_PATH` | `./config.json` | Where the URL is stored |

On hosts with a temporary filesystem (Render free tier, Hugging Face Spaces) `config.json` is wiped on every restart or redeploy, so you'd re-enter the URL.

## Files

- `server.js`: addon handlers (manifest, catalog, meta, stream) plus the config API
- `public/index.html`: the config page
- `config.json`: the saved URL and title (git-ignored so signed URLs don't get committed)
- `test.js`: `npm test` starts a throwaway server and checks every endpoint

## Endpoints

| Path | Purpose |
|---|---|
| `/manifest.json` | Addon manifest |
| `/catalog/movie/directlink_catalog.json` | Discover entry (empty until a URL is saved) |
| `/meta/movie/directlink_main.json` | Title metadata |
| `/stream/movie/directlink_main.json` | The direct link |
| `GET /api/status` | Config state (host only, never the full URL) |
| `POST /api/config` | Save `{ "videoUrl": "...", "title": "..." }` |
| `DELETE /api/config` | Clear the link |
