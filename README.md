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

## Where things are

|                       |                                                        |
| --------------------- | ------------------------------------------------------ |
| `PLAN.md`             | The approved build plan, work packages and checkpoints |
| `CLAUDE.md`           | Rules every agent follows                              |
| `docs/brief.md`       | The founder's brief                                    |
| `docs/contracts/`     | The ten shared contracts, in plain language            |
| `docs/work-packages/` | Completion notes from each work package                |
| `docs/decisions/`     | Why each technology was chosen                         |

## Checks

`npm run check` runs the type check, lint, API lint, format check and all tests. `npm run test:e2e` runs the browser tests.
