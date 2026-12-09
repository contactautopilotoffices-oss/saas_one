# VMS — Implementation Plan (build on top, lose nothing)

> Branch `feature/vms-enterprise` (worktree `.claude/worktrees/vms-enterprise`). Companion docs:
> [audit](VMS_EXISTING_ARCHITECTURE_AUDIT.md) · [security & privacy](VMS_SECURITY_AND_PRIVACY.md) · [face recognition](VMS_FACE_RECOGNITION.md)

## Decisions recorded (2026-12-09)

| Topic | Decision | Source |
|---|---|---|
| Old data | **No existing row, column, ID or photo is deleted or rewritten.** Everything new is added next to it. | User |
| Aadhaar | **Offline Secure QR scan only, always optional.** No UIDAI licence, no DigiLocker, and the full number is never stored. | User |
| Approval | **Not mandatory.** Host and security approval are per-property/per-category switches, off by default. | User ("should not be mandatory"). If "not mandatory" referred only to Aadhaar, approval stays a per-property switch either way. |
| Other open questions (Q1–Q17 in the audit) | Built on the recommended answer, behind a per-property switch, so any of them can be changed later without touching data | Default until you say otherwise |

## 1. How old data is protected

1. **Additive only.** New tables, plus new nullable columns on `visitor_logs`. No `DROP`, no `RENAME`, no type change, no `DELETE`. The only `UPDATE` fills the *new* columns.
2. **Snapshot first.** Script 1 copies `visitor_logs` and `visitor_id_counters` into `vms_backup_*_20261209` before touching anything.
3. **Old code keeps working unchanged.**
   - The current kiosk, dashboards, export and notifications read and write the same columns as today.
   - Database triggers keep the new columns in step with whatever the old code writes. For example, an old checkout also moves the new state to `CHECKED_OUT`, and an old check-in still gets a visitor profile.
4. **No notifications are triggered by the migration.**
   - The backfill updates only new columns.
   - The existing outbox trigger fires only on insert or on an `approval_status` change.
   - The script aborts if any row has a NULL `approval_status`, the one case where the old trigger would fire.
5. **Old visitor IDs stay valid.** `PROP-001-00006` keeps working for checkout at the kiosk. New, unguessable checkout credentials are *added*; the old ones are not replaced.
6. **Old photos stay where they are** until the private-bucket switch (P0.5). That step *copies* them first, keeps the old URL in a new column, and only then closes public access.
7. **Every script has a rollback script.** Rollback drops only what the script added. The backup tables are kept until you delete them.
8. **You run every SQL script yourself** in the Supabase SQL editor. Each script ends with verification queries that show row counts before and after.

## 2. Phases

Each phase is a separate commit or PR, with its own SQL file (`sql/vms_pN_*.sql`, mirrored in `supabase/migrations/`) and rollback (`sql/vms_pN_*_rollback.sql`). New behaviour stays behind the property switch `property_features.visitor_management` until its tests pass.

### P1 — Data foundation (no visible change)
- **Database:**
  - `vms_visitors` (one profile per org, keyed on the normalised mobile)
  - `vms_visitor_consents`
  - `vms_id_verifications`
  - `vms_visit_events` (append-only)
  - `vms_kiosk_devices`
  - new `visitor_logs` columns: `visitor_ref_id`, `visit_state`, `source`, `idempotency_key`, `checkout_token_hash`, `expected_*`, `id_verification_id`, `otp_verified_at`
  - lifecycle function `vms_transition_visit`
  - sync triggers
  - backfill of the 234 visits into profiles (visitors whose name differs between visits are marked `needs_review`)
  - generalised OTP columns on `vms_face_otp_challenges`
  - `vms_policy` jsonb on `vms_face_settings` (org floor)
- **Code:**
  - `backend/lib/vms/` with `identity.ts`, `lifecycle.ts`, `settings.ts` (typed per-property config + org floor), `phone.ts`
  - unit tests
- **Rollback:** `sql/vms_p1_foundation_rollback.sql`
- **Risk:** low. It is all additive, and old screens do not read the new columns.

### P0.5 — Security hardening (after P1, because it needs `vms_kiosk_devices`)
- Kiosk pairing: an admin generates a 6-digit pairing code and the tablet stores a device token.
  - Old unpaired kiosks keep working during a **grace period**, with every request logged.
  - After the grace date, unpaired kiosks are blocked.
- Checkout and photo upload require a paired kiosk or a signed-in property member.
- Property guards on `force-checkout` and `properties/[id]/vms-summary`.
- Input validation (zod) and escaping in `.or()` search filters.
- Database-backed rate limits on public endpoints.
- Private bucket `vms-private` with signed URLs. Copy the 180 photos, keep `legacy_photo_url`, then set `visitor-photos` to private and point the proxy at signed URLs.
- Check and repair the outbox trigger (`20260924000001` issue).
- Clean up RLS (remove `OR true` and the hard-coded email).

### P2 — Pre-registration and invitations
- **Database:** `vms_invitations` (token hash, QR token hash, states INVITED → REGISTRATION_PENDING → REGISTRATION_COMPLETED → PENDING_APPROVAL → READY_FOR_ARRIVAL / REJECTED / CANCELLED / EXPIRED) and `vms_invitation_guests`.
- **UI:**
  - "Invite Visitor" for employees and tenants
  - the public `/visitor/register/[token]` page (mobile-first, OTP, details, photo, optional Aadhaar QR, privacy notice, consent)
  - QR pass
  - reception "Scan QR"
