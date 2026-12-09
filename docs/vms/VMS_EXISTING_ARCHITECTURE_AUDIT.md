# VMS — Existing Architecture Audit (Phase 0)

> Status: **Phase 0 discovery. Nothing in code, schema or config was changed.**
> Date: 2026-12-09 · Work branch: `feature/vms-enterprise` (worktree `.claude/worktrees/vms-enterprise`, based on `origin/main` @ `24eff7e8`). The audit was read on `codex/bug-fixes`. Every VMS, VMS Face, auth, AiSensy and token file is identical between the two branches, so the line numbers apply.
> Sources: a read of the repository, plus **read-only** queries against the live Supabase project (the one in `.env`).
> Everything marked **[live]** was confirmed against the production database. Everything marked **[unverified]** could not be confirmed.

---

## 0. Summary of findings

1. **The system is not one VMS but two, and they share almost nothing:**
   - **Live VMS.** Table `visitor_logs`, routes under `app/api/vms/*`, a public kiosk. It is used in production: **[live]** 234 visits across 4 properties in 1 org.
   - **VMS Face ("Smart VMS").** Tables `vms_face_*`, routes under `app/api/vms-face/*`, BioFRQ face provider, Bolna host calls, AiSensy OTP. It is built but marked *"not yet run end to end"* (`docs/VMS_BIOFRQ_PLAN.md:3`), and it shows only in the Tech dashboard. **[live]** It has 0 profiles, 0 visits and 3 OTP challenges.
   - **A third set of orphan tables exists live:** `visitor_face_profiles`, `visitor_consent_otps`, `visitor_face_deletions`. They are not in any migration (only mentioned in `docs/VMS_BIOFRQ_PLAN.md`) and each has 0 rows.
2. **No central visitor identity exists.** Each visit stores `name` and `mobile` again. **[live]** There are 174 distinct mobiles across 234 visits, and 20 of those mobiles appear more than once. These are returning visitors who already have duplicate records.
3. **The live VMS has serious security gaps that must be fixed before more sensitive data (OTP, ID, face) is stored.** See §9. In short:
   - Check-in, checkout and photo upload are unauthenticated service-role writes.
   - Visitor IDs are sequential.
   - Photos sit in a **public** bucket.
   - `force-checkout` and the property `vms-summary` have no property authorisation.
4. **A lot can be reused:**
   - `callerAccess` guards
   - the `event_outbox` → omnichannel pipeline
   - the AiSensy service, which already supports copy-code OTP buttons
   - `EmailService` (Resend, then SMTP)
   - the VMS Face OTP and BioFRQ code
   - the hashed single-use token pattern in `backend/lib/emailActions/tokens.ts`
   - `property_features` for per-property config
5. **There is no mobile (Expo) app in this repo.** If one exists, it lives elsewhere and was not audited (§7).

---

## 1. Existing VMS architecture

```mermaid
flowchart LR
  subgraph Public["Public, no login"]
    K["/kiosk/[propertyId]<br/>app/kiosk/[propertyId]/page.tsx<br/>VMSKiosk.tsx"]
  end
  subgraph Dash["Role dashboards (signed in)"]
    PA[PropertyAdminDashboard] --> VAD[VMSAdminDashboard]
    SD[SecurityDashboard] --> VAD
    SD --> K2[VMSKiosk embedded]
    ST[StaffDashboard / MstDashboard] --> VAD
    OA[OrgAdminDashboard / TechDashboard] --> VOD[VMSOrgVisitorDashboard]
    TD[TenantDashboard] --> TVM[TenantVisitorManagement]
    TECH[TechDashboard] --> VF[VMSFace* — testing]
  end
  K -->|POST/PATCH, no auth| API1["/api/vms/[propertyId]"]
  K -->|POST, no auth| PH["/api/vms/[propertyId]/photos"]
  K -->|GET, anon allowed| HO["/api/vms/[propertyId]/hosts"]
  VAD --> API1
  VAD --> FC["/api/vms/[propertyId]/force-checkout"]
  VOD --> ORG["/api/vms/org/[orgId]"]
  TVM --> API1
  API1 -->|service role| VL[(visitor_logs)]
  PH -->|service role| BK[(bucket visitor-photos — PUBLIC)]
  VL -->|trigger fn_vms_visitors_outbox| EO[(event_outbox)]
  EO --> PE["/api/webhooks/process-event<br/>/api/cron/sweep-outbox"]
  PE --> NS[NotificationService<br/>push / email / voice] & WA[WhatsAppEventProcessor → whatsapp_queue → AiSensy]
  VF --> VFAPI["/api/vms-face/*"] --> VFT[(vms_face_*)]
  VFAPI --> BIO[BioFRQ API] & BOL[Bolna voice] & AIS[AiSensy OTP]
```

### Where VMS is mounted

