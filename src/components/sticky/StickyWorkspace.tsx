"use client";

import { AnimatedNumber } from "./motion";
import { RoutineHistory } from "./RoutineHistory";
import { useMobileWorkspaceZoom } from "./useMobileWorkspaceZoom";
import { useTodayKey } from "./useTodayKey";
import { AppearanceMenu } from "./workspace/AppearanceMenu";
import { StickyBoardColumn } from "./workspace/BoardColumn";
import { useBoardPan } from "./workspace/board-carousel";
import { createCaptureStore } from "./workspace/captureStore";
import { buildCommands } from "./workspace/commands";
import { CommandCenter } from "./workspace/CommandCenter";
import { ConfirmDialog, ListEditorDialog } from "./workspace/dialogs";
import { DragScaleContext } from "./workspace/dragScale";
import { focusWhenReady, isPopupOpen, isTextField } from "./workspace/keyboard";
import { TASK_VIEW_LABELS } from "./workspace/labels";
import { ListRail } from "./workspace/ListRail";
import { GOOGLE_RETURN_NOTICES, type ConnectionNotice } from "./google-return";
import { createWorkspaceActions, occurrenceChoiceLabel, ruleForTask } from "./workspace/task-actions";
import { TaskDragLayer } from "./workspace/TaskCard";
import { TaskDetailsPanel } from "./workspace/TaskDetails";
import { TaskViewBar } from "./workspace/TaskViewBar";
import { ToastStack } from "./workspace/ToastStack";
import type { ConfirmRequest, SaveState, SearchResultItem } from "./workspace/types";
import { NO_SUBTASKS, useBoardModel } from "./workspace/useBoardModel";
import { useBoardDrag } from "./workspace/useBoardDrag";
import { useBoardScroll } from "./workspace/useBoardScroll";
import { useStableHandlers } from "./workspace/useStableHandlers";
import { useToasts } from "./workspace/useToasts";
import { useWorkspaceChrome } from "./workspace/useWorkspaceChrome";
import { useWorkspaceStore } from "./workspace/useWorkspaceStore";
import { useWorkspaceView } from "./workspace/useWorkspaceView";
import { WorkspaceSearch } from "./workspace/WorkspaceSearch";
import { parseQuickCaptureIntent } from "@/lib/sticky/quick-capture";
import { itemMatchesView } from "@/lib/sticky/task-filter";
import { reorderItemsWithinVisibleSubset } from "@/lib/sticky/task-order";
import { bySortOrder, compareSubtasksByDueSchedule, nowIso, plural, subtaskDueGroupKey, taskDueGroupKeyForView, taskMatchesView } from "@/lib/sticky/workspace-helpers";
import type { AppMode, StickyColor, StickyLaunchIntent, StickyList, StickyPreferences, StickyTask, StickyTaskSortMode, StickyTaskViewFilter, StickyWorkspaceData } from "@/types/sticky";
import { DndContext } from "@dnd-kit/core";
import { SortableContext, arrayMove, horizontalListSortingStrategy } from "@dnd-kit/sortable";
import { isActiveOccurrence } from "@sticky/domain";
import { format } from "date-fns";
import { AnimatePresence, MotionConfig } from "framer-motion";
import { Bell, CalendarDays, Command as CommandIcon, Layers3, Monitor, Sparkles, TriangleAlert } from "lucide-react";
import dynamic from "next/dynamic";
import { type CSSProperties, type ReactNode, Suspense, useCallback, useEffect, useRef, useState } from "react";

const loadCalendar = () => import("./StickyCalendar").then((module) => module.StickyCalendar);
const loadOverview = () => import("./StickyOverview").then((module) => module.StickyOverview);
const loadConnections = () => import("./StickyConnections").then((module) => module.StickyConnections);
const StickyCalendar = dynamic(loadCalendar);
const StickyOverview = dynamic(loadOverview);
const StickyConnections = dynamic(loadConnections);

/**
 * A placeholder while a screen's code loads. A screen the server already drew
 * gets none: React would swap the drawn screen for it if anything were pressed
 * before the code arrived. Fixed for the visit, so the screen never remounts.
 */
function LazyScreen({ drawnByServer, children }: { drawnByServer: boolean; children: ReactNode }) {
  const [drawn] = useState(drawnByServer);
  return drawn ? children : <Suspense fallback={null}>{children}</Suspense>;
}

type StickyWorkspaceProps = {
  initialData: StickyWorkspaceData;
  mode: AppMode;
  systemMessage?: string;
  initialLaunchIntent?: StickyLaunchIntent;
  /** Remembered surfaces from the server (cookies), rendered on first paint. */
  initialViewMode?: "board" | "calendar";
  initialOverviewOpen?: boolean;
  initialCalendarView?: "month" | "week" | "day";
  initialCalendarContent?: "both" | "events" | "tasks";
};

