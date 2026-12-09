import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { HttpResponse, http } from 'msw';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { queryClient } from '../../app/queryClient';
import { server } from '../../test/msw/server';
import type { AuthTokens, AuthUser } from '../../features/auth/api';
import {
  PASSWORD_CHANGE_REQUIRED_EVENT,
  SESSION_EXPIRED_EVENT,
} from '../api/client';
import {
  getAccessToken,
  refreshSessionUser,
  restoreSession,
  signIn,
  signOut,
  useSession,
} from './session';

const ME: AuthUser = {
  id: 'user-1',
  email: 'admin@plant.example',
  roles: ['ADMIN'],
};

const TOKENS: AuthTokens = {
  accessToken: 'fresh-access-token',
  refreshToken: 'fresh-refresh-token',
};

function mockLogoutOk() {
  server.use(
    http.post('/auth/logout', () => new HttpResponse(null, { status: 204 })),
  );
}

function mockMeOk() {
  server.use(http.get('/auth/me', () => HttpResponse.json(ME)));
}

beforeEach(async () => {
  mockLogoutOk();
  await signOut();
});

afterEach(async () => {
  cleanup();
  mockLogoutOk();
  await signOut();
});

describe('restoreSession', () => {
  it('restores an authenticated session from the refresh cookie on load', async () => {
    server.use(
      http.post('/auth/refresh', () =>
        HttpResponse.json({ ...TOKENS, accessToken: 'restored-token' }),
      ),
    );
    mockMeOk();

    const { result } = renderHook(() => useSession());
    expect(result.current.status).toBe('unauthenticated');

    await act(async () => {
      await restoreSession();
    });

    expect(result.current).toEqual({ status: 'authenticated', user: ME });
    expect(getAccessToken()).toBe('restored-token');
  });

  it('leaves the session signed out when there is no valid refresh cookie', async () => {
    server.use(
      http.post('/auth/refresh', () =>
        HttpResponse.json({ message: 'Unauthorized' }, { status: 401 }),
      ),
    );

    const { result } = renderHook(() => useSession());

    await act(async () => {
      await restoreSession();
    });

    expect(result.current).toEqual({ status: 'unauthenticated', user: null });
    expect(getAccessToken()).toBeNull();
  });

  it('reports "unreachable", not "unauthenticated", when the refresh request fails due to a network error (P1-1)', async () => {
    server.use(http.post('/auth/refresh', () => HttpResponse.error()));

    const { result } = renderHook(() => useSession());

    await act(async () => {
      await restoreSession();
    });

    expect(result.current).toEqual({ status: 'unreachable', user: null });
  });

  it('reports "unreachable" when /auth/me fails due to a network error, even though the refresh itself succeeded (P1-1)', async () => {
    server.use(
      http.post('/auth/refresh', () =>
        HttpResponse.json({ ...TOKENS, accessToken: 'restored-token' }),
      ),
      http.get('/auth/me', () => HttpResponse.error()),
    );

    const { result } = renderHook(() => useSession());

    await act(async () => {
      await restoreSession();
    });

    expect(result.current).toEqual({ status: 'unreachable', user: null });
  });

  it.each([429, 500, 502, 503, 504])(
    'reports "unreachable", not "unauthenticated", when /auth/refresh returns a transient %i (AUTH-1)',
    async (status) => {
      server.use(
        http.post('/auth/refresh', () =>
          HttpResponse.json({ message: 'Unavailable' }, { status }),
        ),
      );

      const { result } = renderHook(() => useSession());

      await act(async () => {
        await restoreSession();
      });

      expect(result.current).toEqual({ status: 'unreachable', user: null });
    },
  );

  it('reports "unreachable" when /auth/me returns 503 after a successful refresh (AUTH-1)', async () => {
    server.use(
      http.post('/auth/refresh', () =>
        HttpResponse.json({ ...TOKENS, accessToken: 'restored-token' }),
      ),
      http.get('/auth/me', () =>
        HttpResponse.json({ message: 'Unavailable' }, { status: 503 }),
      ),
    );

    const { result } = renderHook(() => useSession());

    await act(async () => {
      await restoreSession();
    });

    expect(result.current).toEqual({ status: 'unreachable', user: null });
  });

  it('recovers to authenticated after a transient 502 on refresh clears (AUTH-1)', async () => {
    server.use(
      http.post('/auth/refresh', () =>
        HttpResponse.json({ message: 'Bad Gateway' }, { status: 502 }),
      ),
    );

    const { result } = renderHook(() => useSession());

    await act(async () => {
      await restoreSession();
    });
    expect(result.current).toEqual({ status: 'unreachable', user: null });

    server.use(
      http.post('/auth/refresh', () =>
        HttpResponse.json({ ...TOKENS, accessToken: 'restored-token' }),
      ),
    );
    mockMeOk();

    await act(async () => {
      await restoreSession();
    });

    expect(result.current).toEqual({ status: 'authenticated', user: ME });
  });

  it('recovers to authenticated on a later retry once the backend is reachable again (P1-1)', async () => {
    server.use(http.post('/auth/refresh', () => HttpResponse.error()));

    const { result } = renderHook(() => useSession());

    await act(async () => {
      await restoreSession();
    });
    expect(result.current).toEqual({ status: 'unreachable', user: null });

    server.use(
      http.post('/auth/refresh', () =>
        HttpResponse.json({ ...TOKENS, accessToken: 'restored-token' }),
      ),
    );
    mockMeOk();

    await act(async () => {
      await restoreSession();
    });

    expect(result.current).toEqual({ status: 'authenticated', user: ME });
    expect(getAccessToken()).toBe('restored-token');
  });
});

