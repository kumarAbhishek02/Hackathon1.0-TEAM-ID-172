# Hackathon1.0

## Leafline

Leafline is an Angular app for one-to-one messaging. Create an account, find another member by name or username, and start a conversation. The app updates conversations automatically while the page is visible. It uses SQLite by default for local development and PostgreSQL for hosted deployments.

### Run locally

Use Node.js 24.2 or later in the Node.js 24 line, with npm.

```sh
npm ci
npm start
```

Open [http://127.0.0.1:3000](http://127.0.0.1:3000). The app opens a sample inbox before sign-in. To try direct messaging, create one account in your normal browser window and another in a private window, then use **People** to find the other account.

### Develop

Run `npm run server` in one terminal and `npm run dev` in another. Open [http://localhost:4200](http://localhost:4200). The Angular dev server proxies API requests to port 3000.

The server stores accounts and messages in `data/leafline.sqlite` by default. Set `DB_PATH` to use another location. `HOST` and `PORT` control the listening address, with defaults of `127.0.0.1` and `3000`.

To chat from separate devices on the same local network, set `HOST` to `0.0.0.0` before running `npm start`. In PowerShell, use `$env:HOST = '0.0.0.0'`. Each device can then open the host computer's local IP address on port 3000.

### Deploy on Render Free

The Blueprint runs the Angular frontend and `/api` on one Render Free web service. A Neon Free PostgreSQL database stores accounts, sessions, and messages across Render restarts and redeploys. [Render Free](https://render.com/docs/free) · [Neon Free](https://neon.com/docs/introduction/plans)

1. Create a project in the [Neon Console](https://console.neon.tech/) on the Free plan. Choose **AWS US West (Oregon)** to match the Blueprint's region. In the project, select **Connect** and copy the pooled connection string with its TLS parameters. [Neon regions](https://neon.com/docs/introduction/regions) · [Neon connection guide](https://neon.com/docs/connect/connect-from-any-app)
2. Commit and push the application files, `package-lock.json`, and `render.yaml` to the branch you want to deploy.
3. In the Render Dashboard, choose **New → Blueprint** and select the repository and branch. Enter the connection string directly in Render's `DATABASE_URL` secret field. Keep the connection string out of Git and chat. Confirm the web service is on the Free plan and select **Deploy Blueprint**. [Render Blueprints](https://render.com/docs/infrastructure-as-code) · [Blueprint environment variables](https://render.com/docs/blueprint-spec#environment-variables)
4. Open the HTTPS `onrender.com` URL once the service is live. Check that `/healthz` returns HTTP 200, then create two accounts in separate browser sessions and exchange a message. [Render TLS](https://render.com/docs/tls)

The Blueprint uses the following settings. Use the same settings if you create the web service manually.

| Setting | Value |
| --- | --- |
| Plan and region | Free, Oregon |
| Runtime | Node.js 24 (`NODE_VERSION=24.x`) |
| Build command | `npm ci --include=dev && npm run build && npm test && npm prune --omit=dev --ignore-scripts --no-audit` |
| Start command | `node server/index.mjs` |
| Health check path | `/healthz` |
| Runtime environment | `NODE_ENV=production`, `HOST=0.0.0.0` |
| Build environment | `SKIP_INSTALL_DEPS=true` |
| Database secret | `DATABASE_URL` from Neon |

Render provides `PORT` and `RENDER_EXTERNAL_URL`. To use a custom domain, verify it on Render and set `APP_ORIGIN` to the full HTTPS origin, such as `https://chat.example.com`. Restart the service after changing the environment. [Render environment variables](https://render.com/docs/environment-variables), [custom domains](https://render.com/docs/custom-domains)

The build runs the integration tests and prunes development dependencies before launch. The Angular CLI dependency tree has build-time npm advisories. `npm audit --omit=dev` checks the deployed dependency tree.

Render Free services sleep after 15 minutes without traffic, so the first request after inactivity can take about a minute. Render shares free instance hours, bandwidth, and build usage across the workspace. Bandwidth and build overages can incur charges in a workspace with a payment method. Neon applies its own free compute and storage limits. [Render Free limits](https://render.com/docs/free) · [Neon Free limits](https://neon.com/docs/introduction/plans)

### Back up data

For local SQLite, run `npm run backup` from the repository root. The command uses `DB_PATH` or `data/leafline.sqlite`, creates a consistent snapshot, and prints its path. To restore a local backup, point `DB_PATH` at a copy of the snapshot and restart Leafline.

For hosted PostgreSQL, use Neon's backup and restore tooling. A new Neon project starts with an empty database. Keep database backups in private storage. [Neon backup strategies](https://neon.com/docs/postgres/backup-restore/backups)
