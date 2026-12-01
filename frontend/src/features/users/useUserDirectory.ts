import { useQuery } from '@tanstack/react-query';
import { listUserDirectory } from './api';

/**
 * Id/name/assignability for every user, from GET /users (ADMIN only, so pass
 * `enabled: false` for anyone else). Work order screens share this one cached
 * request. It sits under the ['users', 'list'] prefix so edits made on the
 * Users page refresh it.
 */
export function useUserDirectory(enabled: boolean) {
  return useQuery({
    queryKey: ['users', 'list', 'assignee-directory'],
    queryFn: listUserDirectory,
    enabled,
    staleTime: 5 * 60_000,
  });
}
