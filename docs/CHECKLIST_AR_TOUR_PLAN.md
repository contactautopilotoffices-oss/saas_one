# Checklist → AR Tour: gamified, POV-directed property inspection

Status: **design proposal, nothing built.** Date: 2026-11-17.
Scope: replace the per-serial photo grind in the SOP checklist with an app-directed
walking tour. Inspiration: Pokémon Go. Constraint: it must land on the tables and routes
that already exist, not beside them.

---

## 1. What we already have (so this is mostly a re-framing, not a rebuild)

A surprising amount of the AR groundwork is already in the codebase:

| Capability | Where | Reusable as |
|---|---|---|
| Floor plan upload + AI area naming | `app/api/properties/[propertyId]/sop/analyze-layout/route.ts` | The map |
| Polygon/rect areas linked to steps | `sop_templates.cad_areas` (`{id,label,coordinates,points,linked_step_ids}`), `app/api/.../cad/areas/route.ts` | Spatial graph + route nodes |
| Per-step **multi-angle** reference photos | `sop_checklist_items.reference_photos` `[{id,label,url}]` | Ghost-frame targets |
| Step sub-checks | `sop_checklist_items.parameters` | What a POV must *prove* |
| AI angle reconciliation | `score-photo/route.ts` → `angles_covered[].status = matched \| angle_mismatch \| missing` | It already knows what a wrong angle is |
| Defect bounding boxes (0–1000 normalised) | `locate-defect/route.ts` | In-run AR defect pin |
| Checker corrections as standing prompt rules | `sop_ai_feedback`, `ai-learning-loop` | POV drift correction |
| Floor-plan overlay viewer | `SOPCADOverlayView.tsx`, `CADFloorPlanViewport.tsx` | Fog-of-war map |
| On-device vision, served locally | `@mediapipe/tasks-vision`, assets at `/t/mediapipe` (see `frontend/lib/proctor/deviceDetector.ts`) | Offline alignment scoring |
| QR generate + scan | `qrcode`, `html5-qrcode` | Physical anchors |
| PWA shell | `@serwist/next`, `public/sw.js`, `public/manifest.json` | Offline tour |
| Per-step time windows | `sop_checklist_items.start_time/end_time` | Slot-aware routing |

**The one missing piece is the inversion** described in §3. Everything else is assembly.

---

## 2. The problem, stated precisely

Today the **unit of work is a checklist serial**. The MST is asked, forty times over:
*here is row 17, upload a photo.* Three consequences:

1. **Redundancy.** One photo of a washroom doorway proves basin + mirror + dispenser +
   floor. The UI still asks four times, so the MST photographs the same wall repeatedly.
2. **The AI does the hard part backwards.** `score-photo` receives an unordered pile of
   photos and must *guess* which reference angle each one answers. When it can't it
   returns `not_visible` / `angle_mismatch`, sets `ai_needs_review`, and a human checker
   pays for it tomorrow. We spend vision tokens recovering information the phone had at
   the moment of capture and threw away.
3. **Zero engagement.** It is a forty-row form. Nobody has ever enjoyed filling one.

---

## 3. The inversion: the Capture Point

> The unit of work stops being *a checklist row* and becomes **a place to stand with the
> camera pointed a specific way.**

A **Capture Point** is a frozen camera pose in the property:

```
position : which cad_area, plus (x,y) on the floor plan
pose     : { heading_deg, pitch_deg, height_m, fov_hint }
framing  : the canonical reference photo taken from that pose
covers   : [ {checklist_item_id, parameter_name}, ... ]   ← many steps, one shot
anchor   : optional QR/NFC decal code physically stuck at that spot
```

One capture point resolves **3–6 parameters across 1–3 different checklist steps**. A
40-serial template collapses to roughly **10–14 capture points**.

This is not cosmetic. It changes four things at once:

- **MST effort**: ~40 capture interactions → ~12. The tour becomes *faster than the form*.
  That is the real engagement lever; the game layer rides on top of it.
- **AI cost and accuracy**: the angle is **declared at capture**, not inferred.
  `score-photo` stops reconciling and starts verifying — fewer tokens, far fewer
  `angle_mismatch` / `ai_needs_review` rows, less checker load.
- **Coverage becomes provable.** "Every part of the property covered" turns into a set
  equation: union of `covers` over cleared points vs. all parameters due in the slot.
  Gaps are computable *before* the MST leaves the floor.
