"use client";

import { type RefObject, useCallback, useMemo, useRef, useState } from "react";
import {
  type Announcements, type AutoScrollOptions, type CollisionDetection, type DragEndEvent, type DragMoveEvent, type DragOverEvent, type DragStartEvent,
  type DroppableContainer, KeyboardSensor, MeasuringStrategy, MouseSensor, TouchSensor, closestCenter, useSensor, useSensors,
} from "@dnd-kit/core";
import { arrayMove, sortableKeyboardCoordinates } from "@dnd-kit/sortable";
import { isActiveOccurrence } from "@sticky/domain";
import { placeAmongVisible } from "@/lib/sticky/task-order";
import { bySortOrder } from "@/lib/sticky/workspace-helpers";
import type { StickyTask, StickyTaskSortMode, StickyWorkspaceData } from "@/types/sticky";
import { isPhoneViewport, nearestBoardListId } from "./board-carousel";
import type { WorkspaceActions } from "./task-actions";
import type { BoardColumn } from "./types";
import type { ToastInput } from "./useToasts";

type Placement = { taskId: string; listId: string; index: number };
type DragKind = "list" | "board-list" | "task" | "subtask";

const EDGE_PX = 48;
const EDGE_HOLD_MS = 450;
const EDGE_REPEAT_MS = 800;

function kindOf(container: Pick<DroppableContainer, "data"> | DragStartEvent["active"]) {
  return container.data.current?.type as DragKind | undefined;
}

/** Shows the dragged task inside the list it is hovering, before it is saved. */
export function withPlacement(columns: BoardColumn[], placement: Placement | null, sortForView: (tasks: StickyTask[]) => StickyTask[], sortMode: StickyTaskSortMode) {
  const moving = placement && columns.flatMap((column) => column.visibleTasks).find((task) => task.id === placement.taskId);
  if (!placement || !moving) return columns;
  return columns.map((column) => {
    const rest = column.visibleTasks.filter((task) => task.id !== placement.taskId);
    if (column.list.id === placement.listId) {
      const placed = [...rest.slice(0, placement.index), { ...moving, listId: placement.listId }, ...rest.slice(placement.index)];
      return { ...column, visibleTasks: sortMode === "custom" ? placed : sortForView(placed) };
    }
    return rest.length === column.visibleTasks.length ? column : { ...column, visibleTasks: rest };
  });
}

