# Security

## Report a flaw

Please report it privately, not in a public issue or pull request:

1. On GitHub, open the **Security** tab of this repository and choose **Report a vulnerability**.
2. When that button is missing, open an issue that only asks for a private contact, without any detail of the flaw.

Say what you did, what happened and which version (commit) you used. Never send real leaked data, personal information or keys: made-up examples are enough.

This is a project of one person, without a guaranteed response time.

## Supported version

Only the newest commit on `main` gets fixes.

## What to know before you run it

- **The app has no login.** It accepts connections from the same computer only. Do not publish its port; put a reverse proxy with authentication in front of it to share it.
- The database and the backups in `backups/` are not encrypted. They hold your notes, tasks and chats.
- The leak scan masks common secrets and personal numbers, but not names and postal addresses.
- Whoever runs the terminal is responsible for the data they put in it: see [Privacy and data residency](docs/GUIDE.md#privacy-and-data-residency).
