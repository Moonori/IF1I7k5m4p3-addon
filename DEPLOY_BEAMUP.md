# Deploying F1 Live Addon to BeamUp (baby-beamup.club)

BeamUp is a **Dokku-based PaaS** for Stremio addons, run by the Stremio team. You deploy via the **`beamup-cli`** command-line tool, not a web dashboard. It's free for open-source addons.

---

## Prerequisites

1. **Node.js** installed locally
2. **GitHub account** with SSH key added to GitHub
3. **Public GitHub repo** — already done: `https://github.com/Moonori/IF1I7k5m4p3-addon`
4. **beamup-cli** installed globally:
   ```bash
   npm install -g beamup-cli
   ```

---

## Step 1: Verify Repo is Ready

```bash
# In your project directory
git status
git push origin main

# Required files:
# - package.json with "start": "node src/server.js"
# - src/server.js listening on process.env.PORT (already does)
# - No node_modules/ or data/ committed (in .gitignore)
```

---

## Step 2: First-Time beamup Setup

Run the CLI — it will prompt for config:

```bash
beamup
```

**Prompts:**
```
Host: a.baby-beamup.club
GitHub username: Moonori
```

This saves config to `beamup.json` in your project (don't commit this file — add to `.gitignore`).

---

## Step 3: Deploy

```bash
beamup deploy
```

**What happens:**
1. Prompts for project name (default: folder name, e.g. `IF1I7k5m4p3-addon`)
2. Creates a git remote `beamup` pointing to the Dokku server
3. Pushes your code via Git to the server
4. Dokku builds using Heroku Node.js buildpack (detects `package.json`)
5. Runs `npm start` → `node src/server.js` on `PORT` (set by Dokku)
6. Provisions HTTPS at `https://<random-slug>-<project>.baby-beamup.club`

**Example output:**
```
Deploying to f290f50675d2-f1live.baby-beamup.club
=====> Application deployed:
To a.baby-beamup.club:f290f50675d2/f1live
Project URL: https://f290f50675d2-f1live.baby-beamup.club
```

---

## Step 4: Set Environment Variables

BeamUp uses Dokku-style config via SSH. After first deploy:

```bash
# Generate a secret
openssl rand -hex 32
# Example output: a1b2c3d4e5f6...

# Set secrets on the server — one variable per call
ssh dokku@a.baby-beamup.club config:set <slug>/<project> F1_SECRET=a1b2c3d4e5f6...
ssh dokku@a.baby-beamup.club config:set <slug>/<project> F1_AUTO_START=1
ssh dokku@a.baby-beamup.club config:set <slug>/<project> F1_REFRESH_MS=1800000
```

The BeamUp SSH wrapper forwards only the first `KEY=value` argument of a
`config:set` call, so extra pairs on the same line are silently ignored. Run one
command per variable and confirm it landed with
`ssh dokku@a.baby-beamup.club config:get <slug>/<project> <NAME>`.

**Replace:**
- `<slug>` — the random prefix from the `beamup` git remote (e.g. `f290f50675d2`)
- `<project>` — the project name from the same remote (e.g. `f1live`)

**Required vars:**
| Variable | Value |
|----------|-------|
| `F1_SECRET` | 32+ hex chars (encrypts harvest cache) |
| `F1_AUTO_START` | `1` (run harvest on startup) |
| `F1_REFRESH_MS` | `1800000` (30 min, optional) |
| `F1_ANALYTICS_TOKEN` | Random read-only token for `/analytics` (optional) |
| `TURSO_DATABASE_URL` | `libsql://…turso.io` (optional; local file fallback) |
| `TURSO_AUTH_TOKEN` | Turso database token (optional) |

**Do NOT set:** `PUBLIC_URL`, `PROXY_SECRET`, `ALLOW_PRIVATE_STREAMS`

The container filesystem is ephemeral, so analytics kept in the local
`data/analytics.db` fallback disappears on redeploy. Set the Turso pair in
production if the numbers should survive a restart.

Turso's free plan is enough for this addon (100 databases, 5 GB storage,
500M row reads and 10M row writes per month, no card). Create the database at
<https://app.turso.tech>, copy its `libsql://` URL, create a database token, and
set both variables with `config:set` before restarting. The tables are created
on the first recorded visit.

Remote analytics uses the HTTP-only libSQL client, so BeamUp does not need a
native SQLite binding. If `TURSO_DATABASE_URL` is unset, the dashboard falls back
to the local file and shows `libSQL (local file)` in the ledger.

---

## Step 5: Restart to Pick Up Env Vars

`config:set` is applied without a restart. Trigger one with a redeploy:

```bash
git push beamup main:main -f
```

or use the restart button for the project in the BeamUp panel. The
`dokku@a.baby-beamup.club` SSH endpoint does not accept `ps:restart`; it only
allows `git-receive-pack`, `config:set`, `config:get`, `logs`, and
`delete-addon`.

