# BISO Terminal

[![CI](https://github.com/senzgrc/bisoterminal/actions/workflows/ci.yml/badge.svg)](https://github.com/senzgrc/bisoterminal/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-ff9900.svg)](LICENSE)
![Node.js 24+](https://img.shields.io/badge/node-24%2B-ff9900.svg)

**English** · [Français](README.fr.md)

**A self-hosted, Bloomberg-style threat intelligence terminal for Business Information Security Officers.** It brings free public sources on vulnerabilities, news, ransomware leaks and regulation into one keyboard-driven screen, ranked for your sector.

**[Website](https://bisoterminal.pages.dev/) · [Documentation](https://bisoterminal.pages.dev/docs/) · [Operator guide](docs/GUIDE.md)**

![The four panes of BISO Terminal: daily brief, vulnerabilities, news and sector radar](docs/images/hero-grid.png)

## What it does

- **Daily brief:** what matters today, suggested actions and talking points for leadership.
- **Vulnerabilities:** CISA KEV, NVD, EPSS and advisories, ranked by sector fit, with deadlines.
- **News and research:** 30 security feeds in one wire.
- **Regulatory watch:** Quebec, Canada, the EU and the US.
- **Dark desk:** ransomware victims from public monitors, and a local scanner that masks secrets in leaked text. It never connects to Tor.
- **Charts:** 10 charts, including CVE trends since 2020.
- **Private notes and tasks**, stored on your computer.

Five sectors are built in: finance and insurance, healthcare, technology, energy and retail. The interface is in English and Canadian French. It costs nothing to run and needs no API key.

It is not a SIEM, a vulnerability scanner, a multi-user service or legal advice.

| Charts | Regulatory watch |
| --- | --- |
| ![CVE trends and key figures](docs/images/charts-observatory.png) | ![Legal changes by region](docs/images/regulatory-watch.png) |

## Quick start

You need Docker.

```bash
git clone https://github.com/senzgrc/bisoterminal.git
cd bisoterminal
docker compose up -d --build
```

Open **http://localhost:3000**. The first sync starts by itself. Press `F7` to choose your sector.

## Security and privacy

- **No login, on purpose:** it is made for one person and accepts connections from the same computer only. Do not expose its port.
- All feed text is treated as untrusted. The containers are read-only and have limited rights.
- Every change is checked for type errors, failing tests, vulnerable packages, exposed secrets and flaws in the image.
- No telemetry. Notes and tasks are never sent anywhere. The Claude API chat is optional, off by default and has a spending cap; [what leaves your computer](docs/GUIDE.md#privacy-and-data-residency) is listed in full.

Found a flaw? Please report it privately: [SECURITY.md](SECURITY.md).

## How it is built

Next.js 16, React 19, TypeScript, Tailwind CSS 4 and the SQLite built into Node.js 24, in two Docker containers: one for the app, one for the scheduled sync.

```text
src/app/          pages and API routes
src/components/   the terminal interface
src/lib/          sources, scoring, database, security, translations
scripts/          sync, backup and restore
tests/            automated tests
```

I designed and directed this project, and AI coding agents helped me build it.

## Questions and contributions

Questions and ideas are welcome: open an [issue](https://github.com/senzgrc/bisoterminal/issues) or write to me on [LinkedIn](https://www.linkedin.com/in/senadgracic/). To change the code, start with [CONTRIBUTING.md](CONTRIBUTING.md).

[MIT license](LICENSE) © 2026 Senad Gracic. The data belongs to its sources, and their terms apply. This project is not affiliated with Bloomberg L.P.
