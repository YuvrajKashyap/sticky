"use client";

/* eslint-disable react-hooks/set-state-in-effect */

import { useCallback, useEffect, useRef, useState } from "react";

type ViewMode = "board" | "calendar";
const WORKSPACE_VIEW_KEY = "sticky.workspace.view";

/** The cookies let the server render the remembered view, so a reload opens on it directly. */
function rememberView(viewMode: ViewMode, overviewOpen: boolean) {
  try {
    document.cookie = `sticky.view=${viewMode}; path=/; max-age=31536000; samesite=lax`;
    document.cookie = `sticky.deck=${overviewOpen ? "1" : "0"}; path=/; max-age=31536000; samesite=lax`;
  } catch {
    // Cookies disabled: the localStorage fallback still restores the view after mount.
  }
}

/** Which surface is showing, remembered across reloads and phone rotation. */
export function useWorkspaceView({ initialViewMode, initialOverviewOpen }: { initialViewMode?: ViewMode; initialOverviewOpen?: boolean }) {
  const [viewMode, setViewModeState] = useState<ViewMode>(initialViewMode ?? "board");
  const [overviewOpen, setOverviewOpenState] = useState(initialOverviewOpen ?? false);
  const [connectionsOpen, setConnectionsOpen] = useState(false);
  const [pulseOpen, setPulseOpen] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [phoneLandscape, setPhoneLandscape] = useState(false);
  const [rotationDetailsHidden, setRotationDetailsHidden] = useState(false);
  // True only for a deck restored by the server on reload; cleared once it
  // closes so later openings get their normal entrance.
  const [deckRestored, setDeckRestored] = useState(Boolean(initialOverviewOpen));
  const landscapeRef = useRef(false);
  const portraitViewRef = useRef<{
    viewMode: ViewMode; overviewOpen: boolean; pulseOpen: boolean; connectionsOpen: boolean; commandOpen: boolean; selectedTaskId: string | null;
  } | null>(null);

  const store = useCallback((next: ViewMode, overview: boolean) => {
    try {
      window.localStorage.setItem(WORKSPACE_VIEW_KEY, JSON.stringify({ viewMode: next, overviewOpen: overview }));
    } catch {
      // Navigation remains available when browser storage is disabled.
    }
  }, []);
  const setViewMode = useCallback((next: ViewMode) => {
    setViewModeState(next);
    store(next, false);
  }, [store]);
  const setOverviewOpen = useCallback((next: boolean) => {
    if (!next) setDeckRestored(false);
    setOverviewOpenState(next);
    store(viewMode, next);
  }, [store, viewMode]);

  useEffect(() => {
    try {
      const saved = JSON.parse(window.localStorage.getItem(WORKSPACE_VIEW_KEY) ?? "null");
      if (saved?.viewMode === "board" || saved?.viewMode === "calendar") {
        setViewModeState(saved.viewMode);
        setOverviewOpenState(saved.overviewOpen === true);
      }
    } catch {
      // Missing or invalid preferences fall back to the task board.
    }
  }, []);

  useEffect(() => rememberView(viewMode, overviewOpen), [viewMode, overviewOpen]);

  useEffect(() => {
    // A minimum width keeps a portrait keyboard resize from acting like rotation.
    const query = window.matchMedia("(pointer: coarse) and (orientation: landscape) and (min-width: 600px) and (max-height: 600px)");
    let frame = 0;
    const measure = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const landscape = query.matches;
        if (landscape === landscapeRef.current) return;
        landscapeRef.current = landscape;
        setPhoneLandscape(landscape);
        if (landscape) {
          portraitViewRef.current = { viewMode, overviewOpen, pulseOpen, connectionsOpen, commandOpen, selectedTaskId };
          const onTaskBoard = viewMode === "board" && !overviewOpen && !pulseOpen && !connectionsOpen && !commandOpen && !selectedTaskId;
          if (!onTaskBoard) {
            // Commit the same on-blur edits as normal navigation before hiding details.
            if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
            setViewModeState("calendar");
            setOverviewOpenState(false);
            setPulseOpen(false);
            setConnectionsOpen(false);
            setCommandOpen(false);
            setRotationDetailsHidden(true);
          }
        } else if (portraitViewRef.current) {
          const previous = portraitViewRef.current;
          portraitViewRef.current = null;
          setRotationDetailsHidden(false);
          setViewModeState(previous.viewMode);
          setOverviewOpenState(previous.overviewOpen);
          setPulseOpen(previous.pulseOpen);
          setConnectionsOpen(previous.connectionsOpen);
          setCommandOpen(previous.commandOpen);
          setSelectedTaskId(previous.selectedTaskId);
        }
      });
    };
    measure();
    query.addEventListener("change", measure);
    return () => {
      cancelAnimationFrame(frame);
      query.removeEventListener("change", measure);
    };
  }, [viewMode, overviewOpen, pulseOpen, connectionsOpen, commandOpen, selectedTaskId]);

  return {
    viewMode, setViewMode, overviewOpen, setOverviewOpen, deckRestored, connectionsOpen, setConnectionsOpen,
    pulseOpen, setPulseOpen, commandOpen, setCommandOpen, selectedTaskId, setSelectedTaskId,
    phoneLandscape, rotationDetailsHidden, setRotationDetailsHidden,
  };
}
