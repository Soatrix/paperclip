# Nextcloud identity pilot

Run this operator tool outside agent workspaces, with Node 22 or later. It has no listener, scheduler, deployment hook or external dependency. An export copies one agent-authored Markdown revision into its author's Nextcloud Paperclip folder. It does not establish approval, publish content or sync edits back. The Nextcloud event records the identity used by the bridge. Keep the operator audit output to distinguish exports from direct edits.

## Prepare

Use one trusted configuration file per company. Restrict the file and secret directory to the operator. Do not let agents supply the origins, bindings, secret path or command line. Use distinct HTTPS origins without trailing slashes. The example uses placeholders.

```json
{
  "company": "COMPANY_UUID",
  "paperclip": "https://board.example.org",
  "authentik": "https://identity.example.org",
  "nextcloud": "https://cloud.example.org",
  "authMode": "nextcloud-app-password",
  "clientId": "NEXTCLOUD_OIDC_CLIENT_ID",
  "secretDir": "/run/secrets/bridge",
  "bindings": []
}
```

Mount secrets as individual files, never as command arguments. All actions need a file named paperclip with a Paperclip bearer credential allowed to read the company roster. Export also needs access to the selected issue revision. Test the credential against the two routes before rollout. Only stage needs authentik-admin, a limited Authentik API token with user list and create permissions. Keep that token out of the export environment. In bearer mode only, mount the individual Authentik app password under the agent UUID. Never use the OAuth provider secret or a shared account.

## Pilot one agent

Run from this directory. Use a non-sensitive test document.

1. Run `node bridge.mjs /secure/config.json plan`. Review names and titles against the directory. Match existing accounts manually before staging. A recreated agent has a new UUID. Never automatically reassign an old identity.
2. For a new identity run `node bridge.mjs /secure/config.json stage AGENT_UUID`. This requests an inactive Authentik service account with no group assignments. It refuses a username collision. Check the account and its attributes in Authentik. No email, phone or personal address is invented.
3. Have the identity administrator restrict the account to Nextcloud and check default application access and group mappings before activation. Remove the provisioning credential from the runtime. Select one mode below. Never silently switch between modes.

### Nextcloud app password on an SSO account (example configuration)

Use only when the UID claim is preferred_username with no hashing or prefix. Check for existing local and federated accounts first. Pre-provision the service account using the [user_oidc API](https://github.com/nextcloud/user_oidc#pre-provisioning) with the reviewed provider ID, exact pc-UUID username and display name. Do not use the local user API. Confirm the user belongs to the correct OIDC provider. The clientId field is unused in this mode.

Issue an individual [Nextcloud app password](https://docs.nextcloud.com/server/stable/admin_manual/occ_users.html) for this UID and store it as nc-AGENT_UUID in the secret directory. Do not use a login password. Set bindings to an array of entries like `{"agent":"AGENT_UUID","uid":"pc-AGENT_UUID"}`. Continue at step 6. This mode checks the Nextcloud UID and backend, not live Authentik status. On suspension, revoke the Nextcloud token independently and disable Nextcloud access. Do not assume SSO suspension revokes app passwords.

### Bearer mode (only if already supported)

Set authMode to bearer. Enable only the pilot and issue a short-lived app password for that service account. Confirm the existing provider supports [machine credentials](https://docs.goauthentik.io/add-secure-apps/providers/oauth2/machine_to_machine) and returns sub and preferred_username via userinfo. Remove the provisioning token mount.
4. Run `node bridge.mjs /secure/config.json identify AGENT_UUID`. Confirm the subject against Authentik. Check the actual [Nextcloud user_oidc configuration](https://github.com/nextcloud/user_oidc#pre-provisioning), including provider ID, mapped user ID claim and bearer token support. Keep issuer, signature and audience checks enabled. Use the provider's pre-provisioning API if necessary. Never assume the Nextcloud UID equals the username or subject. Stop if the provider does not support these flows. Do not enable account merging or create a local fallback.
5. Add a verified entry to bindings, for example `{"agent":"AGENT_UUID","sub":"EXACT_SUBJECT","uid":"ACTUAL_NEXTCLOUD_UID"}`. Ensure the mapped user has a private Paperclip folder or a reviewed shared folder mounted under that name. Check its effective permissions and activity visibility.
### Verify and export

6. Run `node bridge.mjs /secure/config.json verify AGENT_UUID`. Both modes require an exact Nextcloud OCS current UID and user_oidc backend. Bearer mode also checks Authentik userinfo. No file is sent.
7. Run `node bridge.mjs /secure/config.json export ISSUE_UUID DOCUMENT_KEY REVISION_UUID`. The author comes from Paperclip. The upload requests create-only semantics. Check that a repeated upload returns 412 and leaves the original intact. Verify the exact Nextcloud actor in Activity or the audit log. Keep the JSON receipt with the initiating operator and time. Repeat with a second distinct pilot identity before scaling.

For errors or ambiguous timeouts, inspect the remote account or destination before retrying. Revoke the app password and active tokens, disable the service account and remove its binding to stop access. Review existing files separately. This tool never deletes accounts or files. Rotate credentials at expiry. Review renamed profiles and remove access for retired agents.

Run `node --test bridge.test.mjs` for offline mock tests. A live identity and WebDAV smoke test remains necessary.
