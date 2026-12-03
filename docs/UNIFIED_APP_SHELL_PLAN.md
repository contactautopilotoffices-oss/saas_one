# Unified App Shell: one sidebar and header for every role

**Status:** proposal, nothing built yet · **Date:** 2026-11-30

## 1. The problem in one line

Each role sees a different product. There are **16 hand-built sidebars and headers**: the shared
`DashboardSidebar` plus one written inline in each role dashboard. The modules a role can see
*should* differ. The look, the logo, the fonts, the quick actions and the header should not.

## 2. What exists today (audit)

| Role(s) | Component | Width | Logo | Quick actions | Header has |
|---|---|---|---|---|---|
| HR, BD, fallback | `layout/DashboardSidebar` + `ContextBar` | w-72 / rail w-20 | logo img h-9 | 3 tiles (role-specific) | breadcrumbs, search, property, bell |
| org_super_admin, org_admin | `OrgAdminDashboard` | w-72 | logo img h-10 | New · Member · Scanner | title, property (bell imported but **not shown**) |
| master_admin | `MasterAdminDashboard` | w-72 | rotated-square "MASTER" mark | none (header "+ New") | title, search, red Sign Out |
| property_admin, ops_super_admin | `PropertyAdminDashboard` | w-72 | logo img | New Request · Scanner | title, property, bell, profile |
| procurement | `ProcurementDashboard` | w-72 | logo img (left-aligned) | none (header "Raise Grievance") | title, property, search, bell, avatar |
| soft_service_* | `SoftServiceManagerDashboard` | **w-64** | logo img | rows inside the nav | "Service Hub", 2 bells, avatar |
| mst, maintenance | `MstDashboard` | **w-64** | logo img | New Request · Scan QR (can be hidden) | 2 bells, shift toggle, name, **no title** |
| staff, employee | `StaffDashboard` | **w-64** | logo img | New Request · Scanner | 2 bells, shift toggle, **no title**; drawer slides **from the top** |
| security | `SecurityDashboard` | w-72 | logo img | Report · Gate · SOS · VMS | title, "System Live" pill, **no bell** |
| tech | `TechDashboard` | w-72 / rail w-20 | logo img | New | title, property, **no bell** |
| it, design | `DepartmentConsole` | w-72 | logo img | New (Design only) | title, **no bell** |
| tenant family | `TenantDashboard` | w-72, **hidden on desktop by default** | property initial in a box | New Request | property dropdown, 2 bells, **no title** |
| super_tenant | `SuperTenantDashboard` | w-60/64/72 | Building2 icon box | Feedback · New Request | title, date pills, property, 2 bells |
| food vendor | `FoodVendorDashboard` | w-72 | Store icon box | Add New Shop | in-page title only |
| maintenance_vendor | `vendors/VendorDashboard` | **no sidebar** | **no logo** | none | company name, KYC pill, Sign Out |
| accounts | `layout/AccountsWorkspace` | w-64 | **text only** ("Accounts") | none | mobile bar only |

### Inconsistencies worth fixing
- **Two different "primaries."** The token `--primary` is `#708F96`. The shared `DashboardSidebar` hard-codes `#587e85`, so HR and BD users see a darker teal than everyone else.
- **Fonts.** The app loads **Poppins** (`--font-display`) and **Urbanist** (`--font-body`). Most role dashboards override both with `font-inter` on their root. The shared sidebar uses `font-mono` for section labels, and its CRM block uses `font-body`. That gives four type treatments in one app.
- **Weights.** Item text varies between `font-medium`, `font-semibold`, `font-bold` and `font-black`, and radius between `rounded-lg`, `rounded-xl` and `rounded-2xl`.
- **Backgrounds and borders.** Backgrounds mix `bg-white`, `bg-surface` and `bg-sidebar`. Borders mix `border-border` and `border-slate-300`. Hard-coded `bg-white` breaks dark mode.
- **Header height.** It is h-14, h-16, h-20 or h-24, or there is no bar at all.
- **Notification bell.** It is missing for Security, Tech, IT/Design, Master Admin and Org Admin.
- **Section names.** The same module sits under different sections per role (e.g. *Petty Cash* is in "Management Hub", "Operations" or "System & Personal"). Section names differ too ("Core Operations" / "Daily Work" / "Core").
- **Long lists.** Org Admin's "Management Hub" holds **28 items** in one flat list. That is the main reason modules are hard to find.

