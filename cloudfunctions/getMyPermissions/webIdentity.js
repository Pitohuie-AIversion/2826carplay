// Canonical copy in getMyPermissions. Run node scripts/syncWebIdentity.js after editing.
// Only the CloudBase runtime supplies credentials. Read binding and RBAC in one snapshot.
module.exports = async function resolveWebRole(db, fields) {
  const sdk = require("@cloudbase/node-sdk")
  const { uid, isAnonymous } = sdk.init({ env: sdk.SYMBOL_CURRENT_ENV }).auth().getUserInfo()
  if (isAnonymous !== false || typeof uid !== "string" || !uid || uid !== uid.trim()) return null
  const { data } = await db.collection("roles")
    .where({ webUid: uid })
    .field({ ...fields, openid: true, webUid: true })
    .limit(2)
    .get()
  if (!Array.isArray(data) || data.length !== 1) return null
  const role = data[0]
  if (role?.webUid !== uid || typeof role.openid !== "string" || !/^[A-Za-z0-9_-]{6,128}$/.test(role.openid)) return null
  return role
}
