export const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:4000";

export type Role = "admin" | "manager" | "supervisor" | "barber" | "cleaner";

export type SessionUser = {
  userId: number;
  username: string;
  fullName: string;
  role: Role;
  barberId: number | null;
};

export function money(value: number) {
  const amount = Math.round(Number(value) || 0);
  if (amount < 0) {
    return `RWF -${Math.abs(amount).toLocaleString()}`;
  }
  return `RWF ${amount.toLocaleString()}`;
}

type CacheEntry = { expires: number; data: unknown };
const getCache = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<unknown>>();

function cacheKey(path: string, token: string) {
  return `${token}:${path}`;
}

export function clearApiCache(prefix?: string) {
  if (!prefix) {
    getCache.clear();
    return;
  }
  for (const key of getCache.keys()) {
    if (key.includes(prefix)) getCache.delete(key);
  }
}

let redirectingToLogin = false;

/** Clear session and send the user to login (no "Session expired" flash). */
export function forceLogin() {
  if (typeof window === "undefined") return;
  if (redirectingToLogin) return;
  if (window.location.pathname === "/staff") return;
  redirectingToLogin = true;
  clearSession();
  window.location.replace("/staff");
}

/** Fast GET with short cache + request dedupe; mutations clear related cache */
export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const method = (init.method || "GET").toUpperCase();
  const token = typeof window !== "undefined" ? localStorage.getItem("barbazza_token") || "" : "";
  const key = cacheKey(path, token);
  const isLoginCall = path.includes("/api/auth/login");

  if (method === "GET") {
    const hit = getCache.get(key);
    if (hit && Date.now() < hit.expires) {
      return hit.data as T;
    }
    const pending = inflight.get(key);
    if (pending) return pending as Promise<T>;
  }

  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timeoutMs = method === "GET" ? 20_000 : 25_000;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;

  const request = (async () => {
    try {
      const response = await fetch(`${API}${path}`, {
        ...init,
        signal: init.signal || controller?.signal,
        cache: method === "GET" ? "no-store" : init.cache,
        keepalive: true,
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(init.headers || {}),
        },
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        if (response.status === 401 && !isLoginCall) {
          forceLogin();
          // Never resolve with a "Session expired" message — navigation is in progress
          return new Promise<T>(() => undefined);
        }
        throw new Error((data as { error?: string }).error || "Request failed");
      }

      if (method === "GET") {
        // Cache reads a bit longer so tab switches / revisits feel instant
        getCache.set(key, { data, expires: Date.now() + 25_000 });
      } else {
        clearApiCache();
      }
      return data as T;
    } finally {
      if (timer) clearTimeout(timer);
    }
  })();

  if (method === "GET") {
    inflight.set(key, request);
    try {
      return (await request) as T;
    } finally {
      inflight.delete(key);
    }
  }

  return request;
}

export function clearSession() {
  clearApiCache();
  try {
    localStorage.removeItem("barbazza_token");
    localStorage.removeItem("barbazza_user");
  } catch {
    /* ignore */
  }
}

/** True only when a saved token still has time left. Expired tokens must not open the app. */
export function sessionTokenValid(): boolean {
  if (typeof window === "undefined") return false;
  const token = localStorage.getItem("barbazza_token");
  if (!token) return false;
  const parts = token.split(".");
  if (parts.length < 2) return false;
  try {
    const json = atob(parts[1].replace(/-/g, "+").replace(/_/g, "/"));
    const payload = JSON.parse(json) as { exp?: number };
    if (!payload.exp) return false;
    return payload.exp * 1000 > Date.now() + 15_000;
  } catch {
    return false;
  }
}

export function readSession(): SessionUser | null {
  if (typeof window === "undefined") return null;
  try {
    if (!sessionTokenValid()) return null;
    const raw = localStorage.getItem("barbazza_user");
    if (!raw) return null;
    return JSON.parse(raw) as SessionUser;
  } catch {
    return null;
  }
}
