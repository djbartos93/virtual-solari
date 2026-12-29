const MAX_BYTES = 8 * 1024 * 1024;

export class HttpError extends Error {
  readonly status: number;
  constructor(status: number, host: string) {
    super(`${host} answered ${status}`);
    this.status = status;
  }
}

export interface RequestOptions extends RequestInit {
  timeoutMs?: number;
}

/**
 * fetch with a deadline and a size limit. Errors name the host and never the whole URL, because query
 * strings and private calendar links are credentials and errors end up on screens and in logs.
 */
export async function requestText(
  url: string,
  options: RequestOptions = {},
): Promise<{ status: number; body: string }> {
  const { timeoutMs = 10_000, signal, ...init } = options;
  let host: string;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error();
    host = parsed.host;
  } catch {
    throw new Error('The address is not a valid http or https URL');
  }
  const timeout = AbortSignal.timeout(timeoutMs);
  try {
    const response = await fetch(url, {
      ...init,
      headers: { 'user-agent': 'virtual-solari', ...(init.headers as Record<string, string>) },
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new HttpError(response.status, host);
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of response.body ?? []) {
      size += chunk.byteLength;
      if (size > MAX_BYTES) throw new Error(`${host} sent more than ${MAX_BYTES / 1024 / 1024} MB`);
      chunks.push(chunk);
    }
    return { status: response.status, body: Buffer.concat(chunks).toString('utf8') };
  } catch (error) {
    if (timeout.aborted) throw new Error(`${host} did not answer within ${timeoutMs / 1000} s`);
    if (error instanceof TypeError) {
      const cause = error.cause as { code?: string; message?: string } | undefined;
      throw new Error(`Could not reach ${host}${cause?.code ? ` (${cause.code})` : ''}`);
    }
    throw error;
  }
}

export async function requestJson<T = unknown>(url: string, options: RequestOptions = {}): Promise<T> {
  const { body } = await requestText(url, options);
  try {
    return JSON.parse(body) as T;
  } catch {
    throw new Error(`${new URL(url).host} did not send JSON`);
  }
}
