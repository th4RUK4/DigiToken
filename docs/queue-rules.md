# DigiToken — Queue Rules & Operational Business Logic Specification

**Document Identifier:** `DIGITOKEN-SPEC-QUEUE-001`  
**SDLC Phase:** Phase 1 — Product & Requirements Analysis  
**Owner:** Product & Requirements Analyst (`product-analyst`)  
**Status:** Approved for Implementation  
**Target Audience:** Backend Architects, Frontend Technologists, QA Engineers, Operations Managers  
**Last Updated:** November 2026  

---

## 1. Executive Summary & System Objectives

The DigiToken Queue Management Platform delivers predictable, transparent, and fair customer queue handling across physical branch locations. The platform orchestrates two customer intake streams—**Walk-in Customers** and **Pre-booked Online Appointments**—through multi-teller dispatch counters with real-time feedback via Public TV Displays, Web Client Dashboards, and Server-Sent Events (SSE).

### Core Operational Goals
1. **Predictability:** Real-time Estimated Wait Time (EWT) dynamically responsive to active teller capacity and empirical service times.
2. **Equitable Prioritization:** Guaranteeing scheduled appointment arrival slots without starvation of walk-in patrons.
3. **Frictionless Teller Ergonomics:** Single-action "Call Next" dispatch with automated lifecycle resolution to minimize administrative latency.
4. **Resilient Recovery:** Explicit grace periods and re-slotting workflows for customer no-shows before final forfeiture.

---

## 2. User Personas & Wait-Time Journeys

### 2.1 Personas

| Persona | Role | Key Needs & Pain Points | Primary Interface |
| :--- | :--- | :--- | :--- |
| **Elena (Walk-in Customer)** | Arrives on-site without prior booking | Needs accurate wait estimation, clear mobile/visual alerts, freedom to step away without losing position. | Kiosk (`walkin.html`), Mobile Dashboard (`dashboard.html`), Display (`display.html`) |
| **David (Appointment Patron)** | Booked 15-minute time slot online | Expects on-time admission within $\pm 5\text{ mins}$ of scheduled slot; frustrated if unreserved walk-ins delay booking. | Online Portal (`service.html`), Mobile Tracker (`dashboard.html`) |
| **Priya (Teller / Counter Staff)** | Operates Counter 1..N | Needs zero-friction call workflows, visibility of current queue depth, quick no-show flagging without manual record keeping. | Admin Console (`admin.html`) |
| **Janith (Branch Operations Admin)** | Floor supervisor / Manager | Monitors SLAs, throughput, no-show rates, teller idle duration, and queue rebalancing. | Admin Analytics (`admin.html`, `notifications.html`) |

---

### 2.2 Customer Wait-Time Journey Map

```mermaid
flowchart TD
    subgraph Intake ["1. Intake & Check-in"]
        W1["Walk-in Arrival (Elena)"] --> Kiosk["Kiosk / Web Intake"]
        Kiosk --> IssueW["Issue Token: W-xxx"]
        A1["Appointment Arrival (David)"] --> CheckIn["Online/Kiosk Check-in"]
        CheckIn --> IssueA["Issue Token: A-xxx (Slot Assigned)"]
    end

    subgraph Waiting ["2. Active Queue & Monitoring"]
        IssueW --> WaitPool["Unified Waiting Queue Pool"]
        IssueA --> WaitPool
        WaitPool --> SSE["Live SSE Stream Updates"]
        SSE --> Display["Public TV Screen & Mobile View"]
        WaitPool --> Milestone["Milestone Alert (Position = 3)"]
    end

    subgraph Dispatch ["3. Counter Dispatch & Call"]
        Milestone --> Call["Teller Triggers 'Call Next'"]
        Call --> StatusServing["Status -> serving (Audio Chime / Visual Flash)"]
        StatusServing --> Present{"Customer Presents at Counter?"}
    end

    subgraph Resolution ["4. Resolution & Settlement"]
        Present -- Yes --> ServiceExec["Active Transaction Service"]
        ServiceExec --> Complete["Status -> completed (Teller calls next / marks done)"]
        Present -- No --> GracePeriod["Grace Period Timer (120s Total)"]
        GracePeriod --> Recovered{"Presents during grace?"}
        Recovered -- Yes --> ServiceExec
        Recovered -- No --> NoShow["Status -> no-show"]
        NoShow --> RecoveryWindow["15-Min Recovery Window (Re-slot to Next + 1)"]
    end
```