- **Gamification gets a natural atom.** A capture point is a PokéStop: discrete, located,
  claimable. You cannot gamify a table row; you can gamify a place.

Critically: **capture events fan out into `sop_completion_items` exactly as today.** The
tour is a new *front end* onto the same completion records, so every existing report, the
CAD report, the learning loop and the approval workflow keep working untouched. That is
the migration safety property — and it means the tour can be a per-property toggle
(`checklist_property_settings.tour_enabled`) beside the existing `basic | advanced` modes,
with no flag day.

---

## 4. Pokémon Go, mapped honestly

| Pokémon Go | Our equivalent | Why it transfers |
|---|---|---|
| Map of the neighbourhood | Floor plan from CAD, areas already named | We already render it |
| PokéStop on the map | Capture Point pin | Discrete, located, claimable |
| Walk there; the stop "arms" in range | Arm on **QR/NFC anchor scan**, not GPS (§5) | Proves presence indoors |
| Spin the disc | Align camera to ghost frame → auto-shutter | This *is* POV enforcement |
| Throw: ring shrinks → Nice / Great / Excellent | Alignment ring; similarity → Nice / Great / Excellent | Skill expression on a boring task |
| Rare / shiny spawn | **Hotspot**: an area that failed AI yesterday spawns as a double-XP point | Routes attention to real risk |
| Raids (co-op, timed) | **Deep-clean raid**: 2+ MSTs, one area, time-boxed, shared reward | Turns escalations into events |
| Daily / 7-day streak | Streak on consecutive slots cleared **in-window** | Punctuality is the hardest metric to move |
| Field Research tasks | Weekly quests: "clear 5 pantry points at Excellent" | Gives the week a shape |
| Fog over the unexplored map | **Fog of war**: unvisited areas dark, cleared areas light up, floor by floor | The most satisfying thing we can ship |
| Team rivalry (Mystic/Valor) | Shift-vs-shift and site-vs-site boards — **team totals, never individual shaming** | Collective framing survives contact with a real crew |
| Buddy / candy / eggs | **Skip.** | Nothing to attach it to; cost without payoff |

**What Pokémon Go actually is, technically:** GPS + compass + a sprite composited onto a
camera feed. It is almost never real SLAM. That is the permission slip for §5 — we do not
need world-tracking AR to get the same feel.

---

## 5. "AR" in a PWA — three honest tiers

We ship a Next.js PWA, not a native app, and iOS Safari has **no WebXR**. So AR is
tiered, and tier 1 must carry the product on its own.

**Tier 1 — Ghost-frame AR (works everywhere, works offline).**
Live camera + the capture point's reference photo at ~40% opacity + a compass/level HUD
from `DeviceOrientationEvent`. Alignment scored on-device with **MediaPipe ImageEmbedder**
— already a dependency, already served from our own `/t/mediapipe`, no network: embed the
live frame ~4×/sec and cosine-compare against the capture point's stored reference
embedding. The ring tightens as similarity rises; crossing threshold auto-shutters.
Compass and pitch guard the "right-looking wrong wall" case. **This is the POV
enforcement** — the app decides the angle and the shutter refuses until the MST matches it.

**Tier 2 — Physical anchors.** A printed QR (or NFC tag) decal at each capture point;
scanning arms the point. Indoor GPS is worthless — 15–30 m error through a slab — so the
anchor, not the satellite, proves presence. We already ship `qrcode` and `html5-qrcode`;
the anchor sheet generates per property from the capture point list. Cheap, robust,
survives a bad signal.

**Tier 3 — WebXR (Android only, later).** World-locked arrow on the floor to the next
point, 3D breadcrumb trail. iOS falls back to tier 1's arrow-on-minimap. Nice to have;
never a dependency.

---

## 6. Who decides the POV (the app must — and it has to bootstrap itself)

Hand-authoring 500 camera poses across a portfolio is not happening. Three stages:

**Stage A — Seed from the plan.** `analyze-layout` already names areas; `cad_areas`
already carries polygons and `linked_step_ids`. A new **Tour Composer** agent takes
(areas × steps × parameters) and emits a *candidate* capture point set: per area, the
minimum number of poses whose `covers` union is every parameter in that area. It reasons
about co-visibility — "basin + mirror + dispenser are one wall, one POV from the doorway
at ~1.5 m" — and splits when a parameter cannot share a frame (inside a cistern, under a
sink).

