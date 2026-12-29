import type { Dataset, Message } from '@solari/core';
import type { z } from 'zod';
import type { Logger } from '../store.ts';

/** Services a provider may use. Nothing else from the server is reachable. */
export interface Host {
  timezone: string;
  /** Messages whose schedule is active now. */
  activeMessages(): Message[];
  onMessages(listener: () => void): () => void;
}

export interface ProviderContext<C> {
  config: C;
  /** Aborted when the source is edited, disabled or removed, and when the server stops. */
  signal: AbortSignal;
  now(): number;
  log: Logger;
  host: Host;
}

export interface StreamContext<C> extends ProviderContext<C> {
  /** Publishes new data. Boards update within a few tens of milliseconds. */
  emit(data: Dataset): void;
  /**
   * Reports whether the connection is up. While it is, data counts as current no matter how long ago it
   * last changed. When it drops, the data starts to age.
   */
  online(up: boolean): void;
}

export interface WebhookRequest {
  headers: Record<string, string | string[] | undefined>;
  query: Record<string, string | undefined>;
  raw: Buffer;
  /** Parsed body, or undefined when it is not JSON. */
  json: unknown;
}

export class WebhookError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/**
 * A kind of data source. Implement whichever of `poll`, `stream` and `webhook` fits the service; they
 * can be combined. Timeouts, retries, staleness, caching and persistence are handled by SourceManager,
 * so a provider only has to fetch and translate, and should throw when something is wrong.
 */
export interface Provider<C = any> {
  type: string;
  name: string;
  description: string;
  /** Describes the settings. Also used to build the form in the management interface. */
  config: z.ZodType<C, any>;
  /** Settings that hold credentials, such as "token" or "headers.*". Never returned by the API. */
  secrets?: readonly string[];
  /** Fields that items have, with an example. Shown when editing a board. */
  fields: Record<string, string>;
  defaults?: { refreshSec?: number; staleAfterSec?: number; expireAfterSec?: number };
  /** Fetches once. Called every refreshSec, and again with backoff after a failure. */
  poll?(ctx: ProviderContext<C>): Promise<Dataset> | Dataset;
  /** Holds a connection. Resolve or throw when it ends and it is started again with backoff. */
  stream?(ctx: StreamContext<C>): Promise<void>;
  /**
   * Handles a POST to /api/v1/hooks/:source. Must check that the sender is allowed. Return data to
   * publish, or 'refresh' to poll straight away.
   */
  webhook?(
    ctx: ProviderContext<C>,
    request: WebhookRequest,
    current: Dataset | undefined,
  ): Dataset | 'refresh';
  /**
   * Simulated data. Must not touch the network. Should change over time so boards have work to do.
   * Leave it out only if the provider never contacts anything: it then runs as usual when simulated.
   */
  mock?(ctx: ProviderContext<C>): Dataset;
}

export const defineProvider = <C>(provider: Provider<C>): Provider<C> => provider;