| Dashboard (file in `frontend/components/dashboard/`) | Roles | VMS component |
|---|---|---|
| `PropertyAdminDashboard.tsx` (L53, L725, L916) | property_admin, ops_super_admin | `VMSAdminDashboard`, `vms-summary` tiles (L1388) |
| `SecurityDashboard.tsx` (L20-21, L313-314, L401-406) | security, security_guard | `VMSKiosk` (Check-in/out tab) and `VMSAdminDashboard` ("Visitor Registry") |
| `StaffDashboard.tsx` (L556, L695), `MstDashboard.tsx` (L706, L829) | staff, mst | `VMSAdminDashboard` |
| `OrgAdminDashboard.tsx` (L70, L1026, L1283) | org_super_admin, org_admin | `VMSOrgVisitorDashboard` |
| `TechDashboard.tsx` (L82, L83, L342, L351) | tech | `VMSOrgVisitorDashboard`, plus the "VMS Face (Testing)" tab |
| `TenantDashboard.tsx` (L503, L613) | tenant, tenant_user, client, resident | `TenantVisitorManagement` (host approvals) |
| `MasterAdminDashboard.tsx` (L641, L2161) | master admin | `MasterVisitorsTab`, which reads `visitor_logs` from the browser client |
| `SuperTenantDashboard.tsx` (L1057) | super_tenant | "Coming soon" placeholder |

Dead or unused code:
- `frontend/components/vms/VMSOrgSummary.tsx` is not imported anywhere.
- `VisitorsTab` in `OrgAdminDashboard.tsx` (L2816) is unused.
- `TenantDashboard.tsx` L24 imports `VMSAdminDashboard` but never uses it.

---

## 2. Existing database schema

### 2.1 Live VMS

**`visitor_logs`** **[live]** (DDL in `backend/db/schema/evolution.sql:410-504`; `created_by` added by `backend/db/migrations/20260908_add_vms_created_by.sql`)

| Column | Notes |
|---|---|
| `id uuid` PK | |
| `property_id`, `organization_id` | **[live]** 4 properties, 1 org |
| `visitor_id text UNIQUE` | Generated by RPC `generate_visitor_id(p_property_id)` as `UPPER(code)-LPAD(n,5)`, e.g. `PROP-001-00006`. **Sequential.** A client-supplied value is accepted. |
| `category` | **[live]** vendor 93, other 71, visitor 68, `Guest` 1, delivery 1 (free text, not enforced) |
| `name`, `mobile`, `coming_from` | Copied onto every visit; no identity link |
| `whom_to_meet text NOT NULL`, `host_id uuid`, `whom_to_meet_uid uuid` | **[live]** `host_id` is set on only 17 of 234 rows; `whom_to_meet_uid` on 0. Host is mostly free text. |
| `purpose`, `photo_url` | **[live]** 180 of 234 rows have a public photo URL |
| `status` | `checked_in` / `checked_out`. **[live]** 64 / 170 |
| `approval_status` | `pending` / `approved` / `rejected`. **[live]** 224 pending, 10 approved. Approval is effectively not used. |
| `checkin_time`, `checkout_time`, `created_at`, `created_by` | **[live]** `created_by` is set on 80 rows, i.e. those created by a signed-in user rather than the anonymous kiosk |
| `face_profile_id` | **[live]** The column exists but is not in any repo migration [unverified origin] |

Other objects:
- **`visitor_id_counters(property_id, last_number)`** **[live]**: 3 rows.
- **`vms_tickets`** **[live]**: 0 rows. Read by `SecurityDashboard.tsx:199`.
- **Trigger `trg_vms_visitors_outbox`** → `fn_vms_visitors_outbox()`. Defined in `supabase/migrations/20260909000003`, column fixes in `20260910000003` and `20260910000004`. It writes `VISITOR_APPROVAL_REQUESTED` on INSERT, and `VISITOR_APPROVED` / `VISITOR_REJECTED` on approval change, to `event_outbox`.
  - ⚠ `supabase/migrations/20260924000001_outbox_dedup_and_trigger_guards.sql:35-44` re-creates this trigger. It points at `fn_vms_visitors_event_outbox()`, which is not defined anywhere, and uses `TG_OP` / `OLD` inside a trigger `WHEN` clause, which Postgres rejects. **The live trigger state is [unverified]**; it must be checked in the SQL editor before relying on it.
- **RLS** (`evolution.sql:486-504`):
  - The read policy includes a hard-coded personal email bypass (L491).
  - The insert and update policies end in `OR true`.
  - **[live]** The anonymous key reads 0 rows from `visitor_logs`, so the read policy blocks anon. Anonymous writes were **not** tested, because that would be a production write.
- **Storage bucket `visitor-photos`** **[live]**: `public: true`.

### 2.2 VMS Face (built, not in production use)

Defined in `supabase/migrations/20261026000001_vms_face_visits.sql` and `20261026000002_vms_face_phase2.sql`. RLS is enabled on all of these tables with **no policies**, so they are service-role only.

