import type { ReactNode } from 'react';
import { Navigate } from 'react-router-dom';
import { hasAny, type Role } from '../lib/auth/roles';
import { useSession } from '../lib/auth/session';

export type RequireRoleProps = { children: ReactNode } & (
  | { roles: Role[]; allow?: undefined }
  | { allow: (roles: Role[]) => boolean; roles?: undefined }
);

export function RequireRole({ roles, allow, children }: RequireRoleProps) {
  const { user } = useSession();
  const userRoles = user?.roles ?? [];
  const permitted = allow ? allow(userRoles) : hasAny(userRoles, roles);

  if (!permitted) {
    return <Navigate to="/not-permitted" replace />;
  }

  return <>{children}</>;
}