---

## 3. Token Prefix, Formatting, and Sequencing Rules

### 3.1 Token Prefix Structure

DigiToken partitions customer streams into unambiguous alphanumeric formats that guarantee instant visual recognition across customer receipts, teller UIs, and high-contrast TV displays.

```
+-------------------------------------------------------------+
| Token Syntax:  [PREFIX]-[SEQUENCE_NUMBER]                  |
| Example:       W-005  (Walk-in #5)                         |
| Example:       A-014  (Appointment #14)                    |
+-------------------------------------------------------------+
```

| Token Type | Prefix | Format Regex | Sequence Range | Description |
| :--- | :---: | :--- | :---: | :--- |
| **Walk-in Arrival** | `W` | `^W-\d{3}$` | `W-001` to `W-999` | Generated on-site via branch kiosk or immediate walk-in portal (`walkin.html`). |
| **Online Appointment** | `A` | `^A-\d{3}$` | `A-001` to `A-999` | Booked in advance for a targeted date and time window (`service.html`). |

### 3.2 Sequencing & Numbering Rules

1. **Independent Sequences:** `W` and `A` maintain separate sequence counters. Token `W-001` and `A-001` may co-exist concurrently.
2. **Padding Standard:** All sequence numbers are strictly 3-digit zero-padded (`001`, `002`, ..., `099`, `100`, ..., `999`).
3. **Daily Boundary & Reset:**
   - Both sequences start at `001` at `00:00:00` branch local time daily.
   - Historic tokens are archived or indexed with creation timestamp `created_at` to avoid collision in audit logs.
4. **Sequence Exhaustion & Rollover (`> 999`):**
   - If sequence exceeds `999` within the same business day, the platform triggers an overflow cycle:
     - `W-999` is succeeded by `W-1001` in the database, but displayed as `W-001` (Cycle 2) with a daily generation identifier in metadata.
     - Active tokens maintain unique database primary keys (`id BIGSERIAL`).

### 3.3 Atomic Sequence Generation Specification

To eliminate concurrency race conditions where simultaneous requests allocate identical token numbers, sequence reservation MUST adhere to atomic increment mechanics:

```sql
-- Production PostgreSQL Sequence Allocation Pattern
BEGIN;
SELECT nextval('token_seq_walkin') INTO v_seq;
INSERT INTO tokens (public_id, type, service, status, created_at)
VALUES ('W-' || LPAD(v_seq::text, 3, '0'), 'walkin', 'Cashier', 'waiting', NOW())
RETURNING id, public_id;
COMMIT;
```

---

## 4. Priority Allocation & Counter Dispatch Logic

### 4.1 Interleaving Dispatch Policy (Weighted Fair Queueing with Slot Reservation)

DigiToken implements an **Adaptive Interleaving Dispatcher** balancing scheduled appointment commitments with walk-in arrivals to prevent starvation.

```mermaid
flowchart TD
    Start["Teller Clicks 'Call Next'"] --> CheckAppt{"Is there an Appointment (A-xxx) checked in<br/>whose time slot is DUE?"}
    
    CheckAppt -- Yes --> DueCond{"Within Slot Window:<br/>[Scheduled - 5m, Scheduled + 10m]?"}
    DueCond -- Yes --> CallAppt["Dispatch Appointment Token (A-xxx)<br/>Priority Level: HIGH"]
    DueCond -- No, Late --> DowngradeLate["Mark Appointment as Delayed<br/>Merge into Next-Up Pool"]
    
    CheckAppt -- No --> CheckRatio{"Have 2 consecutive Appointments<br/>been called ahead of waiting Walk-ins?"}
    CheckRatio -- Yes --> ForceWalkIn["Anti-Starvation Trigger:<br/>Dispatch Longest Waiting Walk-in (W-xxx)"]
    CheckRatio -- No --> NextFIFO["Dispatch Highest Priority Waiting Token<br/>(Appointment takes precedence, else FIFO Walk-in)"]

    CallAppt --> AssignTeller["Assign to Requesting Teller Counter"]
    ForceWalkIn --> AssignTeller
    NextFIFO --> AssignTeller
    DowngradeLate --> NextFIFO
```

### 4.2 Priority Tier Definitions