### Bugs found during the audit (separate from the redesign)
- `SoftServiceManagerDashboard.tsx` ~L152: a stray *Feedback / Bug* button sits above the logo. Its className contains an un-interpolated `${...}`.
- `SuperTenantDashboard.tsx` ~L502: the same un-interpolated `${active ? ...}` in a plain string.
- `SecurityDashboard` "SOS" and `OrgDashboard` "Emergency" / "System Stat" only call `alert()`.
- `OrgDashboard.tsx` is not imported anywhere: it is dead legacy code.

## 3. Proposed design: one shell, role-driven content

```
┌──────────────────────┬────────────────────────────────────────────────────────────┐
│  [Autopilot logo]    │  Page title (Poppins)   breadcrumb      🔍 Search  Ctrl+K   │
│  PROPERTY ADMIN      │                          [Property ▾]  ⏳ 🔔  (AV) ▾         │
│ ──────────────────── │────────────────────────────────────────────────────────────│
│  [+ New] [Scan] [⋯]  │                                                            │
│  🔍 Find a module…   │                                                            │
│ ──────────────────── │                     page content                           │
│ ● HOME               │                                                            │
│    Overview          │                                                            │
│ ● WORK            ▾  │                                                            │
│    Requests     12   │                                                            │
│    Task Manager      │                                                            │
│ ● OPERATIONS      ▾  │                                                            │
│    Checklists · PPM  │                                                            │
│ ● UTILITIES       ▸  │  (collapsed group)                                         │
│ ● FINANCE         ▾  │                                                            │
│ ● PEOPLE          ▸  │                                                            │
│ ● INSIGHTS        ▸  │                                                            │
│ ──────────────────── │                                                            │
│  (AV) Name           │                                                            │
│       role · Sign out│                                                            │
└──────────────────────┴────────────────────────────────────────────────────────────┘
```

### 3.1 Fixed for every role (the "same UI" part)

| Element | Spec |
|---|---|
| Width | 272px (`w-68`) expanded, 72px icon rail collapsed. Every role can collapse; the state is saved in one localStorage key. |
| Surface | `bg-sidebar` / `border-border` tokens only: no `bg-white` or `slate-300`, so dark mode works everywhere. |
| Logo | `/autopilot-logo-new.png`, h-9, centred. Below it, a role caption: 10px, semibold, uppercase, `tracking-[0.18em]`, `text-text-tertiary`. In the rail it becomes the logo mark only. |
| Fonts | Remove `font-inter` from the shells. **Urbanist** (`font-body`) for all sidebar text; **Poppins** (`font-display`) for the page title and the user's name. No `font-mono` and no `font-black` in chrome. |
| Type scale | Section label 11px/600 uppercase. Nav item 14px/500, active 600. Title 20px/600. |
| Nav item | `h-9 px-3 rounded-lg gap-3`, icon 16px. Active: `bg-primary/10 text-primary` with a 3px primary bar on the left. Hover: `bg-muted`. Optional count badge on the right. |
| Quick actions | Always a 3-tile row in the same spot. Tile 1 is always the role's main "create" action, solid primary. Tiles 2–3 are outlined and role-specific. In the rail only tile 1 shows. |
| Module search | A "Find a module…" box filters the sidebar as you type. It shares Ctrl+K with the header search. |
| Footer | Avatar, name, role and a Sign out button that always uses `SignOutModal`. Profile, Settings and Feedback move to the avatar menu in the header. |
| Header | `h-14`, sticky, `bg-surface/80 backdrop-blur`, `border-b`. **Left:** page title and breadcrumb. **Right, always in this order:** global search, property switcher (only if the user has 2 or more properties), `PendingActionsBell`, `NotificationBell`, avatar menu (Profile · Settings · Feedback / Bug · Sign out). Role extras, such as the shift check-in toggle or a date filter, go just before the bells. |
| Mobile | The same component as a left drawer with a `bg-black/50` overlay, opened by the hamburger in the h-14 header. Tenant and SuperTenant keep their bottom tab bar as an option. |

### 3.2 One module taxonomy so modules are easy to find

Every module belongs to **one fixed group**, and groups always appear in the same order. Each group
has a small colour dot. A user who switches roles finds *Petty Cash* in the same place and with the
same icon every time.

