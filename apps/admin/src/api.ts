import type {
  AdminEvent,
  Board,
  DisplayInfo,
  Frame,
  Item,
  Message,
  SourceConfig,
  SourceState,
  SourceStatus,
} from '@solari/core';
import { useCallback, useEffect, useState } from 'preact/hooks';

export interface JsonSchema {
  type?: string | string[];
  description?: string;
  default?: unknown;
  enum?: unknown[];
  const?: unknown;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  additionalProperties?: JsonSchema | boolean;
  oneOf?: JsonSchema[];
  anyOf?: JsonSchema[];
  minimum?: number;
  maximum?: number;
  maxLength?: number;
  pattern?: string;
}

export interface ProviderInfo {
  type: string;
  name: string;
  description: string;
  fields: Record<string, string>;
  secrets: string[];
  defaults: { refreshSec?: number; staleAfterSec?: number; expireAfterSec?: number };
  mock: boolean;
  webhook: boolean;
  live: boolean;
  config: JsonSchema;
}

export type Source = SourceConfig & { status?: SourceStatus };
export interface TemplateInfo {
  id: string;
  name: string;
  description: string;
  board: Board;
}
export interface PackInfo {
  name: string;
  files: { file: string; kind: string; bytes: number }[];
}
export type TestResult =
  { ok: true; data: { items: Item[]; meta?: Record<string, unknown> } } | { ok: false; error: string };
export type { Board, DisplayInfo, Frame, Message, SourceState, SourceStatus };

const TOKEN_KEY = 'solari-admin-token';
export const getToken = (): string => localStorage.getItem(TOKEN_KEY) ?? '';
export const setToken = (token: string): void => localStorage.setItem(TOKEN_KEY, token);

export interface FieldError {
  path: string;
  message: string;
}

export class RequestError extends Error {
  readonly status: number;
  readonly details: FieldError[];
  constructor(status: number, message: string, details: FieldError[] = []) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

const signals = new EventTarget();
export const signedOut = (listener: () => void): (() => void) => {
  signals.addEventListener('signed-out', listener);
  return () => signals.removeEventListener('signed-out', listener);
};

export async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {};
  const token = getToken();
  if (token) headers.authorization = `Bearer ${token}`;
  let payload: BodyInit | undefined;
  if (body instanceof Blob) {
    payload = body;
    headers['content-type'] = 'application/octet-stream';
  } else if (body !== undefined) {
    payload = JSON.stringify(body);
    headers['content-type'] = 'application/json';
  }
  let response: Response;
  try {
    response = await fetch(`/api/v1${path}`, {
      method,
      headers,
      ...(payload === undefined ? {} : { body: payload }),
    });
  } catch {
    throw new RequestError(0, 'The server is not answering');
  }
  if (response.status === 401) signals.dispatchEvent(new Event('signed-out'));
  const text = await response.text();
  const json = text ? JSON.parse(text) : undefined;
  if (!response.ok)
    throw new RequestError(response.status, json?.error ?? `Error ${response.status}`, json?.details);
  return json as T;
}

/* ---------- Live events ---------- */

let displays: DisplayInfo[] = [];
const statuses = new Map<string, SourceStatus>();

const tell = (name: string) => signals.dispatchEvent(new Event(name));

/** Listens for changes, so two people with this open see each other's edits. */
export function connectEvents(): () => void {
  let socket: WebSocket | undefined;
  let closed = false;
  let retry: ReturnType<typeof setTimeout>;
  let first = true;
  const open = () => {
    socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws/admin`);
    socket.onopen = () => {
      socket!.send(JSON.stringify({ token: getToken() }));
      if (!first) for (const name of ['boards', 'sources', 'messages']) tell(name);
      first = false;
    };
    socket.onmessage = (event) => {
      const message = JSON.parse(String(event.data)) as AdminEvent;
      if (message.type === 'source') statuses.set(message.status.id, message.status);
      if (message.type === 'displays') displays = message.displays;
      tell(message.type);
    };
    socket.onclose = () => {
      if (!closed) retry = setTimeout(open, 3000);
    };
  };
  open();
  return () => {
    closed = true;
    clearTimeout(retry);
    socket?.close();
  };
}

const useSignal = (name: string, listener: () => void) => {
  useEffect(() => {
    signals.addEventListener(name, listener);
    return () => signals.removeEventListener(name, listener);
  }, [name, listener]);
};

export interface Resource<T> {
  data: T | undefined;
  error: string;
  reload(): void;
}

/** Loads a path and loads it again when the server says that kind of thing changed. */
export function useResource<T>(path: string, on?: 'boards' | 'sources' | 'messages'): Resource<T> {
  const [data, setData] = useState<T>();
  const [error, setError] = useState('');
  const reload = useCallback(() => {
    call<T>('GET', path).then(
      (value) => {
        setData(value);
        setError('');
      },
      (e: Error) => setError(e.message),
    );
  }, [path]);
  useEffect(reload, [reload]);
  useSignal(on ?? 'never', reload);
  return { data, error, reload };
}

export function useDisplays(): DisplayInfo[] {
  const [value, set] = useState(displays);
  useSignal(
    'displays',
    useCallback(() => set(displays), []),
  );
  return value;
}

export function useStatus(id: string, initial?: SourceStatus): SourceStatus | undefined {
  const [value, set] = useState(statuses.get(id) ?? initial);
  useSignal(
    'source',
    useCallback(() => set(statuses.get(id)), [id]),
  );
  return value ?? initial;
}