---

## Step 6: Verify

Open your project URL:
- `https://<slug>-<project>.baby-beamup.club/manifest.json`
- `https://<slug>-<project>.baby-beamup.club/configure`
- `https://<slug>-<project>.baby-beamup.club/status`

**Expected:**
- Manifest: `"name": "F1 Live"`, `"description": "Ready to enter the cockpit?"`
- Configure page loads, Generate Install Links works
- `/status` shows `running: true`, `hits`, `aliveHits`

---

## Step 7: Install in Stremio / AIOStreams

1. Open `/configure` in browser
2. Click **Generate Install Links**
3. Click **Install to Stremio Web** → opens `web.stremio.com/#/addons?addon=…`
4. Or copy manifest URL → Stremio Desktop → Addons → Install from URL

---

## Ongoing Workflow

| Task | Command |
|------|---------|
| **Update code** | `git push origin main && beamup deploy` |
| **View logs** | `beamup logs` or `ssh dokku@a.baby-beamup.club logs <slug>/<project>` |
| **Check status** | `beamup status` or visit `/status` endpoint |
| **Set new secret** | `ssh dokku@a.baby-beamup.club config:set <slug>/<project> F1_SECRET=new...` (one variable per call), then redeploy or restart in the panel |
| **Restart app** | `git push beamup main:main -f` or the BeamUp panel |

---

## BeamUp-Specific Notes

- **Dokku/Herokuish buildpack** — Node.js detected via `package.json`. Runs `npm install` then `npm start`.
- **Single process** — harvest + HTTP in one container. Free tier: 1 container.
- **Ephemeral filesystem** — `data/` survives restarts, **not rebuilds**. Encrypted `harvest.json` repopulates on next scan.
- **HTTPS automatic** — Let's Encrypt via Dokku.
- **Custom domains** — Not on free tier (requires own deployer instance).
- **Sleep policy** — May idle after inactivity. Cold start ~10–15 s. `F1_AUTO_START=1` runs harvest on wake.
- **Memory** — ~512 MB limit. Addon uses ~150–200 MB.

---

## Troubleshooting

| Symptom | Fix |
|---------|-----|
| `beamup` not found | `npm install -g beamup-cli` |
| "Host key verification failed" | `ssh-keyscan a.baby-beamup.club >> ~/.ssh/known_hosts` |
| Deploy hangs on `npm install` | Check `package-lock.json` is committed. Run `npm install` locally first. |
| App crashes on start | `beamup logs` → check for missing `F1_SECRET` or port binding (must use `process.env.PORT`) |
| `/status` shows `running: false` | Harvest crashed. Check logs. Set `F1_AUTO_START=1` and restart. |
| Streams don't play in Stremio Web | Direct portal URLs are `http://` — mixed content blocks on HTTPS. Works in Desktop/Nuvio. |
| "Remote beamup already exists" | `git remote remove beamup` then re-run `beamup deploy` |

---

## Quick Checklist

- [ ] `npm install -g beamup-cli`
- [ ] `beamup` → host: `a.baby-beamup.club`, user: `Moonori`
- [ ] `beamup deploy` → note the `<slug>-<project>.baby-beamup.club` URL
- [ ] `ssh dokku@a.baby-beamup.club config:set <slug>/<project> F1_SECRET=...`
- [ ] `ssh dokku@a.baby-beamup.club config:set <slug>/<project> F1_AUTO_START=1`
- [ ] Redeploy (`git push beamup main:main -f`) or restart in the BeamUp panel
- [ ] Verify `/manifest.json`, `/configure`, `/status`
- [ ] Install in Stremio/AIOStreams via generated links

---

## Alternative: GitHub Actions Auto-Deploy

Use the official action for CI/CD:

```yaml
# .github/workflows/deploy.yml
name: Deploy to BeamUp
on:
  push:
    branches: [main]
  workflow_dispatch:

jobs:
  deploy:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - uses: Stremio/beamup-deploy-action@v1.0.1
        with:
          ssh_private_key: ${{ secrets.SSH_PRIVATE_KEY }}
          beamup_host: a.baby-beamup.club
          username_github: Moonori
          project_name: IF1I7k5m4p3-addon
```

**Required repo secrets:**
- `SSH_PRIVATE_KEY` — dedicated deploy key (add to GitHub → Settings → Deploy keys)

---

## Why This Works for F1 Live

- **Stremio-native** — built by Stremio team for Stremio addons
- **Zero cost** — free for public addons
- **HTTPS + custom subdomain** — automatic
- **Git push deploy** — familiar workflow
- **Dokku under the hood** — battle-tested, Heroku-compatible
- **Secrets via SSH** — no web dashboard needed