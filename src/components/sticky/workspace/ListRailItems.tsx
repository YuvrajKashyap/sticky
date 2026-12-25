"use client";

import { HighlightText } from "./HighlightText";
import { useSortableStyle } from "./dragScale";
import { springs } from "@/components/sticky/motion";
import { plural } from "@/lib/sticky/workspace-helpers";
import type { StickyList } from "@/types/sticky";
import { useSortable } from "@dnd-kit/sortable";
import { motion } from "framer-motion";
import { Archive, ChevronDown, ChevronUp, GripVertical, Pencil, Trash2, Undo2 } from "lucide-react";

export function SortableListItem({
  list,
  active,
  stats,
  searchQuery,
  canMoveUp,
  canMoveDown,
  onToggleBoardVisibility,
  onSelect,
  onRename,
  onArchive,
  onMoveUp,
  onMoveDown,
  onDelete,
}: {
  list: StickyList;
  active: boolean;
  stats: { active: number; completed: number };
  searchQuery: string;
  canMoveUp: boolean;
  canMoveDown: boolean;
  onToggleBoardVisibility: () => void;
  onSelect: () => void;
  onRename: () => void;
  onArchive: () => void;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onDelete: () => void;
}) {
  const { attributes, isDragging, listeners, setNodeRef, transform, transition } = useSortable({ id: list.id, data: { type: "list", label: `list ${list.name}` } });
  const style = useSortableStyle({ transform, transition });
  const listTabLabel = [
    `Open list ${list.name}`,
    `${stats.active} active ${plural(stats.active, "task")}`,
    `${stats.completed} completed ${plural(stats.completed, "task")}`,
    list.isVisibleOnBoard ? "shown on All tasks" : "hidden from All tasks",
    active ? "current list" : null,
  ]
    .filter(Boolean)
    .join(", ");

  return (
    <div ref={setNodeRef} style={style} className={`list-tab-wrap ${isDragging ? "dragging" : ""}`}>
      <div className={`list-tab-row color-${list.color}`}>
        <label
          className="list-board-toggle"
          title={list.isVisibleOnBoard ? "Shown on All tasks" : "Hidden from All tasks"}
        >
          <input
            type="checkbox"
            checked={list.isVisibleOnBoard}
            onChange={onToggleBoardVisibility}
            aria-label={
              list.isVisibleOnBoard
                ? `Hide ${list.name} from All tasks`
                : `Show ${list.name} on All tasks`
            }
          />
          <span aria-hidden="true" />
        </label>
        <button
          className={`list-tab color-${list.color}${active ? " active" : ""}${
            list.isVisibleOnBoard ? "" : " hidden-on-board"
          }`}
          type="button"
          onClick={onSelect}
          aria-label={listTabLabel}
        >
          {active ? (
            <motion.span
              className="list-tab-active-glow"
              layoutId="list-tab-active-glow"
              transition={springs.snappy}
              aria-hidden="true"
            />
          ) : null}
          <span
            className="drag-handle"
            {...attributes}
            {...listeners}
            aria-label={`Drag list named ${list.name}`}
          >
            <GripVertical size={15} />
          </span>
          <span className="list-tab-dot" aria-hidden="true" />
          <span className="list-tab-name">
            <HighlightText text={list.name} query={searchQuery} />
          </span>
          <span className="list-tab-counts" title={`${stats.active} active, ${stats.completed} completed`}>{stats.active}</span>
        </button>
      </div>
      <div className="list-tab-actions">
        <button
          type="button"
          onClick={onMoveUp}
          disabled={!canMoveUp}
          aria-label={`Move list named ${list.name} up`}
        >
          <ChevronUp size={14} />
        </button>
        <button
          type="button"
          onClick={onMoveDown}
          disabled={!canMoveDown}
          aria-label={`Move list named ${list.name} down`}
        >
          <ChevronDown size={14} />
        </button>
        <button type="button" onClick={onRename} aria-label={`Rename ${list.name}`}>
          <Pencil size={14} />
        </button>
        <button type="button" onClick={onArchive} aria-label={`Archive ${list.name}`}>
          <Archive size={14} />
        </button>
        <button type="button" onClick={onDelete} aria-label={`Delete ${list.name}`}>
          <Trash2 size={14} />
        </button>
      </div>
    </div>
  );
}

export function ArchivedListItem({
  list,
  stats,
  searchQuery,
  onRestore,
  onDelete,
}: {
  list: StickyList;
  stats: { active: number; completed: number };
  searchQuery: string;
  onRestore: () => void;
  onDelete: () => void;
}) {
  return (
    <div className={`archived-list-item color-${list.color}`}>
      <Archive size={15} aria-hidden="true" />
      <span className="archived-list-name">
        <HighlightText text={list.name} query={searchQuery} />
      </span>
      <span className="archived-list-counts" title={`${stats.active} active, ${stats.completed} completed`}>{stats.active}</span>
      <button type="button" onClick={onRestore} aria-label={`Restore archived list ${list.name}`}>
        <Undo2 size={14} />
      </button>
      <button type="button" onClick={onDelete} aria-label={`Delete archived list ${list.name}`}>
        <Trash2 size={14} />
      </button>
    </div>
  );
}
