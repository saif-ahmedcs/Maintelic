<div align="center">
  <img src="frontend/src/assets/maintelic-logo.png" alt="Maintelic" width="460" />

  <p><em>From sensor reading to closed work order, with every step audited.</em></p>

  <p>Maintelic is an industrial maintenance and asset management platform built to help teams catch problems earlier and manage the entire maintenance process in one place. It monitors equipment telemetry through an event-driven pipeline, automatically generates work orders when abnormal conditions are detected, and enriches alerts with optional AI-generated diagnostic notes. It also schedules preventive maintenance, manages spare parts inventory, and records every action, giving each asset a clear maintenance history.
</p>

  <br/>
  
  <img src="https://img.shields.io/badge/TypeScript-3178C6?style=for-the-badge&logo=typescript&logoColor=white" alt="TypeScript" />
  <img src="https://img.shields.io/badge/NestJS-E0234E?style=for-the-badge&logo=nestjs&logoColor=white" alt="NestJS" />
  <img src="https://img.shields.io/badge/React-20232A?style=for-the-badge&logo=react&logoColor=61DAFB" alt="React" />
  <img src="https://img.shields.io/badge/PostgreSQL-4169E1?style=for-the-badge&logo=postgresql&logoColor=white" alt="PostgreSQL" />
  <img src="https://img.shields.io/badge/Redis-DC382D?style=for-the-badge&logo=redis&logoColor=white" alt="Redis" />
  <img src="https://img.shields.io/badge/BullMQ-CB3837?style=for-the-badge&logo=bullmq&logoColor=white" alt="BullMQ" />
  <img src="https://img.shields.io/badge/MQTT-660066?style=for-the-badge&logo=mqtt&logoColor=white" alt="MQTT" />
  <img src="https://img.shields.io/badge/Docker-2496ED?style=for-the-badge&logo=docker&logoColor=white" alt="Docker" />
</div>

<br/>

<p align="center">
  <sub>A project by</sub><br>
  <strong>SAIF AHMED</strong><br>
  <a href="https://www.linkedin.com/in/saifahmed-sw">LinkedIn</a>
</p>

## Table of Contents

