"use client";

import type * as React from "react";
import { useCallback, useRef } from "react";

export function isPanBlockedTarget(target: EventTarget | null) {
  return (
    target instanceof Element &&
    Boolean(
      target.closest(
        "button, input, textarea, select, a, [contenteditable='true'], .task-card, .subtask-row, .quick-schedule-preview, .column-header",
      ),
    )
  );
}

/**
 * Grab-and-drag panning for the board: press on any empty patch of desk or
 * column paper and drag sideways to scroll. Mouse only — touch devices
 * already pan natively — and real drags swallow the trailing click so the
 * background-deselect behavior stays intact.
 */
export function useBoardPan() {
  const panRef = useRef({
    panning: false,
    pointerId: -1,
    startX: 0,
    startScrollLeft: 0,
    moved: false,
  });

  const onPointerDown = useCallback((event: React.PointerEvent<HTMLElement>) => {
    if (event.pointerType !== "mouse" || event.button !== 0 || isPanBlockedTarget(event.target)) {
      return;
    }

    const pan = panRef.current;
    pan.panning = true;
    pan.pointerId = event.pointerId;
    pan.startX = event.clientX;
    pan.startScrollLeft = event.currentTarget.scrollLeft;
    pan.moved = false;
    event.currentTarget.classList.add("pan-armed");
    event.currentTarget.setPointerCapture(event.pointerId);
  }, []);

  const onPointerMove = useCallback((event: React.PointerEvent<HTMLElement>) => {
    const pan = panRef.current;
    if (!pan.panning || event.pointerId !== pan.pointerId) {
      return;
    }

    const delta = event.clientX - pan.startX;
    if (Math.abs(delta) > 4) {
      pan.moved = true;
      event.currentTarget.classList.add("panning");
      window.getSelection()?.removeAllRanges();
      event.preventDefault();
    }
    event.currentTarget.scrollLeft = pan.startScrollLeft - delta;
  }, []);

  const endPan = useCallback((event: React.PointerEvent<HTMLElement>) => {
    const pan = panRef.current;
    if (!pan.panning || event.pointerId !== pan.pointerId) {
      return;
    }

    pan.panning = false;
    event.currentTarget.classList.remove("pan-armed", "panning");
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }, []);

  const onClickCapture = useCallback((event: React.MouseEvent<HTMLElement>) => {
    const pan = panRef.current;
    if (pan.moved) {
      pan.moved = false;
      event.preventDefault();
      event.stopPropagation();
    }
  }, []);

  return {
    onPointerDown,
    onPointerMove,
    onPointerUp: endPan,
    onPointerCancel: endPan,
    onClickCapture,
  };
}

export function isPhoneViewport() {
  return window.matchMedia("(max-width: 860px) and (orientation: portrait)").matches;
}

/**
 * Phone carousel depth: each list page carries --page-depth (0 = centered,
 * 1 = one page away) so CSS can scale and dim the neighbours as they slide
 * past. Transform/opacity only, painted at most once per frame.
 */
export function paintBoardPageDepth(board: HTMLElement) {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    return;
  }

  const boardRect = board.getBoundingClientRect();
  const boardCenter = boardRect.left + boardRect.width / 2;

  for (const column of board.querySelectorAll<HTMLElement>(".board-column")) {
    const rect = column.getBoundingClientRect();
    const depth = Math.min(1, Math.abs(rect.left + rect.width / 2 - boardCenter) / boardRect.width);
    column.style.setProperty("--page-depth", depth.toFixed(3));
  }
}

export function nearestBoardListId(board: HTMLElement) {
  const boardRect = board.getBoundingClientRect();
  const boardCenter = boardRect.left + boardRect.width / 2;
  let nearestListId: string | null = null;
  let nearestDistance = Infinity;

  for (const column of board.querySelectorAll<HTMLElement>(".board-column")) {
    const rect = column.getBoundingClientRect();
    const distance = Math.abs(rect.left + rect.width / 2 - boardCenter);
    if (distance < nearestDistance) {
      nearestDistance = distance;
      nearestListId = column.dataset.listId ?? null;
    }
  }

  return nearestListId;
}
