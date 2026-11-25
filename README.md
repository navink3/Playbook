# The Hub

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
| `npm run test:readiness`                   | Backup and restore, and the security review's tests                         |
| `npm run backup` / `npm run restore`       | Back up the database and uploaded files; restore into a new, empty database |
| `npm run grant-operator -- <address> --by` | Makes an organisation a Hub operator (see `docs/operations/operators.md`)   |
| `npm run reencrypt-credentials -- --by`    | Finishes a change of the credentials encryption key                         |
| `npm run evaluate`                         | Checks the AI against your own material, once `ANTHROPIC_API_KEY` is set    |

AI features work without a key: each has a manual path, and the app says "AI is not connected".

## Where things are

|                                      |                                                                            |
| ------------------------------------ | -------------------------------------------------------------------------- |
| `PLAN.md`                            | The approved build plan, work packages and checkpoints                     |
| `CLAUDE.md`                          | Rules every agent follows                                                  |
| `docs/brief.md`                      | The founder's brief                                                        |
| `docs/contracts/`                    | The ten shared contracts, in plain language                                |
| `docs/work-packages/`                | Completion notes from each work package, and the reviews                   |
| `docs/decisions/`                    | Why each technology was chosen                                             |
| `docs/operations/adding-an-app.md`   | Connecting a real app: its definition, sign-in settings and return address |
| `docs/operations/hosting.md`         | How to host it: services, settings, HTTPS, backups, changing keys          |
| `docs/operations/operators.md`       | Making an organisation a Hub operator                                      |
| `docs/operations/security-review.md` | The security review and what was fixed                                     |
| `docs/operations/test-report.md`     | The nine acceptance criteria and the tests that prove each                 |

## Checking a hosted copy

`/api/health` answers when the web app is up. `/api/health/ready` answers 200 only when the database answers too.
