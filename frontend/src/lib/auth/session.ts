import { useSyncExternalStore } from 'react';
import {
  PASSWORD_CHANGE_REQUIRED_EVENT,
  SESSION_EXPIRED_EVENT,
  refreshSession,
} from '../api/client';
import { isTransientFailure } from '../api/errors';
import {
  getAccessToken as getStoredAccessToken,
  setAccessToken as setStoredAccessToken,
} from '../api/tokenStore';
import {
  getMe,
  logout,
  type AuthTokens,
  type AuthUser,
} from '../../features/auth/api';

export type SessionStatus =
  'restoring' | 'authenticated' | 'unauthenticated' | 'unreachable';

export interface SessionState {
  status: SessionStatus;
  user: AuthUser | null;
}

let state: SessionState = { status: 'restoring', user: null };
const listeners = new Set<() => void>();

function setState(next: SessionState): void {
  state = next;
  for (const listener of listeners) {
    listener();
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getSnapshot(): SessionState {
  return state;
}

export function getAccessToken(): string | null {
  return getStoredAccessToken();
}

export async function signIn(tokens: AuthTokens): Promise<void> {
  setStoredAccessToken(tokens.accessToken);
  try {
    const user = await getMe();
    setState({ status: 'authenticated', user });
  } catch (error) {
    setStoredAccessToken(null);
    setState({ status: 'unauthenticated', user: null });
    throw error;
  }
}

export async function refreshSessionUser(): Promise<void> {
  if (state.status !== 'authenticated') return;
  const user = await getMe();
  setState({ status: 'authenticated', user });
}

export async function signOut(): Promise<void> {
  try {
    await logout();
  } catch {
    // Best-effort revocation; the session is cleared locally regardless.
  } finally {
    setStoredAccessToken(null);
    setState({ status: 'unauthenticated', user: null });
  }
}

function handleSessionExpired(): void {
  setState({ status: 'unauthenticated', user: null });
}

function handlePasswordChangeRequired(): void {
  if (state.status !== 'authenticated' || state.user?.mustChangePassword) {
    return;
  }
  refreshSessionUser().catch(() => {});
}

export async function restoreSession(): Promise<void> {
  try {
    await refreshSession();
    const user = await getMe();
    setState({ status: 'authenticated', user });
  } catch (error) {
    if (isTransientFailure(error)) {
      setState({ status: 'unreachable', user: null });
      return;
    }
    setStoredAccessToken(null);
    setState({ status: 'unauthenticated', user: null });
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener(SESSION_EXPIRED_EVENT, handleSessionExpired);
  window.addEventListener(
    PASSWORD_CHANGE_REQUIRED_EVENT,
    handlePasswordChangeRequired,
  );
}

export function useSession(): SessionState {
  return useSyncExternalStore(subscribe, getSnapshot);
}
