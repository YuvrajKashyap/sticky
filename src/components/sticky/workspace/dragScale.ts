"use client";

import type { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { createContext, useContext, type CSSProperties } from "react";

/**
 * The workspace is drawn with CSS zoom, but drag distances are measured in
 * screen pixels. Dividing by this keeps items exactly under the pointer.
 */
export const DragScaleContext = createContext(1);

export function useSortableStyle({ transform, transition }: Pick<ReturnType<typeof useSortable>, "transform" | "transition">): CSSProperties {
  const scale = useContext(DragScaleContext);
  return {
    transform: CSS.Translate.toString(transform && { ...transform, x: transform.x / scale, y: transform.y / scale }),
    transition,
  };
}
