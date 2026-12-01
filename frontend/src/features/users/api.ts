import { z } from 'zod';
import { request, type QueryParams } from '../../lib/api/client';
import { paginated } from '../../lib/api/pagination';
import { can } from '../../lib/auth/roles';
import { roleSchema, type Role } from '../auth/api';

export const userSchema = z.object({
  id: z.string(),
  email: z.string(),
  name: z.string().nullable(),
  isActive: z.boolean(),
  roles: z.array(roleSchema),
  createdAt: z.string(),
});
export type User = z.infer<typeof userSchema>;

const createUserResponseSchema = userSchema.extend({
  temporaryPassword: z.string(),
});

export interface TemporaryPasswordResult {
  user: User;
  temporaryPassword: string;
}

function parseCreateUserResponse(data: unknown): TemporaryPasswordResult {
  const parsed = createUserResponseSchema.parse(data);
  const { temporaryPassword, ...user } = parsed;
  return { user, temporaryPassword };
}

export interface ListUsersParams extends QueryParams {
  page?: number;
  limit?: number;
  role?: Role;
  active?: boolean;
  sortBy?: string;
  sortDir?: 'ASC' | 'DESC' | 'asc' | 'desc';
}

/** GET /users (ADMIN) */
export async function listUsers(params: ListUsersParams = {}) {
  const data = await request<unknown>('/users', { query: params });
  return paginated(userSchema).parse(data);
}

/**
 * The only user fields needed to label and offer an assignee. `assignable`
 * mirrors the backend's assignee check (active, and holding ADMIN, SUPERVISOR
 * or TECHNICIAN); the backend still validates every assignment.
 */
export interface UserDirectoryEntry {
  id: string;
  name: string | null;
  email: string;
  assignable: boolean;
}

const DIRECTORY_PAGE_SIZE = 100;

/**
 * GET /users (ADMIN), reduced to what labelling and assigning needs.
 * There is no GET /users/:id, so resolving an id to a name means reading the
 * list. Walks every page (usually one) and drops roles and the rest so they are
 * not retained in the query cache.
 */
export async function listUserDirectory(): Promise<UserDirectoryEntry[]> {
  const entries: UserDirectoryEntry[] = [];
  let page = 1;
  let totalPages = 1;
  do {
    const result = await listUsers({ page, limit: DIRECTORY_PAGE_SIZE });
    for (const user of result.data) {
      entries.push({
        id: user.id,
        name: user.name,
        email: user.email,
        assignable: user.isActive && can.beWorkOrderAssignee(user.roles),
      });
    }
    totalPages = result.meta.totalPages;
    page += 1;
  } while (page <= totalPages);
  return entries;
}

export interface CreateUserInput {
  email: string;
  name: string;
  roles: Role[];
}

/* POST /users (ADMIN). */
export async function createUser(
  input: CreateUserInput,
): Promise<TemporaryPasswordResult> {
  const data = await request<unknown>('/users', {
    method: 'POST',
    body: input,
  });
  return parseCreateUserResponse(data);
}

export interface UpdateUserInput {
  name?: string;
  active?: boolean;
}

/* PATCH /users/:id (ADMIN). */
export async function updateUser(
  id: string,
  input: UpdateUserInput,
): Promise<User> {
  const data = await request<unknown>(`/users/${id}`, {
    method: 'PATCH',
    body: input,
  });
  return userSchema.parse(data);
}

/* PUT /users/:id/roles (ADMIN). */
export async function updateUserRoles(
  id: string,
  roles: Role[],
): Promise<User> {
  const data = await request<unknown>(`/users/${id}/roles`, {
    method: 'PUT',
    body: { roles },
  });
  return userSchema.parse(data);
}

/* POST /users/:id/reset-password (ADMIN).*/
export async function resetUserPassword(
  id: string,
): Promise<TemporaryPasswordResult> {
  const data = await request<unknown>(`/users/${id}/reset-password`, {
    method: 'POST',
  });
  return parseCreateUserResponse(data);
}
