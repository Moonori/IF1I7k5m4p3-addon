# Deploying F1 Live Addon to BeamUp (baby-beamup.club)

BeamUp is a free Node.js hosting platform that runs a single process from a public GitHub repo. It's a good fit for this addon because:

- ✅ Free tier (~15–25 concurrent streams, small egress budget)
- ✅ Auto-deploys from GitHub on push
- ✅ Provides HTTPS automatically
- ✅ No credit card required

---

## Prerequisites

1. **GitHub account** — repo must be **public** (BeamUp free tier requirement)
2. **BeamUp account** — sign up at https://baby-beamup.club
3. **This repo** already public at: `https://github.com/Moonori/IF1I7k5m4p3-addon`

---

## Step 1: Verify Repo is Ready

```bash
# Already done — confirm:
git remote -v
# origin  https://github.com/Moonori/IF1I7k5m4p3-addon.git (fetch)
# origin  https://github.com/Moonori/IF1I7k5m4p3-addon.git (push)

# Ensure main branch is up to date
git status
git push origin main
```

**Required files present:**
- `package.json` with `"start": "node src/server.js"`
- `src/server.js` listening on `process.env.PORT`
- `.env.example` documenting all env vars
- No `node_modules/` or `data/` committed (they're in `.gitignore`)

---

## Step 2: Create a BeamUp Project

1. Go to https://baby-beamup.club and sign in with GitHub
2. Click **"New Project"**
3. Select your repo: `Moonori/IF1I7k5m4p3-addon`
4. Branch: `main`
5. **Build Command:** `npm ci` (or leave blank — BeamUp runs `npm install` by default)
6. **Start Command:** `npm start`
7. **Port:** `3000` (BeamUp sets `PORT=3000` automatically)
8. Click **Create Project**

BeamUp will:
- Clone the repo
- Run `npm install`
- Start `npm start`
- Assign a public HTTPS URL like `https://f1live-xxxx.beamup.club`

---

## Step 3: Configure Environment Variables

In the BeamUp project dashboard → **Environment Variables**, add:

| Variable | Value | Notes |
|----------|-------|-------|
| `F1_SECRET` | (generate a long random string) | Used to encrypt harvest cache. Generate with: `openssl rand -hex 32` |
| `F1_AUTO_START` | `1` | Run harvest on startup |
| `F1_REFRESH_MS` | `1800000` | 30 min refresh (optional, default) |
| `F1_MAX_CONCURRENT_PROBES` | `1` | Keep at 1 for per-host serial probing (already default) |

**Do NOT set:**
- `PUBLIC_URL` — not needed (addon constructs URLs from request origin)
- `PROXY_SECRET` / `PROXY_SECRET_FILE` — legacy, replaced by `F1_SECRET`
- `ALLOW_PRIVATE_STREAMS` — dev only, leave unset

---

## Step 4: Deploy & Verify

1. Click **Deploy** (or push to `main` — auto-deploys)
2. Watch the build logs for:
   ```
   > f1-live@0.4.6 start
   > node src/server.js
   F1 Live addon running on http://0.0.0.0:3000
   [harvest] starting…
   ```
3. Once "Running" status appears, open your BeamUp URL:
   - `https://your-project.beamup.club/manifest.json`
   - `https://your-project.beamup.club/configure`
   - `https://your-project.beamup.club/status`

---

## Step 5: Test in Stremio / AIOStreams

1. Open `/configure` in browser
2. Click **Generate Install Links**
3. Click **Install to Stremio Web** → adds via `web.stremio.com/#/addons?addon=…`
4. Or copy the manifest URL and paste into Stremio Desktop → Addons → Install from URL

**Expected behavior:**
- Manifest loads with `"name": "F1 Live"`, `"description": "Ready to enter the cockpit?"`
- Catalog shows F1 sessions (movie + tv types)
- Stream lists return direct portal URLs (no `/proxy/`)
- `/status` shows `hits`, `aliveHits`, `running: true`

---

## Step 6: Ongoing Maintenance

| Task | How |
|------|-----|
| **Update code** | `git push origin main` — BeamUp auto-redeploys |
| **Rotate secret** | Change `F1_SECRET` in BeamUp env vars → restarts app → cache resets |
| **View logs** | BeamUp dashboard → Logs tab |
| **Check harvest** | Visit `/status` JSON endpoint |
| **Restart** | BeamUp dashboard → Restart button |

---

## BeamUp-Specific Notes

- **Single process only** — no horizontal scaling on free tier. The addon runs harvest + HTTP in one Node process.
- **Ephemeral filesystem** — `data/` directory (harvest cache, logs) **survives restarts but not rebuilds**. BeamUp keeps the container between deploys, but a full rebuild (e.g., Node version change) wipes it. The encrypted `harvest.json` will re-populate on next scan.
- **No custom domains** on free tier — you get `*.beamup.club`.
- **Sleep policy** — free projects may sleep after inactivity. First request after sleep takes ~10–15 s cold start. Set `F1_AUTO_START=1` so harvest runs on wake.
- **Memory limit** — ~512 MB. The addon uses ~150–200 MB typical.

---

## Troubleshooting

| Symptom | Fix |
|---------|-----|
| Build fails `npm ci` | Ensure `package-lock.json` is committed. Run `npm install` locally and commit the lockfile. |
| App crashes on start | Check logs. Common: missing `F1_SECRET` → add it. Port binding → must listen on `0.0.0.0:3000` (`process.env.PORT`). |
| `/status` shows `running: false` | Harvest hasn't started or crashed. Check logs for `[harvest]` errors. |
| Streams don't play in Stremio Web | Direct portal URLs are `http://` — mixed content blocks on HTTPS addon. Works in Stremio Desktop / Nuvio. |
| Harvest finds 0 alive streams | Portal credentials expired. Re-configure via `/configure` with valid portal URLs, or wait for auto-discovery to find new ones. |

---

## Quick Checklist

- [ ] Repo is public on GitHub
- [ ] BeamUp project created from `main` branch
- [ ] `F1_SECRET` set in env vars (32+ hex chars)
- [ ] `F1_AUTO_START=1` set
- [ ] Deploy succeeds, logs show `F1 Live addon running on http://0.0.0.0:3000`
- [ ] `/manifest.json` returns valid JSON with `name: "F1 Live"`
- [ ] `/configure` loads, Generate Install Links works
- [ ] Addon installs and shows sessions in Stremio/AIOStreams

---

## Alternative: If BeamUp Doesn't Work

| Platform | Free Tier | Notes |
|----------|-----------|-------|
| **Fly.io** | ~160 GB/mo egress, 1 CPU, 256 MB RAM | Requires credit card (not charged). Better uptime, custom domains free. `fly launch` from repo. |
| **Oracle Cloud** | 10 TB/mo, 4 ARM CPUs, 24 GB RAM | Always Free tier. Complex setup, account termination risk. Overkill for this. |
| **Render** | 750 hrs/mo, sleeps after 15 min inactivity | Web service, auto-deploy from GitHub. Spins down on free tier. |
| **Railway** | $5 trial credit, then paid | Simple, but no permanent free tier. |

For a zero-cost, zero-card, public-GitHub-required setup, **BeamUp is the best fit**.