describe('signIn', () => {
  it('stores the access token and loads the current user', async () => {
    mockMeOk();

    const { result } = renderHook(() => useSession());

    await act(async () => {
      await signIn(TOKENS);
    });

    expect(result.current).toEqual({ status: 'authenticated', user: ME });
    expect(getAccessToken()).toBe(TOKENS.accessToken);
  });

  it('clears the token and rejects when /auth/me fails after sign-in', async () => {
    server.use(
      http.get('/auth/me', () => new HttpResponse(null, { status: 500 })),
    );

    const { result } = renderHook(() => useSession());

    let caughtError: unknown;
    await act(async () => {
      try {
        await signIn(TOKENS);
      } catch (error) {
        caughtError = error;
      }
    });

    expect(caughtError).toBeTruthy();
    expect(result.current).toEqual({ status: 'unauthenticated', user: null });
    expect(getAccessToken()).toBeNull();
  });
});

describe('signOut', () => {
  it('clears the session after a successful logout call', async () => {
    mockMeOk();
    await signIn(TOKENS);

    const { result } = renderHook(() => useSession());
    expect(result.current.status).toBe('authenticated');

    mockLogoutOk();
    await act(async () => {
      await signOut();
    });

    expect(result.current).toEqual({ status: 'unauthenticated', user: null });
    expect(getAccessToken()).toBeNull();
  });

  it('still clears the local session when the logout call fails', async () => {
    mockMeOk();
    await signIn(TOKENS);

    const { result } = renderHook(() => useSession());

    server.use(
      http.post('/auth/logout', () => new HttpResponse(null, { status: 500 })),
    );
    await act(async () => {
      await signOut();
    });

    expect(result.current).toEqual({ status: 'unauthenticated', user: null });
    expect(getAccessToken()).toBeNull();
  });
});

describe('query cache isolation between sessions', () => {
  const ASSIGNEES = ['work-orders', 'assignees'];

  function seedCache() {
    queryClient.setQueryData(ASSIGNEES, [
      { id: 'user-1', name: 'Jordan Reyes' },
    ]);
    expect(queryClient.getQueryData(ASSIGNEES)).toBeDefined();
  }

  it('clears the query cache on sign-out', async () => {
    mockMeOk();
    await signIn(TOKENS);
    seedCache();

    mockLogoutOk();
    await act(async () => {
      await signOut();
    });

    expect(queryClient.getQueryData(ASSIGNEES)).toBeUndefined();
    expect(queryClient.getQueryCache().getAll()).toHaveLength(0);
  });

  it('clears the query cache even when the logout call fails', async () => {
    mockMeOk();
    await signIn(TOKENS);
    seedCache();

    server.use(
      http.post('/auth/logout', () => new HttpResponse(null, { status: 500 })),
    );
    await act(async () => {
      await signOut();
    });

    expect(queryClient.getQueryData(ASSIGNEES)).toBeUndefined();
  });

  it('clears the query cache when the session expires', async () => {
    mockMeOk();
    await signIn(TOKENS);
    seedCache();

    act(() => {
      window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT));
    });

    expect(queryClient.getQueryData(ASSIGNEES)).toBeUndefined();
  });

  it("does not expose a previous session's cache to the next sign-in", async () => {
    mockMeOk();
    await signIn(TOKENS);
    seedCache();

    // The previous session ends without going through signOut().
    server.use(
      http.get('/auth/me', () =>
        HttpResponse.json({ ...ME, id: 'user-2', roles: ['TECHNICIAN'] }),
      ),
    );
    await act(async () => {
      await signIn(TOKENS);
    });

    expect(queryClient.getQueryData(ASSIGNEES)).toBeUndefined();
  });

  it('clears the query cache when the session cannot be restored', async () => {
    seedCache();
    server.use(
      http.post('/auth/refresh', () =>
        HttpResponse.json({ message: 'Unauthorized' }, { status: 401 }),
      ),
    );

    await act(async () => {
      await restoreSession();
    });

    expect(queryClient.getQueryData(ASSIGNEES)).toBeUndefined();
  });
});