- **OTP:** WhatsApp `vms_visitor_otp_v1`, falling back to email, falling back to manual verification by a guard.
- **Approvals:** optional, with alternate approver, escalation, reschedule and cancel.
- On arrival the invitation becomes a `visitor_logs` row, so every old screen shows it.

### P3 — Smart check-in (face)
Merge VMS Face into the main VMS. Details are in [VMS_FACE_RECOGNITION.md](VMS_FACE_RECOGNITION.md).

### P4 — Identity directory and Aadhaar Secure QR
- Visitor directory with a timeline of visits across properties (filtered by what the caller may see), duplicate merge, phone change, consent withdrawal and deletion requests.
- **Aadhaar Secure QR (offline, optional):**
  1. Scan the QR with the tablet camera.
  2. Decode it on the server: big-integer → bytes → decompress → fields.
  3. Verify the signature with **UIDAI's public certificate** (you download it from UIDAI; it is stored as a config file, not a secret).
  4. Compare the name with the visitor's name.
  5. Store only: method, result, `XXXX-XXXX-1234`, the verified name, whether the signature was valid, timestamp and verifier. The Aadhaar photo, address and QR payload are **discarded** after the check.
  6. Old plain-XML QR codes (pre-2018 cards) have no signature, so they are recorded as "sighted, not verified".
  - Other IDs (DL, PAN, passport, voter ID, company ID) are recorded as "sighted by guard".

### P5 — Tablet reception and operations
- Dedicated tablet workspace:
  - main actions: Smart Check-in / New Visitor / Scan QR / Expected / Check-out / Inside
  - counters: Expected Today, Pre-Registered, Awaiting Approval, Inside, Out Today, Verification Issues
- Overdue alerts, emergency roll-call, server-side export, offline queue with idempotency keys, session lock.

## 3. Visit lifecycle

- Pre-arrival states live on `vms_invitations` (P2).
- From arrival onwards the state lives on `visitor_logs.visit_state`. The old `status` column is kept in step, so the old screens stay right.

```mermaid
stateDiagram-v2
  [*] --> ARRIVED : desk / kiosk / QR / face
  ARRIVED --> PENDING_VERIFICATION
  ARRIVED --> PENDING_APPROVAL
  ARRIVED --> CHECKED_IN
  PENDING_VERIFICATION --> PENDING_APPROVAL
  PENDING_VERIFICATION --> CHECKED_IN
  PENDING_APPROVAL --> PENDING_VERIFICATION
  PENDING_APPROVAL --> CHECKED_IN
  PENDING_APPROVAL --> REJECTED
  ARRIVED --> REJECTED
  ARRIVED --> CANCELLED
  CHECKED_IN --> CHECKED_OUT
  CHECKED_IN --> MANUALLY_CLOSED
  PENDING_APPROVAL --> CHECKED_OUT : visitor left
  PENDING_VERIFICATION --> MANUALLY_CLOSED
```

| `visit_state` | Old `status` | Old `approval_status` |
|---|---|---|
| ARRIVED, PENDING_VERIFICATION, PENDING_APPROVAL | checked_in | pending (unchanged) |
| CHECKED_IN | checked_in | approved / unchanged |
| CHECKED_OUT, MANUALLY_CLOSED, REJECTED, CANCELLED | checked_out | unchanged / rejected |

- Every change goes through `vms_transition_visit()`. It is one atomic `UPDATE … WHERE visit_state = <allowed from>` and is written to `vms_visit_events` by a trigger.
- A duplicate check-in or checkout matches no row and returns a clear error.

## 4. Per-property configuration (`property_features`, key `visitor_management`)

Stored in `settings` jsonb, validated server-side by `backend/lib/vms/settings.ts`, and limited by the org floor in `vms_face_settings.vms_policy`:

```jsonc
{
  "mode": "SIMPLE",                    // SIMPLE | SMART | HYBRID
  "journeys": { "walk_in": true, "pre_registration": false, "qr_pass": false, "kiosk_self_checkin": true, "returning_lookup": true },
  "otp": { "when": "never", "channels": ["whatsapp", "email"] },   // never | new_visitors | every_visit
  "photo": "optional",                 // off | optional | required
  "id_verification": { "mode": "off", "methods": ["aadhaar_secure_qr", "driving_licence", "pan", "passport", "voter_id", "company_id"] }, // off | optional | required_by_category
  "face": { "recognition": false, "enrollment": false },
  "approval": { "host": "off", "security": "off", "timeout_min": 15, "alternate_approver_id": null, "escalate_to_security": true }, // off | required | by_category
  "categories": [ { "key": "visitor", "label": "Visitor", "host_approval": false, "id_required": false } ],
  "timing": { "invite_expiry_hours": 48, "early_minutes": 60, "late_minutes": 120, "max_visit_hours": 12, "auto_checkout_at": "23:59" },
  "data": { "retention_months": 12, "cross_property_lookup": true }
}
```

With no row, the defaults are exactly today's behaviour: walk-in plus kiosk, no OTP, optional photo, no approval gate.

## 5. Rollback summary

| Script | Rollback | Data effect of rollback |
|---|---|---|
| `vms_p1_foundation.sql` | `vms_p1_foundation_rollback.sql` | Drops only the new tables, columns, functions and triggers. `visitor_logs` rows are untouched; backups are kept. |
