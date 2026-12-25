"use client";

/* eslint-disable react-hooks/refs */

import { useRef, useState } from "react";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- each handler keeps its own signature through T
type Handlers = Record<string, (...args: any[]) => any>;

/**
 * Handlers whose identity never changes but which always run the latest code,
 * so passing them down does not re-render every card.
 */
export function useStableHandlers<T extends Handlers>(handlers: T): T {
  const latest = useRef(handlers);
  latest.current = handlers;
  const [stable] = useState(() => Object.fromEntries(
    Object.keys(handlers).map((key) => [key, (...args: unknown[]) => latest.current[key](...args)]),
  ) as T);
  return stable;
}
