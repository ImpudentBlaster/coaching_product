# Kahunas-inspired UI adaptation plan

## Purpose and boundary

Use the supplied Kahunas screenshots as a visual and information-architecture reference for a broad Forme UI refresh. They are not product requirements or authorization to reproduce Kahunas features. Keep the current React/Vite SPA, Express API, PostgreSQL/`pg` stack, role checks, routes, and Phase 2 product boundary. This is a UI planning and gap-audit document; no product code has been changed.

The reference's main patterns are a compact dark workspace, persistent top tabs for open areas, a narrow icon rail with labeled flyout menus, prominent global search/actions, and a task-centered dashboard with a secondary context panel. The coach navigation groups visible in the references are Inbox, People, Plans, Intake, Content, and Revenue.

## Current state compared with the reference

| Area | Current Forme state | Assessment |
| --- | --- | --- |
| Visual system | Light warm-paper surfaces, forest-green primary controls, pale-lime accents, rounded cards; defined in `apps/web/src/ui/tokens.css` and feature CSS. | A full theme change is needed: dark near-black canvas, charcoal layered panels, neutral borders/text, restrained warm accent. Existing green scheme directly conflicts with the reference. |
| Main navigation | Hover/focus expanding grouped sidebar with labels and nested links; mobile gets bottom navigation plus a full menu. | The hierarchy is reusable, but the shell needs a new icon-rail/flyout treatment and desktop top bar. Retain keyboard, touch, focus, and mobile access. |
| Coach dashboard | Summary metrics, attention tasks, overdue/due check-ins, recent clients, check-ins, messages, activity, shortcuts. | Strong data foundation. Recompose into an “Up next” queue with filters and clear row actions; arrange a real secondary panel beside it. Current separate tables and metrics do not match the task-first reference. |
| People | Client roster, client profile, onboarding/invitations, sub-coaches, community feed. | Mostly present, though currently split across routes and workspaces. Leads, challenges, and broader community management shown in Kahunas are absent. |
| Plans | Workout templates/programs/assignments/execution, nutrition plans/targets/logging, supplements. | Core Phase 2 capabilities exist; no large feature gap for the reference's Plans group. |
| Inbox | Check-in review and contextual feedback/messages exist; dashboard exposes latest messages and check-ins. | Can be regrouped visually. There is no standalone real-time chat or daily-habit module. Avoid suggesting either exists. |
| Intake | Fixed client onboarding, invitations, assigned check-in forms/schedules. | Existing fixed onboarding/check-ins can be grouped here. Lead forms, email templates, and automations are absent; automations are explicitly out of scope. |
| Content | Exercise library and food catalog exist. | Could expose the existing libraries under a Content flyout. A document authoring/library feature like Kahunas Docs is absent. |
| Revenue | Coaching packages, informational manual subscriptions, client membership status. | Present as manual/informational flows. Revenue reporting and payment collection are absent; online payments are explicitly out of scope. |
| Schedule | Check-in due dates can be assigned and rescheduled. | No general calendar or coach appointment scheduling. Calendar integrations are explicitly out of scope. |
| Global utilities | No app-wide search command, task notifications, or cross-route open-tab workspace. | New shell capabilities needed if adopting those specific interactions. Search/notifications can be scoped to current records and actual pending work; do not imply email, push, or calendar integrations. |
| Coaching streak | No streak or “freezes” data model. | Missing. Do not fabricate streak values or freeze mechanics. Prefer an existing real metric panel until there is a product decision and reliable event data. |

## Proposed work plan

### 1. Define the Forme adaptation

- Establish dark theme tokens for page, rail, flyout, tab, card, border, text, muted text, focus, and status colors. Keep the reference's restrained accent but preserve clear status colors and WCAG-visible focus.
- Define shared top-bar, icon-rail, flyout, workspace-tab, search, notification, card, table, and task-row primitives.
- Preserve role-based navigation visibility and deny-by-default authorization. A hidden link is not authorization; existing API guards remain authoritative.
- Specify desktop, tablet, and phone behaviors before replacing shell CSS. Keep mobile navigation reachable without hover.

### 2. Rework the coach shell and information architecture

- Top bar: dashboard/home, recent/open workspaces, global search affordance, actual pending-work indicator, account menu.
- Rail/flyouts: map existing routes to Inbox (check-ins, feedback), People (clients, team, community), Plans (training, nutrition, supplements), Intake (onboarding, invitations/forms), Content (exercise and food libraries), Revenue (packages, subscriptions).
- Keep platform-admin and client navigation role-specific. The screenshots show a coach workspace, not a complete design for those roles; apply shared visual tokens while preserving their task hierarchy.
- Do not add dead links for leads, challenges, daily habits, email templates, Docs, or general calendar.

### 3. Recompose the coach dashboard from existing data

- Put a prioritized “Up next” queue first, with filters for check-ins, onboarding/access review, and incoming feedback. Rows link to the existing review/profile flows.
- Add queue states for loading, failure/retry, empty, overdue, and completed work. Keep counts sourced from the dashboard API.
- Use the secondary column for a currently supported summary (for example due/overdue check-ins or active-client summary). Do not create a streak or freeze metric without an approved data source/product requirement.
- Move latest clients and historical activity below the primary task area or behind clear dashboard sections.

