import { EntityManager } from 'typeorm';

export const ADMIN_SET_LOCK_NAMESPACE = 0x4d414e54; // "MANT"
export const ADMIN_SET_LOCK_KEY = 1;

export async function lockActiveAdminSet(
  manager: EntityManager,
): Promise<void> {
  await manager.query('SELECT pg_advisory_xact_lock($1::int4, $2::int4)', [
    ADMIN_SET_LOCK_NAMESPACE,
    ADMIN_SET_LOCK_KEY,
  ]);
}