| Tier | Token Class | Condition / Eligibility | SLA Guarantee |
| :---: | :--- | :--- | :--- |
| **Tier 1 (High)** | Appointment (`A-xxx`) | Customer checked in and current time is within **Slot Window** ($T_{\text{slot}} - 5\text{m} \le T_{\text{current}} \le T_{\text{slot}} + 10\text{m}$). | Served within 10 minutes of scheduled slot time. |
| **Tier 2 (Standard)** | Walk-in (`W-xxx`) | Standard on-site arrival, ordered by strict First-In, First-Out (FIFO) timestamp. | Average wait $\le 20\text{ mins}$; max wait $\le 45\text{ mins}$. |
| **Tier 3 (Grace Re-slot)** | Re-slotted (`no-show` recovery) | Customer missed original call but checked in within the 15-minute recovery window. | Slotted at `Now Serving + 1` (immediately following current active transaction). |
| **Tier 4 (Late Booking)** | Late Appointment (`A-xxx`) | Arrives $> 10\text{ mins}$ past scheduled window. | Converted to FIFO equivalent with walk-in queue priority. |

### 4.3 Anti-Starvation Rule (Max 2:1 Interleaving)
To prevent peak appointment periods from indefinitely stalling walk-in patrons:
- If both `A-xxx` (Tier 1) and `W-xxx` (Tier 2) are in queue, the dispatch engine allows a **maximum ratio of 2 appointments to 1 walk-in**.
- If a walk-in token has been in `waiting` status for $> 30\text{ minutes}$, its priority escalates to Tier 1, preempting non-urgent appointments.

---

## 5. Token State Transition Lifecycle

### 5.1 Supported States

DigiToken strictly defines four primary states:

1. `waiting`: The token is placed in queue, awaiting teller dispatch.
2. `serving`: The token is actively called and assigned to an active counter/teller.
3. `completed`: The customer transaction is concluded.
4. `no-show`: The customer was called to the counter but failed to report within the grace period.

```mermaid
stateDiagram-v2
    [*] --> waiting : Token Created (Kiosk / Online Check-in)
    
    waiting --> serving : Teller clicks "Call Next" / Dispatched
    
    serving --> completed : Service Finished OR Next Token Called
    
    serving --> no_show : 2 Unanswered Calls + 120s Grace Expired
    
    no_show --> waiting : Customer Recovers within 15 mins (Re-slotted: Next + 1)
    
    no_show --> [*] : Recovery Window Expires (Terminal State)
    
    completed --> [*] : Archived / Logged (Terminal State)
```

### 5.2 Transition Rules & Invariants

| From State | Target State | Triggering Event | Validation Rules & Side Effects |
| :--- | :--- | :--- | :--- |
| `[*] (None)` | `waiting` | Customer booking / kiosk issue (`POST /api/tokens`) | Validates payload (`type`, `service`). Sequence auto-assigned. Broadcasts `queue-updated`. |
| `waiting` | `serving` | Teller clicks "Call Next" (`PATCH /api/tokens/:id/status`) | **Auto-Completion Invariant:** The counter's currently `serving` token is atomically shifted to `completed`. Broadcasts `queue-updated` and SSE notification. |
| `serving` | `completed` | Transaction finishes OR subsequent token called | Counter status cleared. Timestamps recorded (`service_duration = now - served_at`). |
| `serving` | `no_show` | Teller clicks "No Show" after elapsed grace period | Sets `no_show_at = NOW()`. Opens 15-minute recovery window. Broadcasts alert. |
| `no_show` | `waiting` | Admin / Kiosk re-slots customer within 15 minutes | **Single Re-slot Invariant:** Allowed exactly once per token. Placed at `Now Serving + 1`. Flagged `is_reslotted: true`. |
| `no_show` | `completed` | *Disallowed* | Direct transition forbidden. Must re-slot to `waiting` and be served. |
| `completed` | Any | *Disallowed* | `completed` is an immutable terminal state. |

### 5.3 Automated Auto-Completion Invariant

To ensure teller ergonomics and eliminate double-handling:
- When a teller counter dispatches a new token into `serving`, any token currently held in `serving` by that counter (or in single-teller deployment, system-wide) is **automatically committed to `completed`**.
- This matches the operational rule in `server.js`:
  ```javascript
  if (body.status === 'serving') {
    store.tokens.forEach(item => {
      if (item.status === 'serving') item.status = 'completed';
    });
  }
  token.status = body.status;
  ```