**Stage B — Survey Run (cold start).** The first execution of a template on a property
runs in **scout mode**: the MST free-captures as today, but the client records heading,
pitch and anchor with every frame. At the end the scorer picks the best frame per
parameter cluster and *promotes* it to canonical reference + pose + embedding. The POV is
**learned from the first good run, then frozen.** One scout run per area, once, ever.

**Stage C — Drift correction through the loop we already built.** If a capture point keeps
returning `not_visible` for one of its `covers` parameters, or checkers keep correcting it
in `sop_ai_feedback`, the composer re-splits that point. Furniture moves; the tour should
follow. This is the existing `ai-learning-loop` with a new consumer, not a new mechanism.

Stages A and C are new LLM call sites, so both are bound by `docs/AI_MODELS.md` and
`docs/AGENT_DOCTRINE.md` — see §11.

---

## 7. Route generation

- Nodes = capture points with floor-plan `(x,y)`; nearest-neighbour then 2-opt per floor
  (at ~12 nodes exact is affordable, but NN is enough).
- Floors ordered along the stair/lift graph; the tour never bounces between floors.
- Honour `start_time`/`end_time`: a point whose parameters are all out of window is
  dropped from this slot's route rather than shown and skipped.
- **Short-slot mode**: if the remaining window is shorter than the estimated walk,
  re-rank hotspot-first (yesterday's failures, highest-traffic areas) so the most valuable
  points clear before the window closes — and say so on screen, in words.
- Recompute on the fly when a point is skipped, so the MST never backtracks.

---

## 8. The game economy (and the one rule that keeps it honest)

**XP per capture point:**

| Component | Value |
|---|---|
| Verified capture | +10 |
| Alignment: Nice / Great / Excellent | +0 / +5 / +10 |
| AI cleanliness ≥ property threshold | +10 |
| **Spotter bonus — MST reports a defect, with photo, before the AI finds it** | **+15** |
| Streak multiplier (consecutive in-window slots) | ×1.1 … ×1.5 |

**The spotter bonus is the most important line in this document.** Any gamified
inspection system that pays only for clean photos teaches the crew to photograph the clean
corner and walk past the dirt. Paying *more* for finding a problem than for reporting a
clean one inverts that incentive. Without it, this feature makes our data worse while
making our dashboards prettier.

Two supporting rules:

- **No negative XP, ever.** A failed point yields no XP and generates a *retake quest*,
  not a punishment. Negative scores make people hide work.
- **XP is awarded on AI verification, not on capture.** Spamming the shutter earns zero.

**Progression**: MST level from cumulative XP. Levels unlock nothing material — never gate
work behind a game — only cosmetics and board placement. Monthly top performers should map
to a **real, small cash incentive** tied to payroll. A badge alone will not hold a
housekeeping crew past week three; be honest about this rather than discovering it in
month two.

---

## 9. Anti-cheat (gamification invites gaming — design for it on day one)

| Vector | Control |
|---|---|
| Shooting from the doorway, never entering | Anchor scan arms the point; the anchor is *inside* |
| Gallery / yesterday's photo | Live-stream shutter only for XP. Gallery allowed but zero XP and flagged — the stale-watermark and photo-of-a-screen checks already in `score-photo` stay |
| Photographing a printed photo | Alignment embedding computed on the **live** frame and stored with the capture, plus the existing moiré/bezel check |
| Twelve points cleared in 90 seconds | Store `dwell_ms` and inter-point walk time; physically impossible routes flag the run, not the point |
| Farming easy points | XP only on *verified* capture, one award per point per slot |
| Leaderboard gaming | Rank on **verified score**, never on volume or speed |

---

## 10. Data model (additive — nothing destructive to existing tables)

```sql
sop_capture_points   -- id, property_id, template_id, cad_area_id, label,
                     -- pose jsonb, reference_photo_url, reference_embedding jsonb,
                     -- covers jsonb, anchor_code text, floor text,
                     -- plan_x int, plan_y int, order_hint int, is_active bool,
                     -- source text ('composed'|'survey'|'manual')
sop_tour_runs        -- id, completion_id, user_id, route jsonb, started_at,
                     -- finished_at, xp_awarded int, streak_count int, flags jsonb
sop_capture_events   -- id, tour_run_id, capture_point_id, photo_url,
                     -- alignment_score numeric, heading_deg, pitch_deg,
                     -- anchor_verified bool, dwell_ms int, captured_at
sop_player_stats     -- user_id, property_id, xp_total, level, streak_current,
                     -- streak_best, updated_at
```

`sop_completion_items` stays the source of truth: each capture event writes its photo into
the `photos` JSONB of every item it `covers`, so `score-photo`, the CAD report, approvals
and `sop_ai_feedback` need no change in shape — only the extra hint that the angle is now
*known*.

Migrations go in `backend/db/migrations/` as one consolidated script for the Supabase
editor, and are **run by a human**, not by this codebase.

---

## 11. Doctrine obligations (binding, per `CLAUDE.md`)

- **Tour Composer** and the **survey-run POV promoter** are new agents, so each ships with
  a filled **Agent Spec Block** (`docs/AGENT_DOCTRINE.md` §3), every line cited, before
  merge. L10 bites here: a bad POV is a *high*-cost false positive — it silently blinds a
  parameter for months — so the composer gets a strong model and a human review gate on
  first publish.
- **L1/L2**: the composer must be benchmarked head-to-head against the deterministic path
  (one capture point per `cad_area`, poses from the survey run only). If the deterministic
  path matches it, ship the deterministic path.
- **Every new model call** — composer, POV promoter, in-run fast verifier — needs the
  `docs/AI_MODELS.md` treatment in the same change: catalog job, job-name migration,
  `modelFor`/`runWithModel` at the call site, inventory row, test. The existing
  `sop_layout` and scoring call sites already follow this; match them.
- **L5/L8**: the in-run verifier is a new tool surface pointed at live camera data. Its
  description gets reviewed for when-*not*-to-use, and it returns errors as text.

---

## 12. Phasing

**P0 — "faster than the form."** The only phase that must prove itself.
Capture point model + composer v0 (deterministic: one point per `cad_area`, references
from existing `reference_photos`) + route + ghost-frame alignment + auto-shutter + XP and
streaks. No QR, no fog of war, no WebXR. Ship to one property, one template.
*Success gate*: median tour time below median current completion time, and
`ai_needs_review` rate down. If the tour is slower than the form, stop — no game layer
rescues that.

**P1 — the loop that changes behaviour.** QR anchors + in-run instant AI verdict
("Mirror: streaks — retake?") + fog-of-war map + shift/site leaderboards + spotter bonus.
The in-run verdict is the biggest quality win in the plan: defects get fixed while the MST
is still standing there, instead of a checker catching it the next day.

**P2 — intelligence.** Survey/scout mode with automatic POV promotion, hotspot spawns from
yesterday's failures, drift correction wired to `sop_ai_feedback`, deep-clean raids.

**P3 — polish.** WebXR arrows on Android, Hindi/Marathi voice guidance, one-handed
glove-friendly capture UI.

---

## 13. Optimisations worth doing to the existing checklist regardless

These pay off even if the tour is never built, and P0 should probably absorb them:

1. **Collapse redundant photo asks today.** `parameters` already exist and already need no
   photo. Group steps sharing a `cad_area` under one photo prompt — the capture-point idea
   with no camera work at all, and the biggest tap reduction available this week.
2. **Pass the angle hint we already have.** When the MST shoots against a named
   `reference_photos[]` benchmark, send that `benchmark_id` with the upload so
   `score-photo` stops guessing. Cheaper, more accurate, about a day's work.
3. **Record compass + level at capture now.** Store `heading_deg`/`pitch_deg` on every
   photo before any AR exists. In three months that is a free training set for the composer.
4. **Show the AI verdict in the runner, not only in the report.** `score-photo` is already
   called from the runner; surfacing parameter verdicts inline turns a 24-hour feedback
   loop into a 10-second one.
5. **Fog-of-war progress from `cad_areas`.** The map and areas already exist; a property
   filling in area by area is most of the emotional payoff of the game layer, with not a
   single capture point built.

---

## 14. Open decisions (need a human call)

1. **Anchors**: printed QR decals (free, peelable) vs NFC tags (₹15–30 each,
   tamper-resistant, needs Android Chrome for Web NFC). Suggest QR for P1, NFC for sites
   with a tamper history.
2. **Incentive**: does monthly XP map to real money? If not, say so in the design and
   expect engagement to decay by week four.
3. **Scout run ownership**: supervisor or MST? A supervisor-captured POV is better framed;
   an MST-captured one is more realistic.
4. **Offline budget**: a full tour's reference photos and embeddings for one property — how
   much do we cache in the service worker? Estimate before committing to offline.
5. **One tour per slot, or one per template?** A property with six overlapping templates in
   one slot should probably produce **one merged tour**, which makes the route a
   property-level object rather than a template-level one. This is the biggest open
   modelling question in the document.
