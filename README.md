# Panel

Panel is a free, local-first manga discovery and creator-publishing app. It uses React and TypeScript in the browser, an Express API, and SQLite for local persistence. It makes no calls to paid hosted services.

## Run locally

Requirements: Node.js 20 or newer and npm.

```powershell
npm install
npm run dev
```

Open the Vite URL printed in the terminal (normally `http://127.0.0.1:5173`). The API runs locally on port `4000`. The first run creates a `data` folder, a SQLite database, and six original sample stories.

To create and run a production build locally:

```powershell
npm run build
npm start
```

The production server is available at `http://127.0.0.1:4000`.

## Included

- Searchable, genre-filtered catalog and series pages
- Reader with chapter navigation and saved page progress
- Reader and creator accounts with password hashing and server-side sessions
- Personal library and genre-based recommendations
- Creator tools for publishing series and chapters, including local JPEG, PNG, and WebP page uploads
- SQLite data stored in `data/panel.sqlite`; uploaded images stored in `data/media`

Accounts, sample content, and uploaded files are local to this installation. Back up `data` to preserve them. Set `DATABASE_PATH` or `PORT` to change the local database location or server port.

## Current boundaries

This is a self-hostable MVP foundation, not a public production deployment. It has no hosting, payment, email verification, password recovery, moderation workflow, or remote object storage. Do not expose it directly to the public internet as-is; before deployment, add operational controls such as rate limiting, account recovery, moderation/reporting, backups, and a production database and media store. Upload only work you own or have the right to publish.
