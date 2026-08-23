import { ScopedHttpTransport, type AdapterError } from "./http.js";
import type { AdfNode } from "./jira.js";

export class JiraAdapter {
  private readonly transport: ScopedHttpTransport;

  constructor(
    private readonly origin: string,
    private readonly credential: string
  ) {
    this.transport = new ScopedHttpTransport(new Set([origin]));
  }

  async readIssue(
    key: string,
    signal?: AbortSignal
  ): Promise<{ id: string; key: string; fields: Record<string, AdfNode> } | AdapterError> {
    const response = await this.transport.request(
      new URL(`/rest/api/3/issue/${encodeURIComponent(key)}`, this.origin),
      { headers: { Accept: "application/json" }, ...(signal ? { signal } : {}) },
      this.credential
    );

    if (!(response instanceof Response)) {
      return response;
    }

    const value = (await response.json()) as {
      id?: string;
      key?: string;
      fields?: Record<string, AdfNode>;
    };

    if (!value.id || !value.key || !value.fields) {
      return {
        kind: "contract_violation",
        retryable: false,
        message: "Jira issue response omitted required fields"
      };
    }

    return { id: value.id, key: value.key, fields: value.fields };
  }
}
