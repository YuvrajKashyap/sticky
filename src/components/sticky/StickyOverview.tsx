"use client";

import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import {
  CalendarDays,
  ListChecks,
  Radar,
  Repeat2,
  Sun,
  TriangleAlert,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { addDays, format } from "date-fns";
import { isActiveOccurrence } from "@sticky/domain";
import { relativeDueDateLabel } from "@/lib/sticky/due-date-label";
import { todayProgress } from "@/lib/sticky/today-progress";
import type {
  StickyColor,
  StickyList,
  StickyRecurrenceRule,
  StickySubtask,
  StickyTask,
  StickyTaskViewFilter,
} from "@/types/sticky";
import { captureTimeLabel } from "./CaptureScheduler";
import { AnimatedNumber, springs } from "./motion";
import { useDialogFocus } from "./useDialogFocus";
import { useTodayKey } from "./useTodayKey";

type StickyOverviewProps = {
  lists: StickyList[];
  tasks: StickyTask[];
  subtasks: StickySubtask[];
  recurrenceByTask: Map<string, StickyRecurrenceRule>;
  onClose: () => void;
  onOpenTask: (taskId: string) => void;
  onSelectList: (listId: string) => void;
  onShowFilter: (filter: StickyTaskViewFilter) => void;
  onOpenCalendar: () => void;
  /** Restored on reload: mount opaque with no fade so the board never shows through. */
  instant?: boolean;
};

type ReactorSegment = {
  listId: string;
  name: string;
  color: StickyColor;
  activeCount: number;
  startAngle: number;
  endAngle: number;
};

type QueueTask = {
  id: string;
  listId: string;
  title: string;
  listName: string;
  color: StickyColor;
  dueLabel: string | null;
  isOverdue: boolean;
  isRecurring: boolean;
  openSubtasks: number;
};

type HorizonDay = {
  key: string;
  weekday: string;
  dayOfMonth: string;
  count: number;
  isToday: boolean;
};

const SEGMENT_GAP_DEGREES = 5;
const REACTOR_SIZE = 460;
const REACTOR_CENTER = REACTOR_SIZE / 2;
const SEGMENT_RADIUS = 186;
const COMPLETION_RADIUS = 142;
const HORIZON_DAYS = 14;

/** House entrance ease — slow launch, long luxurious settle. */
const DECK_EASE = [0.16, 1, 0.3, 1] as const;
/** How far (px) the horizon proximity flashlight reaches from the cursor. */
const HORIZON_GLOW_REACH = 150;

const subscribeHydration = () => () => {};
const clientHydrated = () => true;
const serverHydrated = () => false;

function polarPoint(radius: number, angleDegrees: number): [number, number] {
  const radians = ((angleDegrees - 90) * Math.PI) / 180;
  return [
    REACTOR_CENTER + radius * Math.cos(radians),
    REACTOR_CENTER + radius * Math.sin(radians),
  ];
}

function arcPath(radius: number, startAngle: number, endAngle: number): string {
  const [startX, startY] = polarPoint(radius, startAngle);
  const [endX, endY] = polarPoint(radius, endAngle);
  const largeArc = endAngle - startAngle > 180 ? 1 : 0;
  return `M ${startX.toFixed(2)} ${startY.toFixed(2)} A ${radius} ${radius} 0 ${largeArc} 1 ${endX.toFixed(2)} ${endY.toFixed(2)}`;
}

function buildReactorSegments(
  lists: StickyList[],
  activeByList: Map<string, number>,
): ReactorSegment[] {
  // Keep the geometry calculation pure from React's point of view. The cursor
  // is local to this helper and cannot be observed between renders.
  const weights = lists.map((list) => Math.max(activeByList.get(list.id) ?? 0, 0.4));
  const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
  const sweepBudget = 360 - SEGMENT_GAP_DEGREES * Math.max(lists.length, 1);
  let cursor = 0;

  return lists.map((list, index) => {
    const span = totalWeight > 0 ? (weights[index] / totalWeight) * sweepBudget : 0;
    const segment: ReactorSegment = {
      listId: list.id,
      name: list.name,
      color: list.color,
      activeCount: activeByList.get(list.id) ?? 0,
      startAngle: cursor,
      endAngle: cursor + Math.max(span, 2),
    };
    cursor = segment.endAngle + SEGMENT_GAP_DEGREES;
    return segment;
  });
}

function dueLabelFor(task: StickyTask, todayKey: string): string | null {
  if (!task.dueDate) return null;
  const timeSuffix = task.dueTime ? ` at ${captureTimeLabel(task.dueTime)}` : "";
  const relativeLabel = relativeDueDateLabel(task.dueDate, new Date(`${todayKey}T12:00:00`));
  if (relativeLabel) return `${relativeLabel}${timeSuffix}`;
  const parsed = new Date(`${task.dueDate}T00:00:00`);
  return `${format(parsed, "EEE MMM d")}${timeSuffix}`;
}

/**
 * Persistent cursor spotlight: writes the pointer position into CSS vars so a
 * radial glow tracks the cursor across the control for as long as it hovers.
 */
function trackPointerGlow(event: React.PointerEvent<HTMLElement>) {
  if (event.pointerType !== "mouse") return;
  const bounds = event.currentTarget.getBoundingClientRect();
  const x = ((event.clientX - bounds.left) / bounds.width) * 100;
  const y = ((event.clientY - bounds.top) / bounds.height) * 100;
  event.currentTarget.style.setProperty("--mx", `${x.toFixed(1)}%`);
  event.currentTarget.style.setProperty("--my", `${y.toFixed(1)}%`);
}

/** Live wall clock for the deck header — hours, minutes, pulsing seconds. */
function DeckClock() {
  // A live clock cannot share an exact second or timezone with server rendering.
  // Reserve its space until hydration, then show and update the local clock.
  const hydrated = useSyncExternalStore(subscribeHydration, clientHydrated, serverHydrated);
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  return (
    <div className="deck-clock" aria-hidden="true">
      <span className="deck-clock-time">
        {hydrated ? format(now, "HH") : "--"}
        <i className="deck-clock-colon">:</i>
        {hydrated ? format(now, "mm") : "--"}
        <i className="deck-clock-colon">:</i>
        {hydrated ? format(now, "ss") : "--"}
      </span>
      <span className="deck-clock-date">{hydrated ? format(now, "EEE dd MMM yyyy").toUpperCase() : "\u00a0"}</span>
    </div>
  );
}

export function StickyOverview({
  lists,
  tasks,
  subtasks,
  recurrenceByTask,
  onClose,
  onOpenTask,
  onSelectList,
  onShowFilter,
  onOpenCalendar,
  instant = false,
}: StickyOverviewProps) {
  const motionPreference = useReducedMotion();
  const hydrated = useSyncExternalStore(subscribeHydration, clientHydrated, serverHydrated);
  // Match the server's visible initial markup before reading browser preferences.
  const reduceMotion = !hydrated || Boolean(motionPreference);
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const reactorRef = useRef<HTMLDivElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const horizonBarRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const horizonFrame = useRef<number | null>(null);
  const [hoveredListId, setHoveredListId] = useState<string | null>(null);
  const [coreHovered, setCoreHovered] = useState(false);

  const todayKey = useTodayKey();
  useDialogFocus(overlayRef, true, onClose, closeButtonRef);

  useEffect(() => {
    return () => {
      if (horizonFrame.current != null) cancelAnimationFrame(horizonFrame.current);
    };
  }, []);

  const deck = useMemo(() => {
    const listIds = new Set(lists.map((list) => list.id));
    const listById = new Map(lists.map((list) => [list.id, list]));
    const scopedTasks = tasks.filter((task) => listIds.has(task.listId));
    // A repeat's missed day is history, not something still owed today.
    const activeTasks = scopedTasks.filter((task) => isActiveOccurrence(task));
    const completedCount = scopedTasks.filter((task) => task.isCompleted).length;
    const scopedTaskIds = new Set(scopedTasks.map((task) => task.id));

    const openSubtasksByTask = new Map<string, number>();
    let openSubtasksCount = 0;
    subtasks.forEach((subtask) => {
      if (!scopedTaskIds.has(subtask.taskId) || subtask.isCompleted) return;
      openSubtasksCount += 1;
      openSubtasksByTask.set(subtask.taskId, (openSubtasksByTask.get(subtask.taskId) ?? 0) + 1);
    });

    const activeByList = new Map<string, number>(lists.map((list) => [list.id, 0]));
    activeTasks.forEach((task) => {
      activeByList.set(task.listId, (activeByList.get(task.listId) ?? 0) + 1);
    });

    // Reactor geometry: every list holds an arc; loaded lists sweep wider,
    // idle lists keep a thin standby sliver so the whole fleet stays visible.
    const segments = buildReactorSegments(lists, activeByList);

    const dueTodayCount = activeTasks.filter((task) => task.dueDate === todayKey).length;
    const overdueCount = activeTasks.filter((task) => task.dueDate && task.dueDate < todayKey).length;
    const recurringCount = activeTasks.filter((task) => recurrenceByTask.has(task.id)).length;

    const queue: QueueTask[] = activeTasks
      .slice()
      .sort((a, b) => {
        const aDue = `${a.dueDate ?? "9999-12-31"}T${a.dueTime ?? "23:59"}`;
        const bDue = `${b.dueDate ?? "9999-12-31"}T${b.dueTime ?? "23:59"}`;
        return aDue.localeCompare(bDue) || a.sortOrder - b.sortOrder;
      })
      .slice(0, 6)
      .map((task) => ({
        id: task.id,
        listId: task.listId,
        title: task.title,
        listName: listById.get(task.listId)?.name ?? "No list",
        color: task.color,
        dueLabel: dueLabelFor(task, todayKey),
        isOverdue: Boolean(task.dueDate && task.dueDate < todayKey),
        isRecurring: recurrenceByTask.has(task.id),
        openSubtasks: openSubtasksByTask.get(task.id) ?? 0,
      }));

    const startOfToday = new Date(`${todayKey}T12:00:00`);
    const horizon: HorizonDay[] = Array.from({ length: HORIZON_DAYS }, (_, offset) => {
      const day = addDays(startOfToday, offset);
      const key = format(day, "yyyy-MM-dd");
      return {
        key,
        weekday: format(day, "EEEEE"),
        dayOfMonth: format(day, "dd"),
        count: activeTasks.filter((task) => task.dueDate === key).length,
        isToday: offset === 0,
      };
    });
    const horizonPeak = Math.max(...horizon.map((day) => day.count), 1);
    const horizonTotal = horizon.reduce((sum, day) => sum + day.count, 0);

    return {
      segments,
      activeCount: activeTasks.length,
      completedCount,
      today: todayProgress(scopedTasks, todayKey),
      dueTodayCount,
      overdueCount,
      recurringCount,
      openSubtasksCount,
      queue,
      horizon,
      horizonPeak,
      horizonTotal,
    };
  }, [lists, recurrenceByTask, subtasks, tasks, todayKey]);

  const hoveredSegment = hoveredListId
    ? deck.segments.find((segment) => segment.listId === hoveredListId) ?? null
    : null;

  const statusTone = deck.overdueCount ? "alert" : deck.dueTodayCount ? "busy" : "calm";
  const statusLabel = deck.overdueCount
    ? `${deck.overdueCount} overdue signal${deck.overdueCount === 1 ? "" : "s"}`
    : deck.dueTodayCount
      ? `${deck.dueTodayCount} due today`
      : "All systems nominal";

  const signals: {
    id: StickyTaskViewFilter;
    label: string;
    value: number;
    icon: React.ReactNode;
    alert?: boolean;
  }[] = [
    { id: "today", label: "Due today", value: deck.dueTodayCount, icon: <Sun size={16} /> },
    {
      id: "overdue",
      label: "Overdue",
      value: deck.overdueCount,
      icon: <TriangleAlert size={16} />,
      alert: deck.overdueCount > 0,
    },
    { id: "recurring", label: "Repeating", value: deck.recurringCount, icon: <Repeat2 size={16} /> },
    { id: "subtasks", label: "Open subtasks", value: deck.openSubtasksCount, icon: <ListChecks size={16} /> },
  ];

  const completionCircumference = 2 * Math.PI * COMPLETION_RADIUS;

  function handleParallax(event: React.PointerEvent<HTMLDivElement>) {
    if (reduceMotion || event.pointerType !== "mouse") return;
    const node = overlayRef.current;
    if (!node) return;
    const bounds = node.getBoundingClientRect();
    const x = (event.clientX - bounds.left) / bounds.width - 0.5;
    const y = (event.clientY - bounds.top) / bounds.height - 0.5;
    node.style.setProperty("--deck-tilt-x", `${(y * -2.2).toFixed(2)}deg`);
    node.style.setProperty("--deck-tilt-y", `${(x * 2.2).toFixed(2)}deg`);
    // The reactor's ambient glow leans toward the cursor with the tilt.
    node.style.setProperty("--deck-glow-x", `${(x * 30).toFixed(1)}px`);
    node.style.setProperty("--deck-glow-y", `${(y * 24).toFixed(1)}px`);
  }

  /**
   * Proximity flashlight over the horizon: bars near the cursor glow and their
   * counts surface, falling off with distance — persistent while the pointer
   * roams, cleared on leave.
   */
  function handleHorizonGlow(event: React.PointerEvent<HTMLDivElement>) {
    if (reduceMotion || event.pointerType !== "mouse") return;
    const clientX = event.clientX;
    if (horizonFrame.current != null) return;
    horizonFrame.current = requestAnimationFrame(() => {
      horizonFrame.current = null;
      horizonBarRefs.current.forEach((node) => {
        if (!node) return;
        const rect = node.getBoundingClientRect();
        const distance = Math.abs(clientX - (rect.left + rect.width / 2));
        const proximity = Math.max(0, 1 - distance / HORIZON_GLOW_REACH);
        node.style.setProperty("--prox", (proximity * proximity).toFixed(3));
      });
    });
  }

  function clearHorizonGlow() {
    if (horizonFrame.current != null) {
      cancelAnimationFrame(horizonFrame.current);
      horizonFrame.current = null;
    }
    horizonBarRefs.current.forEach((node) => node?.style.setProperty("--prox", "0"));
  }

  /** The core orb leans toward the cursor while the pointer roams the center. */
  function handleOrbLean(event: React.PointerEvent<HTMLDivElement>) {
    if (reduceMotion || event.pointerType !== "mouse") return;
    const node = reactorRef.current;
    if (!node) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const dx = event.clientX - (bounds.left + bounds.width / 2);
    const dy = event.clientY - (bounds.top + bounds.height / 2);
    const lean = (value: number) => Math.max(-16, Math.min(16, value * 0.16));
    node.style.setProperty("--orb-x", `${lean(dx).toFixed(1)}px`);
    node.style.setProperty("--orb-y", `${lean(dy).toFixed(1)}px`);
  }

  /** Queue rows point back at the reactor: hovering one lights its list's arc. */
  function linkListHover(listId: string) {
    return {
      onPointerEnter: () => setHoveredListId(listId),
      onPointerLeave: () =>
        setHoveredListId((current) => (current === listId ? null : current)),
      onFocus: () => setHoveredListId(listId),
      onBlur: () =>
        setHoveredListId((current) => (current === listId ? null : current)),
    };
  }

  // Boot choreography clock: segments draw on around the dial, then the
  // completion arc charges, then the core ignites and ambient loops begin.
  const bootDelayFor = (startAngle: number) => 0.25 + (startAngle / 360) * 0.55;

  const shellEntrance = (from: { x?: number; y?: number }, delay: number) => ({
    initial: reduceMotion ? false : { opacity: 0, scale: 0.985, ...from },
    animate: { opacity: 1, x: 0, y: 0, scale: 1 },
    exit: { opacity: 0, y: 14, scale: 0.99 },
    transition: reduceMotion ? { duration: 0 } : { ...springs.drawer, delay },
  });

  return (
    <motion.div
      ref={overlayRef}
      className="deck-overlay"
      role="dialog"
      tabIndex={-1}
      aria-modal="true"
      aria-label="Command deck overview"
      initial={instant ? false : { opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0, transition: { duration: 0.18 } }}
      transition={{ duration: 0.24 }}
      onPointerMove={handleParallax}
    >
      <div className="deck-ambient" aria-hidden="true">
        <i className="deck-aurora deck-aurora-a" />
        <i className="deck-aurora deck-aurora-b" />
        <i className="deck-stars deck-stars-far" />
        <i className="deck-stars deck-stars-near" />
      </div>
      <div className="deck-scanline" aria-hidden="true" />

      <motion.header
        className="deck-topbar"
        initial={
          reduceMotion
            ? false
            : { clipPath: "inset(0 100% 0 0 round 18px)", x: -14, opacity: 0.4 }
        }
        animate={{ clipPath: "inset(0 0% 0 0 round 18px)", x: 0, opacity: 1 }}
        exit={{ opacity: 0, y: -10 }}
        transition={reduceMotion ? { duration: 0 } : { duration: 0.9, ease: DECK_EASE }}
      >
        <div className="deck-ident">
          <span className="deck-ident-mark" aria-hidden="true">
            <Radar size={18} />
          </span>
          <div>
            <p className="deck-eyebrow">Sticky // Command deck</p>
            <h2 className="deck-title">Overview</h2>
          </div>
        </div>

        <div className={`deck-status deck-status-${statusTone}`} role="status">
          <i aria-hidden="true" />
          <span>{statusLabel}</span>
        </div>

        <div className="deck-topbar-side">
          <DeckClock />
          <button
            ref={closeButtonRef}
            className="deck-close"
            type="button"
            onClick={onClose}
            onPointerMove={trackPointerGlow}
            aria-label="Close command deck"
          >
            <X size={18} />
            <kbd>ESC</kbd>
          </button>
        </div>
      </motion.header>

      <div className="deck-grid">
        <motion.section
          className="deck-panel deck-signals"
          aria-label="Workspace signals"
          {...shellEntrance({ x: -26 }, 0.12)}
        >
          <p className="deck-panel-label">Signals</p>
          {signals.map((signal, index) => (
            <motion.button
              key={signal.id}
              type="button"
              className={`deck-signal${signal.alert ? " alert" : ""}`}
              onClick={() => onShowFilter(signal.id)}
              onPointerMove={trackPointerGlow}
              aria-label={`${signal.label}: ${signal.value}. Show on board.`}
              initial={reduceMotion ? false : { opacity: 0, x: -24 }}
              animate={{ opacity: 1, x: 0 }}
              transition={
                reduceMotion ? { duration: 0 } : { ...springs.paper, delay: 0.24 + index * 0.09 }
              }
            >
              <span className="deck-signal-icon">{signal.icon}</span>
              <span className="deck-signal-text">
                <span className="deck-signal-name">{signal.label}</span>
                <span className="deck-signal-meter" aria-hidden="true">
                  <motion.i
                    initial={false}
                    animate={{
                      scaleX: deck.activeCount ? Math.min(signal.value / deck.activeCount, 1) : 0,
                    }}
                    transition={
                      reduceMotion
                        ? { duration: 0 }
                        : { type: "spring", stiffness: 90, damping: 22, delay: 0.4 + index * 0.09 }
                    }
                  />
                </span>
              </span>
              <AnimatedNumber value={signal.value} className="deck-signal-value" />
            </motion.button>
          ))}
          <div className="deck-signal-footer">
            <span>
              <AnimatedNumber value={deck.activeCount} /> active
            </span>
            <span>
              <AnimatedNumber value={deck.completedCount} /> done
            </span>
          </div>
        </motion.section>

        <motion.section
          className="deck-core"
          aria-label="List reactor"
          initial={reduceMotion ? false : { opacity: 0, scale: 0.96 }}
          animate={{ opacity: 1, scale: 1 }}
          exit={{ opacity: 0, scale: 0.98 }}
          transition={reduceMotion ? { duration: 0 } : { duration: 0.7, ease: DECK_EASE }}
        >
          <div className="deck-reactor" ref={reactorRef}>
            <div className="deck-sweep" aria-hidden="true" />
            <div className="deck-boot-flare" aria-hidden="true" />
            <svg
              viewBox={`0 0 ${REACTOR_SIZE} ${REACTOR_SIZE}`}
              className="deck-reactor-svg"
              aria-hidden="true"
            >
              <g className="deck-rotor deck-rotor-slow">
                <motion.circle
                  className="deck-tick-ring"
                  cx={REACTOR_CENTER}
                  cy={REACTOR_CENTER}
                  r={214}
                  fill="none"
                  strokeWidth={2.5}
                  strokeDasharray="1.5 7"
                  initial={reduceMotion ? false : { opacity: 0 }}
                  animate={{ opacity: 1 }}
                  transition={reduceMotion ? { duration: 0 } : { duration: 0.8, delay: 0.1 }}
                />
              </g>
              <g className="deck-rotor deck-rotor-reverse">
                <motion.circle
                  className="deck-tick-ring faint"
                  cx={REACTOR_CENTER}
                  cy={REACTOR_CENTER}
                  r={166}
                  fill="none"
                  strokeWidth={1.5}
                  strokeDasharray="10 6"
                  initial={reduceMotion ? false : { opacity: 0 }}
                  animate={{ opacity: 1 }}
                  transition={reduceMotion ? { duration: 0 } : { duration: 0.8, delay: 0.25 }}
                />
              </g>

              {deck.segments.map((segment) => {
                const hovered = segment.listId === hoveredListId;
                const dimmed = hoveredListId !== null && !hovered;
                return (
                  <g key={segment.listId}>
                    <motion.path
                      className={`deck-segment color-${segment.color}${dimmed ? " dimmed" : ""}`}
                      d={arcPath(SEGMENT_RADIUS, segment.startAngle, segment.endAngle)}
                      fill="none"
                      strokeWidth={10}
                      strokeLinecap="round"
                      initial={reduceMotion ? false : { pathLength: 0, opacity: 0, strokeWidth: 10 }}
                      animate={{ pathLength: 1, opacity: 1, strokeWidth: hovered ? 16 : 10 }}
                      transition={
                        reduceMotion
                          ? { duration: 0 }
                          : {
                              pathLength: {
                                duration: 0.8,
                                ease: DECK_EASE,
                                delay: bootDelayFor(segment.startAngle),
                              },
                              opacity: { duration: 0.3, delay: bootDelayFor(segment.startAngle) },
                              strokeWidth: springs.snappy,
                            }
                      }
                    />
                    <path
                      className="deck-segment-hit"
                      d={arcPath(SEGMENT_RADIUS, segment.startAngle, segment.endAngle)}
                      fill="none"
                      strokeWidth={34}
                      role="button"
                      tabIndex={0}
                      aria-label={`${segment.name}: ${segment.activeCount} active. Open list.`}
                      onPointerEnter={() => setHoveredListId(segment.listId)}
                      onPointerLeave={() =>
                        setHoveredListId((current) => (current === segment.listId ? null : current))
                      }
                      onFocus={() => setHoveredListId(segment.listId)}
                      onBlur={() =>
                        setHoveredListId((current) => (current === segment.listId ? null : current))
                      }
                      onClick={() => onSelectList(segment.listId)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          onSelectList(segment.listId);
                        }
                      }}
                    />
                  </g>
                );
              })}

              <circle
                className="deck-completion-track"
                cx={REACTOR_CENTER}
                cy={REACTOR_CENTER}
                r={COMPLETION_RADIUS}
                fill="none"
                strokeWidth={7}
              />
              <motion.circle
                className="deck-completion-arc"
                cx={REACTOR_CENTER}
                cy={REACTOR_CENTER}
                r={COMPLETION_RADIUS}
                fill="none"
                strokeWidth={7}
                strokeLinecap="round"
                strokeDasharray={completionCircumference}
                transform={`rotate(-90 ${REACTOR_CENTER} ${REACTOR_CENTER})`}
                initial={{ strokeDashoffset: completionCircumference }}
                animate={{
                  strokeDashoffset: completionCircumference * (1 - deck.today.rate / 100),
                }}
                transition={
                  reduceMotion
                    ? { duration: 0 }
                    : { type: "spring", stiffness: 46, damping: 17, delay: 0.95 }
                }
              />
            </svg>

            <div
              className="deck-core-hit"
              aria-hidden="true"
              onPointerEnter={(event) => {
                if (event.pointerType === "mouse") setCoreHovered(true);
              }}
              onPointerLeave={() => setCoreHovered(false)}
              onPointerMove={handleOrbLean}
            />

            <motion.div
              className="deck-reactor-core"
              initial={reduceMotion ? false : { opacity: 0, scale: 0.86 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={
                reduceMotion ? { duration: 0 } : { ...springs.paper, delay: 0.85 }
              }
            >
              <AnimatePresence mode="wait" initial={false}>
                {hoveredSegment ? (
                  <motion.div
                    key={hoveredSegment.listId}
                    className={`deck-core-list color-${hoveredSegment.color}`}
                    initial={{ opacity: 0, scale: 0.92 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={{ opacity: 0, scale: 0.95 }}
                    transition={reduceMotion ? { duration: 0 } : springs.snappy}
                  >
                    <span className="deck-core-list-name">{hoveredSegment.name}</span>
                    <span className="deck-core-list-count">
                      {hoveredSegment.activeCount} active
                    </span>
                    <span className="deck-core-hint">Click to open</span>
                  </motion.div>
                ) : coreHovered ? (
                  <motion.div
                    key="orb"
                    className="deck-core-orb"
                    initial={{ opacity: 0, scale: 0.5 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={{ opacity: 0, scale: 0.7 }}
                    transition={reduceMotion ? { duration: 0 } : springs.bouncy}
                  >
                    <span className="deck-orb-drift">
                      <i className="deck-orb-halo" />
                      <i className="deck-orb-body" />
                      <i className="deck-orb-sheen" />
                      <i className="deck-orb-ring" />
                    </span>
                  </motion.div>
                ) : (
                  <motion.div
                    key="completion"
                    className="deck-core-completion"
                    initial={{ opacity: 0, scale: 0.92 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={{ opacity: 0, scale: 0.95 }}
                    transition={reduceMotion ? { duration: 0 } : springs.snappy}
                  >
                    <span className="deck-core-value">
                      {deck.today.total ? (
                        <>
                          <AnimatedNumber value={deck.today.rate} />
                          <i>%</i>
                        </>
                      ) : (
                        <span aria-hidden="true">–</span>
                      )}
                    </span>
                    <span className="deck-core-caption">
                      {deck.today.total ? `${deck.today.done} of ${deck.today.total} done today` : "Nothing due today"}
                    </span>
                  </motion.div>
                )}
              </AnimatePresence>
            </motion.div>
          </div>
          <p className="deck-core-footnote">Each arc is a list — sweep scales with active load</p>
        </motion.section>

        <motion.section
          className="deck-panel deck-queue"
          aria-label="Priority queue"
          {...shellEntrance({ x: 26 }, 0.18)}
        >
          <p className="deck-panel-label">Priority queue</p>
          {deck.queue.length ? (
            <ol className="deck-queue-list">
              {deck.queue.map((item, index) => (
                <motion.li
                  key={item.id}
                  initial={
                    reduceMotion
                      ? false
                      : { opacity: 0, x: 12, clipPath: "inset(0 100% 0 0 round 12px)" }
                  }
                  animate={{ opacity: 1, x: 0, clipPath: "inset(0 0% 0 0 round 12px)" }}
                  transition={
                    reduceMotion
                      ? { duration: 0 }
                      : { duration: 0.7, ease: DECK_EASE, delay: 0.3 + index * 0.07 }
                  }
                >
                  <button
                    type="button"
                    className={`deck-queue-task color-${item.color}`}
                    onClick={() => onOpenTask(item.id)}
                    onPointerMove={trackPointerGlow}
                    {...linkListHover(item.listId)}
                  >
                    <span className="deck-queue-index">{String(index + 1).padStart(2, "0")}</span>
                    <span className="deck-queue-body">
                      <span className="deck-queue-title">{item.title}</span>
                      <span className="deck-queue-meta">
                        {item.isOverdue ? <strong>Overdue</strong> : null}
                        {item.dueLabel ? <span>{item.dueLabel}</span> : null}
                        <span>{item.listName}</span>
                        {item.openSubtasks ? <span>{item.openSubtasks} {item.openSubtasks === 1 ? "subtask" : "subtasks"}</span> : null}
                        {item.isRecurring ? <span>Repeats</span> : null}
                      </span>
                    </span>
                  </button>
                </motion.li>
              ))}
            </ol>
          ) : (
            <div className="deck-queue-empty">
              <Radar size={22} />
              <strong>Queue clear</strong>
              <span>Nothing scheduled — capture something on the board.</span>
            </div>
          )}
        </motion.section>
      </div>

      <motion.section
        className="deck-panel deck-horizon"
        aria-label="Fourteen day horizon"
        {...shellEntrance({ y: 26 }, 0.26)}
      >
        <div className="deck-horizon-head">
          <p className="deck-panel-label">Horizon · next 14 days</p>
          <button
            type="button"
            className="deck-horizon-link"
            onClick={onOpenCalendar}
            onPointerMove={trackPointerGlow}
          >
            <CalendarDays size={15} />
            Open calendar
          </button>
        </div>
        <div
          className="deck-horizon-bars"
          onPointerMove={handleHorizonGlow}
          onPointerLeave={clearHorizonGlow}
        >
          {deck.horizon.map((day, index) => (
            <button
              key={day.key}
              ref={(node) => {
                horizonBarRefs.current[index] = node;
              }}
              type="button"
              className={`deck-horizon-day${day.isToday ? " today" : ""}${day.count ? "" : " empty"}`}
              onClick={onOpenCalendar}
              aria-label={`${day.count} due on ${day.key}. Open calendar.`}
            >
              <span className="deck-horizon-count">{day.count || ""}</span>
              <span className="deck-horizon-track">
                <motion.i
                  initial={{ scaleY: 0 }}
                  animate={{ scaleY: Math.max(day.count / deck.horizonPeak, day.count ? 0.12 : 0.04) }}
                  transition={{
                    ...springs.paper,
                    delay: reduceMotion ? 0 : 0.4 + index * 0.035,
                  }}
                />
              </span>
              <span className="deck-horizon-label">
                <i>{day.weekday}</i>
                {day.dayOfMonth}
              </span>
            </button>
          ))}
        </div>
        <div className="deck-horizon-footer">
          <span>
            <AnimatedNumber value={deck.horizonTotal} /> scheduled in window
          </span>
          <span>Peak {deck.horizonPeak} / day</span>
        </div>
      </motion.section>
    </motion.div>
  );
}
