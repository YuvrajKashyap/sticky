import { isActiveOccurrence } from "@sticky/domain";
import { describe, expect, it } from "vitest";
import { createDemoWorkspaceData } from "@/lib/sticky/demo-data";
import { bySortOrder } from "@/lib/sticky/workspace-helpers";
import type { StickyWorkspaceData } from "@/types/sticky";
import { type DeleteScope, createWorkspaceActions } from "./task-actions";
import type { WorkspaceChange } from "./useWorkspaceStore";

/** The workspace store without React or a server: applies changes, keeps undo. */
function board(start = createDemoWorkspaceData()) {
  let state: StickyWorkspaceData = { ...start, pausedRoutines: start.pausedRoutines ?? [] };
  const undo: NonNullable<WorkspaceChange["undo"]>[] = [];
  const notices: string[] = [];
  const actions = createWorkspaceActions({
    getWorkspace: () => state,
    commit: (change) => {
      state = change.update(state);
      if (change.undo) undo.push(change.undo);
      return Promise.resolve(true);
    },
    pushToast: (toast) => { notices.push(toast.title); },
    onTasksRemoved: () => {},
  });
  return {
    actions,
    notices,
    undoTitles: () => undo.map((entry) => entry.title),
    state: () => state,
    undoLast: () => {
      const entry = undo.pop();
      if (entry) state = entry.update(state);
      return Boolean(entry);
    },
  };
}

/** Everything a person can see, without timestamps or internal numbers. */
function visible(state: StickyWorkspaceData) {
  const rules = new Map(state.recurrenceRules.map((rule) => [rule.id, rule]));
  return {
    lists: state.lists.filter((list) => !list.archivedAt).sort(bySortOrder).map((list) => ({
      id: list.id, name: list.name, color: list.color, shown: list.isVisibleOnBoard,
      active: state.tasks.filter((task) => task.listId === list.id && isActiveOccurrence(task)).sort(bySortOrder).map((task) => ({
        id: task.id, title: task.title, details: task.details, color: task.color, dueDate: task.dueDate, dueTime: task.dueTime,
        steps: state.subtasks.filter((step) => step.taskId === task.id).sort(bySortOrder).map((step) => [step.id, step.title, step.dueDate, step.isCompleted]),
      })),
      done: state.tasks.filter((task) => task.listId === list.id && task.isCompleted).map((task) => task.id).sort(),
    })),
    rules: [...rules.values()].map((rule) => [rule.id, rule.frequency, rule.intervalCount, rule.paused]).sort(),
    paused: state.pausedRoutines.map((routine) => routine.id).sort(),
  };
}

function seeded(seed: number) {
  let value = seed;
  return () => {
    value = (value * 1_664_525 + 1_013_904_223) % 4_294_967_296;
    return value / 4_294_967_296;
  };
}

describe("undo", () => {
  it("steps back through a mix of changes, newest first", () => {
    const { actions, state, undoLast } = board();
    const steps = [visible(state())];
    const change = (run: () => void) => { run(); steps.push(visible(state())); };
    change(() => actions.setCompleted("demo-task-capture-tray", true));
    change(() => actions.setCompleted("demo-task-details-panel", true));
    change(() => actions.placeTask("demo-task-daily-planning", "demo-list-next"));
    change(() => actions.deleteTask("demo-task-daily-planning", "routine"));
    change(() => { actions.createList("Errands", "teal"); });
    while (steps.length > 1) {
      expect(visible(state())).toEqual(steps.pop());
      expect(undoLast()).toBe(true);
    }
    expect(visible(state())).toEqual(steps[0]);
    expect(undoLast()).toBe(false);
  });

  it.each([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])("returns the original board after 60 random changes (run %i)", (seed) => {
    const random = seeded(seed);
    const { actions, state, undoLast } = board();
    const before = visible(state());
    const pick = <T,>(items: T[]) => items[Math.floor(random() * items.length)];
    const active = () => state().tasks.filter((task) => isActiveOccurrence(task));
    const lists = () => state().lists.filter((list) => !list.archivedAt);
    const moves: Array<() => void> = [
      () => { const task = pick(active()); if (task) actions.setCompleted(task.id, true); },
      () => { const task = pick(state().tasks.filter((item) => item.isCompleted)); if (task) actions.setCompleted(task.id, false); },
      () => { const task = pick(active()); if (task) actions.updateTask(task.id, { title: `Title ${random()}` }); },
      () => { const task = pick(active()); if (task) actions.updateTask(task.id, { dueDate: pick(["2027-01-04", "2027-02-01", null]) }); },
      () => { const task = pick(active()); if (task) actions.placeTask(task.id, pick(lists()).id); },
      () => {
        const list = pick(lists());
        const ids = active().filter((task) => task.listId === list.id).sort(bySortOrder).map((task) => task.id);
        actions.saveTaskOrder(list.id, ids.reverse());
      },
      () => { const task = pick(active()); if (task) actions.deleteTask(task.id, pick<DeleteScope>(["task", "routine"])); },
      () => { const task = pick(active()); if (task) actions.duplicateTask(task.id); },
      () => { const task = pick(active()); if (task) actions.addSubtask(task.id, "Step"); },
      () => { const step = pick(state().subtasks); if (step) actions.updateSubtask(step.id, { isCompleted: !step.isCompleted }); },
      () => { const step = pick(state().subtasks); if (step) actions.updateSubtask(step.id, { dueDate: pick(["2027-03-01", null]) }); },
      () => { const step = pick(state().subtasks); if (step) actions.deleteSubtask(step.id); },
      () => { const task = pick(active()); if (task) actions.setRepeating(task.id, random() > 0.5); },
      () => { const rule = pick(state().recurrenceRules); if (rule) actions.updateRepeat(rule.id, { intervalCount: 1 + Math.floor(random() * 5) }); },
      () => { const rule = pick(state().recurrenceRules); if (rule) actions.updateRepeat(rule.id, { paused: true }); },
      () => { const routine = pick(state().pausedRoutines); if (routine) actions.setPaused(routine.id, false); },
      () => { actions.createList("New", "mint"); },
      () => { if (lists().length > 2) actions.deleteList(pick(lists())); },
      () => actions.moveList(pick(lists()).id, random() > 0.5 ? 1 : -1),
      () => actions.updateList(pick(lists()).id, { name: `List ${random()}` }, { title: "List updated" }),
      () => actions.clearCompleted(pick(lists()).id),
    ];
    for (let step = 0; step < 60; step += 1) pick(moves)();
    expect(visible(state())).not.toEqual(before);
    while (undoLast());
    expect(visible(state())).toEqual(before);
  });
});