| Table | Purpose | Live rows |
|---|---|---|
| `vms_face_settings` | Per-org settings: face on/off, liveness, match_threshold (0.6), otp_delivery (`screen_test` / `whatsapp`), host_call_enabled | 1 row (face on, liveness on, `whatsapp`) |
| `vms_face_profiles` | Per-org face identity, keyed by mobile, holding `biofrq_subject_id` and a random `external_id`. Templates live at BioFRQ; none are stored locally. | 0 |
| `vms_face_visits` | Separate visit log (`FV-<code>-NNNNN`), plus host-call columns | 0 |
| `vms_face_otp_challenges` | OTP hash, attempts, expiry, consumed_at | 3 |
| `vms_face_consents` | Biometric consent: text, version, OTP proof | 0 |
| `vms_face_deletions` | Audit of face deletions | 0 |
| `vms_face_approval_calls` | **[live]** Exists, not in the repo migrations | 0 |

**Orphans [live]:** `visitor_face_profiles`, `visitor_consent_otps`, `visitor_face_deletions` exist in production with 0 rows and no code references. Proposal: drop them, only with your approval (§12, Q12).

### 2.3 Related platform tables

| Table | Use for the VMS |
|---|---|
| `organizations`, `properties`, `organization_memberships`, `property_memberships` (`backend/db/schema/schema.sql:18-57`) | Tenancy and roles (enum `app_role`) |
| `employee_profiles` (`supabase/migrations/20260910000001_hr_ticketing_module.sql`) | Org-scoped staff directory with phone. No property column. |
| `companies`, `company_members` (`backend/db/migrations/20260516_company_credits.sql`) | Tenant companies per property. Possible host grouping. |
| `property_features(property_id, feature_key, is_enabled, settings jsonb)` **[live]** | Per-property feature flags. Only `ticket_validation` (23 rows) and `gamification` (10 rows) are used today. |
| `event_outbox` **[live]** (12,378 rows), `whatsapp_queue` **[live]** (64,389 rows) | Outbox and WhatsApp queue |
| `audit_logs` **[live]** (13,522 rows), written via `backend/lib/audit.ts` `logAudit` | Generic audit |
| `email_action_tokens` (`supabase/migrations/20260731000002`) | Pattern for hashed, single-use public tokens |
| `organization_settings.whatsapp_templates` / `notification_matrix` | Per-org template and recipient config |

### 2.4 Relationships (current)

```mermaid
erDiagram
  organizations ||--o{ properties : has
  organizations ||--o{ organization_memberships : has
  properties ||--o{ property_memberships : has
  users ||--o{ property_memberships : "member"
  properties ||--o{ visitor_logs : "visits (no visitor identity)"
  users |o--o{ visitor_logs : "host_id (17/234 set)"
  properties ||--|| visitor_id_counters : "sequential ids"
  visitor_logs ||--o{ event_outbox : "trigger"
  organizations ||--|| vms_face_settings : ""
  organizations ||--o{ vms_face_profiles : "face identity (unused)"
  vms_face_profiles ||--o{ vms_face_visits : ""
  vms_face_profiles ||--o{ vms_face_consents : ""
  properties ||--o{ property_features : "flags"
```

---

## 3. Existing API inventory

| Route | Methods | Auth | Client | Notes |
|---|---|---|---|---|
| `app/api/vms/[propertyId]/route.ts` | POST (check-in, L34) | **None** (kiosk) | service role (`getAdminClient` L9) | Accepts a client `visitor_id`. No input validation. Silently drops missing columns (L101-119). |
| same | GET (list, L174) | `resolveCaller` and `visitorAccess` (L19): staff / host / none | service role | Filters: status, date (IST), search, host, approval. `limit(100)`. `search` is interpolated into `.or()` (L221). |
| same | PATCH (L323) | Approval branch: auth, and a host may act only on their own visitors (L359-403). **Checkout branch: none** (L406-429). | service role | Host matching by exact name (L370) |
| `.../hosts/route.ts` | GET | Anonymous allowed with q ≥ 2 chars | service role | Anonymous callers can list member names, roles and UUIDs |
| `.../photos/route.ts` | POST | **None** | service role | `upsert: true`, public URL, no MIME check |
| `.../force-checkout/route.ts` | POST | Signed in only. **No property check.** | `supabaseAdmin` | Logs to `property_activities` |
| `app/api/vms/org/[orgId]/route.ts` | GET | `guardOrg` | `supabaseAdmin` | `limit(200)` |
| `app/api/properties/[propertyId]/vms-summary` | GET | Signed in only. **No property check.** `propertyId=all` counts every org. | `supabaseAdmin` | Server-local midnight, not IST |
| `app/api/organizations/[orgId]/vms-summary` | GET | `guardOrg` | user client (RLS) | N×4 queries |
| `app/api/vms-face/**` | various | Mostly signed-in only (no membership/role check) | `supabaseAdmin` | See §2.2 |
| `app/api/vms-face/bolna` | POST | Webhook token | | |
| `app/api/cron/vms-face-retention` | GET | `CRON_SECRET` | | **Not scheduled in `vercel.json`** |

