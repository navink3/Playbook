# Playbook

GitHub for business knowledge. Experts publish structured, versioned playbooks; companies fork them into a private workspace, adapt them to their own data, and turn them into approved automations.

## Start

Needs Node 24 and Docker Desktop running.

```
npm install
npm run setup
npm run dev
```

Open http://localhost:3000. Email sent by the app appears at http://localhost:8025.

To run automations, start the worker in a second terminal. Without it, runs are queued and nothing carries them out.

```
npm run worker
```

Everything listens on this machine only (127.0.0.1): the web app, the database and the mailbox.

## Everyday commands

| Command                                    | Does                                                                        |
| ------------------------------------------ | --------------------------------------------------------------------------- |
| `npm run dev`                              | The web app, at http://localhost:3000                                       |
| `npm run worker`                           | The worker: carries out automation runs, schedules and their notices        |
| `npm run check`                            | Type check, lint, API lint, format check and all tests                      |
| `npm run test:e2e`                         | Browser tests, on a production build and a database of their own            |
| `npm run test:readiness`                   | Backup and restore, and the security tests                                  |
| `npm run backup` / `npm run restore`       | Back up the database and uploaded files; restore into a new, empty database |
| `npm run grant-operator -- <address> --by` | Makes an organisation a Playbook operator                                   |
| `npm run reencrypt-credentials -- --by`    | Finishes a change of the credentials encryption key                         |
| `npm run evaluate`                         | Checks the AI against your own material, once `ANTHROPIC_API_KEY` is set    |

AI features work without a key: each has a manual path, and the app says "AI is not connected".

## Where things are

|             |                                                                          |
| ----------- | ------------------------------------------------------------------------ |
| `apps/`     | The web app (screens, REST API, MCP endpoint) and the background worker  |
| `packages/` | The services, database, versioning, types, connectors, AI and automation |
| `tests/`    | Browser tests, isolation tests and security tests                        |
| `scripts/`  | Set-up, backup and restore, and the maintenance commands                 |
| `docker/`   | The local database's roles                                               |

## Checking a hosted copy

`/api/health` answers when the web app is up. `/api/health/ready` answers 200 only when the database answers too.

## Licence

All rights reserved. The code is published to be viewed and read only; it may not be used, run, copied or changed without written permission. See `LICENSE`.