---

## 6. No-Show Management, Grace Periods, and Recovery Policy

When a token is called to a counter, physical distance or distractions can cause customer delays. DigiToken enforces a balanced grace and recovery protocol to uphold customer satisfaction while preserving branch throughput.

```mermaid
sequenceDiagram
    autonumber
    actor Teller as Priya (Teller - Counter 1)
    participant Engine as Queue Dispatcher
    participant Screen as Public TV & Audio Chime
    actor Customer as Elena (Customer W-005)

    Teller->>Engine: Click "Call Next" (W-005)
    Engine->>Screen: Display "W-005 -> Counter 1" + Audio Chime #1
    Engine->>Customer: SSE Push Notification ("You are being served at Counter 1")
    Note over Engine,Customer: Grace Phase 1 (60s timer starts)

    alt Customer presents within 60s
        Customer->>Teller: Arrives at Counter 1
        Teller->>Engine: Proceed Service
    else No arrival after 60s
        Teller->>Engine: Click "Recall" (2nd Chime)
        Engine->>Screen: Flash "W-005" (Urgent) + Audio Chime #2
        Engine->>Customer: Urgent Push Alert ("Second Call: Please report to Counter 1")
        Note over Engine,Customer: Grace Phase 2 (Additional 60s timer)
        
        alt Customer presents within Grace 2
            Customer->>Teller: Arrives at Counter 1
            Teller->>Engine: Proceed Service
        else Total 120s elapsed without appearance
            Teller->>Engine: Click "No Show"
            Engine->>Engine: Transition W-005 to status 'no-show'
            Engine->>Screen: Clear W-005 from Active Counter
            Engine->>Customer: Alert: "Token W-005 marked No-Show. Re-slot available for 15 mins."
            Teller->>Engine: Call Next Token (A-015)
        end
    end

    opt Customer Returns within 15-Minute Recovery Window
        Customer->>Teller: Reports to Supervisor / Kiosk: "I missed my call"
        Teller->>Engine: Action "Re-slot Token W-005"
        Engine->>Engine: Validates recovery window (<= 15 mins) & re-slot count (= 0)
        Engine->>Engine: Insert W-005 at Position: "Now Serving + 1"
        Engine->>Customer: Push Confirmation ("You are re-slotted: Next in line")
    end
```

### 6.1 Call & Grace Period Timeline

1. **Initial Call (00:00):** Visual flashing on TV screen, high-frequency audio chime, status shifts to `serving`.
2. **Grace Buffer 1 (60 seconds):** Counter holds for customer arrival.
3. **Recall (01:00):** If unattended, teller clicks "Recall". Broadcasts repeat chime and high-priority visual banner.
4. **Grace Buffer 2 (60 seconds):** Additional 60-second window (cumulative 120 seconds).
5. **Mark No-Show (02:00):** If counter remains empty after 120 seconds, teller clicks "No Show". Counter is immediately freed for the next customer.

### 6.2 The 15-Minute Re-slot Recovery Policy

- **Recovery Eligibility:** A customer marked `no-show` has a strict **15-minute recovery window** from the `no_show_at` timestamp.
- **Re-slot Positioning (`Next + 1` Rule):**
  - Instead of resetting to the end of the entire queue (which could add 45+ minutes), the customer is placed at **`Position = 2`** (the token directly following the currently serving customer).
  - This respects the customer's prior wait time without interrupting the patron actively being served.
- **Single-Recovery Invariant:** Exactly **one (1)** re-slot is permitted per token. If a re-slotted customer no-shows a second time, the token transitions permanently to `expired` and cannot be re-slotted.

---

## 7. Wait-Time Estimation Algorithm (EWT)

### 7.1 Mathematical Formulation

Estimated Wait Time (EWT) for a token at waiting position $Pos_i$ is calculated using the multi-server queue formula:

$$EWT_i = \left\lceil \frac{Pos_i \times S_{\text{avg}}}{N_{\text{active}}} \right\rceil + R_{\text{serving}}$$