Export is **client-side only**, from the currently loaded page (100 or 200 rows):
- `VMSAdminDashboard.handleExport` L195: no CSV escaping.
- `VMSOrgVisitorDashboard.handleExport` L181.

---

## 4. Existing frontend components (`frontend/components/vms/`)

| Component | Role |
|---|---|
| `VMSKiosk.tsx` | Public kiosk flow: home → IN/OUT → category → form (name, mobile, coming from, optional visitor ID, host, photo) → success screen showing the ID to use at checkout |
| `VMSAdminDashboard.tsx` | Property log: stats, search, date filter, All/In/Out, table and mobile cards, approve/reject, force checkout, CSV export, kiosk QR |
| `VMSOrgVisitorDashboard.tsx` | Org-wide log with a property filter |
| `TenantVisitorManagement.tsx` | Host's own visitors and approvals (15 s polling) |
| `HostAutoComplete.tsx`, `CameraCapture.tsx` (webp under ~50 KB, 640×480) | Shared |
| `ClientQRGeneratorModal.tsx` | Kiosk QR (`/kiosk/<propertyUUID>`, "No login required") |
| `frontend/components/vms-face/*` | `VMSFaceDashboard`, `VMSFaceCheckIn` (consent-first), `VMSFaceAdminPanel` |

UI conventions to keep:
- Tailwind tokens (`bg-primary`, `text-text-primary`, …), `lucide-react`, `framer-motion`.
- Hand-rolled modals (`fixed inset-0 z-50 bg-black/60` with a scaling `motion.div`).
- Tables use `hidden md:block`, with cards at `md:hidden`.
- Kiosk uses the `sm:` breakpoint.
- Labels in the `text-[10px] font-black uppercase tracking-widest` style.
- Native `confirm()` and `alert()` are used today. A tablet UI should replace these with in-app dialogs.

---

## 5. Current visitor lifecycle (actual)

```mermaid
sequenceDiagram
  participant R as Reception / Kiosk (VMSKiosk)
  participant API as /api/vms/[pid]
  participant DB as visitor_logs
  participant OB as event_outbox → Notification/WhatsApp
  participant H as Host (TenantVisitorManagement)
  R->>API: GET /hosts?q= (anon)
  R->>API: POST {category,name,mobile,coming_from,whom_to_meet,host_id,visitor_id?}
  API->>DB: rpc generate_visitor_id → INSERT status=checked_in, approval_status=pending|approved
  DB-->>OB: trigger VISITOR_APPROVAL_REQUESTED
  R->>API: POST /photos (file, visitor_id) — fire & forget, public URL
  OB-->>H: push / email / voice / WhatsApp (visitor_approval_requested_v1)
  H->>API: PATCH {action:'approval', approval_status}
  API->>DB: UPDATE approval_status → trigger VISITOR_APPROVED/REJECTED
  Note over R,DB: Visitor is already checked_in before approval (approval is advisory)
  R->>API: PATCH {visitor_id} (anon, kiosk OUT) OR admin POST /force-checkout
  API->>DB: UPDATE status=checked_out, checkout_time
```

State transitions are scattered across route branches. Only two states and two booleans exist:
- `status` ∈ {checked_in, checked_out}
- `approval_status` ∈ {pending, approved, rejected}

There is no event history beyond the outbox, and no idempotency: a retried POST creates a duplicate visit.

---

## 6. Property and organisation relationships

- A user's access is resolved in `backend/lib/auth/callerAccess.ts`:
  - `resolveCaller` (L47) reads roles from the database and accepts a session cookie or a Bearer token.
  - Guards: `guardProperty` (L147), `guardOrg` (L166), `canUseProperty` (L182).
- The property list comes from `GET /api/properties?organizationId=` (`app/api/properties/route.ts`). Org members see all properties in the org; others see their memberships.
- The "All Properties" selector is `frontend/components/layout/ContextBar.tsx`. The choice lives in the `?propertyId=` query parameter; no parameter means all.
- Today all VMS data belongs to one org, so cross-org leakage cannot happen in data yet. It **can** happen through `properties/[id]/vms-summary?propertyId=all` and the unguarded routes.

## 7. Authentication and authorisation

