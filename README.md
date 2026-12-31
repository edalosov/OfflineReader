# Offline Reader

Paste a link and the article's text and pictures are saved, so you can read it later with no connection.

- Works in any browser and can be installed as an app on a phone or computer
- Lets you edit anything after saving: title, author, link, summary and the text itself
- Shows who wrote each article next to its title
- Saves YouTube videos as something to read: thumbnail, description, chapters and transcript
- Sorts articles by theme (art, productivity, technology…) from their text. You can change any of them or add your own
- Shows which articles are unread; you mark them read or unread yourself
- Highlights quotes, and adds them to a Notion page if you connect one
- Keeps your place, searches the full text, and archives what you've read
- Syncs between devices; anything you do offline is sent when you reconnect
- Runs on Vercel, or entirely on your own computer

## Run it on your computer

Needs [Node.js](https://nodejs.org) 20 or newer.

```bash
npm install
```

```bash
npm start
```

Open <http://localhost:3000>. Without a password only this computer can open it.
Articles you've saved stay readable in that browser even when the server is stopped. The library is the `data` folder.

The `Dockerfile` runs the same thing on any host with a permanent disk; set `APP_PASSWORD` there.

## Put it on Vercel

This gives you an https address that works on your phone and computer.

1. On [vercel.com/new](https://vercel.com/new), import this repository. Leave the build settings as they are and deploy.
2. In the new project, open **Storage**, create a **Neon** (Postgres) database on the free plan, and connect it to the
   project. Keep the variable name `DATABASE_URL`: don't add a custom prefix.
3. Open **Deployments** and redeploy the latest one, so it picks up the database.

There is no password unless you want one: add an `APP_PASSWORD` environment variable and redeploy. Without it, anyone
who has the address can read, add and delete articles, so keep the address to yourself.

The app creates its own tables. If a step is missing, it says which one at the top of the page.

Open the address on the phone and choose **Add to Home Screen**. On Android, the app then appears in the
Share menu. On a computer, use the **Save to Reader** bookmark at the bottom of the library. It sends the page as
your browser shows it, so it also saves pages that fail from a link: ones built by scripts, that need your login, or
that turn servers away.

If neither works, or on a phone, copy the article in your browser and choose **Paste an article's text instead**. Headings,
links and pictures are kept.

## YouTube

Paste a video's link to save its title, channel, thumbnail, description and chapters. The video itself isn't downloaded.

YouTube doesn't give transcripts to servers, so that part comes from your browser. On a computer, drag **Save to Reader**
from the bottom of the library to your bookmarks bar and click it on the video's page. Or open the saved video in the
app and paste the text from YouTube's **Show transcript** panel.

## Highlights and Notion

Select text in an article and choose **Highlight**. Tap a highlight to remove it. All of an article's highlights are
listed at its end. They can also be added to a Notion page. Each article there gets its title and the year it was written, a card linking to
it, its quotes, and a line that separates it from the next one. To set that up:

1. In Notion's [developer portal](https://www.notion.so/my-integrations), create a new connection with an **API token**,
   and let it read, insert and update content. Copy its token.
2. Open the Notion page for your quotes, then **•••** → **Connections** → **Add connection**, and pick it.
3. In the Vercel project's **Settings → Environment Variables**, add `NOTION_TOKEN` (the token) and `NOTION_PAGE` (the
   page's link), then redeploy.

The year is found on the article's page; choose **Edit** before the first highlight if it's missing or wrong. Removing a
highlight removes its quote from Notion. Deleting an article leaves its quotes there. Without a password,
anyone who has the app's address can add quotes to that page too; they can't read it.

## Settings

| Variable | Meaning |
| --- | --- |
| `APP_PASSWORD` | Optional on Vercel. Required to reach a copy on your own computer from other devices. Changing it signs every device out. |
| `DATABASE_URL` | Postgres database to keep the library in. Required on Vercel; without it, files are used. |
| `NOTION_TOKEN`, `NOTION_PAGE` | Optional: the Notion page that highlights are added to. |
| `DATA_DIR` | Where the library is kept. Default `./data`. Back up this folder. |
| `PORT`, `HOST` | Default port 3000; all addresses with a password, this computer only without. |
| `ALLOW_PRIVATE_NETWORK` | Set to `1` to allow saving pages from your own network. |

## What it can't save

The video itself on YouTube and other sites. From a link alone, it also can't save pages behind a login, pages that only
appear after scripts run, and sites that refuse hosting services such as Vercel: use the bookmark for those. A failed link stays in the list
with the reason. PDFs are saved as files.

## Tests

```bash
npm test
```

Needs Playwright with Chromium. With `DATABASE_URL` set, it tests Postgres and wipes the app's tables in that database.