- [Overview](#overview)
- [At a Glance](#at-a-glance)
- [Product Preview](#product-preview)
- [Core Features](#core-features)
  - [Asset Management & Lifecycle](#asset-management--lifecycle)
  - [Condition Monitoring & Telemetry](#condition-monitoring--telemetry)
  - [Automated Work Order Generation](#automated-work-order-generation)
  - [Work Order Lifecycle & Assignment](#work-order-lifecycle--assignment)
  - [Inventory & Spare Parts](#inventory--spare-parts)
  - [Alerts & Notifications](#alerts--notifications)
  - [Authentication & Role-Based Access](#authentication--role-based-access)
  - [Background Processing](#background-processing)
- [Architecture](#architecture)
- [Engineering & Reliability](#engineering--reliability)
- [Technology Stack](#technology-stack)
- [Testing & Verification](#testing--verification)
- [Project Structure](#project-structure)
- [Running Locally](#running-locally)
- [Documentation](#documentation)
- [Copyright & Usage](#copyright--usage)

## Overview

Equipment rarely fails without warning. A motor runs hot for hours, a compressor drifts out of its normal range, a preventive inspection slips a week. The warning exists, but it sits in sensor data nobody is watching, while the response (a work order, a technician, the right spare part) lives in separate tools that drift out of sync with each other.

Maintelic connects those pieces. Assets are organised by plant and location. Sensors publish temperature, vibration, and pressure over MQTT; the backend stores every reading and evaluates it against a condition rule. When an asset runs hot, the platform marks it critical, opens a work order, and raises an alert without a person having to notice first. Recurring preventive maintenance follows the same path: maintenance plans generate work orders when they fall due.

Work orders move through an explicit lifecycle with enforced assignment rules. Completing one is a single database transaction: spare parts leave inventory under row locks, the asset returns to service, the maintenance plan advances, related alerts clear, and the audit log records each change.

Four roles share the system. **Viewers** have read-only access, **technicians** pick up and execute work, **supervisors** plan, assign, cancel, manage inventory, and review the audit log, and **admins** additionally manage users.

## At a Glance

- **Sensor-to-work-order automation.** Three consecutive temperature readings above 80 °C trigger one database transaction that marks the asset critical, opens a CRITICAL-priority work order, raises an alert, and writes the audit and state-history records. No operator has to be watching a dashboard.
- **Ingestion that tolerates outages.** The MQTT subscriber uses a persistent session, so the broker queues readings while the backend is down. If Postgres is briefly unavailable, readings move to a durable BullMQ queue and are persisted idempotently by reading ID.
- **Inventory that cannot be oversold.** Every stock change takes a row lock on the spare part, writes an append-only ledger entry, and is backed by `CHECK` constraints. Concurrency tests race parallel consumers against limited stock.
- **Duplicate-proof automation.** A partial unique index in PostgreSQL guarantees at most one open auto-generated work order per asset, regardless of how many workers or retries race.
- **Auditable by construction.** Business writes and their audit entries share one transaction. The audit table is append-only for the application: `UPDATE`, `DELETE`, and `TRUNCATE` are revoked and a trigger rejects row changes.
- **Role-based access with hardened sessions.** Four roles enforced server-side, short-lived access tokens, rotating refresh tokens stored only as hashes with reuse detection, and rate limiting on authentication.
- **Tested at several layers.** 822 backend test declarations (557 unit, 265 end-to-end against real infrastructure), 800 frontend unit and component tests, and 14 Playwright browser tests. See [Testing & Verification](#testing--verification) for how these were counted.

## Product Preview

<p align="center">
  <img src="docs/images/overview.png" alt="Maintelic overview dashboard" width="850" />
</p>
<p align="center"><sub><em>The overview: open work orders, critical assets, overdue plans, low-stock parts, and readings received in the last hour, with an alerts panel. Refreshed every 30 seconds.</em></sub></p>

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/images/telemetry.png" alt="Live telemetry chart with the 80 °C threshold line" width="100%" />
      <br/><sub><em>Live telemetry per asset, with the 80 °C rule threshold drawn on the chart. Latest readings poll every 5 seconds.</em></sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/images/alerts.png" alt="Alert centre filtered by type and status" width="100%" />
      <br/><sub><em>The alert centre: critical-asset, overdue-maintenance, and low-stock alerts, filterable by type and status, with acknowledge and resolve actions.</em></sub>
    </td>
  </tr>
</table>

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/images/work-order-detail.png" alt="Work order detail with lifecycle actions" width="100%" />
      <br/><sub><em>An in-progress work order and its lifecycle actions (complete, block with a reason, cancel, reassign). The actions offered depend on the order's state and the viewer's role.</em></sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/images/complete-work-order.png" alt="Completing a work order and recording consumed spare parts" width="100%" />
      <br/><sub><em>Completing a work order records the spare parts used. Stock is consumed in the same transaction as the completion.</em></sub>
    </td>
  </tr>
</table>

<table>
  <tr>
    <td width="50%" align="center" valign="top">
      <img src="docs/images/asset-detail.png" alt="Asset detail with telemetry, status history, and maintenance plans" width="100%" />
      <br/><sub><em>Asset detail: live telemetry, maintenance plans, work-order history, and status history in one view.</em></sub>
    </td>
    <td width="50%" align="center" valign="top">
      <img src="docs/images/spare-part-ledger.png" alt="Spare part detail with its inventory transaction ledger" width="100%" />
      <br/><sub><em>A spare part and its inventory ledger: every change with its reason and resulting quantity.</em></sub>
    </td>
  </tr>
</table>

<p align="center">
  <img src="docs/images/audit-log.png" alt="Audit log with before and after values" width="700" />
</p>
<p align="center"><sub><em>The audit log. Expanding a row shows the before and after values, including system-generated entries such as scheduled maintenance.</em></sub></p>

## Core Features

### Asset Management & Lifecycle

Assets are organised as **plant → location → asset**, and locations can nest under a parent location in the same plant. Each asset has a unique tag, an asset type, a criticality rating, and a lifecycle status: `OPERATIONAL`, `UNDER_MAINTENANCE`, `CRITICAL`, or `DECOMMISSIONED`.

- Status changes come from three places: a supervisor or admin through the API, the condition-monitoring worker (to `CRITICAL`), and work-order completion (back to `OPERATIONAL`, unless another active `AUTO` order for the asset is still open). Each transition writes an `asset_state_history` row with the previous and new status, the actor, and the source, in addition to an audit entry.
- `DECOMMISSIONED` is terminal. A decommissioned asset rejects further status changes, new work orders, and new maintenance plans with `409 Conflict`.
- Decommissioning is itself a cleanup transaction: it cancels the asset's open work orders, deactivates its maintenance plans, and resolves its open alerts.
- Maintenance history is a filtered view of the asset's completed work orders rather than a separate table to keep in sync.
- Telemetry, work orders, plans, ledger rows, and state history reference their parents with `ON DELETE RESTRICT`, so history cannot be silently cascaded away: deleting an asset that has any of it is rejected with `409 Conflict`. Decommissioning is the supported way to retire equipment.

### Condition Monitoring & Telemetry

Sensors publish JSON readings (`assetId`, `temperature`, `vibration`, `pressure`, `recordedAt`) to `factory/<plantId>/asset/<assetId>/telemetry` at QoS 1. The backend subscribes to `factory/+/asset/+/telemetry` as a NestJS MQTT microservice running alongside the HTTP server.

- **Validation.** Payloads are validated before anything is stored: temperature −50 to 250, vibration 0 to 100, pressure 0 to 500, and `recordedAt` no more than 5 minutes in the future and no more than 24 hours in the past. Malformed or out-of-window messages are dropped and logged; unknown assets are dropped without retry.
- **Storage.** Readings land in `telemetry_readings` with both `recorded_at` (device time) and `ingested_at` (server time), indexed by asset and time. A reading is identified by `(asset_id, recorded_at)` under a unique index, so an MQTT QoS 1 redelivery is stored once.
- **Latest-reading cache.** The newest reading per asset is cached in Redis under `telemetry:latest:<assetId>` and never overwritten by an older one. Reads fall back to PostgreSQL when the cache is empty or unavailable.
- **Reads.** The API serves the latest reading per asset, a paginated history, a batch endpoint returning the latest reading for up to 50 assets in a single query, and a summary of readings received over a window.
- **The rule.** One rule is implemented: an asset trips when its three most recent readings, ordered by `recorded_at` (with `ingested_at`, then `id`, only as tie-breakers), are all strictly above 80 °C. Ordering by recorded time means readings that arrive late or out of order, whether a replayed backlog or a retry queue draining after a Postgres outage, cannot displace newer readings, so they can neither make a recovered asset look hot nor hide a hot one. Vibration and pressure are stored and exposed but have no rules yet.
- **Optional diagnostic note.** With `AI_INSIGHTS_ENABLED=true`, a short advisory note is requested from Groq and attached to the alert and work order when the rule trips. The overdue-maintenance and low-stock checks request one for their alerts too. It is purely informational: the rule decides, and the call has a hard timeout and a null fallback (see [Engineering & Reliability](#engineering--reliability)). It is off by default.

A bundled simulator publishes one reading per second for five seeded assets. Three stay in a steady band; two drift upward at 0.6 °C per tick toward a cap of 95 °C, so the full alert path can be watched end to end within about a minute of starting the stack.

### Automated Work Order Generation

A work order has one of three sources, recorded on the order itself: `MANUAL`, `PLANNED`, or `AUTO`.

- **`AUTO` (condition monitoring).** When the rule trips, the worker creates a `CRITICAL`-priority order in the same transaction that sets the asset to `CRITICAL`. It is suppressed only when the asset is decommissioned or an active `AUTO` order already exists. An open critical alert or a `CRITICAL` asset status does not suppress it: if the `AUTO` order is cancelled while the asset keeps running hot, the next tripping reading opens a new `AUTO` order and keeps the existing alert instead of duplicating it. A partial unique index backs this up at the database level.
- **`PLANNED` (maintenance plans).** A plan defines a recurring interval in days for an asset. An hourly job finds active plans whose `nextDueAt` has passed, creates a `MEDIUM`-priority order if the plan has no active order and none already raised for the current due cycle, and raises an overdue-maintenance alert. A planned order can also be created manually from a plan.
- **`MANUAL`.** Created by technicians, supervisors, or admins.

Automatic orders are attributed to the system rather than a user: the audit entry has no actor and carries a source of `auto:condition-monitoring` or `auto:scheduled-maintenance`. Completing a planned order sets the plan's `lastCompletedAt` and moves `nextDueAt` forward by one interval.

### Work Order Lifecycle & Assignment

Work orders follow an explicit state machine enforced in code. Illegal transitions return `409 Conflict`.

```mermaid
stateDiagram-v2
    [*] --> OPEN
    OPEN --> ASSIGNED: assign
    ASSIGNED --> OPEN: assignee deactivated or demoted
    ASSIGNED --> IN_PROGRESS: start
    IN_PROGRESS --> BLOCKED: block with a reason
    BLOCKED --> IN_PROGRESS: resume
    IN_PROGRESS --> COMPLETED: complete
    OPEN --> CANCELLED: cancel
    ASSIGNED --> CANCELLED: cancel
    IN_PROGRESS --> CANCELLED: cancel
    BLOCKED --> CANCELLED: cancel
    COMPLETED --> [*]
    CANCELLED --> [*]
```

**Assignment rules**

- An assignee must be an active user holding the technician, supervisor, or admin role. Viewers cannot be assigned work.
- A technician can only assign an unassigned or already-theirs order to themselves. Supervisors and admins can assign anyone eligible and can reassign orders that are in progress or blocked.
- Only the assignee, a supervisor, or an admin can start, block, or complete an order. Only supervisors and admins can cancel one.
- Blocking requires a reason of 3 to 500 characters, shown on the order until it resumes.
- When a user is deactivated or loses an eligible role, their open work is released in the same transaction: assigned orders return to `OPEN`, and in-progress or blocked orders lose their assignee so they can be reassigned. Each release is audited.

**Completion is one transaction.** It locks the work order, validates the transition and the caller, consumes each listed spare part under a row lock, snapshots each part's unit cost on the order line, computes the total cost rounded to cents, restores the asset to `OPERATIONAL` unless it is decommissioned or another active `AUTO` order for it is still open, advances the maintenance plan for planned orders, resolves the related alerts, and writes the audit and state-history entries. If any step fails, including insufficient stock, none of it is applied.

### Inventory & Spare Parts

Spare parts have a unique SKU, an on-hand quantity, a reorder threshold, and a unit cost. A part is **low stock** when its quantity is at or below its threshold; the API computes this and supports filtering on it.

- Quantity is never edited directly. It changes through three operations: restock (adds stock), adjust (a signed correction with a reason), and consumption during work-order completion.
- Each change locks the part row with `SELECT … FOR UPDATE`, applies the delta, and appends an `inventory_transactions` row recording the delta, the reason (`RESTOCK`, `CONSUMED`, or `ADJUSTMENT`), the related work order and user, and the resulting quantity. The ledger can be read back per part.
- Consuming more than is on hand returns `409 Conflict` and aborts the whole completion. `CHECK` constraints back this up in the database (non-negative quantity, threshold, and unit cost, and a non-zero delta on ledger rows); see [Concurrent stock consumption](#concurrent-stock-consumption).
- The unit cost is copied onto the work-order line at completion, so later price changes do not rewrite the cost of finished jobs.

An hourly check raises a low-stock alert for parts at or below threshold. Any change that takes the part back above its threshold resolves the alert: a restock, a positive adjustment, or lowering the threshold.

### Alerts & Notifications

Alerts are persistent in-app notifications of three types: `CRITICAL_ASSET`, `OVERDUE_MAINTENANCE`, and `LOW_STOCK`. Each moves through `UNREAD` → `ACKNOWLEDGED` → `RESOLVED`, and supervisors, technicians, and admins can acknowledge or resolve them from the alert centre, filtered by type and status.

- **At most one live alert per condition.** Before creating an alert, the service checks for an active alert of the same type for the same entity, under the row lock it already holds on the asset, plan, or part.
- **Alerts reconcile themselves.** When the underlying condition clears (the asset leaves `CRITICAL`, the overdue plan is completed, the part is restocked), the alert resolves without anyone clicking and records no resolving user, which distinguishes it from manual resolution. See [Notification reconciliation](#notification-reconciliation).
- **Legacy cleanup.** Two data migrations, `ReconcileStaleNotifications` and `CloseOutDecommissionedAssets`, repair alerts and assets left in inconsistent states by earlier behaviour.
- **Delivery.** Alerts are stored and served by the API. There is no email, push, or WebSocket delivery; the UI polls and shows an unread badge.

### Authentication & Role-Based Access

There is no public registration. An admin provisions each account; the API returns a generated temporary password once and flags the account `mustChangePassword`.

| Capability                                                                  | Viewer | Technician | Supervisor | Admin |
| --------------------------------------------------------------------------- | :----: | :--------: | :--------: | :---: |
| Read assets, work orders, inventory, telemetry, alerts                      |   ✓    |     ✓      |     ✓      |   ✓   |
| Create work orders; self-assign; start, block, complete own work            |        |     ✓      |     ✓      |   ✓   |
| Acknowledge and resolve alerts                                              |        |     ✓      |     ✓      |   ✓   |
| Manage plants, locations, asset types, assets, plans, spare parts and stock |        |            |     ✓      |   ✓   |
| Assign others, reassign, cancel work orders                                 |        |            |     ✓      |   ✓   |
| View the audit log                                                          |        |            |     ✓      |   ✓   |
| Manage users and roles                                                      |        |            |            |   ✓   |

- **Tokens.** A 15-minute JWT access token (configurable) plus an opaque 64-byte refresh token valid for 7 days (configurable). The refresh token is stored only as a SHA-256 hash and travels in an `httpOnly`, `SameSite=Strict` cookie scoped to `/auth` (and `secure` in production). The frontend keeps the access token in memory. Rotation and reuse detection are covered under [Refresh-token lifecycle](#refresh-token-lifecycle).
- **Live authorization.** The JWT strategy reloads the user from the database on every request, so deactivation and role changes take effect immediately rather than when the token expires.
- **Passwords.** bcrypt hashing; changing a password requires the current one, enforces a 12-character minimum, and revokes the user's other sessions.
- **Guards.** A global chain applies throttling, then JWT authentication, then a roles guard driven by `@Roles()` decorators. Routes are authenticated by default and public routes are opted out explicitly.
- **Safety rails.** The last active admin cannot be demoted or deactivated (`409`), and the seeded admin password cannot be the known placeholder.

### Background Processing

Two BullMQ queues and three scheduled jobs run inside the API process.

| Job                       | Trigger                              | Purpose                                            | Reliability settings                                                                      |
| ------------------------- | ------------------------------------ | -------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `telemetry-processing`    | One job per persisted reading        | Evaluate the hot-temperature rule                  | 3 attempts, exponential backoff from 1 s                                                  |
| `telemetry-persistence`   | Transient Postgres failure on ingest | Persist a reading that could not be inserted live  | 1000 attempts, backoff 1 s to 30 s with ±20 % jitter, concurrency 10, job ID = reading ID |
| Overdue-maintenance check | Hourly                               | Raise planned work orders and alerts for due plans | Each plan handled in its own transaction                                                  |
| Low-stock check           | Hourly                               | Raise alerts for parts at or below threshold       | Each part handled in its own transaction, re-checked under lock                           |
| Queue cleanup             | Hourly and at startup                | Trim retained jobs                                 | Bounded retention (see below)                                                             |

Completed jobs are kept for at most one hour or 100 jobs, and failed jobs for 7 days or a bounded count, so Redis memory stays predictable. Each MQTT message carries a correlation ID that follows it through the queue, the worker, and into the resulting work order and audit entry, so a single reading can be traced end to end in the logs.

## Architecture

### System Overview

```mermaid
flowchart LR
    subgraph Edge["Edge"]
        SIM["Sensor simulator<br/>Node.js, 1 reading/s per asset"]
    end

    MQ["Eclipse Mosquitto 2<br/>authentication, per-user ACLs,<br/>persistent sessions"]

    subgraph Browser["Browser"]
        UI["React 19 SPA<br/>TanStack Query polling"]
    end

    subgraph API["NestJS 11 process"]
        HTTP["REST API<br/>JWT + role guards"]
        SUB["MQTT subscriber"]
        WORKERS["BullMQ workers<br/>condition monitoring,<br/>telemetry persistence"]
        CRON["Hourly scheduled checks"]
    end

    PG[("PostgreSQL 16")]
    RD[("Redis 7<br/>latest-reading cache,<br/>BullMQ queues")]
    GROQ["Groq API<br/>optional, off by default"]

    SIM -->|"QoS 1 publish"| MQ
    MQ --> SUB
    UI -->|"REST"| HTTP
    SUB --> PG
    SUB --> RD
    RD --> WORKERS
    WORKERS --> PG
    WORKERS -.->|"diagnostic note"| GROQ
    CRON -.->|"diagnostic note"| GROQ
    CRON --> PG
    HTTP --> PG
    HTTP --> RD
```

The backend is a single NestJS process that hosts the REST API, the MQTT subscriber, the BullMQ workers, and the scheduled jobs. PostgreSQL is the system of record. Redis holds the latest-reading cache and the BullMQ queues. The browser only ever talks to the REST API; it polls rather than receiving pushed events.

### Telemetry Processing Flow

```mermaid
sequenceDiagram
    autonumber
    participant S as Sensor
    participant B as Mosquitto
    participant H as MQTT handler
    participant T as TelemetryService
    participant PG as PostgreSQL
    participant R as Redis
    participant PQ as persistence queue
    participant Q as processing queue
    participant W as Condition monitor

    S->>B: Publish QoS 1 to factory/plant/asset/assetId/telemetry
    B->>H: Deliver (queued by the broker while the backend is offline)
    H->>H: Validate payload, value ranges, and recordedAt window
    H->>T: ingest(reading, correlationId)
    T->>PG: INSERT telemetry_readings with a pre-generated ID
    alt Insert succeeds
        T->>R: Cache as latest unless a newer reading is cached
        T->>Q: Enqueue evaluation job
    else Transient database error
        T->>PQ: Enqueue persistence job (job ID = reading ID)
        Note over PQ,PG: Retried with capped, jittered backoff
        PQ->>PG: INSERT again (a unique violation, on the ID or on asset + recordedAt, counts as success)
        PQ->>R: Cache as latest unless newer
        PQ->>Q: Enqueue evaluation job
    end
    Q->>W: Deliver job
    W->>PG: Read the 3 latest readings, ordered by recorded_at
    opt All three above 80 C and no live alert or open AUTO order
        W->>W: Optional AI note (time-limited, failure-tolerant)
        W->>PG: One transaction: lock asset, set CRITICAL, create AUTO work order, alert, audit, history
    end
```

The reading is written to PostgreSQL first and the evaluation job is enqueued only after the insert succeeds. A failure to update the cache or enqueue the job after a successful insert is logged, and the reading stays stored; the next reading re-triggers evaluation.

### Maintenance Workflow

```mermaid
flowchart TD
    T["Telemetry evaluation job<br/>3 consecutive readings above 80 C"] --> G{"Asset decommissioned or<br/>active AUTO order?"}
    G -->|"yes"| X["No new alert"]
    G -->|"no"| A["Transaction: lock asset"]
    A --> A1["Asset becomes CRITICAL<br/>state history + audit"]
    A1 --> A2["AUTO work order<br/>CRITICAL priority, OPEN"]
    A2 --> A3["CRITICAL_ASSET alert"]

    P["Hourly check:<br/>active plan is past nextDueAt"] --> P1{"Active order already<br/>for this plan or due cycle?"}
    P1 -->|"yes"| X2["Skip"]
    P1 -->|"no"| P2["PLANNED work order<br/>MEDIUM priority, OPEN"]
    P2 --> P3["OVERDUE_MAINTENANCE alert"]

    A3 --> WO["Work order: assign, start, optionally block"]
    P3 --> WO
    M["Manual work order"] --> WO

    WO --> C["Complete: one transaction"]
    subgraph Completion["Completion transaction"]
        C --> C1["Lock work order"]
        C1 --> C2["Consume spare parts<br/>row locks + ledger entries"]
        C2 --> C3["Asset returns to OPERATIONAL"]
        C3 --> C4["Plan advances: lastCompletedAt, nextDueAt"]
        C4 --> C5["Related alerts resolve"]
        C5 --> C6["Audit + state history"]
    end
```

### Backend Architecture

```mermaid
flowchart TB
    subgraph Pipeline["Request pipeline, applied globally"]
        direction LR
        HEL["Helmet"] --> RID["Request ID<br/>middleware"] --> THR["Throttler<br/>per user or IP"] --> JWT["JWT guard"] --> ROL["Roles guard"] --> VAL["Validation pipe<br/>whitelist, reject unknown"]
    end

    subgraph Domain["Domain modules"]
        direction LR
        AUTH["auth + users"]
        TOPO["plants, locations,<br/>asset types"]
        AST["assets +<br/>asset history"]
        PLN["maintenance plans"]
        WOS["work orders"]
        INV["inventory"]
        NOT["notifications"]
        AUD["audit"]
    end

    subgraph Realtime["Telemetry and automation"]
        direction LR
        TEL["telemetry<br/>MQTT handler, ingest,<br/>persistence queue"]
        CM["condition monitoring<br/>rule, worker, scheduled checks"]
        AI["ai-insights<br/>optional"]
    end

    Pipeline --> Domain
    WOS --> INV
    WOS --> AUD
    WOS --> AST
    WOS --> NOT
    AST --> AUD
    AST --> NOT
    INV --> AUD
    INV --> NOT
    TEL --> CM
    CM --> AST
    CM --> WOS
    CM --> NOT
    CM --> AI
```

Cross-cutting concerns (request IDs, an exception filter that returns one consistent error shape and maps database constraint errors to `409`/`400`, a correlated logger, queue retention, MQTT connection options) live in `common/`. Domain services receive a TypeORM `EntityManager` from the caller when they take part in someone else's transaction, which is how work-order completion, inventory consumption, asset state changes, and audit writes commit or roll back together.

### Frontend Architecture

```mermaid
flowchart LR
    R["React Router<br/>lazy-loaded routes"] --> F["Feature pages<br/>assets, work orders, inventory,<br/>telemetry, alerts, audit, users"]
    F --> Q["TanStack Query<br/>polling + invalidation"]
    Q --> API["API client<br/>zod response validation,<br/>request IDs, typed errors"]
    API --> TS["Token store<br/>in-memory access token,<br/>cross-tab refresh lock"]
    TS --> BE["NestJS REST API"]
    DS["Design system<br/>tokens + component library"] -.-> F
```

The frontend is a Vite-built React app served under `/app/`, styled with a hand-built design system generated from design tokens rather than a UI framework. API response types are generated from the backend's OpenAPI document, and responses are additionally validated at runtime with zod. The access token lives only in memory, and silent refresh is serialised across browser tabs with the Web Locks API so concurrent tabs do not trip the backend's reuse detection. Role checks in the UI mirror the server's rules for navigation and buttons, but the server remains the authority.

## Engineering & Reliability

### Concurrent stock consumption

**Problem.** Two technicians completing different work orders at the same moment can both read "1 in stock" and both consume it, driving inventory negative or silently overselling.

**Solution.** Every stock mutation runs inside a transaction and takes `SELECT … FOR UPDATE` on the spare-part row before reading the quantity. The second transaction blocks on the lock, re-reads the committed quantity, and fails with `409` if there is not enough. `CHECK` constraints on the table reject a negative quantity even if application logic were bypassed. Completing a work order consumes parts inside the same transaction as the status change, so a failed consumption leaves the work order uncompleted.

**Verified by.** `backend/test/inventory-concurrency.e2e-spec.ts` runs against real PostgreSQL: it proves a second consumer blocks on the first one's lock, races two consumers against a single unit of stock for 20 rounds, runs 15 parallel consumers against 10 units, and checks the ledger afterwards for consistency with the final quantity.

### Duplicate automation under retries and races

**Problem.** The rule can trip repeatedly while an asset stays hot, jobs retry, and more than one worker could evaluate the same asset. Without a guard, each would open its own work order.

**Solution.** Three layers: a cheap pre-check skips assets that already have an active `AUTO` order; the creation path takes a pessimistic lock on the asset row and repeats that check under the lock; and a partial unique index (`IDX_work_orders_one_open_auto_per_asset`) on open `AUTO` orders makes a second one impossible at the database level. The index is the authoritative guard; the other two avoid the work. A live critical alert is deliberately not part of the pre-check: after an `AUTO` order is cancelled the alert stays open and the asset stays `CRITICAL`, and the next tripping reading must still be able to open a replacement order.

### Telemetry that survives restarts and database blips

**Problem.** A subscriber that drops messages when it restarts, or when Postgres hiccups, produces silent gaps in the data the rule depends on.

**Solution.**

- The subscriber uses a fixed client ID, QoS 1, and a non-clean session, so the broker queues messages published while the backend is offline. The broker is configured to hold up to 100,000 queued messages per client for up to a day and to persist state to disk periodically.
- Postgres errors are classified by SQLSTATE. Transient failures (connection loss, serialization, timeouts) are handed to a durable queue with up to 1000 attempts and capped, jittered backoff. Permanent failures are logged and not retried. A unique violation is treated as success. That makes retries idempotent, because the reading ID is generated before the first insert and reused as the job ID, and it makes broker redeliveries harmless, because a reading is also unique on `(asset_id, recorded_at)`. The cost is that two different readings from one asset with the identical `recordedAt` collapse into the first.
- If a reading can be neither inserted nor queued, the system logs a `TELEMETRY READING LOST` error with the full payload rather than failing silently.
- The `recordedAt` window and ordering the rule by recorded time keep a replayed backlog, or readings deferred through the persistence queue during an outage, from corrupting evaluation.

### Atomic business writes with an append-only audit trail

**Problem.** If the audit entry is written separately from the change it describes, a crash between the two leaves either an unaudited change or an audit entry for something that never happened.

**Solution.** Services take part in the caller's transaction, so a work-order completion, its stock movements, the asset state change, the notification updates, and the audit entries commit together or not at all. The `audit_logs` table is protected at the database level: `UPDATE`, `DELETE`, and `TRUNCATE` are revoked from the application role, and a `BEFORE UPDATE OR DELETE` trigger rejects row modification. Audit rows store the actor, the entity, and before and after values. System-generated actions are recorded with no actor and an explicit source.

### Refresh-token lifecycle

**Problem.** Refresh tokens are the longest-lived credential. A stolen one must be detectable, but two browser tabs refreshing at once must not look like theft.

**Solution.** Tokens are random, stored only as SHA-256 hashes, and rotated on every use under a pessimistic row lock. Replaying a rotated token revokes the user's whole token family. A 10-second grace window absorbs benign races from retries and multiple tabs, and the frontend additionally serialises refreshes across tabs with the Web Locks API so the grace window is rarely needed.

### Notification reconciliation

**Problem.** Alerts that outlive their cause train users to ignore them: a critical-asset alert that stays open after the asset recovers, or a low-stock alert after a restock.

**Solution.** Every code path that can clear a condition also reconciles the matching alert in the same transaction: leaving `CRITICAL`, completing or cancelling work, advancing a plan, restocking, changing a threshold, and decommissioning. Two migrations repair historical data left behind before this behaviour existed.

### Asset lifecycle constraints

**Problem.** Retiring equipment must not leave live work or schedules pointing at it.

**Solution.** Decommissioning cancels open work orders, deactivates plans, and resolves alerts atomically, then freezes the asset. Work-order completion will not resurrect a decommissioned asset. Locks are taken on the active work orders before the asset, matching completion's order.

### Failure isolation for the AI note

**Problem.** An external API call inside a critical alerting path can turn a third-party outage into a missed alert.

**Solution.** The Groq call is optional and off by default. It runs before the database transaction opens, so a slow call never holds a row lock. It has a hard timeout (`AI_INSIGHTS_TIMEOUT_MS`, default 4000), returns `null` on any failure, and its output is capped at 500 characters. The alert and work order are created either way.

### API hardening and observability

- Request bodies are validated with a whitelist that rejects unknown properties, and JSON and form bodies are capped at 100 KB.
- Helmet security headers are applied, including on the Swagger UI.
- Rate limits default to 60 requests per minute per user (or IP when unauthenticated), 5 per minute on login, and 10 per minute on refresh, all overridable by environment variables.
- Every response error uses one shape and includes the request ID, which is also in the logs. Database constraint violations map to `409` or `400` instead of leaking as `500`.
- The environment is validated at startup, so a missing or too-short `JWT_SECRET` or a missing broker password stops the process immediately.
- `GET /health` reports PostgreSQL and Redis status.

## Technology Stack

Versions are the resolved versions from the lockfiles.

| Area                       | Technologies                                                                                                                                                                                    |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Frontend**               | React 19.3, TypeScript 5.9, Vite 7.3, Tailwind CSS 4.3, TanStack Query 5, React Router 7, Zod 4, custom design system built from design tokens                                                  |
| **Backend**                | NestJS 11.2, TypeScript 6.0, TypeORM 1.1, Passport JWT, bcrypt 6, class-validator 0.15, Helmet 8, `@nestjs/throttler` 6, `@nestjs/swagger` 11, `@nestjs/schedule` 6, Joi environment validation |
| **Database**               | PostgreSQL 16 (`pg` 8.23), TypeORM migrations with `synchronize` disabled                                                                                                                       |
| **Messaging & background** | Eclipse Mosquitto 2, `mqtt` 5.16 (NestJS MQTT transport), BullMQ 6.3, ioredis 5.11, Redis 7                                                                                                     |
| **Infrastructure & dev**   | Docker Compose, Adminer, GitHub Actions, OpenAPI export with generated frontend types (`openapi-typescript`), oxlint, Prettier, Husky + lint-staged, size-limit                                 |
| **Testing**                | Jest 30, Supertest, Vitest 5, Testing Library, MSW 3, jest-axe 11, Playwright 1.64                                                                                                              |
| **Optional integration**   | Groq chat completions for diagnostic notes (disabled by default)                                                                                                                                |

## Testing & Verification

| Layer                       | Tooling                        | Files | Test declarations |
| --------------------------- | ------------------------------ | ----: | ----------------: |
| Backend unit                | Jest + ts-jest                 |    49 |               557 |
| Backend end-to-end          | Jest + Supertest, run in band  |    41 |               265 |
| Frontend unit and component | Vitest + Testing Library + MSW |    83 |               800 |
| Frontend browser end-to-end | Playwright                     |     7 |                14 |

> These figures count `it`/`test` declarations in the source. Parameterised `it.each` tables expand to more cases at runtime, and the counts were not produced by executing the suites. No coverage percentage is claimed.

**Backend.** Unit specs sit beside the code they test and cover business rules such as the work-order state machine, the hot-temperature rule, queue configuration and retention maintenance, persistence-error classification, and the work-order, user, telemetry, and condition-monitoring services. The end-to-end suites boot the full Nest application against real PostgreSQL, Redis, and Mosquitto (provisioned in CI) and exercise HTTP, MQTT, and queues together. The exception is `telemetry-persistence-recovery`, which substitutes a controllable fake for the readings repository so database failures can be injected deterministically. Notable suites:

- **Concurrency and data integrity:** `inventory-concurrency`, `work-orders-duplicate-auto-prevention`, `asset-decommission-closeout`, `work-orders-assignee-eligibility`.
- **Telemetry and messaging:** `mqtt-persistent-session`, `telemetry-offline-replay`, `telemetry-persistence-recovery`, `telemetry-queue-retention`, `mqtt-auth`, and a correlation-ID test that threads one ID from ingest through the queue and worker into the resulting work order.
- **Condition monitoring:** an end-to-end rule test driven through real MQTT.
- **Security and API behaviour:** `auth-refresh-cookie`, `auth-registration-removed` (asserts that `POST /auth/register` does not exist), `rate-limiting`, `security-headers`, and error-handling and body-size tests.

**Frontend.** Component and page tests run in Vitest with Testing Library and MSW, and 42 test files include automated accessibility assertions through `jest-axe`. Playwright tests cover sign-in and sign-out, route protection, the access differences between all four roles, the full create-assign-start-complete work-order flow with an audit-trail check, stock adjustment, acknowledging a critical-asset alert, live telemetry for a seeded asset, and a stale-state case where an action against an already-cancelled work order reconciles rather than applies.

**Static guards in the lint step.** The frontend lint script includes checks that reject hard-coded hex colours outside the token files and raw `fetch` calls outside the API client.

**CI.** GitHub Actions on Node 22 runs backend lint and build, unit tests, end-to-end tests with PostgreSQL, Redis, and Mosquitto services, OpenAPI export, and the frontend lint, type-check, tests, build, a 200 KB size limit on the entry bundle, an API-type drift check, and the Playwright suite.

## Project Structure

```text
Maintelic/
├── backend/                         NestJS API, workers, migrations, tests
│   ├── src/
│   │   ├── auth/                    Login, refresh rotation, guards, rate limits
│   │   ├── users/                   User admin, roles, assignee eligibility
│   │   ├── plants/  locations/  asset-types/
│   │   ├── assets/  asset-history/  Lifecycle, status rules, state history
│   │   ├── maintenance-plans/       Recurring plans and due-date logic
│   │   ├── work-orders/             State machine, completion transaction
│   │   ├── inventory/               Spare parts, ledger, row-locked stock changes
│   │   ├── telemetry/               MQTT handler, ingestion, persistence queue, reads
│   │   ├── condition-monitoring/    Rule, BullMQ worker, scheduled checks
│   │   ├── notifications/           Alert lifecycle and reconciliation
│   │   ├── audit/                   Append-only audit log
│   │   ├── ai-insights/             Optional diagnostic notes
│   │   ├── health/  redis/  client-errors/
│   │   ├── common/                  Filters, throttling, queue retention, logging, MQTT options
│   │   ├── config/                  Environment validation
│   │   └── database/                Data source, migrations, seed scripts
│   ├── test/                        End-to-end suites
│   └── scripts/                     OpenAPI export
├── frontend/
│   ├── src/
│   │   ├── app/                     Router, shell, query client
│   │   ├── design/                  Component library and tokens
│   │   ├── features/                One folder per product area
│   │   └── lib/                     API client, auth session, formatting, observability
│   ├── e2e/                         Playwright specs
│   └── scripts/                     Token build and lint guards
├── simulator/                       MQTT sensor simulator and asset config
├── docker/                          Mosquitto config, ACL, entrypoint
├── docs/                            Architecture, decisions, ERD
├── design-tokens/                   Design token source
├── DESIGN.md                        UI design system reference
├── docker-compose.yml
├── .env.example
└── .github/workflows/ci.yml
```

## Running Locally

**Prerequisites:** Docker with Compose, Node.js 22 and npm.

**1. Clone and configure**

```bash
git clone https://github.com/saif-ahmedcs/Maintelic.git
cd Maintelic
cp .env.example .env
```

Edit `.env` at the repository root (the backend reads it from there) and set these values:

| Variable                                           | Requirement                                                                                                            |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `MQTT_SIMULATOR_PASSWORD`, `MQTT_BACKEND_PASSWORD` | Required. Passwords for the two broker accounts.                                                                       |
| `JWT_SECRET`                                       | Required. At least 32 characters.                                                                                      |
| `DEFAULT_ADMIN_EMAIL`, `DEFAULT_ADMIN_PASSWORD`    | Required for seeding the first admin. The password must be at least 12 characters and cannot be the known placeholder. |
| `POSTGRES_PASSWORD`                                | Used by Compose to create the database; keep it consistent with the backend.                                           |
| `AI_INSIGHTS_ENABLED`, `GROQ_API_KEY`              | Optional. Enable diagnostic notes.                                                                                     |

Ports, hosts, and the database name ship with local defaults in `.env.example`. Leave `VITE_API_BASE_URL` empty so the frontend uses its dev proxy.

**2. Start the infrastructure**

```bash
docker compose up -d
```

This starts PostgreSQL 16 (plus a separate test database), Redis 7, Mosquitto, Adminer, the sensor simulator, and the frontend dev server. The simulator begins publishing immediately; readings for assets that do not exist yet are dropped until the demo data is seeded.

**3. Prepare and start the backend**

```bash
cd backend
npm ci
npm run migration:run     # apply schema migrations
npm run seed              # create the first admin user
npm run seed:demo         # demo plant, location, asset types, and the 5 simulated assets
npm run start:dev         # http://localhost:3000
```

The API serves interactive documentation at `http://localhost:3000/api/docs` and a health check at `http://localhost:3000/health`.

**4. Open the application**

The frontend container serves the app at **`http://localhost:5173/app/`**. Sign in with `DEFAULT_ADMIN_EMAIL` and `DEFAULT_ADMIN_PASSWORD`. To run the frontend outside Docker instead, stop the `frontend` Compose service and run `npm ci && npm run dev` in `frontend/`.

Within about a minute, the two drifting simulated assets cross 80 °C. Watch them turn critical, an automatic work order appear, and an alert arrive in the alert centre. Create additional users from the Users page; the temporary password is shown once. The demo seed creates assets only: spare parts, maintenance plans, and non-admin users are not seeded, so create them in the UI to try inventory, planned maintenance, and the technician flow.

**Running the tests**

```bash
# Backend (from backend/)
npm test                  # unit tests
npm run test:e2e          # end-to-end tests; needs the Compose stack running

# Frontend (from frontend/)
npm test                  # Vitest
npm run test:e2e          # Playwright; see playwright.config.ts and ci.yml for the setup it expects
```

The backend end-to-end suites use the separate `postgres_test` database. In test mode the backend loads `.env.test` before `.env`, so create a root `.env.test` that overrides `POSTGRES_PORT` (with the value of `POSTGRES_TEST_PORT`, default `5434`) and `POSTGRES_DB` (the Compose test database is named `<POSTGRES_DB>_test`).

## Documentation

- [Architecture](docs/architecture.md): system design and component responsibilities.
- [Design decisions](docs/design-decisions.md) and [decision log](docs/decisions.md): the reasoning behind the main trade-offs.
- [Entity-relationship diagram](docs/ERD.md): the core data model.
- [UI design system](DESIGN.md) and the [design tokens](design-tokens): the frontend visual language.
- **API reference:** interactive Swagger UI at `/api/docs` while the backend runs. Run `npm run export:openapi` in `backend/` to write the OpenAPI document to `docs/openapi.json` (generated, not committed).

## Copyright & Usage

> **© 2026 Saif Ahmed. All rights reserved.**
>
> This project and its source code are proprietary. No part of this project may be copied, modified, distributed, published, sublicensed, or used in whole or in part without explicit written permission from the author.
>
> For contribution requests, feature proposals, or other collaboration inquiries, please contact [saif.ahmed.softw.engineer@gmail.com](mailto:saif.ahmed.softw.engineer@gmail.com).