| # | Group (dot colour) | Modules (icon) |
|---|---|---|
| 1 | **Home** (primary) | Overview / Dashboard (LayoutDashboard), Command Center |
| 2 | **Work** (blue) | Requests (Ticket), Task Manager (ClipboardList), Client Support (Smartphone), Flow Map (GitMerge), Meeting Assistant (Mic) |
| 3 | **Operations** (teal) | Checklists (ClipboardCheck), PPM (CalendarCog), Assets (Boxes), Stock (Package), Roster (CalendarDays), Visitors (UsersRound), Meeting Rooms (DoorOpen), Cafeteria (Coffee) |
| 4 | **Utilities** (amber) | Water, Diesel, Electricity: Logger and Analytics as one item each, with tabs inside the page |
| 5 | **Finance & Purchase** (green) | Petty Cash (Wallet), Procurement (ShoppingCart), Monthly Requisitions, Payment Tracker, Invoice Control, PO Approvals, AOP |
| 6 | **People** (violet) | Staff / Users, HR & Grievances, Recruitment, Org Tree, Escalation |
| 7 | **Insights & AI** (indigo) | Reports, Org Progress, Org Efficiency, AI Automation, Agent Console, Brain |
| 8 | **Admin** (slate) | Property Mgmt, Module Control, Organizations (Master only) |
| — | *(footer / avatar menu)* | Profile, Settings, Feedback / Bug, Sign out: never in the nav list |

Rules:
- Show groups as **collapsible accordions** and remember which are open. The group holding the active page is always open.
- **Hide an empty group.** A tenant then sees only Home · Work · Operations.
- Folding logger and analytics pairs together cuts Org Admin's list from about 45 items to about 30.

### 3.3 Quick actions per role

| Role | Tile 1 (primary) | Tile 2 | Tile 3 |
|---|---|---|---|
| Org Super Admin / Org Admin | New Request | Add Member | Scanner |
| Master Admin | New Org | New User | Invite Link |
| Property Admin / Ops Super Admin | New Request | Scanner | Visitor |
| Procurement | New Requisition | Raise Grievance | Active Orders |
| Soft Service Mgr / MST / Staff | New Request | Scan QR | Check-in |
| Security | Report Incident | Gate Entry | Visitor |
| Tech / IT / Design | New Request | New Task | Files |
| HR roles | Request | Add Member | Config |
| BD / CRM | New Lead | Follow-up | Grievance |
| Accounts | New Petty Cash | Payment Tracker | AOP |
| Tenant / Super Tenant | New Request | Book Room | Visitor |
| Food Vendor | Add Shop | Record Sale | History |
| Maintenance Vendor | Complete KYC | My Jobs | — |

## 4. How to build it (reuse-first)

Build on the existing `DashboardSidebar`, which already has the rail, mobile drawer, capability
gating and sign-out modal. Do not create a new one alongside it.

1. **`frontend/components/layout/shell/navConfig.ts`**: one config per role: `{ caption, quickActions[], items: { id, label, icon, group, href | tab, domain, badge? }[] }`. The group order and colours are constant. Existing `CapabilityWrapper` gating stays on each item.
2. **Refactor `DashboardSidebar`** into `AppSidebar({ config, activeId, onNavigate, collapsed })`. It must support both URL links (shared layout) and tab callbacks (role dashboards that switch `activeTab` in state), so dashboards keep their tab logic.
3. **`AppHeader`**: pull `ContextBar` up to the spec in 3.1 and add the avatar menu and a `rightSlot` for role extras.
4. **`AppShell`** = AppSidebar + AppHeader + main. Each dashboard replaces its inline `<aside>` and `<header>` with `<AppShell config={...}>`. Content code is untouched.
5. Replace hard-coded `#587e85` with `primary` tokens and remove `font-inter` from shell roots.

### Rollout (one PR per step, each step is visually checkable)
1. Shell components + config; move HR/BD/fallback (already on the shared sidebar). Fix the `#587e85` vs `--primary` mismatch.
2. Simple consoles: DepartmentConsole (IT/Design), Tech, Security.
3. Field roles: Staff, MST, Soft Service (keep the shift toggle in the header slot).
4. Big consoles: Property Admin, Procurement, Org Admin (biggest win from the grouped nav).
5. External portals: Tenant, Super Tenant, Food Vendor, Maintenance Vendor (gains a real shell).
6. Master Admin and the Accounts workspace; delete the unused `OrgDashboard.tsx`.

### Risks and open decisions
- **Active style:** I recommend the soft tint with a left bar (3.1) over today's solid fill. Solid fill looks heavy with 8 groups. *Owner to choose.*
- **Tenant branding:** tenants currently see their **property's** initial instead of the Autopilot logo. Keep Autopilot for consistency, with the property name shown in the header switcher? *Owner to choose.*
- **CommandCenterShell** (dark glass, only on `/cc-preview`) stays out of scope until it is used in production.
- No auth or capability logic changes: visibility rules move into the config as they are, item by item, and `rbac-auditor` should check each migrated role.
