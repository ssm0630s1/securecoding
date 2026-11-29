// The CSRF endpoint is called before each mutation. This also refreshes the token
// after login regenerates the session ID, without exposing it in cookies/storage.
async function csrfHeaders(): Promise<Record<string, string>> {
  const response = await fetch("/api/auth/csrf", { credentials: "same-origin", cache: "no-store" });
  if (!response.ok) throw new Error("CSRF 토큰을 가져올 수 없습니다.");
  const body = await response.json() as { csrfToken?: string };
  if (!body.csrfToken) throw new Error("CSRF 토큰 응답이 올바르지 않습니다.");
  return { "X-CSRF-Token": body.csrfToken };
}

export async function api<T = unknown>(path: string, method = "GET", body?: unknown): Promise<T> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (!["GET", "HEAD"].includes(method.toUpperCase())) {
    Object.assign(headers, await csrfHeaders());
  }
  const res = await fetch(path, {
    method,
    credentials: "same-origin",
    headers,
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message ?? `요청 실패 (${res.status})`);
  return data as T;
}

export async function uploadFile(postId: number, file: File): Promise<void> {
  const form = new FormData();
  form.append("postId", String(postId));
  form.append("file", file);
  const res = await fetch("/api/files/upload", {
    method: "POST",
    credentials: "same-origin",
    headers: await csrfHeaders(),
    body: form
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.message ?? "파일 업로드 실패");
  }
}

export function downloadUrl(storedName: string): string {
  return `/api/files/download?name=${encodeURIComponent(storedName)}`;
}