Where:
- $EWT_i$: Estimated wait time in whole minutes for token $i$.
- $Pos_i$: The 1-based sequential position of token $i$ among all active `waiting` tokens ahead of it for the given service.
- $S_{\text{avg}}$: Mean service duration (in minutes) for the requested service category (derived from rolling 30-day baseline or moving average of last 20 completions).
- $N_{\text{active}}$: Count of currently operational counters assigned to the service category ($N_{\text{active}} \ge 1$).
- $R_{\text{serving}}$: Residual estimated time remaining for currently active `serving` tokens, defined as:
  $$R_{\text{serving}} = \max\left(0, \frac{\sum_{k=1}^{N_{\text{active}}} \max(0, S_{\text{avg}} - \Delta t_k)}{N_{\text{active}}}\right)$$
  *(where $\Delta t_k$ is the elapsed minutes since counter $k$ started serving its active token).*

### 7.2 Service Time Standards ($S_{\text{avg}}$)

| Service Category | Default Baseline $S_{\text{avg}}$ | Minimum Bound | Maximum Bound |
| :--- | :---: | :---: | :---: |
| **General Inquiry / Collection** | 3.5 minutes | 1.0 min | 7.0 mins |
| **Bank Service / Account Services** | 6.0 minutes | 2.0 mins | 15.0 mins |
| **Loan & Mortgage Consultation** | 18.0 minutes | 8.0 mins | 35.0 mins |
| **Cash Deposit / Withdrawal** | 4.0 minutes | 1.5 mins | 8.0 mins |

### 7.3 Calculation Walk-through Examples

#### Scenario A: High Counter Capacity
- Service: Bank Service ($S_{\text{avg}} = 6\text{ mins}$)
- Active Counters: $N_{\text{active}} = 3$ (Counters 1, 2, 3 active)
- Position of Customer W-018: $Pos_i = 6$ (6th waiting customer)
- Average residual serving time: $R_{\text{serving}} \approx 2\text{ mins}$

$$EWT = \left\lceil \frac{6 \times 6}{3} \right\rceil + 2 = 12 + 2 = \mathbf{14\text{ minutes}}$$

#### Scenario B: Single Active Teller (Bottleneck)
- Service: General ($S_{\text{avg}} = 4\text{ mins}$)
- Active Counters: $N_{\text{active}} = 1$
- Position of Customer A-019: $Pos_i = 4$
- Residual serving time: $R_{\text{serving}} \approx 1\text{ min}$

$$EWT = \left\lceil \frac{4 \times 4}{1} \right\rceil + 1 = 16 + 1 = \mathbf{17\text{ minutes}}$$

### 7.4 Edge Case Handlers

1. **Zero Active Tellers ($N_{\text{active}} = 0$):**
   - If all tellers go on break or log off, $N_{\text{active}}$ is clamped to 1 in the divisor for calculating structural queue duration, but the customer UI flags:  
     `"All counters currently on hold. Estimated wait will resume shortly."`
2. **Negative Residuals ($\Delta t_k > S_{\text{avg}}$):**
   - If a transaction exceeds the expected duration, $S_{\text{avg}} - \Delta t_k$ evaluates to negative. The $\max(0, \dots)$ clamping prevents wait time from artificially dropping.
3. **Queue Position 1 ($Pos_i = 1$):**
   - Display shows: `"You're Up Next! (~1-3 mins)"`.

---

## 8. Customer and Admin Notification Rules

### 8.1 Multi-Channel Notification Matrix

```mermaid
flowchart LR
    Event["Queue Event Trigger"] --> Engine["Notification Dispatcher"]
    
    Engine --> SSE["Browser / Mobile SSE Event"]
    Engine --> Display["TV Display Chime & Banner"]
    Engine --> SMS["SMS / WhatsApp Gateway"]
    Engine --> Admin["Admin Supervisory Bell"]
```

