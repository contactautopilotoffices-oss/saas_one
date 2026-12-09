# VMS — How face recognition will work

> Builds on the existing VMS Face code (`backend/services/BioFrqService.ts`, `backend/lib/vms-face/face.ts`, `otp.ts`), which is already written and tested in isolation but has never been used live. The goal is to move it into the main VMS as an **optional** mode per property.

## In one paragraph

Face recognition does **one** job: it recognises a **returning** visitor quickly, so reception does not retype their details. It **never** decides entry. Host approval, ID checks and property rules still apply. The face itself is stored by our provider, **BioFRQ**, as a template. Our database keeps only BioFRQ's reference ID and a random ID of ours. A visitor who says no, or whose face does not match, is checked in the normal way with phone lookup, OTP or QR. The property can switch face off at any time (mode SIMPLE).

## Who stores what

| Item | Where | Notes |
|---|---|---|
| Face template (the mathematical face data) | **BioFRQ**, inside a group per organisation (`org:<orgId>`) | Never in our database. Never sent to a browser. |
| `biofrq_subject_id`, random `external_id` | `vms_face_profiles` (our DB, service-role only) | `external_id` is random and never a name or phone |
| Link to the visitor | `vms_visitors.face_profile_id` | One face per visitor |
| Consent | `vms_visitor_consents` (purpose `face`), plus the existing `vms_face_consents` | Notice version and the OTP proof that the person owning the phone agreed |
| Live capture photo of the visit | Private bucket, signed URL | Kept for the visit-photo retention period |
| Deletion log | `vms_face_deletions` | Who deleted, when, and why |

## Flow 1: first visit (enrolment, opt-in)

```mermaid
sequenceDiagram
  participant V as Visitor
  participant R as Reception tablet
  participant S as VMS server
  participant B as BioFRQ
  R->>S: New visitor (mobile, name…) → profile created/found
  R->>V: "Would you like faster check-in next time with your face?" (notice shown)
  alt Visitor says NO
    R->>S: Normal check-in (no face stored)
  else Visitor says YES
    S->>V: OTP on WhatsApp (fallback email) — proves the phone owner consents
    V->>R: reads OTP
    R->>S: verify OTP → consent recorded (purpose=face, notice version)
    R->>S: live photo (quality check: one face, lit, frontal)
    S->>B: liveness (if enabled) → enroll in group org:<orgId>
    B-->>S: subject_id
    S->>S: save vms_face_profiles, link to vms_visitors
    R->>S: continue normal check-in (host, purpose, approval if configured)
  end
```

- Enrolment always needs an **OTP-verified consent**. A guard cannot enrol a face on a visitor's behalf.
- It is offered only if the property has `face.enrollment = true` **and** the org floor allows it.

## Flow 2: returning visitor (Smart Check-in)

```mermaid
flowchart TD
  A[Reception taps Smart Check-in] --> B[Camera captures live face]
  B --> C{Quality OK?<br/>one face, light, angle}
  C -- no --> C1[Retake / reposition] --> B
  C -- yes --> D{Liveness check<br/>if enabled}
  D -- spoof / fail --> F[Fallback: phone lookup + OTP]
  D -- live --> E[BioFRQ identify within org:&lt;orgId&gt;]
  E --> G{Result}
  G -- match ≥ threshold --> H[Show profile card: photo on file, name, last visit<br/>Reception confirms 'Yes, this is them']
  G -- below threshold / no match --> F
  G -- several close matches --> I[Reception picks the right one<br/>or uses phone lookup]
  G -- BioFRQ down / camera fails --> F
  H --> J[Pick host + purpose · use today's invitation if any]
  I --> J
  F --> J
  J --> K{Property policy:<br/>approval? ID? OTP?}
  K --> L[vms_transition_visit → CHECKED_IN · host notified]
```

Rules:
- **A match is a suggestion, not entry.** Reception always sees the profile card and confirms it. Nothing is accepted automatically.
- **Thresholds.** The org floor sets the minimum, currently 0.60 (`vms_face_settings.match_threshold`); a property can only make it stricter. A score just above the threshold (within 0.05) is shown as "low confidence: ask for phone number".
- **Search scope.** Only faces in the visitor's own organisation, and only from properties that allow cross-property lookup. A match at Property A does **not** mean the visitor is allowed at Property B; that property's rules still apply.
- **There is always a non-face path.** Phone lookup, QR pass and manual entry stay available on the same screen.
- Every attempt is written as an event (`FACE_MATCH`, `FACE_NO_MATCH`, `FACE_SPOOF`, `FACE_FALLBACK`), with the score and with no image.

## Failure handling

| Situation | What the screen shows |
|---|---|
| Poor lighting or blur | "Move to better light", then retake |
| No face, or several faces | "One person, face the camera" |
| Liveness failed | One retry, then phone + OTP |
| No match | "Not recognised", then phone lookup |
| Several close matches | Reception chooses, or uses phone lookup |
| Low confidence | Ask for the phone number to confirm |
| Camera blocked or failed | Phone, OTP, QR or manual entry |
| BioFRQ unavailable | Same as camera failure. Check-in never waits on BioFRQ. |

## Visitor rights

- **Withdraw consent** (from the visitor portal link or at reception). The face is deleted from BioFRQ, the profile link is removed, and the deletion is logged. Normal check-in keeps working.
- **Retention.** The face is deleted automatically 12 months after the last visit, by the existing cron `app/api/cron/vms-face-retention`. P3 schedules it in `vercel.json`; it is not scheduled today.
- **Deletion request.** The whole visitor profile is anonymised, and visit rows keep only what the property must retain for its records.

## What changes in code in P3 (preview)

- `backend/lib/vms-face/*` becomes `backend/lib/vms/face/*`, with the same logic, linked to `vms_visitors` and using the main visit table.
- The face API moves under `app/api/vms/[propertyId]/face/*`, with property-membership checks added (today's face routes check only sign-in).
- The "VMS Face (Testing)" tab in the Tech dashboard is retired. Smart Check-in appears in the reception workspace when the property mode is SMART or HYBRID.
- `vms_face_visits` (0 rows) is no longer used. It is left in place, not dropped, until you approve its removal.
- Provider abstraction: `FaceProvider` interface (`identify`, `enroll`, `delete`, `liveness`), with `BioFrqService` as the first implementation. Swapping providers then needs no other VMS change.
- Model registry: per `CLAUDE.md`, BioFRQ face matching is registered on the Tech console's **Brain → AI models** inventory, following `docs/AI_MODELS.md`. If it cannot be swapped there, the inventory row says why.