function saveStatus(saveState: SaveState, mode: AppMode, demoReady: boolean, stalled: boolean) {
  if (mode === "demo") {
    return demoReady
      ? { tone: "clean", label: "Local demo saved", shortLabel: "Saved" }
      : { tone: "saving", label: "Opening local demo", shortLabel: "Opening" };
  }
  if (stalled || (saveState.error && !saveState.pending)) return { tone: "error", label: "Save needs attention", shortLabel: "Check" };
  if (saveState.pending > 0) return { tone: "saving", label: "Saving changes", shortLabel: "Saving" };
  if (saveState.lastSavedAt) {
    return { tone: "clean", label: `Saved ${format(new Date(saveState.lastSavedAt), "h:mm a")}`, shortLabel: "Saved" };
  }
  return { tone: "clean", label: "Connected", shortLabel: "Live" };
}

export function StickyWorkspace({
  initialData, mode, systemMessage, initialLaunchIntent, initialViewMode, initialOverviewOpen, initialCalendarView, initialCalendarContent,
}: StickyWorkspaceProps) {
  const toasts = useToasts();
  const { pushToast, undoLast } = toasts;
  const store = useWorkspaceStore({ initialData, initialLaunchIntent, mode, toasts });
  const { workspace, getWorkspace, setWorkspace, commit, ensureHistory, saveState, stalled } = store;
  const { preferences } = workspace;
  const view = useWorkspaceView({ initialViewMode, initialOverviewOpen });
  const { viewMode, overviewOpen, pulseOpen, commandOpen, connectionsOpen, selectedTaskId, setSelectedTaskId } = view;
  const mobileZoom = useMobileWorkspaceZoom(view.phoneLandscape);
  const todayKey = useTodayKey();

  const [searchText, setSearchText] = useState("");
  const [searchFocused, setSearchFocused] = useState(false);
  const [confirmRequest, setConfirmRequest] = useState<ConfirmRequest | null>(null);
  const [listEditor, setListEditor] = useState<StickyList | "new" | null>(null);
  const [connectionsUsed, setConnectionsUsed] = useState(false);
  const [googleNotice, setGoogleNotice] = useState<ConnectionNotice | null>(null);
  // A launch shortcut opens on its own filter without changing the saved one.
  const [filterOverride, setFilterOverride] = useState<StickyTaskViewFilter | null>(
    initialLaunchIntent === "today" ? "today" : initialLaunchIntent === "scheduled" ? "due" : null,
  );
  const [capture] = useState(createCaptureStore);
  const quickInputRef = useRef<HTMLInputElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const boardRef = useRef<HTMLElement | null>(null);
  // Adding a task from open details returns to the board, not to the new task.
  const captureClosedDetailsRef = useRef(false);
  const boardPan = useBoardPan();

  const taskViewFilter = filterOverride ?? preferences.taskViewFilter;
  const taskSortMode = preferences.taskSortMode;
  const board = useBoardModel({ workspace, todayKey, taskViewFilter, taskSortMode, searchText });
  const { activeListId, activeList, unarchivedLists, visibleBoardLists, subtasksByTask, recurrenceByTask, searchQuery } = board;
  const reorderLocked = Boolean(searchQuery);
  const selectedTask = workspace.tasks.find((task) => task.id === selectedTaskId) ?? null;

  const openTask = useCallback((taskId: string) => {
    const task = getWorkspace().tasks.find((item) => item.id === taskId);
    if (!task) return;
    view.setRotationDetailsHidden(false);
    captureClosedDetailsRef.current = false;
    if (getWorkspace().userState.selectedListId !== task.listId) selectList(task.listId);
    setSearchText("");
    setSelectedTaskId(taskId);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- selectList only reads the store
  }, [getWorkspace, setSelectedTaskId, view.setRotationDetailsHidden]);

  const [actions] = useState(() => createWorkspaceActions({
    getWorkspace,
    commit,
    pushToast,
    onTasksRemoved: (ids, showInstead) => setSelectedTaskId((current) => (current && ids.has(current) ? showInstead ?? null : current)),
  }));

  /* ---- Saved view choices ---- */

  function updatePreferences(patch: Partial<StickyPreferences>) {
    const current = getWorkspace().preferences;
    if (Object.entries(patch).every(([key, value]) => Object.is(current[key as keyof StickyPreferences], value))) return;
    const next = { ...current, ...patch };
    void commit({
      label: "Preferences",
      burst: { key: "preferences", delayMs: 300 },
      update: (state) => ({ ...state, preferences: { ...state.preferences, ...patch } }),
      save: (client) => client.from("user_preferences").update({
        completed_open_by_list: next.completedOpenByList,
        density: next.density,
        color_mode: next.colorMode,
        board_style: next.boardStyle,
        task_view_filter: next.taskViewFilter,
        task_sort_mode: next.taskSortMode,
        interface_size_mode: next.interfaceSizeMode,
        interface_scale: next.interfaceScale,
        interface_auto_bias: next.interfaceAutoBias,
      }).eq("user_id", workspace.user.id),
    });
  }

  function selectList(listId: string | null) {
    const state = getWorkspace();
    if (state.userState.selectedListId === listId) return;
    const openedAt = nowIso();
    void commit({
      label: "Workspace state",
      burst: { key: "selection", delayMs: 300 },
      update: (current) => ({ ...current, userState: { ...current.userState, selectedListId: listId } }),
      save: (client) => client.from("user_state").update({ selected_list_id: listId, last_opened_at: openedAt }).eq("user_id", state.user.id),
    });
  }

  function setTaskViewFilter(filter: StickyTaskViewFilter) {
    setFilterOverride(null);
    updatePreferences({ taskViewFilter: filter });
  }

  function setTaskSortMode(sortMode: StickyTaskSortMode) {
    updatePreferences({ taskSortMode: sortMode });
  }

  const chrome = useWorkspaceChrome({ preferences, updatePreferences, zoomHandledByTouch: mobileZoom.enabled });

  /* ---- Lists ---- */

  function switchList(listId: string) {
    const list = getWorkspace().lists.find((item) => item.id === listId);
    if (!list) return;
    setSearchText("");
    setSelectedTaskId(null);
    if (!list.archivedAt && !list.isVisibleOnBoard) {
      actions.updateList(listId, { isVisibleOnBoard: true }, { title: "List shown", body: list.name }, listId);
      return;
    }
    selectList(listId);
  }

  /** Where to go when the current list leaves the board. */
  function selectionWithout(listId: string) {
    if (activeListId !== listId) return undefined;
    return visibleBoardLists.find((list) => list.id !== listId)?.id ?? unarchivedLists.find((list) => list.id !== listId)?.id ?? null;
  }

  function toggleListVisibility(listId: string) {
    const list = board.listById.get(listId);
    if (!list || list.archivedAt) return;
    const visible = !list.isVisibleOnBoard;
    actions.updateList(
      listId, { isVisibleOnBoard: visible }, { title: visible ? "List shown" : "List hidden", body: list.name },
      visible ? undefined : selectionWithout(listId),
    );
  }

  function archiveList(listId: string) {
    const list = board.listById.get(listId);
    if (!list) return;
    if (unarchivedLists.length <= 1) {
      pushToast({ title: "Keep one active list", body: "Archive another list after creating or restoring a replacement." });
      return;
    }
    setSelectedTaskId(null);
    actions.updateList(
      listId, { isVisibleOnBoard: false, archivedAt: nowIso() },
      { title: "List archived", body: `${list.name} moved out of the main board.`, announce: true },
      selectionWithout(listId),
    );
  }

  function restoreArchivedList(listId: string) {
    const list = board.listById.get(listId);
    if (!list) return;
    setSearchText("");
    setSelectedTaskId(null);
    actions.updateList(listId, { isVisibleOnBoard: true, archivedAt: null }, { title: "List restored", body: list.name }, listId);
  }

  function renameList(listId: string) {
    const list = board.listById.get(listId);
    if (list) setListEditor(list);
  }

  function saveList(name: string, color: StickyColor) {
    const trimmed = name.trim();
    if (!trimmed || !listEditor) return;
    if (listEditor === "new") {
      setSearchText("");
      setSelectedTaskId(null);
      actions.createList(trimmed, color);
    } else {
      actions.updateList(listEditor.id, { name: trimmed, color }, { title: "List updated", body: trimmed });
    }
    setListEditor(null);
  }

  /** Older finished tasks load on demand; deleting needs the true count first. */
  async function historyReady(listId: string) {
    if (await ensureHistory([listId])) return true;
    pushToast({ title: "Could not load this list yet", body: "Nothing was deleted. Check your connection and try again." });
    return false;
  }

  async function requestDeleteList(listId: string) {
    const list = getWorkspace().lists.find((item) => item.id === listId);
    if (!list) return;
    if (!list.archivedAt && unarchivedLists.length <= 1) {
      pushToast({ title: "Keep one active list", body: "Create or restore another list before removing this one." });
      return;
    }
    if (!(await historyReady(listId))) return;
    const count = getWorkspace().tasks.filter((task) => task.listId === listId).length;
    setConfirmRequest({
      title: `Delete ${list.name}?`,
      body: `This removes ${count} ${plural(count, "task")} and their subtasks.`,
      actionLabel: "Delete list",
      tone: "danger",
      onConfirm: () => {
        setConfirmRequest(null);
        actions.deleteList(list);
      },
    });
  }

  async function requestClearCompleted(listId: string) {
    if (!(await historyReady(listId))) return;
    const count = getWorkspace().tasks.filter((task) => task.listId === listId && task.isCompleted).length;
    if (!count) return;
    setConfirmRequest({
      title: "Clear completed pile?",
      body: `This deletes ${count} completed ${plural(count, "task")} from ${board.listById.get(listId)?.name ?? "this list"}.`,
      actionLabel: "Clear completed",
      tone: "danger",
      onConfirm: () => {
        setConfirmRequest(null);
        actions.clearCompleted(listId);
      },
    });
  }

  function toggleCompletedPile(listId: string) {
    const open = getWorkspace().preferences.completedOpenByList;
    updatePreferences({ completedOpenByList: { ...open, [listId]: !open[listId] } });
  }

  function showAllTasks() {
    setSearchText("");
    setTaskViewFilter("all");
    selectList(null);
  }

  /* ---- Tasks ---- */

  function startTaskInList(listId: string) {
    if (selectedTaskId) captureClosedDetailsRef.current = true;
    switchList(listId);
    focusWhenReady(() => quickInputRef.current);
  }

  /** Create, N and the capture shortcut: ready to type a task from anywhere. */
  function startNewTask() {
    const target = activeList ?? visibleBoardLists[0] ?? unarchivedLists[0];
    if (!target) {
      setListEditor("new");
      return;
    }
    if (overviewOpen) view.setOverviewOpen(false);
    if (viewMode !== "board") view.setViewMode("board");
    view.setPulseOpen(false);
    startTaskInList(target.id);
  }

  function submitCapture(openCreated: boolean) {
    const { title, draft } = capture.get();
    const intent = parseQuickCaptureIntent(title, unarchivedLists);
    const list = unarchivedLists.find((item) => item.id === intent.listId) ?? activeList;
    if (!intent.title.trim() || !list) return;
    const task = actions.createTask({
      intent,
      draft,
      list,
      onPutBack: () => {
        // Keep anything typed since; the refused text only fills an empty box.
        if (!capture.get().title.trim()) capture.set({ title, draft, expanded: true });
        startTaskInList(list.id);
      },
    });
    capture.clear();
    const shown = taskMatchesView(task, [], draft.repeat?.frequency ?? null, taskViewFilter, todayKey);
    if (list.id !== activeListId) switchList(list.id);
    setSelectedTaskId(openCreated && shown && !captureClosedDetailsRef.current ? task.id : null);
    captureClosedDetailsRef.current = false;
    if (!shown) {
      pushToast({
        title: "Task added",
        body: `Saved to ${list.name}. Hidden by the ${TASK_VIEW_LABELS[taskViewFilter]} filter.`,
        actionLabel: "Show task",
        onAction: () => {
          setTaskViewFilter("all");
          openTask(task.id);
        },
      });
    }
  }

  function requestDeleteTask(taskId: string) {
    const state = getWorkspace();
    const task = state.tasks.find((item) => item.id === taskId);
    if (!task) return;
    const remove = (scope: "task" | "occurrence" | "routine") => () => {
      setConfirmRequest(null);
      actions.deleteTask(taskId, scope);
    };
    const repeats = Boolean(ruleForTask(state, task));
    if (repeats && !task.isCompleted) {
      setConfirmRequest({
        title: `Delete ${task.title}?`,
        body: "This task repeats. Remove only this day, or stop it from coming back. Days you already finished stay in its history.",
        actionLabel: occurrenceChoiceLabel(task),
        onConfirm: remove("occurrence"),
        alternative: { label: "Stop repeating for good", onConfirm: remove("routine") },
      });
      return;
    }
    setConfirmRequest({
      title: `Delete ${task.title}?`,
      body: task.routineId ? "This removes only this finished day." : "The task and its subtasks will be removed.",
      actionLabel: "Delete task",
      tone: "danger",
      onConfirm: remove(task.routineId ? "occurrence" : "task"),
    });
  }

  function moveTaskInOrder(taskId: string, direction: -1 | 1) {
    const task = getWorkspace().tasks.find((item) => item.id === taskId);
    const column = board.boardColumns.find((item) => item.list.id === task?.listId);
    if (!task || !column || reorderLocked || taskSortMode === "added") return;
    const movable = column.visibleTasks.filter((item) => taskSortMode !== "due" || dueGroupKey(item) === dueGroupKey(task));
    const neighbour = movable[movable.findIndex((item) => item.id === taskId) + direction];
    if (!neighbour) return;
    const saved = getWorkspace().tasks.filter((item) => item.listId === task.listId && isActiveOccurrence(item)).sort(bySortOrder);
    const ordered = reorderItemsWithinVisibleSubset(saved, movable.map((item) => item.id), taskId, neighbour.id);
    if (ordered) actions.saveTaskOrder(task.listId, ordered.map((item) => item.id));
  }

  /** Reorders among the steps on screen; hidden ones keep their own places. */
  function reorderSubtask(subtaskId: string, findTarget: (visibleIds: string[], index: number) => string | undefined) {
    const subtask = getWorkspace().subtasks.find((item) => item.id === subtaskId);
    if (!subtask || reorderLocked || taskSortMode === "added") return;
    const saved = getWorkspace().subtasks.filter((item) => item.taskId === subtask.taskId).sort(bySortOrder);
    const movable = saved
      .filter((item) => viewMode === "calendar" || taskViewFilter === "all" || itemMatchesView(item, null, taskViewFilter, todayKey, true))
      .filter((item) => taskSortMode !== "due" || subtaskDueGroupKey(item) === subtaskDueGroupKey(subtask))
      .sort(taskSortMode === "due" ? compareSubtasksByDueSchedule : bySortOrder);
    const ids = movable.map((item) => item.id);
    const target = findTarget(ids, ids.indexOf(subtaskId));
    const ordered = target ? reorderItemsWithinVisibleSubset(saved, ids, subtaskId, target) : null;
    if (ordered) actions.saveSubtaskOrder(subtask.taskId, ordered.map((item) => item.id));
  }

  const dueGroupKey = (task: StickyTask) => taskDueGroupKeyForView(task, subtasksByTask.get(task.id) ?? NO_SUBTASKS, taskViewFilter, todayKey);

  function reorderLists(listId: string, overListId: string) {
    const ids = unarchivedLists.map((list) => list.id);
    const from = ids.indexOf(listId);
    const to = ids.indexOf(overListId);
    if (from >= 0 && to >= 0) actions.saveListOrder(arrayMove(ids, from, to));
  }

  function closeDetails() {
    setSelectedTaskId(null);
    view.setPulseOpen(false);
  }

  function focusSearch() {
    setSearchFocused(true);
    focusWhenReady(() => searchInputRef.current);
  }

  const handlers = useStableHandlers({
    openTask,
    completeTask: (taskId: string) => actions.setCompleted(taskId, true),
    restoreTask: (taskId: string) => actions.setCompleted(taskId, false),
    duplicateTask: (taskId: string) => {
      const duplicate = actions.duplicateTask(taskId);
      if (duplicate) openTask(duplicate.id);
    },
    requestDeleteTask,
    moveTaskInOrder,
    updateSubtask: actions.updateSubtask,
    activateList: switchList,
    startTaskInList,
    prepareQuickAdd: () => {
      if (selectedTaskId) captureClosedDetailsRef.current = true;
      setSelectedTaskId(null);
    },
    submitCapture,
    toggleCompletedPile,
    requestClearCompleted: (listId: string) => { void requestClearCompleted(listId); },
    resumeRoutine: (ruleId: string) => actions.setPaused(ruleId, false),
    toggleRail: () => chrome.setRailCollapsed((current) => !current),
    startNewTask,
    showAllTasks,
    createList: () => setListEditor("new"),
    switchList,
    renameList,
    toggleListVisibility,
    archiveList,
    restoreArchivedList,
    moveListInOrder: actions.moveList,
    requestDeleteList: (listId: string) => { void requestDeleteList(listId); },
    setTaskViewFilter,
    setTaskSortMode,
    focusSearch,
    openOverview: () => view.setOverviewOpen(true),
    dueGroupKey,
    reorderLists,
    dropSubtask: (subtaskId: string, overId: string) => reorderSubtask(subtaskId, () => overId),
    // A phone keeps showing the list the task was dropped in.
    followMovedTask: (listId: string) => { if (window.matchMedia("(max-width: 860px)").matches) selectList(listId); },
    swipeTo: (listId: string) => { if (listId !== activeListId) switchList(listId); },
    // With details open the sheet covers the board, so any scroll is a reveal.
    swipePaused: () => Boolean(searchQuery || selectedTaskId) || drag.isDragging(),
  });

  const drag = useBoardDrag({
    boardRef,
    columns: board.boardColumns,
    sortForView: board.sortForView,
    sortMode: taskSortMode,
    dueGroupKey: handlers.dueGroupKey,
    getWorkspace,
    actions,
    pushToast,
    onListOrder: handlers.reorderLists,
    onSubtaskDrop: handlers.dropSubtask,
    onTaskMoved: handlers.followMovedTask,
  });
  const boardScroll = useBoardScroll({
    boardRef,
    columns: board.boardColumns,
    visible: viewMode === "board",
    activeListId,
    selectedTaskId,
    onSwipeTo: handlers.swipeTo,
    swipePaused: handlers.swipePaused,
  });

  // Search results are live jump targets: revealing scrolls to the match while
  // the query stays put, so you can keep cycling. Opening shows its details too.
  function revealSearchResult(result: SearchResultItem, open: boolean) {
    selectList(result.listId);
    if (open && result.taskId) setSelectedTaskId(result.taskId);
    boardScroll.scrollToResult(result);
  }

  /* ---- Keyboard, launch shortcuts and loading ---- */

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented) return;
      const command = event.ctrlKey || event.metaKey;
      const key = event.key.toLowerCase();

      if (event.key === "Escape") {
        const settings = document.querySelector<HTMLDetailsElement>(".appearance-menu[open]");
        if (settings) settings.open = false;
        else if (isPopupOpen()) return;
        else if (capture.get().expanded) capture.set({ expanded: false });
        else closeDetails();
        return;
      }
      if (event.altKey || isPopupOpen()) return;
      if (command && key === "k") {
        event.preventDefault();
        view.setCommandOpen(true);
        return;
      }
      if (isTextField(event.target)) return;
      if (command) {
        if (key !== "z" || event.shiftKey) return;
        event.preventDefault();
        if (!undoLast()) pushToast({ title: "Nothing to undo" });
        return;
      }
      if (key === "n") {
        event.preventDefault();
        startNewTask();
      } else if (key === "o") {
        event.preventDefault();
        view.setOverviewOpen(true);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  const launchedRef = useRef(false);
  useEffect(() => {
    if (launchedRef.current || !store.demoReady) return;
    launchedRef.current = true;
    if (initialLaunchIntent === "capture") handlers.startNewTask();
    if (initialLaunchIntent === "search") handlers.focusSearch();
  }, [handlers, initialLaunchIntent, store.demoReady]);

  // Back from Google: open Connections and say how it went, once.
  const { setConnectionsOpen } = view;
  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.get("settings") !== "integrations") return;
    const result = url.searchParams.get("google") ?? "";
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the address is only known in the browser
    setGoogleNotice(Object.hasOwn(GOOGLE_RETURN_NOTICES, result) ? GOOGLE_RETURN_NOTICES[result] : null);
    setConnectionsOpen(true);
    setConnectionsUsed(true);
    url.searchParams.delete("settings");
    url.searchParams.delete("google");
    // Passing no state lets Next.js adopt the clean address instead of restoring the old one.
    window.history.replaceState(null, "", url);
  }, [setConnectionsOpen]);

  const needsAllHistory = Boolean(searchQuery) || viewMode === "calendar" || overviewOpen || pulseOpen;
  useEffect(() => {
    void ensureHistory(workspace.lists
      .filter((list) => needsAllHistory || preferences.completedOpenByList[list.id])
      .map((list) => list.id));
  }, [ensureHistory, needsAllHistory, preferences.completedOpenByList, workspace.lists]);

  // The panels are separate downloads; fetch them once the board is settled so
  // the first press opens them without a wait.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadCalendar();
      void loadOverview();
      void loadConnections();
    }, 2_500);
    return () => window.clearTimeout(timer);
  }, []);

  function openConnections() {
    setConnectionsUsed(true);
    view.setConnectionsOpen(true);
  }

  async function signOut() {
    if (mode === "demo") store.resetDemo();
    else await store.client?.auth.signOut();
    window.location.reload();
  }

  const status = saveStatus(saveState, mode, store.demoReady, Boolean(stalled));
  // The calendar shows every list, so its numbers do too.
  const totals = viewMode === "calendar"
    ? { active: board.pulse.activeCount, completed: board.pulse.completedCount, openSubtasks: board.pulse.openSubtasksCount }
    : board.scope;
  const draggedTask = drag.activeTaskId ? workspace.tasks.find((task) => task.id === drag.activeTaskId) : null;
  const detailsOpen = Boolean(selectedTask || pulseOpen) && !view.rotationDetailsHidden;

  return (
    <MotionConfig reducedMotion="user">
      <DragScaleContext.Provider value={drag.scale}>
        <main
          ref={mobileZoom.ref}
          className={[
            "sticky-app",
            detailsOpen && "details-open",
            chrome.railCollapsed && "rail-collapsed",
            view.phoneLandscape && "phone-landscape",
            mobileZoom.enabled && "mobile-resizable",
          ].filter(Boolean).join(" ")}
          data-interface-size-mode={preferences.interfaceSizeMode}
          data-interface-scale={chrome.resolvedScale}
          style={{ "--workspace-scale": mobileZoom.enabled ? 1 : (chrome.resolvedScale / 100) * 0.9, "--mobile-zoom": mobileZoom.scale } as CSSProperties}
        >
          <DndContext id="sticky-workspace-dnd" {...drag.contextProps}>
            <ListRail
              lists={unarchivedLists}
              archivedLists={board.archivedLists}
              listStats={board.listStats}
              activeListId={activeListId}
              allTasksActive={!activeListId && taskViewFilter === "all"}
              allTasksCount={board.boardActiveCount}
              searchQuery={searchQuery}
              collapsed={chrome.railCollapsed}
              handlers={handlers}
            />

            <section className="task-stage" aria-label="Sticky workspace">
              {systemMessage ? <div className="system-banner"><Sparkles size={16} />{systemMessage}</div> : null}
              {stalled ? (
                <div className="sync-banner" role="alert">
                  <TriangleAlert size={17} />
                  <div>
                    <strong>Your last change is not saved yet</strong>
                    <span>It is still here. Sticky saves it when your connection is back.</span>
                  </div>
                  <button type="button" onClick={stalled.retry}>Retry</button>
                  <button type="button" onClick={stalled.discard}>Discard change</button>
                </div>
              ) : saveState.error ? (
                <div className="sync-banner" role="alert">
                  <TriangleAlert size={17} />
                  <div>
                    <strong>Last save did not stick</strong>
                    <span>{saveState.error}</span>
                  </div>
                  <button type="button" onClick={store.dismissSaveError}>Dismiss</button>
                </div>
              ) : null}

              <header className="workspace-topbar">
                <div className="workspace-title">
                  <p className="eyebrow">Workspace</p>
                  <h2>{viewMode === "calendar" ? "Calendar" : activeList?.name ?? "All tasks"}</h2>
                  <div className="metric-strip">
                    <span><AnimatedNumber value={totals.active} /> active</span>
                    <span><AnimatedNumber value={totals.completed} /> completed</span>
                    <span><AnimatedNumber value={totals.openSubtasks} /> open {plural(totals.openSubtasks, "subtask")}</span>
                    <span className={`save-status ${status.tone}`} aria-live="polite">
                      <span className="save-status-label">{status.label}</span>
                      <span className="save-status-short">{status.shortLabel}</span>
                    </span>
                  </div>
                </div>

                <div className={`workspace-tools${searchFocused || searchQuery ? " search-expanded" : ""}`}>
                  <RoutineHistory
                    workspace={workspace}
                    demo={mode === "demo"}
                    onChange={(task) => {
                      if (task) setWorkspace((current) => ({ ...current, tasks: current.tasks.map((item) => (item.id === task.id ? task : item)) }));
                      else void store.reconcile();
                    }}
                  />
                  <WorkspaceSearch
                    text={searchText}
                    query={searchQuery}
                    results={board.searchResults}
                    matchCount={board.searchMatchCount}
                    focused={searchFocused}
                    inputRef={searchInputRef}
                    onTextChange={setSearchText}
                    onFocusedChange={setSearchFocused}
                    onReveal={revealSearchResult}
                  />
                  <button
                    className="command-trigger command-trigger-hidden"
                    type="button"
                    onClick={() => view.setCommandOpen(true)}
                    aria-label="Open command center"
                    aria-haspopup="dialog"
                    aria-expanded={commandOpen}
                    aria-controls="sticky-command-dialog"
                  >
                    <CommandIcon size={16} />
                    Command
                  </button>
                  <button
                    className={`tool-button ${overviewOpen ? "active" : ""}`}
                    type="button"
                    aria-label="Open command deck overview"
                    aria-pressed={overviewOpen}
                    onClick={() => view.setOverviewOpen(true)}
                  >
                    <Monitor size={17} />
                  </button>
                  <button
                    className={`tool-button ${viewMode === "calendar" ? "active" : ""}`}
                    type="button"
                    aria-label={viewMode === "calendar" ? "Show board view" : "Show calendar view"}
                    aria-pressed={viewMode === "calendar"}
                    onClick={() => view.setViewMode(viewMode === "calendar" ? "board" : "calendar")}
                  >
                    <CalendarDays size={17} />
                  </button>
                  <button
                    className={`tool-button ${pulseOpen && !selectedTask ? "active" : ""}`}
                    type="button"
                    aria-label={pulseOpen ? "Close workspace pulse" : "Open workspace pulse"}
                    aria-pressed={pulseOpen}
                    onClick={() => {
                      view.setRotationDetailsHidden(false);
                      setSelectedTaskId(null);
                      view.setPulseOpen(!pulseOpen || Boolean(selectedTask));
                    }}
                  >
                    <Sparkles size={17} />
                  </button>
                  <button className="tool-button" type="button" aria-label="Open notifications" onClick={openConnections}>
                    <Bell size={17} />
                  </button>
                  <AppearanceMenu
                    user={workspace.user}
                    preferences={preferences}
                    mobileZoom={mobileZoom}
                    viewport={chrome.viewport}
                    resolvedScale={chrome.resolvedScale}
                    accentHue={chrome.accentHue}
                    onPreferences={updatePreferences}
                    onStepScale={chrome.stepScale}
                    onAccentChange={chrome.setAccentHue}
                    onOpenConnections={openConnections}
                    onSignOut={() => { void signOut(); }}
                  />
                </div>
              </header>

              {viewMode === "board" ? (
                <TaskViewBar
                  taskViewFilter={taskViewFilter}
                  taskSortMode={taskSortMode}
                  counts={board.scope.counts}
                  reorderLocked={reorderLocked}
                  onFilter={handlers.setTaskViewFilter}
                  onSort={handlers.setTaskSortMode}
                />
              ) : null}

              {store.historyLoading || store.historyError ? (
                <div className="recurrence-catchup-banner workspace-history-status" role="status">
                  <span>{store.historyLoading ? "Loading task history…" : store.historyError}</span>
                  {store.historyError && !store.historyLoading ? <button type="button" onClick={() => { void store.reconcile(); }}>Retry</button> : null}
                </div>
              ) : null}

              {viewMode === "calendar" ? (
                <LazyScreen drawnByServer={initialViewMode === "calendar"}>
                  <StickyCalendar
                    mode={mode}
                    initialViewMode={initialCalendarView}
                    initialContent={initialCalendarContent}
                    tasks={board.calendarTasks}
                    lists={unarchivedLists}
                    recurringTaskIds={board.recurringTaskIds}
                    onTaskSelect={(taskId, occurrence) => {
                      if (occurrence && !occurrence.parentTaskId && !getWorkspace().tasks.some((task) => task.id === taskId)) {
                        setWorkspace((current) => ({ ...current, tasks: [...current.tasks, occurrence] }));
                      }
                      view.setRotationDetailsHidden(false);
                      setSelectedTaskId(occurrence?.parentTaskId ?? board.calendarTasks.find((task) => task.id === taskId)?.parentTaskId ?? taskId);
                    }}
                  />
                </LazyScreen>
              ) : (
                <>
                  <section
                    className={`board-scroll${drag.activeTaskId ? " dragging-task" : ""}`}
                    aria-label="Active tasks"
                    ref={boardRef}
                    onScroll={boardScroll.onScroll}
                    {...boardPan}
                    onClick={(event) => {
                      if (event.target !== event.currentTarget) return;
                      selectList(null);
                      setSelectedTaskId(null);
                    }}
                  >
                    {drag.displayColumns.length ? (
                      <SortableContext items={drag.displayColumns.map((column) => `board:${column.list.id}`)} strategy={horizontalListSortingStrategy}>
                        {drag.displayColumns.map((column, index) => (
                          <StickyBoardColumn
                            key={column.list.id}
                            column={column}
                            columnIndex={index}
                            active={column.list.id === activeListId}
                            renderImmediately={Boolean(searchQuery) || column.list.id === activeListId || index < 3}
                            lists={unarchivedLists}
                            capture={capture}
                            quickInputRef={quickInputRef}
                            searchQuery={searchQuery}
                            taskViewFilter={taskViewFilter}
                            taskSortMode={taskSortMode}
                            reorderLocked={reorderLocked}
                            dragActive={Boolean(drag.activeTaskId)}
                            dropTarget={drag.dropListId === column.list.id}
                            selectedTaskId={selectedTask?.listId === column.list.id ? selectedTask.id : null}
                            subtasksByTask={subtasksByTask}
                            recurrenceByTask={recurrenceByTask}
                            todayKey={todayKey}
                            handlers={handlers}
                          />
                        ))}
                      </SortableContext>
                    ) : (
                      <div className="board-empty-state" role="status">
                        <Layers3 size={24} />
                        <strong>No lists shown</strong>
                        <span>Check a list in the sidebar to put it back on the All tasks board.</span>
                      </div>
                    )}
                  </section>
                  {board.boardColumns.length > 1 && !(searchFocused && searchQuery) ? (
                    <nav className="board-pager" aria-label="Jump to list">
                      {board.boardColumns.map(({ list }) => (
                        <button
                          key={list.id}
                          type="button"
                          className={`board-pager-dot color-${list.color}${list.id === activeListId ? " active" : ""}`}
                          aria-label={`Go to list ${list.name}`}
                          aria-current={list.id === activeListId ? "true" : undefined}
                          onClick={() => switchList(list.id)}
                        />
                      ))}
                    </nav>
                  ) : null}
                </>
              )}
            </section>

            <div style={{ display: view.rotationDetailsHidden ? "none" : "contents" }}>
              <TaskDetailsPanel
                task={selectedTask}
                lists={unarchivedLists}
                subtasks={selectedTask ? subtasksByTask.get(selectedTask.id) ?? NO_SUBTASKS : NO_SUBTASKS}
                subtaskViewFilter={viewMode === "calendar" ? "all" : taskViewFilter}
                taskSortMode={taskSortMode}
                reorderLocked={reorderLocked}
                recurrenceRule={selectedTask ? recurrenceByTask.get(selectedTask.id) ?? null : null}
                pulse={board.pulse}
                onClose={closeDetails}
                onOpenTask={openTask}
                onSavePatch={(patch) => { if (selectedTask) actions.updateTask(selectedTask.id, patch); }}
                onMove={(listId) => { if (selectedTask) actions.placeTask(selectedTask.id, listId); }}
                onDuplicate={() => { if (selectedTask) handlers.duplicateTask(selectedTask.id); }}
                onDelete={() => { if (selectedTask) requestDeleteTask(selectedTask.id); }}
                onComplete={() => { if (selectedTask) actions.setCompleted(selectedTask.id, true); }}
                onRestore={() => { if (selectedTask) actions.setCompleted(selectedTask.id, false); }}
                onAddSubtask={(title) => { if (selectedTask) actions.addSubtask(selectedTask.id, title); }}
                onUpdateSubtask={actions.updateSubtask}
                onMoveSubtask={(subtaskId, direction) => reorderSubtask(subtaskId, (ids, index) => ids[index + direction])}
                onDeleteSubtask={actions.deleteSubtask}
                onToggleRecurrence={(enabled) => { if (selectedTask) actions.setRepeating(selectedTask.id, enabled); }}
                onUpdateRecurrence={actions.updateRepeat}
              />
            </div>

            {listEditor ? <ListEditorDialog list={listEditor} onClose={() => setListEditor(null)} onSave={saveList} /> : null}
            {confirmRequest ? <ConfirmDialog request={confirmRequest} onCancel={() => setConfirmRequest(null)} /> : null}
            {commandOpen ? (
              <CommandCenter
                commands={buildCommands({ workspace, board, selectedTask, sortMode: taskSortMode, handlers })}
                onClose={() => view.setCommandOpen(false)}
              />
            ) : null}

            <LazyScreen drawnByServer={initialOverviewOpen ?? false}>
              <AnimatePresence>
                {overviewOpen ? (
                  <StickyOverview
                    instant={view.deckRestored}
                    lists={unarchivedLists}
                    tasks={workspace.tasks}
                    subtasks={workspace.subtasks}
                    recurrenceByTask={recurrenceByTask}
                    onClose={() => view.setOverviewOpen(false)}
                    onOpenTask={(taskId) => {
                      view.setOverviewOpen(false);
                      openTask(taskId);
                    }}
                    onSelectList={(listId) => {
                      view.setOverviewOpen(false);
                      view.setViewMode("board");
                      switchList(listId);
                    }}
                    onShowFilter={(filter) => {
                      view.setOverviewOpen(false);
                      view.setViewMode("board");
                      setTaskViewFilter(filter);
                    }}
                    onOpenCalendar={() => {
                      view.setOverviewOpen(false);
                      view.setViewMode("calendar");
                    }}
                  />
                ) : null}
              </AnimatePresence>
            </LazyScreen>
            {connectionsOpen || connectionsUsed ? (
              <Suspense fallback={null}>
                <StickyConnections open={connectionsOpen} notice={googleNotice} onClose={() => view.setConnectionsOpen(false)} />
              </Suspense>
            ) : null}

            <TaskDragLayer
              scale={drag.scale}
              content={draggedTask ? {
                task: draggedTask,
                subtasks: subtasksByTask.get(draggedTask.id) ?? NO_SUBTASKS,
                recurrenceRule: recurrenceByTask.get(draggedTask.id) ?? null,
                searchQuery: "",
                taskViewFilter,
                todayKey,
              } : null}
            />
            <ToastStack toasts={toasts.toasts} onDismiss={toasts.dismissToast} />
          </DndContext>
        </main>
      </DragScaleContext.Provider>
    </MotionConfig>
  );
}
