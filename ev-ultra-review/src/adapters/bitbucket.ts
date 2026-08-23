import { ScopedHttpTransport, type AdapterError } from "./http.js";

export interface BitbucketPr {
  workspace: string;
  repository: string;
  id: number;
  title: string;
  state: string;
  authorUuid: string;
  baseSha: string;
  headSha: string;
  diff: string;
}

const error = (value: Response | AdapterError): value is AdapterError =>
  !(value instanceof Response);

export class BitbucketAdapter {
  private readonly transport: ScopedHttpTransport;

  constructor(
    private readonly credential: string,
    baseOrigin = "https://api.bitbucket.org"
  ) {
    this.transport = new ScopedHttpTransport(new Set([baseOrigin]));
    this.origin = baseOrigin;
  }

  private readonly origin: string;

  async readPr(
    workspace: string,
    repository: string,
    id: number,
    signal?: AbortSignal
  ): Promise<BitbucketPr | AdapterError> {
    const base = `${this.origin}/2.0/repositories/${encodeURIComponent(workspace)}/${encodeURIComponent(repository)}/pullrequests/${id}`;
    const init = { headers: { Accept: "application/json" }, ...(signal ? { signal } : {}) };
    const metadata = await this.transport.request(new URL(base), init, this.credential);

    if (error(metadata)) {
      return metadata;
    }

    const value = (await metadata.json()) as {
      title?: string;
      state?: string;
      author?: { uuid?: string };
      source?: { commit?: { hash?: string } };
      destination?: { commit?: { hash?: string } };
    };
    const diffResponse = await this.transport.request(
      new URL(`${base}/diff`),
      { headers: { Accept: "text/plain" }, ...(signal ? { signal } : {}) },
      this.credential
    );

    if (error(diffResponse)) {
      return diffResponse;
    }

    if (!value.title || !value.source?.commit?.hash || !value.destination?.commit?.hash) {
      return {
        kind: "contract_violation",
        retryable: false,
        message: "Bitbucket PR response omitted immutable identity fields"
      };
    }

    return {
      workspace,
      repository,
      id,
      title: value.title,
      state: value.state ?? "UNKNOWN",
      authorUuid: value.author?.uuid ?? "UNKNOWN",
      baseSha: value.destination.commit.hash,
      headSha: value.source.commit.hash,
      diff: await diffResponse.text()
    };
  }

  async comments(
    workspace: string,
    repository: string,
    id: number
  ): Promise<Array<{ id: number; actorUuid: string; body: string }> | AdapterError> {
    let url: URL | undefined = new URL(
      `${this.origin}/2.0/repositories/${encodeURIComponent(workspace)}/${encodeURIComponent(repository)}/pullrequests/${id}/comments`
    );
    const result: Array<{ id: number; actorUuid: string; body: string }> = [];

    while (url) {
      const response = await this.transport.request(
        url,
        { headers: { Accept: "application/json" } },
        this.credential
      );

      if (error(response)) {
        return response;
      }

      const page = (await response.json()) as {
        values?: Array<{ id?: number; user?: { uuid?: string }; content?: { raw?: string } }>;
        next?: string;
      };

      for (const item of page.values ?? []) {
        if (item.id !== undefined) {
          result.push({
            id: item.id,
            actorUuid: item.user?.uuid ?? "",
            body: item.content?.raw ?? ""
          });
        }
      }

      url = page.next ? new URL(page.next) : undefined;
    }

    return result;
  }

  async createComment(
    workspace: string,
    repository: string,
    id: number,
    body: string,
    inline?: { path: string; from?: number; to?: number; start_from?: number; start_to?: number }
  ): Promise<{ id: number; actorUuid: string; body: string } | AdapterError> {
    const response = await this.transport.request(
      new URL(
        `${this.origin}/2.0/repositories/${encodeURIComponent(workspace)}/${encodeURIComponent(repository)}/pullrequests/${id}/comments`
      ),
      {
        method: "POST",
        headers: { Accept: "application/json", "Content-Type": "application/json" },
        body: JSON.stringify({ content: { raw: body }, ...(inline ? { inline } : {}) })
      },
      this.credential
    );

    if (error(response)) {
      return response;
    }

    const value = (await response.json()) as {
      id?: number;
      user?: { uuid?: string };
      content?: { raw?: string };
    };

    if (value.id === undefined) {
      return {
        kind: "contract_violation",
        retryable: false,
        message: "Bitbucket write response omitted comment ID"
      };
    }

    return { id: value.id, actorUuid: value.user?.uuid ?? "", body: value.content?.raw ?? body };
  }
}