- Server-side authorisation is hand-written per route (`callerAccess`, `hrAccess`, `procurementAccess`, …).
- `frontend/constants/capabilities.ts` `CAPABILITY_MATRIX` is **client-side only** (via `authService.getMeContext` and `CapabilityWrapper`). It gives `visitors` rights only to super_admin, org_super_admin, director and ops_super_admin; tenant_user gets `create`. **`security` has no entry**, and `frontend/types/rbac.ts` `RoleKey` does not include `security`, `tenant` or `master_admin`.
- In practice VMS tab visibility is hard-coded per dashboard.
- 459 of 843 API routes use the service role and enforce access in code. RLS is enabled widely as a backstop.
- **Mobile app:** there is no Expo or React Native project in this repo. The API supports Bearer tokens for a mobile client. Sibling folders exist (`D:\Projects\Autopilot Mobile app`, `Mono-Repo-Fms-App-`, …); **whether a native app has VMS screens is [unverified]**.

## 8. Existing notification functionality

- **Pipeline:** `visitor_logs` trigger → `event_outbox` → `app/api/webhooks/process-event` and the cron `sweep-outbox` (claim, 3 retries, then `dead`). From there:
  - `EventProcessor` (L88-93) → `NotificationService.afterVisitorCheckedIn` / `Approved` / `Rejected` (L2377 / L2536 / L2679), over push, email, voice and WhatsApp.
  - `WhatsAppEventProcessor` (L2395 / L2429 / L2470) → `whatsapp_queue` → `AiSensyService.sendTemplate`.
- WhatsApp runs **twice** per event (once directly, once via NotificationService); the 2-minute queue dedup hides the second send.
- **Templates:**
  - Existing: `visitor_approval_requested_v1`, `visitor_approved_v1`, `visitor_rejected_v1`.
  - Configured per org in `organization_settings.whatsapp_templates`, with defaults in `WhatsAppEventProcessor.ts` ~L446-480.
  - Settings UI: `OmnichannelNotificationSettings.tsx` (category `visitor_management`, L719).
- **AiSensy** (`backend/services/AiSensyService.ts`):
  - Template campaign API `https://backend.aisensy.com/campaign/t1/api/v2`.
  - `copyCode` adds the authentication copy-code button parameter (L90-97); this is already built for OTP.
  - Env var names: `AISENSY_API_KEY` and the campaign-name variables.
  - The OTP campaign variable is `VMS_FACE_OTP_CAMPAIGN`. **No approved OTP template is configured.** The default delivery is `screen_test`, which returns the OTP code in the API response (`app/api/vms-face/[propertyId]/face/otp/route.ts:36`).
- **Email:** `backend/services/EmailService.ts`, Resend first and SMTP as fallback.
- **SMS:** no SMS provider exists in the repo.

---

## 9. Existing security weaknesses (ranked)

| # | Severity | Finding | Where |
|---|---|---|---|
| S1 | Critical | Check-in, checkout and photo upload are **unauthenticated service-role writes**. Anyone who knows the property UUID (printed on the kiosk QR) can create visits, check out any visitor, or overwrite photos. No rate limit. | `app/api/vms/[propertyId]/route.ts` L34, L406; `photos/route.ts` L17 |
| S2 | Critical | **Visitor photos are public** (bucket `public: true` **[live]**). Paths are `{propertyUUID}/{sequentialId}.webp`, so photos can be enumerated. `app/api/storage/[...path]` proxies them without auth, cached for a year. | `photos/route.ts` L61; `app/api/storage/[...path]/route.ts` |
| S3 | High | **Sequential, client-choosable visitor IDs** are used as the checkout credential | RPC `generate_visitor_id`; `VMSKiosk.tsx` L341 |
| S4 | High | `force-checkout` needs only sign-in, with no property check | `force-checkout/route.ts` L17-22 |
| S5 | High | `properties/[id]/vms-summary` has no property check; `all` counts across every org | that route L16-39 |
| S6 | High | RLS insert and update policies on `visitor_logs` end in `OR true`. The read policy has a hard-coded personal email. | `evolution.sql` L491, L497, L503 |
| S7 | Medium | Anonymous host enumeration (names, roles, user UUIDs) | `hosts/route.ts` |
| S8 | Medium | PostgREST `.or()` filter injection through `search` / `host_name` | `route.ts` L221, L226; `org/[orgId]/route.ts` L57 |
| S9 | Medium | Host approval matched by exact full name | `route.ts` L370 |
| S10 | Medium | VMS Face routes check only sign-in, not membership or role. The OTP verify step does not bind the mobile. `screen_test` returns the OTP in the response. | `app/api/vms-face/**`, `backend/lib/vms-face/otp.ts` |
| S11 | Medium | Schema-drift fallbacks hide failures: the approval step returns `success:true` when the column is missing | `route.ts` L101-119, L385-391 |
| S12 | Low | Approval is advisory: visitors are `checked_in` before the host approves | `route.ts` L77-98 |
| S13 | Low | The outbox trigger migration `20260924000001` looks invalid and may not have been applied **[unverified]** | §2.1 |
| S14 | Low | VMS Face retention cron not scheduled, so faces older than 12 months would not be purged | `vercel.json` |
| S15 | Info | Rate limiting is in-memory per serverless instance only (`frontend/utils/rate-limiter.ts`), which is weak for public OTP endpoints | |

