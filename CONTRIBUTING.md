# Contributing

Questions, bug reports and small improvements are welcome, in English or French. For a larger change, open an issue first so we can agree on it.

## Set up

You need Node.js 24 or newer.

```bash
npm ci
npm run dev
```

This uses port 3000, like Docker, so stop the containers first.

## Before a pull request

```bash
npm run typecheck
npm test
```

- Add a test for what you change.
- Treat text from feeds as untrusted. Never show it as HTML.
- The app must keep working without API keys or paid services.
- Every visible text needs a French version in `src/lib/i18n/fr.ts`; the type check fails without it.
- Use made-up data only. Never commit keys, personal information or real leaked data.

Report security flaws privately, as described in [SECURITY.md](SECURITY.md).