### 4. Apply the shared system by workflow

Roll the primitives through client roster/profile, training, nutrition, check-ins, feedback, packages/subscriptions, exercise/food libraries, and client home. Keep forms, tables, dialogs, status messages, and operation feedback behavior intact. This is a presentation and navigation change; no new product-domain records are required for the first pass.

### 5. Review and rollout

- Review coach, client, and platform-admin views at desktop and narrow mobile widths, plus hover, keyboard, and touch navigation.
- Check contrast, visible focus, active-route indication, flyout dismissal, and no-content/empty/error/loading states.
- Update `docs/ui-refresh.md` after the implementation lands; keep this plan as the scope and gap record until then.

## Prioritized gap list

### P0 — Needed to achieve the requested visual adaptation

1. Replace the light paper/green presentation with a coherent dark theme and updated shared components.
2. Replace the current hover-expanding wide sidebar presentation with a compact icon rail and accessible labeled flyouts, plus an appropriately responsive top bar.
3. Recompose coach dashboard around actionable work, using the current overview/check-in/onboarding/message data.
4. Re-map current routes into a simpler, recognizable navigation taxonomy without introducing unavailable destinations.

### P1 — New shell interactions requiring product/design choices

1. Workspace tabs: decide whether tabs are recent routes, user-pinned routes, or merely top-level shortcuts. Persistence and close behavior are not defined today.
2. Global search: define searchable entities and permission-aware results. There is no app-wide search API today.
3. Notification indicator: define which real pending events count and whether it is a dashboard summary or a notification center. No notification center/delivery system exists.
4. Secondary dashboard panel: choose a supported metric. Streaks/freezes have no source of truth and should not be copied as fake demo data.

### P2 — Visible in Kahunas but not current Phase 2 scope

- Leads and lead management.
- Challenges.
- Separate daily-habit forms and tracking.
- General calendar/appointments and calendar integrations.
- Lead forms, email templates, and automations.
- Document library/authoring.
- Payment collection and revenue analytics.
- Real-time chat and external message delivery.

These should remain absent from the navigation and implementation unless a later product decision changes the Phase 2 boundary. Fixed client onboarding and scheduled check-ins remain supported; they are narrower existing features and should be labeled accurately.

## Implementation status (first pass)

Done:

- **Theme.** About 570 literal colours across 22 stylesheets were mapped to semantic tokens. They are defined once in `apps/web/src/ui/tokens.css` as a dark palette with a warm accent and separate success/warning/danger/info colours. Button text on the accent fill passes 4.5:1 contrast. Toasts and the check-in chart follow the theme.
- **Shell.** The icon rail has labelled flyouts for Inbox, People, Plans, Intake, Content and Revenue (`components/app-layout.tsx`, `ui/shell.css`). Flyouts open on click, hover or Arrow keys and close on Escape (focus returns), outside click, focus leaving or navigation. The top bar has a breadcrumb, a "Jump to a page" search (Ctrl K), a pending-work indicator and an account menu. Settings moved to the account menu. Navigation items are keyed by stable ids; helper visibility uses `permission`, not labels. Phone and tablet keep the bottom bar (explicit `mobile` items) and the full menu.
- **Dashboard.** "Up next" leads: one queue of check-ins, onboarding questionnaires and access requests, oldest first. It can be filtered and each row has a direct review link. The side column shows due/overdue check-ins and roster counts. Latest tables and activity sit below. `/coach/dashboard` adds read-only `pendingClientItems` and `checkinReviewItems` lists (five oldest each); there is no schema change.

Decisions made for P1 items:

- **Global search** covers only navigation destinations the user can already see. There is no record search API.
- **Notification indicator** is a link that shows the pending-review count from the dashboard API. There is no notification centre.
- **Messages** stay out of the actionable queue. `feedback_messages` has no read state, so "incoming feedback" cannot be counted honestly. Latest messages remain an informational table.
- **Workspace tabs** were not built. Routes are mostly query parameters on a few paths, so tab identity needs a product decision first.

Still open:

- The scope conflict with AGENTS.md (AI insights via OpenAI, and SMTP invitation email) needs a product decision. AI Insights settings stay in Settings, which is now under the account menu.
- Exercise GIFs and images may have light backgrounds. Check them on the dark canvas with real imports.
- Visual review used synthetic data in a temporary harness: coach dashboard, roster, studio and flyout at 1200–1440px; coach screens at 390px; client profile. Platform-admin screens were not reviewed visually.

## Inventory basis

This audit reviewed the supplied screenshots and the repository's `AGENTS.md`, `docs/ui-refresh.md`, `apps/web/src/ui/tokens.css`, `apps/web/src/components/app-layout.tsx`, `apps/web/src/app/app.tsx`, coach overview/dashboard components, coach workflow modules, client dashboard/navigation, and product documentation. This is a repository-level feature inventory, not a live-system or user-account audit. No tests were run because this turn only prepares a plan and gap assessment.