These are pre-existing. **The proposal is to fix S1–S8 as the first piece of work**, before adding OTP, ID or face data.

---

## 10. Existing code that can be reused

| Need | Reuse | Location |
|---|---|---|
| AuthN/AuthZ | `resolveCaller`, `guardProperty`, `guardOrg`, `canUseProperty` | `backend/lib/auth/callerAccess.ts` |
| Visit table | Extend `visitor_logs`; do not replace it. 234 real rows and every dashboard read it. | §2.1 |
| Face provider | `BioFrqService` (identify, enroll, delete, liveness; retries; no local templates) and `backend/lib/vms-face/face.ts` | already provider-shaped |
| OTP | `backend/lib/vms-face/otp.ts`: crypto `randomInt`, hashed, 5-minute TTL, 3 attempts, 30 s resend gap, atomic single-use consume. Generalise it, then add an email channel and mobile binding. | |
| Consent | `vms_face_consents` and the consent-first UI in `VMSFaceCheckIn.tsx` | |
| Host voice approval | `backend/lib/vms-face/hostCall.ts` (Bolna, idempotent webhook) | |
| Public secure links | `backend/lib/emailActions/tokens.ts`: 32-byte token, **sha256 stored**, TTL, atomic consume, revoke | |
| Public page plumbing | `proxy.ts` `publicRoutes` (L151-190); rate-limited token routes such as `app/api/public/offer/[token]` | |
| Notifications | `event_outbox` → `NotificationService` / `WhatsAppEventProcessor` → `whatsapp_queue` → `AiSensyService`; `EmailService`; per-org templates and the Omnichannel settings UI | |
| Per-property config | `property_features(feature_key, settings jsonb)` and `app/api/properties/[propertyId]/features` | |
| Org-level policy | `vms_face_settings` (one row per org) and `app/api/vms-face/org/[orgId]/settings` and `VMSFaceAdminPanel` | |
| Audit | `logAudit` → `audit_logs` | `backend/lib/audit.ts` |
| UI | `CameraCapture`, `HostAutoComplete`, `VMSKiosk` steps, `qrcode.react` | |
| Tests | `node --test` / `tsx --test`, fixtures such as `tests/candidates/pglite-supabase.ts` | |

## 11. Functionality that must not break

1. The kiosk at `/kiosk/[propertyId]`, including tablets already deployed with that QR.
2. Check-in, with a visitor ID shown on the success screen.
3. Checkout by visitor ID at the kiosk, and force checkout from the dashboard.
4. Search by name, ID or mobile; date filters; All/In/Out; stats tiles.
5. CSV export.
6. The property selector and org-wide view (`VMSOrgVisitorDashboard`).
7. Tenant and host approvals (`TenantVisitorManagement`), and the omnichannel `visitor_*` notifications and templates.
8. `vms-summary` tiles on property and org dashboards, and Command Center KPIs (`app/api/command-center/kpis`).
9. Security dashboard counts (`SecurityDashboard.tsx:191`).
10. The 234 historical `visitor_logs` rows, their IDs and their photo URLs.

---

## 12. Architectural gaps

| Requirement | Gap |
|---|---|
| Central visitor identity | Missing: name and mobile are repeated per visit, and face profiles are separate |
| Pre-registration and invitations | Missing entirely |
| Visitor self-registration portal | Missing |
| QR pass | Missing. The kiosk QR is a property link, not a pass. |
| Visit state machine | Only `checked_in`/`checked_out` plus `approval_status`; approval does not gate entry |
| Immutable visit event history | Missing |
| Per-property VMS configuration | Missing. Face settings are per org only. |
| OTP with WhatsApp → email fallback | WhatsApp-only, screen-test by default, no email channel |
| ID verification (Aadhaar, DL, …) | Missing |
| Kiosk device trust | Missing (S1) |
| Idempotency | Missing on check-in |
| Expected visitors, overdue, emergency roll-call | Missing |
| Server-side export | Missing (client page only) |
| Role `security` in the capability model | Missing |
| Tests | Only `tests/vms-face/hostDecision.test.ts` |

---

## 13. Proposed target architecture (summary; the full version goes in `VMS_TARGET_ARCHITECTURE.md` after approval)

Principle: **one org-scoped visitor identity → many visits → per-property rules.** All of this is modular code inside the Next.js app under `backend/lib/vms/*`, with no new services.

