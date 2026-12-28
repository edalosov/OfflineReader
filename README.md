# Offline Reader

Paste a link and the article's text and pictures are saved, so you can read it later with no connection.

- Works in any browser and can be installed as an app on a phone or computer
- Keeps your place, searches the full text, and archives what you've read
- Syncs between devices; anything you do offline is sent when you reconnect
- Your library is a plain folder on your own machine. No accounts or outside services

## Run it on your computer

Needs [Node.js](https://nodejs.org) 20 or newer.

```bash
npm install
```

```bash
npm start
```

Open <http://localhost:3000>. Without a password only this computer can open it.
Articles you've saved stay readable in that browser even when the server is stopped.

## Use it on your phone too

Phones only allow offline apps on **https** addresses, so the app needs one, plus a password:

- **Your own computer, with [Tailscale](https://tailscale.com):** install it on both devices, start the app with a
  password, then run `tailscale serve 3000`. It gives you a private https address.
- **A host:** any service that runs Node or the included `Dockerfile` **and has a persistent disk**. Set
  `APP_PASSWORD`, and set `DATA_DIR` to the disk's folder. Without a persistent disk the server's copy is lost on
  every restart; your devices keep theirs and upload them again when they next connect.

```bash
APP_PASSWORD='a long password' npm start
```

Open the address on the phone, sign in, and choose **Add to Home Screen**. On Android, the app then appears in the
Share menu. On a computer, a bookmark with this address saves the page you're on (put in your own address):

```
javascript:location='https://YOUR-ADDRESS/?url='+encodeURIComponent(location.href)
```

## Settings

| Variable | Meaning |
| --- | --- |
| `APP_PASSWORD` | Required for access from other devices. Changing it signs every device out. |
| `DATA_DIR` | Where the library is kept. Default `./data`. Back up this folder. |
| `PORT`, `HOST` | Default port 3000; all addresses with a password, this computer only without. |
| `ALLOW_PRIVATE_NETWORK` | Set to `1` to allow saving pages from your own network. |

## What it can't save

Pages behind a login or paywall, pages that only appear after scripts run, and video. A failed link stays in the list
with the reason. PDFs are saved as files.

## Tests

```bash
npm test
```

Needs Playwright with Chromium.