| Event Trigger | Recipient | Channel(s) | Notification Payload / Message Template | Condition / Throttle |
| :--- | :--- | :--- | :--- | :--- |
| **Token Created** | Customer | Web / SMS | `"Token {token_id} issued. Your position: #{pos}. Est. wait: {ewt} mins."` | Immediate upon token generation. |
| **Approaching Queue Milestone** | Customer | Web SSE / SMS | `"Getting Close! Token {token_id} is now #{pos} in line (~{ewt}m). Please stay near the lobby."` | Triggered when token position reaches **$Pos = 3$**. |
| **Next-in-Line Alert** | Customer | Web SSE / SMS | `"You are next! Token {token_id} will be called shortly."` | Triggered when token position reaches **$Pos = 1$**. |
| **Called to Counter** | Customer & Lobby | TV Display + Audio + Web | `"Token {token_id}, please proceed to Counter {counter_num}."` | Immediate when status transitions to `serving`. |
| **Recall Chime** | Customer & Lobby | TV Flash + Loud Chime + Push | `"Second Call: Token {token_id} at Counter {counter_num}."` | Triggered if teller clicks Recall after 60s. |
| **No-Show Recorded** | Customer | SMS / Web Push | `"Your token {token_id} was marked no-show. You have 15 minutes to re-slot your token."` | Immediate when status transitions to `no-show`. |
| **Service Completed** | Customer | Web Push / SMS | `"Thank you for visiting DigiToken. Service {service} is complete."` | Immediate when status transitions to `completed`. |
| **SLA Wait Breach Alert** | Branch Admin | Admin Banner (`notifications.html`) | `"ALERT: Queue wait time exceeded 30 mins for service '{service}' ({count} tokens waiting)."` | Triggered when any token exceeds 30m in `waiting`. |
| **Counter Idle Warning** | Branch Admin | Admin Bell | `"Counter {counter_num} has been idle for > 5 minutes with {queue_count} customers waiting."` | Triggered when a teller has no serving token for 5m while queue $> 0$. |

### 8.2 SSE Broadcast Contract

All client devices (mobile dashboards, admin panels, public display screens) subscribe to real-time events over `GET /api/events`. The payload conforms to the event types below:

```json
// Event: queue-updated
{
  "event": "queue-updated",
  "data": {
    "tokens": [
      {
        "id": "A-014",
        "type": "online",
        "service": "Bank Service",
        "status": "serving",
        "counter": "Counter 1",
        "time": "10:00 AM"
      },
      {
        "id": "W-005",
        "type": "walkin",
        "service": "General",
        "status": "waiting",
        "position": 1,
        "estimatedWaitMin": 4,
        "time": "10:12 AM"
      }
    ]
  }
}
```

```json
// Event: notification
{
  "event": "notification",
  "data": {
    "id": "c1f7b0a8-d98c-4f71-a4b5-6f9a0b123456",
    "tokenId": "W-005",
    "channel": "browser",
    "message": "Your token W-005 is now being served at Counter 1.",
    "status": "delivered",
    "createdAt": "2026-11-27T10:15:00.000Z"
  }
}
```

---

## 9. Business Acceptance Criteria (Given / When / Then)

### Feature 1: Token Prefix & Sequence Generation
```gherkin
Scenario: Generating a Walk-in token
  Given a customer selects "General Inquiry" on the walk-in terminal
  And the highest existing walk-in token for the day is "W-004"
  When the kiosk submits a creation request for type "walkin"
  Then the system creates a new token with ID "W-005"
  And the token status is set to "waiting"
  And an SSE event "queue-updated" is broadcast to all active displays.

Scenario: Generating an Online Appointment token
  Given a pre-booked customer checks in for an appointment slot
  And the highest existing appointment token is "A-013"
  When the appointment intake completes
  Then the system creates a new token with ID "A-014"
  And the token type is "online"
  And the token status is set to "waiting".
```

### Feature 2: Priority Dispatch & Interleaving
```gherkin
Scenario: Appointment token elevated during its active slot window
  Given token "A-015" has an appointment booked for 10:30 AM
  And the current time is 10:28 AM (within the -5m slot window)
  And walk-in token "W-008" has been waiting since 10:15 AM
  When Teller 1 clicks "Call Next"
  Then the system selects "A-015" ahead of "W-008"
  And "A-015" transitions to status "serving".

Scenario: Walk-in starvation prevention after consecutive appointments
  Given two consecutive appointment tokens ("A-011", "A-012") have just been served
  And walk-in token "W-006" is waiting
  And appointment token "A-013" is also waiting
  When Teller 1 clicks "Call Next"
  Then the system enforces the 2:1 ratio policy
  And dispatches walk-in token "W-006" to Counter 1.
```

### Feature 3: Single Serving Invariant & Auto-Completion
```gherkin
Scenario: Automatically completing a currently serving token
  Given Counter 1 is currently serving token "A-014"
  And token "W-005" is in state "waiting"
  When the teller at Counter 1 calls "W-005" (PATCH status to "serving")
  Then token "A-014" automatically transitions to "completed"
  And token "W-005" transitions to "serving"
  And both changes are persisted atomically to the store.
```