```mermaid
erDiagram
  organizations ||--o{ vms_visitors : "identity (org-scoped)"
  vms_visitors ||--o{ visitor_logs : "visits (existing table, extended)"
  vms_visitors ||--o{ vms_visitor_consents : "OTP / photo / face / ID consents"
  vms_visitors ||--o{ vms_id_verifications : "method, masked ref, never full Aadhaar"
  vms_visitors |o--o| vms_face_profiles : "optional biometric (existing, BioFRQ)"
  vms_invitations ||--o{ visitor_logs : "pre-registered visit"
  vms_invitations ||--o{ vms_invitation_guests : ""
  visitor_logs ||--o{ vms_visit_events : "append-only lifecycle"
  visitor_logs ||--o{ vms_visit_approvals : "host / security"
  vms_otp_challenges }o--|| vms_visitors : "(generalised vms_face_otp_challenges)"
  properties ||--o| property_features : "feature_key='visitor_management' settings jsonb"
  organizations ||--|| vms_org_policy : "floor that properties cannot weaken (evolves vms_face_settings)"
  properties ||--o{ vms_kiosk_devices : "paired tablets"
```

Key decisions in this proposal (each needs your approval):

1. **Keep `visitor_logs` as the visit table** and add columns: `visitor_ref_id → vms_visitors`, `state` (the full state machine), `invitation_id`, `pass_token_hash`, `verification_level`, `idempotency_key UNIQUE`, `expected_at`, `overdue_at`. Existing columns and IDs stay, so every current screen keeps working.
2. **New `vms_visitors`** (org-scoped identity, unique `(organization_id, mobile_e164)`), back-filled from the 174 distinct mobiles. Matching on mobile alone can merge different people who share a phone, so the back-fill is a *proposed* match that admins review (Q6).
3. **Fold VMS Face into the single VMS.** Its tables have 0 rows, so it costs nothing to merge now:
   - `vms_face_profiles` becomes the optional biometric attached to `vms_visitors`.
   - `vms_face_visits` is retired, because there is one visit table.
   - `vms_face_otp_challenges` is generalised (purpose, channel, bound mobile/email).
4. **Per-property config goes in `property_features` (feature_key `visitor_management`)**, with a typed schema validated on the server. The org-level floor evolves from `vms_face_settings`. No duplicate settings table.
5. **Invitations** use the `emailActions` token pattern: 32 random bytes, only the sha256 stored, TTL, revocable. The public page is `/visitor/register/[token]` and the QR pass is a separate rotating token.
6. **Kiosk device pairing.** An admin pairs a tablet and it receives a device token stored hashed. The public kiosk routes then require that token, which fixes S1 while keeping the kiosk login-free for visitors.
7. **Private photos.** The new bucket `vms-private` is private and served through signed URLs. The 180 existing public photos are copied over and the public bucket is closed (Q11).
8. **Notifications** reuse `event_outbox` (new event types) → `NotificationService` / `WhatsAppEventProcessor`. OTP sends synchronously through `AiSensyService` and falls back to `EmailService`.
9. **State machine** in `backend/lib/vms/lifecycle.ts`, one transition function. Each transition is a single conditional `UPDATE … WHERE state = <expected>` plus an insert into `vms_visit_events`, done in one Postgres function (RPC), so it is atomic.

### Per-property configuration (what each property can choose)

| Group | Setting | Options |
|---|---|---|
| Mode | `mode` | SIMPLE (manual) · SMART (face) · HYBRID (face with an always-available manual path) |
| Entry journeys | walk-in, pre-registration, QR pass, kiosk self check-in, returning lookup by phone | on/off each |
| Verification | OTP required | never · new visitors only · every visit · by category |
| | OTP channel order | WhatsApp → email (default) · email only · WhatsApp only |
| | Photo | off · optional · required |
| | ID verification | off · optional · required by category; allowed methods: Aadhaar Secure QR, DigiLocker, DL, PAN, Passport, manual sighting |
| | Face recognition / enrolment | off · on (only if the org policy allows) |
| Approval | Host approval | off · required · required by category; timeout; alternate approver; escalate to security |
| | Security approval | off · by category · always |
| | Auto-approve | for pre-registered and approved invites, or for specific categories |
| Categories | Visitor categories | configurable list, each with its own rules (vendor, delivery, interview, contractor, VIP…) |
| Timing | Invitation expiry, allowed early/late window, maximum visit duration, overdue alert, auto-checkout at end of day | |
| Notifications | Per event: WhatsApp / email / push / voice | reuses the omnichannel matrix |
| Data | Retention for visits, photos and ID data; cross-property lookup within org | |
| Reception | Who can check in, override, force checkout, or export | |

The org policy is a floor that properties cannot go below. For example: "face never without consent", "never store full Aadhaar", "maximum retention 12 months", "OTP required for any face enrolment".

---

## 14. Proposed migration plan and phases

Every phase is a separate, reviewable change with its own SQL script. You run the SQL yourself, and every phase has a rollback script.