export function useBoardDrag({ boardRef, columns, sortForView, sortMode, dueGroupKey, getWorkspace, actions, pushToast, onListOrder, onSubtaskDrop, onTaskMoved }: {
  boardRef: RefObject<HTMLElement | null>;
  columns: BoardColumn[];
  sortForView: (tasks: StickyTask[]) => StickyTask[];
  sortMode: StickyTaskSortMode;
  /** Tasks with the same key can swap places while sorted by due date. */
  dueGroupKey: (task: StickyTask) => string;
  getWorkspace: () => StickyWorkspaceData;
  actions: WorkspaceActions;
  pushToast: (toast: ToastInput) => void;
  onListOrder: (listId: string, overListId: string) => void;
  onSubtaskDrop: (subtaskId: string, overId: string) => void;
  onTaskMoved: (listId: string) => void;
}) {
  const [activeTaskId, setActiveTaskId] = useState<string | null>(null);
  const [placement, setPlacementState] = useState<Placement | null>(null);
  const [scale, setScale] = useState(1);
  const placementRef = useRef<Placement | null>(null);
  const draggingRef = useRef(false);
  const pointerRef = useRef<{ x: number; y: number } | null>(null);
  const startXRef = useRef<number | null>(null);
  const edgeRef = useRef<{ direction: number; timer: number }>({ direction: 0, timer: 0 });

  const displayColumns = useMemo(
    () => withPlacement(columns, placement, sortForView, sortMode),
    [columns, placement, sortForView, sortMode],
  );

  const setPlacement = useCallback((next: Placement | null) => {
    placementRef.current = next;
    setPlacementState(next);
  }, []);

  // Separate mouse and touch sensors: a combined pointer sensor would claim
  // every swipe on a phone before the touch hold could begin.
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 120, tolerance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const collisionDetection = useCallback<CollisionDetection>((args) => {
    const data = args.active.data.current;
    const kind = kindOf(args.active);
    pointerRef.current = args.pointerCoordinates;
    if (!kind) return closestCenter(args);

    if (kind !== "task") {
      return closestCenter({
        ...args,
        droppableContainers: args.droppableContainers.filter((container) =>
          kindOf(container) === kind &&
          container.data.current?.listId === data?.listId &&
          container.data.current?.dueGroupKey === data?.dueGroupKey),
      });
    }

    const lists = args.droppableContainers.filter((container) => kindOf(container) === "board-list" && container.node.current);
    const x = args.pointerCoordinates?.x ?? args.collisionRect.left + args.collisionRect.width / 2;
    const distance = (container: DroppableContainer) => {
      const rect = container.node.current!.getBoundingClientRect();
      return x < rect.left ? rect.left - x : x > rect.right ? x - rect.right : 0;
    };
    // On a phone the neighbouring lists peek in at the edges, so only the
    // centred list takes drops; holding at an edge slides to the next one.
    const centred = isPhoneViewport() && boardRef.current ? nearestBoardListId(boardRef.current) : null;
    const target = lists.find((container) => container.id === `board:${centred}`) ??
      lists.slice().sort((a, b) => distance(a) - distance(b))[0];
    if (!target) return [];
    const listId = String(target.id).replace(/^board:/, "");
    const home = getWorkspace().tasks.find((task) => task.id === args.active.id)?.listId;
    const cards = args.droppableContainers.filter((container) =>
      kindOf(container) === "task" && container.data.current?.listId === listId &&
      // Sorted views decide positions themselves; only equal due times can swap.
      (sortMode === "custom" || container.id === args.active.id ||
        (sortMode === "due" && listId === home && container.data.current?.dueGroupKey === data?.dueGroupKey)));
    const hits = cards.length ? closestCenter({ ...args, droppableContainers: cards }) : [];
    return hits.length ? hits : [{ id: target.id }];
  }, [boardRef, getWorkspace, sortMode]);

  const stopEdgeHold = useCallback(() => {
    window.clearTimeout(edgeRef.current.timer);
    edgeRef.current = { direction: 0, timer: 0 };
  }, []);

  const slideBoard = useCallback((direction: number) => {
    const board = boardRef.current;
    if (!board) return false;
    const pages = [...board.querySelectorAll<HTMLElement>(".board-column")];
    const next = pages[pages.findIndex((page) => page.dataset.listId === nearestBoardListId(board)) + direction];
    next?.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" });
    return Boolean(next);
  }, [boardRef]);

  const finish = useCallback(() => {
    stopEdgeHold();
    draggingRef.current = false;
    setActiveTaskId(null);
    setPlacement(null);
  }, [setPlacement, stopEdgeHold]);

  const onDragStart = useCallback(({ active }: DragStartEvent) => {
    draggingRef.current = true;
    startXRef.current = null;
    const selector = kindOf(active) === "task" ? `[data-task-id="${active.id}"]` : ".sticky-app";
    const node = document.querySelector<HTMLElement>(selector);
    if (node?.offsetWidth) setScale(node.getBoundingClientRect().width / node.offsetWidth || 1);
    if (kindOf(active) === "task") setActiveTaskId(String(active.id));
  }, []);

  const onDragMove = useCallback(({ active }: DragMoveEvent) => {
    const x = pointerRef.current?.x;
    if (kindOf(active) !== "task" || x === undefined || !isPhoneViewport()) return;
    startXRef.current ??= x;
    const moved = x - startXRef.current;
    // The drag handle itself sits near the edge, so the finger has to travel.
    const direction = x > window.innerWidth - EDGE_PX && moved > 16 ? 1 : x < EDGE_PX && moved < -16 ? -1 : 0;
    if (direction === edgeRef.current.direction) return;
    stopEdgeHold();
    if (!direction) return;
    const slide = () => {
      if (slideBoard(direction)) edgeRef.current.timer = window.setTimeout(slide, EDGE_REPEAT_MS);
    };
    edgeRef.current = { direction, timer: window.setTimeout(slide, EDGE_HOLD_MS) };
  }, [slideBoard, stopEdgeHold]);

  const onDragOver = useCallback(({ active, over }: DragOverEvent) => {
    if (kindOf(active) !== "task" || !over) return;
    const taskId = String(active.id);
    const home = getWorkspace().tasks.find((task) => task.id === taskId)?.listId;
    const listId = kindOf(over as unknown as DroppableContainer) === "task"
      ? String(over.data.current?.listId)
      : String(over.id).replace(/^board:/, "");
    if (!home || listId === (placementRef.current?.listId ?? home)) return;
    if (listId === home) {
      setPlacement(null);
      return;
    }
    const target = columns.find((column) => column.list.id === listId);
    if (!target) return;
    const overIndex = target.visibleTasks.findIndex((task) => task.id === over.id);
    const dragged = active.rect.current.translated;
    const below = dragged ? dragged.top + dragged.height / 2 > over.rect.top + over.rect.height / 2 : false;
    setPlacement({ taskId, listId, index: overIndex < 0 ? target.visibleTasks.length : overIndex + (below ? 1 : 0) });
  }, [columns, getWorkspace, setPlacement]);

  const dropTask = useCallback((taskId: string, overId: string, travelled: number) => {
    const state = getWorkspace();
    const task = state.tasks.find((item) => item.id === taskId);
    if (!task) return;
    const listId = placementRef.current?.listId ?? task.listId;
    const moved = listId !== task.listId;
    if (!moved && sortMode !== "custom" && overId === taskId) {
      if (travelled < 24) return;
      pushToast(sortMode === "added"
        ? { title: "Date added order is fixed", body: "Newest items stay on top. Switch to Custom to arrange them yourself." }
        : { title: "Due-date groups stay chronological", body: "In Due date order, you can reorder items only when their due date and due time match." });
      return;
    }
    const visible = (withPlacement(columns, placementRef.current, sortForView, sortMode)
      .find((column) => column.list.id === listId)?.visibleTasks ?? [])
      .filter((item) => sortMode !== "due" || moved || dueGroupKey(item) === dueGroupKey(task))
      .map((item) => item.id);
    const from = visible.indexOf(taskId);
    const to = visible.indexOf(overId);
    const dropped = from >= 0 && to >= 0 ? arrayMove(visible, from, to) : visible;
    const saved = state.tasks.filter((item) => item.listId === listId && isActiveOccurrence(item)).sort(bySortOrder).map((item) => item.id);
    // A sorted view shows its own order, so the saved custom order gets the task last.
    actions.placeTask(taskId, listId, moved && sortMode !== "custom" ? [...saved, taskId] : placeAmongVisible(saved, dropped, taskId));
    if (moved) onTaskMoved(listId);
  }, [actions, columns, dueGroupKey, getWorkspace, onTaskMoved, pushToast, sortForView, sortMode]);

  const onDragEnd = useCallback(({ active, over, delta }: DragEndEvent) => {
    const kind = kindOf(active);
    if (kind === "task") dropTask(String(active.id), String(over?.id ?? active.id), Math.hypot(delta.x, delta.y));
    else if (over && over.id !== active.id) {
      const plain = (id: string | number) => String(id).replace(/^board:/, "");
      if (kind === "subtask") onSubtaskDrop(String(active.id), String(over.id));
      else if (kind) onListOrder(plain(active.id), plain(over.id));
    } else if (kind === "subtask" && sortMode !== "custom" && Math.hypot(delta.x, delta.y) >= 24) {
      pushToast(sortMode === "added"
        ? { title: "Date added order is fixed", body: "Newest items stay on top. Switch to Custom to arrange them yourself." }
        : { title: "Due-date groups stay chronological", body: "In Due date order, you can reorder subtasks only when their due dates match." });
    }
    finish();
  }, [dropTask, finish, onListOrder, onSubtaskDrop, pushToast, sortMode]);

  const accessibility = useMemo(() => {
    const name = (item: { id: string | number; data: { current?: Record<string, unknown> } }) => String(item.data.current?.label ?? "item");
    const announcements: Announcements = {
      onDragStart: ({ active }) => `Picked up ${name(active)}.`,
      onDragOver: ({ active, over }) => (over && over.id !== active.id ? `${name(active)} is over ${name(over)}.` : undefined),
      onDragEnd: ({ active, over }) => (over ? `Dropped ${name(active)}.` : `${name(active)} went back to its place.`),
      onDragCancel: ({ active }) => `Move cancelled. ${name(active)} went back to its place.`,
    };
    return {
      announcements,
      screenReaderInstructions: { draggable: "Press space or enter to pick up. Use the arrow keys to move, space or enter to drop, and escape to cancel." },
    };
  }, []);

  const autoScroll = useMemo<AutoScrollOptions>(() => ({
    canScroll: (element) => !(isPhoneViewport() && element === boardRef.current),
  }), [boardRef]);

  return {
    activeTaskId,
    /** The other list the dragged task would land in. */
    dropListId: placement?.listId ?? null,
    displayColumns,
    scale,
    isDragging: useCallback(() => draggingRef.current, []),
    contextProps: {
      sensors, collisionDetection, onDragStart, onDragMove, onDragOver, onDragEnd, onDragCancel: finish, accessibility, autoScroll,
      measuring: MEASURING,
    },
  };
}

const MEASURING = { droppable: { strategy: MeasuringStrategy.Always } };
