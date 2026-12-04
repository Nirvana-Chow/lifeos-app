/** Non-secret deployment data only; this parser grants no capability or permission.
 * Callers must obtain values from the protected configuration file and retain all
 * existing URL/host/role, owner, approval and mode guards. No global env or I/O.
 * The database key already belongs to personal configuration; do not duplicate it.
 */
export const deploymentProfileKeys = Object.freeze([
  'LIFEOS_DEPLOYMENT_PROFILE',
  'LIFEOS_PERSONAL_OWNER_ALIAS',
  'LIFEOS_PERSONAL_FILING_NUMBER',
] as const);

export type DeploymentProfile = Readonly<{
  databaseName: string;
  ownerAlias: string;
  filingNumber?: string;
}>;

/** Shared syntax check only: an alias is never an authenticated owner identity. */
export function isOwnerLoginAlias(value: unknown): value is string {
  return typeof value === 'string' && value === value.trim() && /^[a-z][a-z0-9_-]{0,31}$/.test(value);
}

export function readDeploymentProfile(env: Readonly<Record<string, string | undefined>>): DeploymentProfile | null {
  try {
    if (!env || typeof env !== 'object' || Array.isArray(env)) throw Error();
    const profile = env.LIFEOS_DEPLOYMENT_PROFILE;
    const databaseName = env.LIFEOS_PERSONAL_DATABASE_NAME;
    const alias = env.LIFEOS_PERSONAL_OWNER_ALIAS;
    const filingNumber = env.LIFEOS_PERSONAL_FILING_NUMBER;
    for (const value of [profile, databaseName, alias, filingNumber]) {
      if (value !== undefined && typeof value !== 'string') throw Error();
    }
    if (profile === undefined) {
      if (alias !== undefined || filingNumber !== undefined) throw Error();
      return null;
    }
    if (profile !== 'personal-host-v1') throw Error();
    // The allowed alphabet is ASCII, so character length equals PostgreSQL bytes.
    if (typeof databaseName !== 'string' || databaseName.length > 63 ||
        databaseName !== databaseName.trim() || !/^lifeos_platform_test_[a-z0-9_]+$/.test(databaseName)) throw Error();
    const ownerAlias = alias === undefined ? 'owner' : alias;
    if (!isOwnerLoginAlias(ownerAlias)) throw Error();
    if (filingNumber !== undefined && (filingNumber !== filingNumber.trim() ||
        !/^[一-鿿]{1,3}ICP备[0-9]{6,12}号(?:-[1-9][0-9]{0,3})?$/.test(filingNumber))) throw Error();
    return Object.freeze({databaseName, ownerAlias, ...(filingNumber === undefined ? {} : {filingNumber})});
  } catch {
    throw Error('Deployment profile configuration unavailable');
  }
}