describe('refreshSessionUser (Phase 22)', () => {
  it('re-fetches /auth/me and replaces the user without changing the access token', async () => {
    mockMeOk();
    await signIn(TOKENS);

    const { result } = renderHook(() => useSession());
    expect(result.current).toEqual({ status: 'authenticated', user: ME });

    const updated: AuthUser = {
      ...ME,
      name: 'Jordan Reyes',
      mustChangePassword: true,
    };
    server.use(http.get('/auth/me', () => HttpResponse.json(updated)));

    await act(async () => {
      await refreshSessionUser();
    });

    expect(result.current).toEqual({ status: 'authenticated', user: updated });
    expect(getAccessToken()).toBe(TOKENS.accessToken);
  });

  it('does nothing when there is no authenticated session', async () => {
    const { result } = renderHook(() => useSession());
    expect(result.current.status).toBe('unauthenticated');

    await act(async () => {
      await refreshSessionUser();
    });

    expect(result.current).toEqual({ status: 'unauthenticated', user: null });
  });
});

describe('session expiry', () => {
  it('signs the user out when the api client reports an expired session', async () => {
    mockMeOk();
    await signIn(TOKENS);

    const { result } = renderHook(() => useSession());
    expect(result.current.status).toBe('authenticated');

    act(() => {
      window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT));
    });

    expect(result.current).toEqual({ status: 'unauthenticated', user: null });
  });
});

describe('forced password change lock (P2-1)', () => {
  const LOCKED: AuthUser = { ...ME, mustChangePassword: true };

  it('reloads the user when the backend locks a session the UI thought was unrestricted', async () => {
    mockMeOk();
    await signIn(TOKENS);
    const { result } = renderHook(() => useSession());
    expect(result.current.user?.mustChangePassword).toBeUndefined();

    server.use(http.get('/auth/me', () => HttpResponse.json(LOCKED)));
    act(() => {
      window.dispatchEvent(new Event(PASSWORD_CHANGE_REQUIRED_EVENT));
    });

    await waitFor(() => {
      expect(result.current).toEqual({ status: 'authenticated', user: LOCKED });
    });
    expect(getAccessToken()).toBe(TOKENS.accessToken);
  });

  it('does not refetch when the user is already known to be locked', async () => {
    server.use(http.get('/auth/me', () => HttpResponse.json(LOCKED)));
    await signIn(TOKENS);
    let meCalls = 0;
    server.use(
      http.get('/auth/me', () => {
        meCalls += 1;
        return HttpResponse.json(LOCKED);
      }),
    );

    act(() => {
      window.dispatchEvent(new Event(PASSWORD_CHANGE_REQUIRED_EVENT));
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(meCalls).toBe(0);
  });

  it('does nothing when signed out', async () => {
    let meCalls = 0;
    server.use(
      http.get('/auth/me', () => {
        meCalls += 1;
        return HttpResponse.json(LOCKED);
      }),
    );
    const { result } = renderHook(() => useSession());

    act(() => {
      window.dispatchEvent(new Event(PASSWORD_CHANGE_REQUIRED_EVENT));
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(meCalls).toBe(0);
    expect(result.current).toEqual({ status: 'unauthenticated', user: null });
  });
});