| Phase | Scope | Main risk | Rollback |
|---|---|---|---|
| **P0.5 Security hardening** (first) | Fix S1–S8: kiosk device token, auth on checkout and photos, property guards, unguessable checkout credential (keeping the old ID readable), private photo bucket with signed URLs, input validation, rate limits, RLS clean-up, verify and repair the outbox trigger | Already-deployed kiosk tablets need to be paired once | Feature flag that keeps the legacy kiosk path temporarily |
| **P1 Foundation** | `vms_visitors` with back-fill, `visitor_logs` new columns, `vms_visit_events`, lifecycle RPC, idempotency, per-property settings API and UI (Property Settings → Visitor Management), org policy | Back-fill merges | Additive columns only; the back-fill is reversible (store the mapping) |
| **P2 Pre-registration** | Invite Visitor UI, `vms_invitations` and guests, public `/visitor/register/[token]`, OTP (WhatsApp → email), approvals, QR pass, Scan QR at reception, failure states | Public surface | Per-property toggle off |
| **P3 Smart / returning** | Merge VMS Face into the VMS, consent, liveness, thresholds, human confirmation, fallbacks; schedule the retention cron | Biometric compliance | Per-property `mode=SIMPLE` |
| **P4 Identity and ID verification** | Central directory, duplicate merge, consent withdrawal and deletion, Aadhaar Secure QR (offline), DigiLocker via a provider (after a decision), other IDs | Legal | Toggle off |
| **P5 Tablet reception and operations** | Dedicated tablet workspace, expected and inside lists, overdue, emergency roll-call, server-side export, offline queue | UX | Old dashboard remains |

## 15. Risk assessment

| Risk | Impact | Mitigation |
|---|---|---|
| Breaking deployed kiosks during P0.5 | Reception stops | Pair devices before enforcing; legacy grace flag with a date |
| Wrong identity merge (shared phones) | Privacy incident | Mobile match is a suggestion; admin merge with audit; never auto-merge on face |
| Biometric or Aadhaar handling non-compliant with DPDP Act 2023 / Aadhaar Act | Legal | Opt-in only, separate consent, non-biometric path always available, no full Aadhaar stored, legal review before enabling |
| WhatsApp template rejected or delayed by Meta | OTP blocked | Email fallback, plus manual verification by an authorised guard (audited) |
| Live schema drift (columns and tables not in migrations) | 500 errors in production | Verify live before each phase; idempotent `IF NOT EXISTS` SQL |
| In-memory rate limits on public OTP endpoints | OTP abuse and cost | Database-backed counters per mobile, IP and property for OTP |
| Duplicate WhatsApp dispatch path | Double messages | Route VMS events through one path |
| Scope size | Half-finished features looking live | Each feature stays behind a per-property toggle until its tests pass |

---

## 16. Decisions needed from you

| # | Question | My recommendation |
|---|---|---|
| Q1 | Approve fixing the existing security gaps S1–S8 **first** (P0.5), before any new features? | Yes |
| Q2 | Kiosk tablets: pair each tablet once from the admin screen (device token)? Today's kiosk URL keeps working but needs pairing. | Yes, with a 2-week grace period |
| Q3 | Keep `visitor_logs` as the single visit table and extend it, rather than creating `vms_visits`? | Keep and extend |
| Q4 | Merge VMS Face into the main VMS (one visit table, face becomes an option) and retire the separate "VMS Face (Testing)" tab? | Yes; it has 0 real data |
| Q5 | Identity scope: one visitor profile **per organisation**, or shared across all orgs on the platform? | Per organisation |
| Q6 | Back-fill the 174 existing mobiles into visitor profiles as *suggested* matches that an admin confirms? | Yes |
| Q7 | Per-property settings in `property_features` (`visitor_management`) and the org floor in the existing `vms_face_settings`, rather than new settings tables? | Yes |
| Q8 | Who can configure VMS settings: org admin only, or property admin too (within the org floor)? | Org admin sets the floor; property admin edits within it |
| Q9 | Who can create invitations: any employee with property membership, tenants (`tenant_user`), or both? | Both, for their own property only |
| Q10 | Approval semantics: should approval **gate entry** (visitor waits at reception until approved) per category? | Yes, configurable per category |
| Q11 | Move the 180 existing public photos into a private bucket with signed URLs, then make `visitor-photos` private? | Yes |
| Q12 | Drop the unused live tables `visitor_face_profiles`, `visitor_consent_otps`, `visitor_face_deletions` (0 rows, no code)? | Yes, in P1 SQL |
| Q13 | Is there an Expo mobile app with VMS screens that must be kept in sync? If so, where is the repo? | Unknown |
| Q14 | OTP fallback when no email is known: allow manual guard verification (audited)? | Yes |
| Q15 | Aadhaar: offline Secure QR, DigiLocker OTP via an aggregator, or both? Which properties? | See `VMS_SECURITY_AND_PRIVACY.md` §2 |
| Q16 | Is SMS needed at all? No SMS provider exists today. | No; use WhatsApp, then email |
| Q17 | Who is the data-protection / grievance contact shown on the visitor portal? | (you to name) |
