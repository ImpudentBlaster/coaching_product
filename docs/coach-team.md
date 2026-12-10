# Coach helper profiles

Approved coaches manage helpers at **Workspace → Sub-coaches** (`/coach/team`). Helpers have access to the coach's operational workspace: dashboard, client management, invitations, nutrition, training, check-in forms/submissions/photos, contextual feedback, community, packages, and informational subscriptions. They share their owner's clients and libraries.

## Client privacy

Helpers can see client names, assigned plans, coaching questionnaires, injuries, fitness goals, measurements, progress, check-ins, photos, messages, and subscription information. Structured contact and personal identity fields are hidden: email, phone, date of birth, age, address, emergency contact, and the onboarding `personalDetails` field. Other free-text coaching content remains visible.

The API applies `protectHelperResponse` to every helper operational JSON response, recursively redacting fields in lists, details, nested snapshots, and mutation responses. Own-account `/auth/me` responses retain the helper's own contact details. Owner responses remain unchanged. Helper client searches match names rather than private email addresses.

Helpers can create clients and invitations using details they enter themselves. Existing client and invitation contact fields are hidden in the editor. On update, the server preserves stored email, phone, and date of birth regardless of the values a helper submits. This prevents hidden fields from being erased or replaced while editing coaching assignments.

Client switching, client password resets, and team administration remain owner-only. Registration/access tokens are never included in helper operational responses. Registration links and account access are handled by the workspace owner or existing configured delivery. These restrictions prevent bypassing client privacy.

## Team API and permissions

- `GET /api/v1/coach/team`: list members and the current permission catalog.
- `POST /api/v1/coach/team`: create a helper.
- `PUT /api/v1/coach/team/:id`: edit a helper.
- `DELETE /api/v1/coach/team/:id`: remove access while retaining audit history.

Fields: `displayName`, `email`, `password` (required on create, optional on update), `status` (`ACTIVE` or `SUSPENDED`), and optional `permissions`. Omit permissions on create for the full coaching preset; omit them on update to retain existing effective grants. An empty array grants no workspace access. The UI uses the default helper profile; the configurable backend framework remains available.

`teamResources`, `teamPermissions`, `currentSubCoachPermissions`, and `permissionFor` in `apps/api/src/modules/identity/team-access.ts` define the catalog and routes. Read/write/delete permissions cover dashboard, clients, invitations, nutrition, workouts, exercises, checkins, feedback, packages, subscriptions, and feed; `clients:assign` supports the dedicated assignment picker. Personal-data privacy applies regardless of the helper's permissions and cannot be disabled through this API.

Previously created default nutrition/training helper profiles now receive the full coaching preset automatically. Explicitly narrower custom grants remain restricted. Membership and owner approval are rechecked on every authenticated request. Permission changes, suspension, credential changes, and removal revoke sessions. Removed memberships remain tombstones so older tokens cannot regain independent coach privileges. Team mutations and their audit events commit together; operational audits identify the real helper while data remains scoped to the owning coach.

## Database

This update requires no new migration. Team accounts use `015_coach_team.sql`. For a fresh database, build then run the repository command:

```sh
pnpm --filter @coaching/api db:migrate
```

Team management requires PostgreSQL mode.