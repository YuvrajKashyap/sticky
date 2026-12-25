"use client";

/* eslint-disable react-hooks/set-state-in-effect */

import { useEffect, useMemo, useRef, useState } from "react";
import { DEFAULT_ACCENT_HUE, applyAccentHue } from "@/components/sticky/AccentWheel";
import { pointerPercent } from "@/lib/sticky/pointer-position";
import { WORKSPACE_SCALE_STEP, clampWorkspaceScale, resolveWorkspaceScale } from "@/lib/sticky/workspace-scale";
import type { StickyPreferences } from "@/types/sticky";

/** Accent color, sidebar width and interface size: settings of this device. */
export function useWorkspaceChrome({ preferences, updatePreferences, zoomHandledByTouch }: {
  preferences: StickyPreferences;
  updatePreferences: (patch: Partial<StickyPreferences>) => void;
  zoomHandledByTouch: boolean;
}) {
  const [railCollapsed, setRailCollapsed] = useState(false);
  const [accentHue, setAccentHue] = useState(DEFAULT_ACCENT_HUE);
  const [viewport, setViewport] = useState({ width: 1920, height: 1080, pixelRatio: 1 });
  const lastScaleWheelRef = useRef(0);
  const { interfaceSizeMode, interfaceScale, interfaceAutoBias } = preferences;
  const resolvedScale = useMemo(() => resolveWorkspaceScale({
    mode: interfaceSizeMode, manualPercent: interfaceScale, autoBias: interfaceAutoBias, ...viewport,
  }), [interfaceAutoBias, interfaceScale, interfaceSizeMode, viewport]);

  useEffect(() => {
    if (window.localStorage.getItem("sticky.rail.collapsed") === "true") setRailCollapsed(true);
    const storedHue = Number(window.localStorage.getItem("sticky.accent.hue") ?? Number.NaN);
    if (Number.isFinite(storedHue) && storedHue >= 0 && storedHue < 360) setAccentHue(storedHue);
  }, []);
  useEffect(() => {
    applyAccentHue(accentHue);
    window.localStorage.setItem("sticky.accent.hue", String(Math.round(accentHue)));
  }, [accentHue]);
  useEffect(() => {
    window.localStorage.setItem("sticky.rail.collapsed", String(railCollapsed));
  }, [railCollapsed]);

  useEffect(() => {
    let frame = 0;
    const measure = () => {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => {
        const visual = window.visualViewport;
        const next = {
          width: Math.round(visual?.width ?? window.innerWidth),
          height: Math.round(visual?.height ?? window.innerHeight),
          pixelRatio: Math.round((window.devicePixelRatio || 1) * 100) / 100,
        };
        setViewport((current) => current.width === next.width && current.height === next.height && current.pixelRatio === next.pixelRatio ? current : next);
      });
    };
    measure();
    window.addEventListener("resize", measure);
    window.visualViewport?.addEventListener("resize", measure);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("resize", measure);
      window.visualViewport?.removeEventListener("resize", measure);
    };
  }, []);

  // Cursor spotlight: the stage carries a soft lamp that follows the pointer.
  useEffect(() => {
    const root = document.documentElement;
    let frame = 0;
    let x = 0;
    let y = 0;
    const onMove = (event: PointerEvent) => {
      x = event.clientX;
      y = event.clientY;
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        root.style.setProperty("--spot-x", pointerPercent(x, 0, window.innerWidth));
        root.style.setProperty("--spot-y", pointerPercent(y, 0, window.innerHeight));
      });
    };
    window.addEventListener("pointermove", onMove, { passive: true });
    return () => {
      window.removeEventListener("pointermove", onMove);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, []);

  /** Nudge the interface size; any nudge switches to manual so it sticks. */
  function stepScale(delta: number) {
    updatePreferences({ interfaceSizeMode: "manual", interfaceScale: clampWorkspaceScale(resolvedScale + delta) });
  }

  // Zoom like a browser: Ctrl/Cmd with + - 0 and Ctrl/Cmd + wheel resize the
  // console instead of the page.
  useEffect(() => {
    if (zoomHandledByTouch) return;
    function onKeyDown(event: KeyboardEvent) {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || !["=", "+", "-", "_", "0"].includes(event.key)) return;
      event.preventDefault();
      if (event.key === "0") updatePreferences({ interfaceSizeMode: "auto" });
      else stepScale(event.key === "-" || event.key === "_" ? -10 : 10);
    }
    function onWheel(event: WheelEvent) {
      if (!(event.ctrlKey || event.metaKey)) return;
      event.preventDefault();
      const now = performance.now();
      if (now - lastScaleWheelRef.current < 80) return;
      lastScaleWheelRef.current = now;
      stepScale(event.deltaY > 0 ? -WORKSPACE_SCALE_STEP : WORKSPACE_SCALE_STEP);
    }
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("wheel", onWheel);
    };
  });

  return { railCollapsed, setRailCollapsed, accentHue, setAccentHue, viewport, resolvedScale, stepScale };
}
