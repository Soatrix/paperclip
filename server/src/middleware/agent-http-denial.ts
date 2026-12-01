// Only closed, server-defined authorization reasons are diagnostic metadata.
const reasons = new Set([
  "inbox_target_user_unresolved", "inbox_management_disabled", "inbox_agent_not_allowed",
  "deny_unauthenticated", "deny_company_boundary", "deny_missing_membership", "deny_missing_grant",
  "deny_missing_consent", "deny_no_grant", "deny_policy_restricted", "deny_agent_interaction",
  "deny_low_trust_boundary", "deny_issue_private", "deny_dashboard_conversation_private",
  "deny_project_private", "deny_scope", "deny_unsupported_action",
]);
const codes = new Set([
  "RESPONSIBLE_USER_UNAUTHORIZED", "RESPONSIBLE_USER_UNAVAILABLE",
  "agent_interaction_denied", "board_access_required", "skill_policy_denied",
  "user_authorization_required", "organization_authorization_required", "grant_audience_denied",
  "grant_revoked", "needs_reauthorization", "installation_required", "connection_not_installed",
  "subject_not_permitted", "standing_delegation_required", "grant_owner_membership_inactive",
]);

export function closedAgentDenialReason(details: Record<string, unknown> | null) {
  const reason = details?.reason;
  const code = details?.code;
  return {
    ...(typeof reason === "string" && reasons.has(reason) ? { reason } : {}),
    ...(typeof code === "string" && codes.has(code) ? { code } : {}),
  };
}

const uuid = (value: unknown) => typeof value === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value) ? value : null;

/** A server response observation, not proof of a particular authorization
 * decision: direct 403 responses need not carry a structured reason. Never
 * take identity from request headers, params, body or query. */
export function agentHttpDenial(
  actor: { type?: string; companyId?: string; agentId?: string; runId?: string } | undefined,
  routePath: unknown, sensitiveRouteFamily: string | null,
  details: Record<string, unknown> | null,
) {
  if (actor?.type !== "agent" || !uuid(actor.agentId) || !uuid(actor.companyId)) return null;
  return {
    origin: "paperclip_http_response",
    companyId: uuid(actor.companyId),
    agentId: uuid(actor.agentId),
    runId: uuid(actor.runId),
    ...(sensitiveRouteFamily ? { routeFamily: sensitiveRouteFamily } :
      typeof routePath === "string" && /^\/[a-zA-Z0-9_:/.-]{0,250}$/.test(routePath) ? { routePath } : {}),
    ...closedAgentDenialReason(details),
  };
}