### Feature 4: No-Show Grace Period and Recovery Re-slotting
```gherkin
Scenario: Customer fails to present within grace period
  Given token "W-005" was called to Counter 1 at 10:15:00 AM
  And a recall chime was triggered at 10:16:00 AM
  And the customer has not presented by 10:17:01 AM (120s elapsed)
  When the teller clicks "No Show"
  Then token "W-005" transitions to status "no-show"
  And the customer is notified with a 15-minute recovery expiration.

Scenario: Customer recovers within the 15-minute window
  Given token "W-005" transitioned to "no-show" at 10:17:00 AM
  And current time is 10:24:00 AM (7 minutes elapsed <= 15 minutes)
  And token "W-005" has not been previously re-slotted
  When the customer requests recovery at the kiosk or counter
  Then the system transitions "W-005" back to "waiting"
  And inserts "W-005" at position "Now Serving + 1" (ahead of standard FIFO queue)
  And increments the token's re-slot counter to 1.

Scenario: Customer attempts secondary re-slotting
  Given token "W-005" was already re-slotted once
  And the customer fails to present a second time
  When the teller marks "No Show"
  Then token "W-005" transitions to "no-show"
  And further re-slot requests are rejected with "Recovery limit exceeded".
```

### Feature 5: Dynamic Wait-Time Recalculation
```gherkin
Scenario: Wait time recalculation upon counter closure
  Given 3 counters are actively serving Bank Service tokens ($S_avg$ = 6 mins)
  And token "W-020" is waiting at position 6 with EWT 12 mins
  When Teller 2 and Teller 3 log off, reducing active counters to 1
  Then the EWT for "W-020" is recalculated to 36 mins
  And the updated EWT is broadcast via SSE to the customer's dashboard.
```

---

## 10. Edge Cases & Resilience Rules

| Edge Case Scenario | Potential Failure / Risk | Mandatory System Behavior |
| :--- | :--- | :--- |
| **Simultaneous "Call Next" by Two Tellers** | Race condition: Both tellers assigned the same waiting token. | Atomic transactional select (`SELECT ... FOR UPDATE SKIP LOCKED` or single-threaded event loop lock). Teller A gets Token 1; Teller B gets Token 2. |
| **All Active Counters Close / Go on Break** | Division by zero in EWT calculation ($N_{\text{active}} = 0$). | Clamps divisor to 1 for math safety; UI displays `"Counters on Hold"` status banner with pause icon. |
| **Customer Abandons Queue Silently** | Ghost tokens blocking the top of the queue. | Teller executes No-Show protocol after 120s; queue resumes immediately without backlog. |
| **Network Interruption on Client SSE** | Client dashboard shows stale queue position. | Web client features auto-reconnect with 5000ms backoff (`retry: 5000`) and polls `GET /api/queue` on reconnect. |
| **Mid-Day Database Sequence Reset** | Token number collision. | Sequence reset occurs strictly once per 24 hours at midnight; intraday resets are explicitly forbidden by database schema constraints. |

---

## 11. Appendix: Database Schema Alignment

To support the operational rules specified herein, the PostgreSQL target schema in `DigiToken/docs/postgresql-schema.sql` is aligned with the following attributes:

```sql
-- Architectural Reference for DigiToken Production Migration
CREATE TABLE tokens (
  id BIGSERIAL PRIMARY KEY,
  public_id VARCHAR(20) NOT NULL UNIQUE,          -- 'W-001', 'A-014'
  type VARCHAR(10) NOT NULL CHECK (type IN ('walkin', 'online')),
  service VARCHAR(100) NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'waiting'
    CHECK (status IN ('waiting', 'serving', 'completed', 'no-show')),
  counter_id VARCHAR(20),                          -- e.g. 'Counter 1'
  reslot_count INT NOT NULL DEFAULT 0 CHECK (reslot_count <= 1),
  no_show_at TIMESTAMPTZ,
  served_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_tokens_dispatch 
  ON tokens(status, type, created_at) 
  WHERE status = 'waiting';

CREATE INDEX idx_tokens_public_id ON tokens(public_id);
```

---
*DigiToken Specification `DIGITOKEN-SPEC-QUEUE-001` — Authored and maintained by the Product & Requirements Analyst.*
