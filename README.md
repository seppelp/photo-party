# 🎉 Photo Party

**Self-hosted photo sharing for weddings, birthdays and parties** – guests share their photos on a password-protected page per party, play **photo tasks** with tasks, and everything appears live in a **slideshow** on the big screen. No app, no guest accounts, your own server.

🇩🇪 [Deutsche Version](README.de.md) · ☕ [Support the project via PayPal](https://paypal.me/sprinz)

> The user interface is currently **German only**. The code and this documentation are bilingual.

## Features

**For guests**
- One easy-to-type subdomain per party (`lisa-tim.party.example.com`) with a password; the QR code on the table cards already contains it – scan, enter your name, done
- **Photo tasks:** each guest sees 3–5 tasks (configurable). Complete one with a photo to earn points and get a new one right away. Swap single tasks or reshuffle all of them. Tasks marked *only once* disappear for everybody as soon as someone completes them; later photos for them are still accepted, but only the first one scores. Guests can add their own tasks. **Record tasks** (oldest guest, longest marriage, furthest journey …): guests enter a value, the best value holds the record and the points – beating it is always allowed. Leaderboard with podium. **“Photo with …”:** a separate section shows each guest a configurable number of names of other logged-in guests – no swapping, rarely photographed people first. Each pair counts once and earns both of them points; once two guests have a photo together, neither is suggested to the other again. If several guests report someone as “gone”, that person drops out of all lists – until they are active again. Per party you choose whether guests land on the tasks or on “share photos”.
- **Flash challenges:** start a task for everyone live from the admin (“Everyone in sunglasses!”, duration and bonus points configurable). It shows up instantly as a banner with countdown for all guests and big in the slideshow; each guest earns the bonus once.
- **Table teams:** guests pick their table when joining (or later in the menu); besides the individual ranking there is a table ranking – also in the slideshow.
- **Greetings to the hosts:** guests write a greeting, optionally with a photo. Greetings appear live in the slideshow between photos and turn into a printable guest book (or PDF) in the admin.
- **Videos** (optional, per party): guests upload videos of any length next to photos, in resumable parts. The location is removed, the recording date stays; videos that not every browser can play (iPhone HEVC, HDR, 4K) also get an H.264 version in the background, the original stays available for download. A storage limit per party (default 100 GB) covers all videos. Muted in the slideshow, up to 30 seconds each. Needs `ffmpeg` (included in the Docker image; otherwise set `FFMPEG_PATH`).
- **Selfies:** when joining or later via the profile, everyone can optionally take a selfie – it becomes their avatar, e.g. on the “Photo with …” cards and in the leaderboard.
- **Everything optional:** photo tasks, records, “Photo with …”, flash challenges, leaderboard, table teams and greetings can be switched on and off per party.
- **3D-printable QR code:** 3MF with a plate and the code (plus label) as two parts. Default: *flush* – the code sits level in the first 2 layers and the bottom is the display side (for multi-colour systems such as AMS). Alternatively *raised* with exactly one colour change for any printer. The admin shows a preview and dimensions.
- **Bulk upload:** select hundreds of photos at once. Upload queue with progress, 2 in parallel, automatic retry when the network drops, duplicate detection (SHA-256), screen stays on. Task photos are cached in the browser (IndexedDB) and survive a reload.
- Photos are resized in the browser (default 3000 px, ~1–2 MB). The server strips **all metadata incl. GPS** and creates preview sizes.
- Optional **comment** per photo (editable later)
- Gallery with filters **All · Tasks · Shared · Photo booth · Mine**, full-screen view with swipe, download, delete your own photos, live updates
- **Live slideshow** for projector/TV with QR code, password and top 5 leaderboard; new photos are shown first. Works without a guest name: via a secret slideshow link from the admin or just the party password – and can then only display.

**For you (admin)**
- Any number of parties at the same time, each with its own texts, colors, font, cover image and password
- Settings per party: who sees what (all photos / only own), approval before publishing, downloads allowed, upload deadline, number of tasks, slideshow speed
- **Task library** with pools (wedding, party, birthday, company party – 70+ tasks included), copied into a party when you create it
- Moderation (approve, hide, delete), block guests, ZIP download of all photos (streamed, ZIP64)
- **Printable table cards** (4× A6 on A4) and a poster (A4) with QR code
- **Host accounts per party** (e.g. for the couple): they only see their own party and can moderate, edit tasks/texts/design and download the ZIP – but not change the address or guest password
- **Photo booth sync:** if your photo booth already uploads to a web gallery (e.g. [Photobooth](https://photoboothproject.github.io/) via FTP), Photo Party imports new pictures every minute – no second upload from the booth. Alternatively the booth can POST directly to the API.

- **Modern UI with dark mode** (light/dark/auto) for guests and admin; party colors are adjusted automatically per mode so everything stays readable

## Tech

Node.js 24 (TypeScript, run directly – no build step), built-in `node:sqlite`, [sharp](https://sharp.pixelplumbing.com/) for images, [qrcode](https://github.com/soldair/node-qrcode). Plain HTML/CSS/JS in the browser, no framework. One container, one SQLite file plus image folders.

```
src/        server (routing, database, tasks, images, photo booth sync, ZIP)
web/guest/  guest pages and slideshow
web/admin/  admin pages and printable cards
deploy/     Docker Compose and Caddy example
test/       unit tests (node --test)
```

## Run locally

```bash
npm install
npm run dev                                   # http://party.localhost:8097
DATA_DIR=./data node src/cli.ts add admin     # create an admin account
npm test
```

`*.localhost` resolves to 127.0.0.1 in modern browsers, so `http://my-party.party.localhost:8097` works out of the box.

## Deployment (Docker + Caddy)

Requirements: a server with Docker, a reverse proxy with automatic TLS (the example uses [Caddy](https://caddyserver.com/)) and a domain where you can create a wildcard record.

1. **DNS:** `A party.example.com → <server IP>` and `A *.party.example.com → <server IP>`.
2. **Code and settings:**
   ```bash
   git clone https://github.com/seppelp/photo-party.git /srv/photo-party
   cd /srv/photo-party/deploy
   cp .env.example .env          # set BASE_DOMAIN, DATA_PATH, PROXY_NETWORK …
   sudo install -d -o 1000 -g 1000 /srv/data/photo-party
   docker compose up -d --build
   ```
3. **Caddy:** add the blocks from [`deploy/Caddyfile.example`](deploy/Caddyfile.example). Certificates for party subdomains are requested *on demand* at the first visit; Caddy asks the app (`/caddy-ask`) first, so only existing, active parties get one.
4. **Admin account:** `docker exec -it party node src/cli.ts add admin`
5. Open `https://party.example.com`, create your first party.

**Update:** `git pull && docker compose up -d --build` (in `deploy/`).

### Configuration (`deploy/.env`)

| Variable | Default | Meaning |
|---|---|---|
| `BASE_DOMAIN` | – (required) | Admin domain; parties live at `<slug>.<BASE_DOMAIN>` |
| `DATA_PATH` | `./data` | Host folder for database and images (owner uid 1000) |
| `PROXY_NETWORK` | `proxy` | External Docker network of your reverse proxy |
| `BOX_GALLERY_HOSTS` | empty (off) | Comma-separated hosts allowed for photo booth gallery sync (https only) |
| `BOX_SYNC_SECONDS` | `60` | Sync interval for photo booth galleries |
| `DB_SNAPSHOT_MINUTES` | `60` | Consistent database copy to `backup/party.db` every N minutes (0 = off) |
| `PROCESS_SLOTS` | `3` | Images processed in parallel (≈250 MB RAM each at worst) |
| `MEM_LIMIT` | `1g` | Container memory limit |
| `TZ` | `Europe/Berlin` | Time zone (used for photo booth file names) |

### Photo booth sync

Enter the gallery link of the booth in the party settings (*Design & Einstellungen → Fotos & Galerie*). The app reads that page every minute, takes every image linked under `<gallery>/images/`, and imports new ones as *photo booth* photos (max. 40 per run). File names already seen are remembered, so deleted photos do not come back. File names like `20261220_213015.jpg` (Photobooth default) are used as capture time.

Direct upload instead: `POST https://<slug>.<BASE_DOMAIN>/api/box/upload` with `Authorization: Bearer <token>` and the image as body (token in the party overview).

## Data, backup, privacy

- Everything lives in `DATA_PATH`: `party.db` (SQLite, WAL) and `events/<id>/{full,preview,thumb}/`. Back up the folder: the app writes a consistent copy of the database to `backup/party.db` every hour (`DB_SNAPSHOT_MINUTES`) – back up that file plus `events/`, not the live `party.db`/WAL.
- Originals keep only the capture date and camera; all other metadata is removed. The location (GPS) is kept only if the party enables it and only for photos taken within 1 km of the venue – photos from home or holidays lose it. Previews and thumbnails carry no metadata. Guest names are whatever guests type in. Deleting a party removes all its photos and data.
- Guest passwords are stored in plain text on purpose (they are printed on the table cards); admin and host passwords are hashed with scrypt. Login attempts are rate limited, write requests are CSRF protected.

## License

Photo Party is **free for private and noncommercial use** under the [PolyForm Noncommercial License 1.0.0](LICENSE): your own wedding, birthday or club party, trying it out, building on it as a hobby. Anyone who passes it on, changed or unchanged, must include the [NOTICE](NOTICE) file and the credit to the author:

> Photo Party – © 2026 Sebastian Prinz – https://github.com/seppelp/photo-party

**Commercial use needs a paid license.** That includes running Photo Party as a paid service, using it in a business (photo booth rental, event agency, photographer, venue) or selling it. Write to [s.github@lahntal.net](mailto:s.github@lahntal.net) and we will find a fair fee.

## Support

Private use is free. If Photo Party made your party better, I'm happy about a coffee via **[PayPal (paypal.me/sprinz)](https://paypal.me/sprinz)** ☕ – thank you!

Bugs and ideas: [GitHub Issues](https://github.com/seppelp/photo-party/issues).
