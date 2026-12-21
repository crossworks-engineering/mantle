/**
 * The audit-log list query: @mantle/db audit-trail.ts, the one
 * implementation behind GET /api/audit (Settings > Audit) and the
 * `audit_list` MCP tool. Kept here as the name the route reads.
 */
export {
  queryAuditTrail,
  queryAuditLog,
  AUDIT_PAGE_SIZE,
  type AuditQueryParams,
  type AuditRowDto,
  type McpTrailRowDto,
  type AuditQueryResult,
  type AuditTrailSource,
} from '@mantle/db';
