# Operator guide

How to run, adapt, back up and develop BISO Terminal. For an overview, see the [website](https://bisoterminal.pages.dev/) and its [documentation](https://bisoterminal.pages.dev/docs/).

## Start

```bash
docker compose up -d --build
```

Open **http://localhost:3000** in your browser.
`threatintel-sync` automatically performs an initial ingestion of CISA KEV, NVD CVE, EPSS, Advisories, and all RSS feeds on startup, then checks the CVE Program change list, CISA KEV and the news feeds every 5 minutes. Research feeds follow `SYNC_INTERVAL_RSS_MINUTES` (default 15); NVD, advisories, EPSS and dark sources follow `SYNC_INTERVAL_VULN_MINUTES` (default 30). The FEEDS tab shows when each source was last checked, how old its newest item is, and warns when a source falls behind.

Stored CVEs are cleaned up daily: all stay 7 days after publication and those that matter (sector fit, CVSS 9+, EPSS 50%+ or a dark web PoC) 90 days. CISA KEV entries and CVEs named by a pin, note, task or the current brief are never deleted. Leak victims, news and advisories are deleted 90 days after publication, unless a pin, note, task or the current brief names them. Legal changes stay. The daily backups keep what was deleted for up to 14 more days.

### Network access

The app has no login, so it only accepts connections from this computer (`127.0.0.1`), and it rejects requests from other websites or with an unknown `Host`. Each container has a read-only system and limits on memory and processes (`docker-compose.yml`). Put an authenticating reverse proxy in front of it before sharing it on a network, and add the new hostname in `src/lib/security/request-guard.ts`.

## Editing Your Sector (1 File Controls Everything)

Open **`sector.config.yaml`** in the project root:

1. **Instant Preset Switch**: Press a sector in Pane 04, `SECTOR CFG` tab (`F7`). The terminal re-scores what is stored and starts a sync for that sector. The choice is kept in the database and applies to every browser. You can also change `active_sector:` in the file; a later change there replaces the choice made on screen.
2. **Deep Customization**: Add/remove vendors (`vendors_and_tech`), regulations (`regulations`), keywords, threat actors, SLA targets, or sector RSS feeds directly under your sector profile.
3. **Hot Reload**: Save `sector.config.yaml` and click **`RELOAD CFG`** in the top bar (or wait for the next auto-refresh). The Docker container bind-mounts `sector.config.yaml` and re-scores every item in SQLite in milliseconds.

## Zero-Extra-Cost AI Briefs (Claude Pro / Gemini Pro)

1. **Option A — Automated Host CLI (`npm run brief`, $0 extra)**:
   If you have `claude` (Claude Code CLI signed into Claude Pro) or `gemini` (Gemini CLI signed into Gemini Pro) installed on your host/WSL:
   ```bash
   npm run brief                   # Auto-detect claude or gemini CLI
   npm run brief -- --provider=claude
   npm run brief -- --provider=gemini
   ```
   Schedule this daily via WSL `cron`, Windows Task Scheduler, or Antigravity `/schedule` for an automated morning BISO brief.

2. **Option B — Browser Copy/Import ($0 extra, no CLI required)**:
   - Click **`[AI PROMPT]`** in Pane 01 (`BISO DAILY BRIEF`) to copy today's compact sector-tailored threat digest
   - Paste into **claude.ai** (Claude Pro) or **gemini.google.com** (Gemini Pro)
   - Click **`[IMPORT AI]`** and paste the JSON response back into the terminal

## Ask the Desk (ASK button or ASK tab in Pane 01)

The **ASK** button (`Shift+A`) opens a side panel that stays open while you read the rest of the terminal. It shares one conversation with the ASK tab in Pane 01. It and the notes panel use the same place, so opening one closes the other.

**LOCAL** (the default) answers from the stored data: free, offline and without an AI model.

**CLAUDE API** is optional and paid: Anthropic bills each question to your key. Put these in your environment file (see `.env.example`) and restart:

| Setting | Meaning | When blank |
| --- | --- | --- |
| `ANTHROPIC_API_KEY` | Your API key | CLAUDE API is unavailable |
| `CHAT_MODEL_SIMPLE` | Model for simple questions | `claude-haiku-5-5` |
| `CHAT_MODEL_ANALYSIS` | Model for analysis | `claude-sonnet-5-6` |
| `CHAT_BUDGET_USD` | Spending cap; the API stops when it is reached | `5.00` |

Your question, earlier CLAUDE API turns, the brief and selected public items go to Anthropic; the brief and items can name matched vendors, regulations and actors. Notes are never sent.

Questions and their answers are saved for 30 days after a conversation was last continued, at most 500 conversations, in `data/` on this computer. **HISTORY** in the ASK tab or panel opens them again, deletes one, or deletes all. Deleting removes the entry; traces can stay in the database file until the space is reused.

The spent amount and the stop state are stored in `data/` (the `threatintel_data` volume in Docker). **Deleting it resets both**, and the cap counts only this app's calls, so also set a spending limit in the Anthropic console.

## Backups

Once a day, the scheduled sync copies the whole database to `backups/` in this folder, checks the copy and keeps the last 14. They survive when the Docker volume is deleted, but not the loss of this disk: the encrypted copy below is for that. **Backups are not encrypted and hold your notes, tasks and chats**; a chat you delete stays in them for up to 14 days.

To go back to a backup, stop the terminal, list the backups, restore one and start again:

```bash
docker compose stop
docker compose run --rm --no-deps threatintel-web node scripts/restore-backup.mjs
docker compose run --rm --no-deps threatintel-web node scripts/restore-backup.mjs NAME.db
docker compose up -d
```

The state from before is kept as `before-restore-....db` in the same folder until you delete it, and can be restored the same way. A restore never lowers the amount spent on Claude or lifts a stop. After a loss of the database, the amount spent since the backup is unknown, so the Claude API is then stopped until you resume it.

### Encrypted copy on a USB stick

`npm run backup:usb` encrypts the newest daily backup and puts it in `threatintel-backups` on drive `E:`. It keeps the last 14 copies and leaves every other file on the stick alone. It runs on the computer itself (WSL or Linux), not in Docker, and needs `gpg` in `/usr/bin`.

**A stick that is always plugged in helps against a broken disk, not against ransomware, theft or fire.** For those, keep a second stick somewhere else.

Set it up once, in this folder:

1. Connect the stick to WSL, now and at every start:
   ```bash
   sudo mkdir -p /mnt/e
   echo 'E: /mnt/e drvfs defaults,uid=1000,gid=1000,nofail 0 0' | sudo tee -a /etc/fstab
   sudo mount /mnt/e
   ```
2. Make a key. Choose a password that you will still know in a year:
   ```bash
   gpg --quick-generate-key "BISO backup" default default never
   mkdir -p -m 700 ~/.config/threatintel-usb
   gpg --armor --export "BISO backup" > ~/.config/threatintel-usb/public-key.asc
   ```
3. Show the private key and keep it, with its password, in a password manager. **Without both, nobody can open the copies, including you.** Do not keep it on the stick.
   ```bash
   gpg --armor --export-secret-keys "BISO backup"
   ```
4. Try it, then let it run every hour. It copies once per daily backup, and `~/.config/threatintel-usb/last-result.log` holds the last result:
   ```bash
   npm run backup:usb
   (crontab -l 2>/dev/null; echo "15 * * * * cd '$PWD' && '$(command -v node)' scripts/usb-backup.mjs > ~/.config/threatintel-usb/last-result.log 2>&1") | crontab -
   ```

To restore a copy, decrypt it into `backups/` and follow the steps above with `NAME.db`. On another computer, first import the private key with `gpg --import`.

```bash
(umask 077 && gpg --output backups/NAME.db --decrypt /mnt/e/threatintel-backups/NAME.db.gpg)
```

For another drive or computer, set `USB_BACKUP_DIR` to a folder on the stick, for example `USB_BACKUP_DIR=/media/me/stick/threatintel-backups`; its parent folder must exist. Set it for the hourly job too, in `crontab -e`, right before `'...node'`. The header does not warn when this copy stops: look in the log.

A red button in the header says when feeds, the sync or the backup stopped working. It opens FEEDS, which says why.

## Upgrade, and go back

Keep the images that run now, then get the new version:

```bash
docker tag bisoterminal-threatintel-web:latest bisoterminal-threatintel-web:before-upgrade
docker tag bisoterminal-threatintel-sync:latest bisoterminal-threatintel-sync:before-upgrade
git pull
docker compose up -d --build
```

To go back, with the same data:

```bash
docker tag bisoterminal-threatintel-web:before-upgrade bisoterminal-threatintel-web:latest
docker tag bisoterminal-threatintel-sync:before-upgrade bisoterminal-threatintel-sync:latest
docker compose up -d --no-build
```

The image names start with the name of the project folder: `docker images` shows yours.

## Privacy and data residency

This is an open source project for public threat feeds. It sets no rule on where data must be stored or processed. **Whoever runs the terminal must judge whether privacy law or data residency applies**, above all before putting data of an employer or client in notes, tasks, chats, leak scans or watch lists.

Everything is stored on your computer: `data/` or the `threatintel_data` volume, and `backups/`. The app has no telemetry, and the commands here switch off that of Next.js. This leaves the computer:

| What | To whom | When |
| --- | --- | --- |
| Requests for public feeds, with your IP address | The sources, such as CISA, NVD, FIRST, GitHub, news sites and leak monitors, in several countries | Every sync |
| CVE ids | FIRST, GitHub (the list of the CVE Program) and the CVE Program | Every sync, and when you open a CVE |
| Names and versions of this app's packages | npm and endoflife.date | Once a month |
| Your question, earlier turns, the brief and selected public items; never your notes | Anthropic, which processes them **outside Canada** | Only with an `ANTHROPIC_API_KEY`, for each CLAUDE API question |
| A legal change, the rule it matches and the name of your sector | Anthropic, **outside Canada** | Only with an `ANTHROPIC_API_KEY`, when you press `EXPLAIN WITH CLAUDE` |
| The daily brief prompt | Anthropic or Google | Only when you run `npm run brief` |
| What you copy with `AI PROMPT`, `COPY BISO RISK MEMO PROMPT` or `COPY INCIDENT MEMO PROMPT` | The AI service you paste it into | Only when you paste it |
| Your watch list words and the threat actors of the sector | Your own AIL server, at `AIL_API_URL` | Only when you set it and send them |

The leak scan masks common secrets and personal numbers, but **not names and postal addresses**, so read a result before you share it.

## Monthly check of the terminal itself

Once a month, and after every upgrade, the scheduled sync checks the terminal's own parts: known vulnerabilities in its packages (npm registry, the list behind `npm audit`) and the support dates of Next.js, React, Node.js and Debian (endoflife.date). Only package names and versions are sent. A warning appears in SUGGESTED in NOTES (F9): 6 months before support ends, again 60 days before, and at once for a vulnerability. Nothing is upgraded automatically, and Python is not covered.

## Regulatory watch (F6 REGULATORS, financial sector)

Legal changes for Quebec, Canada, the EU and the US from 16 public regulator, parliament and law firm sources, checked hourly by the scheduled sync and at once by F8 SYNC. Fixed rules (the `regulatory_watch` section of the sector settings) set type, priority and suggested actions; this is not legal advice. The AMF site cannot be read, so the app never requests it: it suggests a monthly manual check. EXPLAIN WITH CLAUDE on one change sends that change, the matching rule and the sector to Anthropic and costs money, within the ASK budget.

## Language (EN / FR)

The `EN / FR` button in the top bar switches the interface between English and Canadian French. The choice is kept in a cookie; without one, the language of the browser decides. Commands and keys are the same in both. Text from sources, the free daily brief, suggested tasks and LOCAL answers stay in English.

To add or change a text, edit `src/lib/i18n/fr.ts`: the English text is the key. The type check fails when a text has no French.

## Keyboard Shortcuts

- `/` — Focus Bloomberg `<GO>` command bar (`KEV`, `CRIT`, `CHARTS`, `CLOCK`, `POC`, `DARK`, `LEAKS`, `SCAN`, `WIRE`, `BRIEF`, `NYDFS-500`, `CVE-...`, `AI`, `WATCH <term>`, `SYNC`, `CLEAR`)
- Typing in the command bar lists matching stored CVEs, advisories, news, leaks, vendors and actors. `Up` and `Down` choose, `Enter` opens, `Esc` closes the list. Without a chosen row, `Enter` runs a command or filters the panes, as before
- `/` as the first character lists the commands `/cve`, `/kev`, `/vendor`, `/actor`, `/news`, `/leaks`, `/ask`, `/note`, `/clear` and `/help`; `Tab` completes the name
- `F1` – `F4` — Switch between 4-pane Grid, Brief, News Wire, and Vuln/KEV Monitor
- `F5` – `F7` — Jump Sector Radar to Vendors, Regulators, or Sector Config
- `F8` — Trigger live sync across all public sources
- `F9` — Open or close the notes and tasks side panel
- `Shift+A` — Open or close the ASK side panel
- `Shift+C` — Open the charts view, or return to the grid
- `Shift+D` — Open the dark threat intel desk, or return to the grid
- `Esc` — Close drawer / modal or restore 4-pane grid; inside a side panel, close only the panel

`Shift+A`, `Shift+C` and `Shift+D` do nothing while you type in a text field or while the IMPORT AI window is open.

In the notes panel, the search covers suggestions, tasks and notes. A finished task goes to the archive, which keeps the latest 50; older ones are deleted. A quick note takes up to 1,000 characters and a long note up to 5,000.

Notes and tasks are private: they are stored only in the local SQLite database, plus unsaved drafts in this browser's local storage.

## Local Development (Without Docker)

Run inside WSL Ubuntu (Node 24+):

```bash
npm install
npm test
npm run typecheck
npm run sync
npm run dev
```