describe("changes", () => {
  it("keeps every completion when tasks are checked off in quick succession", () => {
    const { actions, state } = board();
    const ids = state().tasks.filter((task) => isActiveOccurrence(task)).slice(0, 5).map((task) => task.id);
    ids.forEach((id) => actions.setCompleted(id, true));
    expect(state().tasks.filter((task) => ids.includes(task.id)).every((task) => task.isCompleted)).toBe(true);
  });

  it("gives a new subtask its task's date and leaves the task alone", () => {
    const { actions, state } = board();
    const before = state().tasks.find((task) => task.id === "demo-task-capture-tray")!;
    actions.addSubtask(before.id, "Another step");
    expect(state().subtasks.at(-1)).toMatchObject({ title: "Another step", dueDate: before.dueDate });
    expect(state().tasks.find((task) => task.id === before.id)).toEqual(before);
  });

  it("drops a task exactly where it was placed in another list", () => {
    const { actions, state } = board();
    const target = () => state().tasks.filter((task) => task.listId === "demo-list-next" && isActiveOccurrence(task)).sort(bySortOrder).map((task) => task.id);
    const ids = target();
    const wanted = [ids[0], "demo-task-capture-tray", ...ids.slice(1)];
    actions.placeTask("demo-task-capture-tray", "demo-list-next", wanted);
    expect(target()).toEqual(wanted);
  });

  it("keeps a task and its date when its repeat is turned off", () => {
    const { actions, state } = board();
    const before = state().tasks.find((task) => task.id === "demo-task-daily-planning")!;
    actions.setRepeating(before.id, false);
    expect(state().recurrenceRules).toHaveLength(0);
    expect(state().tasks.find((task) => task.id === before.id)).toMatchObject({ title: before.title, dueDate: before.dueDate, isCompleted: false });
  });

  it("moves a paused repeat out of the list and brings it back on resume", () => {
    const { actions, state } = board();
    const rule = state().recurrenceRules[0];
    const onBoard = () => state().tasks.some((task) => task.id === "demo-task-daily-planning");
    actions.updateRepeat(rule.id, { paused: true });
    expect([onBoard(), state().pausedRoutines.map((item) => item.title)]).toEqual([false, ["Daily planning pass"]]);
    actions.setPaused(rule.id, false);
    expect([onBoard(), state().pausedRoutines.length]).toEqual([true, 0]);
  });

  it("does nothing, and records nothing, when an edit changes nothing", () => {
    const { actions, state, undoTitles } = board();
    const task = state().tasks[0];
    actions.updateTask(task.id, { title: task.title, details: task.details });
    actions.saveTaskOrder("demo-list-next", state().tasks.filter((item) => item.listId === "demo-list-next" && isActiveOccurrence(item)).sort(bySortOrder).map((item) => item.id));
    expect(undoTitles()).toEqual([]);
  });
});
