// Writes one activity-log row (brief §5.16). Call it inside the same transaction as the change,
// so the change and its log entry are saved together or not at all.
export function audit(db, req, action, { propertyId = null, detail = {}, user = req.user } = {}) {
  return db.query(
    `INSERT INTO audit_log (account_id, property_id, user_id, role, action, detail, request_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      user?.accountId ?? null,
      propertyId,
      user?.id ?? null,
      user?.role ?? null,
      action,
      JSON.stringify(detail),
      req.id ?? null,
    ],
  );
}
