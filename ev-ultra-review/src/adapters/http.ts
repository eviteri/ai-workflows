export type AdapterError = {
  kind:
    | "unauthorized"
    | "forbidden"
    | "not_found"
    | "rate_limited"
    | "transport"
    | "server"
    | "contract_violation"
    | "redirect_rejected";
  retryable: boolean;
  message: string;
  retryAfterMs?: number;
};

export class ScopedHttpTransport {
  constructor(
    private readonly allowedOrigins: ReadonlySet<string>,
    private readonly fetcher: typeof fetch = fetch
  ) {}

  async request(
    url: URL,
    init: RequestInit,
    credential?: string
  ): Promise<Response | AdapterError> {
    if (!this.allowedOrigins.has(url.origin)) {
      return { kind: "redirect_rejected", retryable: false, message: "Origin is not allowlisted" };
    }

    const headers = new Headers(init.headers);

    if (credential) {
      headers.set("Authorization", credential);
    }

    try {
      const response = await this.fetcher(url, { ...init, headers, redirect: "manual" });

      if (response.status >= 300 && response.status < 400) {
        return { kind: "redirect_rejected", retryable: false, message: "Redirect rejected" };
      }

      if (response.status === 401) {
        return { kind: "unauthorized", retryable: false, message: "Authentication failed" };
      }

      if (response.status === 403) {
        return { kind: "forbidden", retryable: false, message: "Operation forbidden" };
      }

      if (response.status === 404) {
        return { kind: "not_found", retryable: false, message: "Resource not found" };
      }

      if (response.status === 429) {
        return {
          kind: "rate_limited",
          retryable: true,
          retryAfterMs: Number(response.headers.get("retry-after") ?? 1) * 1000,
          message: "Rate limited"
        };
      }

      if (response.status >= 500) {
        return { kind: "server", retryable: true, message: `Server returned ${response.status}` };
      }

      return response;
    } catch {
      return { kind: "transport", retryable: true, message: "Transport failed" };
    }
  }
}
