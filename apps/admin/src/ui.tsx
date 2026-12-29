import type { SourceHealth } from '@solari/core';
import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';

export function Page({
  title,
  actions,
  children,
}: {
  title: ComponentChildren;
  actions?: ComponentChildren;
  children: ComponentChildren;
}) {
  return (
    <>
      <header class="page-head">
        <h1>{title}</h1>
        <div class="actions">{actions}</div>
      </header>
      {children}
    </>
  );
}

export function Button({
  children,
  onClick,
  kind = 'plain',
  disabled,
  type = 'button',
  title,
}: {
  children: ComponentChildren;
  onClick?: () => void;
  kind?: 'plain' | 'main' | 'quiet' | 'danger';
  disabled?: boolean;
  type?: 'button' | 'submit';
  title?: string;
}) {
  return (
    <button type={type} class={`button ${kind}`} onClick={onClick} disabled={disabled} title={title}>
      {children}
    </button>
  );
}

/** Asks for a second press instead of opening a dialog. */
export function DeleteButton({ onDelete, label = 'Delete' }: { onDelete: () => void; label?: string }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(false), 4000);
    return () => clearTimeout(timer);
  }, [armed]);
  return (
    <Button kind={armed ? 'danger' : 'quiet'} onClick={() => (armed ? onDelete() : setArmed(true))}>
      {armed ? `${label} for good?` : label}
    </Button>
  );
}

const HEALTH: Record<SourceHealth, [string, string]> = {
  live: ['ok', 'Live'],
  starting: ['info', 'Starting'],
  stale: ['warn', 'Out of date'],
  expired: ['error', 'No data'],
  disabled: ['off', 'Off'],
};

export const Lamp = ({ level }: { level: string }) => <span class={`lamp ${level}`} aria-hidden="true" />;

export function Health({ health }: { health: SourceHealth | undefined }) {
  const [level, text] = HEALTH[health ?? 'starting'];
  return (
    <span class="health">
      <Lamp level={level} />
      {text}
    </span>
  );
}

export const Problem = ({ children }: { children: ComponentChildren }) =>
  children ? (
    <p class="problem" role="alert">
      {children}
    </p>
  ) : null;

export function ago(ms: number | undefined): string {
  if (!ms) return 'never';
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return `${s} s ago`;
  if (s < 5400) return `${Math.round(s / 60)} min ago`;
  if (s < 172_800) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86_400)} days ago`;
}

export const slug = (name: string): string =>
  name
    .normalize('NFD')
    .toLowerCase()
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);

/** Re-renders every few seconds, for "12 s ago". */
export function useTicker(ms: number): void {
  const [, set] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => set((n) => n + 1), ms);
    return () => clearInterval(timer);
  }, [ms]);
}

/** The latest value of something, for use inside long-lived event handlers. */
export function useLatest<T>(value: T) {
  const ref = useRef(value);
  ref.current = value;
  return ref;
}
