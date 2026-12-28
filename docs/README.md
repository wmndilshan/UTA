# Documentation

Start with the root [README](../README.md) for install, quick-start commands and the feature
overview.

## Start here

| Document | Contents |
| --- | --- |
| [README](../README.md) | Project overview, quick start, commands, repository layout |
| [CONTRIBUTING](../CONTRIBUTING.md) | Development workflow, conventions, tests, commit rules |
| [AGENTS](../AGENTS.md) | Guidance for coding agents working in this repository |
| [`.env.example`](../.env.example) | Environment template and optional model settings |

## Architecture

| Document | Contents |
| --- | --- |
| [Architecture and package boundaries](architecture/overview.md) | Dependency diagram, package ownership, API execution paths, migration record |
| [Semantic grounding for record collections](architecture/semantic-grounding.md) | Record model, identity precedence, opening records, detail verification, failure taxonomy |

## Development

| Document | Contents |
| --- | --- |
| [Testing](development/testing.md) | Test tiers, deterministic gate, offline guard, benchmark rules |
| [Fixtures](development/fixtures.md) | Fixture suites, materialization, Android fixture app, defect benchmark dataset |
| [Autonomous collection testing](development/collection-testing.md) | Running and extending autonomous collection discovery and verification |

## Evaluation

| Document | Contents |
| --- | --- |
| [Qualification status](evaluation/qualification-status.md) | Local qualification evidence, reproduction commands and limits |
| [Collection reliability](evaluation/collection-reliability.md) | Measured before/after collection-grounding results (admin, Flutter device, web fixture) |
| [Archived milestone audits](archive/README.md) | Historical production QA readiness and production qualification records |

## Conventions

- Active documentation describes the current repository layout and names; new files and
  identifiers are named by behaviour or purpose, not by milestone or phase number.
- Historical records are kept verbatim under [`docs/archive/`](archive/README.md).
- Runtime evidence is written under `.runs/` (ignored) and never committed; measured summaries
  and reproduction commands live in `docs/evaluation/`.
