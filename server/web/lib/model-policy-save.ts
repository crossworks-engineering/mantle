/**
 * The box policy's model block at save time (docs/policy.md). The check
 * lives in @mantle/tools (model-routes.ts) so a route and a tool ask the
 * same one; this module keeps the HTTP body of a refused save.
 */
export { modelPolicyIssue, modelRoutesPolicyIssue } from '@mantle/tools/model-routes';

/** The HTTP body of a refused save (403, as a refused call answers). */
export function modelPolicyBody(issue: string): { error: string; code: 'model_policy' } {
  return { error: issue, code: 'model_policy' };
}
