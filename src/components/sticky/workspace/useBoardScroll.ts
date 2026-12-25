"use client";

import type * as React from "react";
import { type RefObject, useCallback, useEffect, useRef } from "react";
import { isPhoneViewport, nearestBoardListId, paintBoardPageDepth } from "./board-carousel";
import type { BoardColumn, SearchResultItem } from "./types";

/** Keeps the board, the phone carousel and the list chips on the same list. */
export function useBoardScroll({ boardRef, columns, visible, activeListId, selectedTaskId, onSwipeTo, swipePaused }: {
  boardRef: RefObject<HTMLElement | null>;
  columns: BoardColumn[];
  visible: boolean;
  activeListId: string | null;
  selectedTaskId: string | null;
  onSwipeTo: (listId: string) => void;
  /** A scroll that is not a swipe, such as a drag sliding the board along. */
  swipePaused: () => boolean;
}) {
  const settleTimer = useRef(0);
  const depthFrame = useRef(0);

  useEffect(() => {
    if (!selectedTaskId) return;
    const timer = window.setTimeout(() => {
      document.querySelector<HTMLElement>(`[data-task-id="${CSS.escape(selectedTaskId)}"]`)
        ?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" });
    }, 0);
    return () => window.clearTimeout(timer);
  }, [activeListId, selectedTaskId]);

  // On the phone carousel, picking a list (chips, pager, command deck, launch
  // intent) glides its page to center stage and keeps the header chip rail
  // following along; desktop keeps free panning untouched.
  useEffect(() => {
    if (!visible || !activeListId || !isPhoneViewport()) return;
    boardRef.current?.querySelector<HTMLElement>(`.board-column[data-list-id="${CSS.escape(activeListId)}"]`)
      ?.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" });
    document.querySelector(".list-tab.active")?.scrollIntoView({ behavior: "smooth", inline: "nearest", block: "nearest" });
  }, [activeListId, boardRef, visible]);

  // First paint of the carousel depth so the peeking neighbours arrive already
  // set back, instead of snapping on the first swipe.
  useEffect(() => {
    if (visible && boardRef.current && isPhoneViewport()) paintBoardPageDepth(boardRef.current);
  }, [boardRef, columns, visible]);

  useEffect(() => () => {
    window.clearTimeout(settleTimer.current);
    window.cancelAnimationFrame(depthFrame.current);
  }, []);

  // While a swipe is in flight the pages take their depth from the live scroll
  // position; once it settles, the centered list becomes the active one so the
  // chips, pager, quick capture, and filters follow along.
  const onScroll = useCallback((event: React.UIEvent<HTMLElement>) => {
    const node = event.currentTarget;
    if (!depthFrame.current) {
      depthFrame.current = window.requestAnimationFrame(() => {
        depthFrame.current = 0;
        if (isPhoneViewport()) paintBoardPageDepth(node);
      });
    }
    window.clearTimeout(settleTimer.current);
    settleTimer.current = window.setTimeout(() => {
      if (!isPhoneViewport() || swipePaused()) return;
      const nearest = nearestBoardListId(node);
      if (nearest) onSwipeTo(nearest);
    }, 150);
  }, [onSwipeTo, swipePaused]);

  const scrollToResult = useCallback((result: SearchResultItem) => {
    const scroll = () => {
      const board = boardRef.current;
      const target = (result.taskId && board?.querySelector<HTMLElement>(`[data-task-id="${CSS.escape(result.taskId)}"]`)) ||
        board?.querySelector<HTMLElement>(`.board-column[data-list-id="${CSS.escape(result.listId)}"]`);
      target?.scrollIntoView({ behavior: "smooth", inline: isPhoneViewport() ? "center" : "nearest", block: "nearest" });
    };
    // Twice: once right away, once after a possible lazy column render.
    window.setTimeout(scroll, 30);
    window.setTimeout(scroll, 240);
  }, [boardRef]);

  return { onScroll, scrollToResult };
}
