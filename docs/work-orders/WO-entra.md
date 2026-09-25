# Work order: `entra` (design only, waits on TSI IT)

Status: designed 2026-09-25, not built. Nothing here runs until TSI IT registers the app (below). Covers post-demo items S3/2.5 "Entra later", Ph3 (agent OAuth), EN-1 (live intake mailbox), EN-2 (portal submission), 6.4/K (experts in Outlook and Teams) and J (SharePoint sync). D4 (who owns the directory, and when) is still Connor's and TSI's call.

## What stays

D-089 is the model: `people` is who someone is, `accounts` is how they get in and what they may change, `sessions` is the cookie. Entra only replaces the password step. Roles (super admin, writer, viewer), invites, "Turn off", "Sign out everywhere", `acting()` / `writer()` / `superAdmin()`, and every event's actor stay exactly as they are. Nobody's history changes when Entra arrives, because the actor id on each event is the person's, not the login's.

## Sign-in with Microsoft

- **Protocol.** OpenID Connect authorization code flow with PKCE against the TSI tenant (`https://login.microsoftonline.com/<tenant>/v2.0`). Scopes `openid profile email`. No Graph permission is needed for sign-in itself. Use a maintained library (`openid-client`) rather than hand-rolled JWT checks; verify issuer, audience, `tid` equals TSI's tenant, nonce and expiry.
- **Who it is.** Match on the token's `oid` (stable per person per tenant), stored on the account; the first time, match the `email`/`preferred_username` claim to the person's People email and record the `oid`. After that an email change in Entra doesn't lock anyone out. A Microsoft sign-in with no matching person is refused with "Ask Nikki or Connor to add you in People"; nobody is created automatically.
- **Invites.** A super admin still invites from People and still picks the role. With Entra on, the invite link opens "Sign in with Microsoft" instead of "Set a password", and the first Microsoft sign-in with that email claims it. Nothing is emailed (rule 8), as now.
- **Roles.** Kept in the app, not in Entra app roles, so Nikki changes them in People without a ticket to IT. Optional later: an Entra group that is allowed in at all (conditional access does this better than the app).
- **Switch.** `ENTRA=on` beside `SIGN_IN=on`. Entra on: the sign-in page shows only "Sign in with Microsoft"; password sign-in stays available only to super admins, so a bad tenant setting can't lock Nikki and Connor out. Entra off: today's passwords, unchanged. `/r/` review links, `/api/mcp`, `/api/health` stay open exactly as in D-089.
- **Sessions.** Our session cookie as now (14 days). Signing out of Microsoft doesn't end our session; "Sign out everywhere" in People still does. Turning a person off in Entra takes effect at their next sign-in; to cut them off at once, turn them off in People too.
- **Build.** Migration adding `accounts.entra_oid` (unique, nullable). `lib/auth/entra.ts` (discovery, authorize URL, callback, claims to person), `app/sign-in/microsoft/route.ts` and `.../callback/route.ts`, the proxy's open paths gain the callback, the CSP (D-110) gains nothing (the flow is redirects, not scripts). Tests with a stubbed issuer.

## Agents (Ph3)

Agent keys (D-079) are pasted secrets with lanes, a daily cap and an expiry. Later, an MCP client can instead sign in as a person through the MCP authorization flow (OAuth 2.1, the app as a protected resource, Entra as the authorization server), and the agent acts on that person's behalf within the same lanes and caps. The always-human acts stay human (rule 12) whichever way the agent got in. Keys stay for headless routines (D-103), where there is no person at the keyboard.

## What needs Microsoft Graph (each its own decision)

Sign-in needs no Graph permission. These do, and each is a separate ask of IT because each widens what the app can read or send:

| Item | Permission (application unless noted) | Scope limit to ask for | Also needs |
|---|---|---|---|
| EN-1 live intake mailbox | `Mail.Read` | An application access policy limiting it to the one RFP inbox | Replaces the folder source behind "Check mailbox" (`MAILBOX_DIR`) |
| 6.4 / K experts in Outlook and Teams | `Mail.Send` (delegated, as the sender) or a Teams bot | Sending only to TSI addresses | Connor relaxing rule 8 for TSI addresses only |
| J SharePoint sync | `Sites.Selected` | Only the named RFP library sites | The library import owner deciding which sites |
| EN-2 portal submission | none from Entra | | Each buyer portal is its own login; Entra doesn't reach it. Stays a person's act, with the receipt recorded on Submit (D-056) |

## What to ask TSI IT for

1. An app registration in TSI's tenant, single-tenant, named "TSI RFX Platform".
2. Redirect URIs: `https://<live domain>/sign-in/microsoft/callback` and the staging one (D-104).
3. The tenant id and client id (not secret, but they go in Railway variables, not the repo), and a client secret or, better, a certificate. It goes in Railway as `ENTRA_CLIENT_SECRET`, never in code, docs or chat.
4. Whether conditional access should limit the app to managed devices or an Entra group.
5. For each Graph row above that TSI wants now: the permission, admin consent, and the scope limit in the table.

## Done when

With `ENTRA=on` on staging, Nikki signs in with her TSI account and lands on Today as herself with her super admin role. A person not in People is refused with a sentence. A super admin can still sign in with a password when Entra is misconfigured. Turning the switch off returns everyone to passwords.
