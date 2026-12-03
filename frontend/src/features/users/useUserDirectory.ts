import { useQuery } from '@tanstack/react-query';
import { listUserDirectory } from './api';

/**
 * Id/name/email of the users a work order can be assigned to, from
 * GET /work-orders/assignees (ADMIN and SUPERVISOR, so pass `enabled: false`
 * for anyone else). Work order screens share this one cached request. It sits
 * under the ['users', 'list'] prefix so edits made on the Users page refresh
 * it.
 */
export function useUserDirectory(enabled: boolean) {
  return useQuery({
    queryKey: ['users', 'list', 'assignee-directory'],
    queryFn: listUserDirectory,
    enabled,
    staleTime: 5 * 60_000,
  });
}
