-- Issue #418, ADR-156. A workspace's own key may pay for the workspace's
-- background work where the deployment's key may not be used
-- (`ai.deploymentKeyAllowed`). The release alone moves nothing: while that
-- switch is on, the policy of background work names the deployment only.
UPDATE "ai_provider_connection"
SET "purposes" = ARRAY(
  SELECT DISTINCT unnest(
    "purposes" || ARRAY['checkpoint', 'memory', 'overview', 'decision', 'embedding', 'extraction']
  )
  ORDER BY 1
)
WHERE "scope" = 'WORKSPACE';
