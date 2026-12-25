"use client";

import { ArchivedListItem, SortableListItem } from "./ListRailItems";
import type { BoardModel } from "./useBoardModel";
import { AnimatedNumber } from "@/components/sticky/motion";
import type { StickyList } from "@/types/sticky";
import { SortableContext, rectSortingStrategy } from "@dnd-kit/sortable";
import { Check, Menu, Plus } from "lucide-react";
import { memo } from "react";

export type ListRailHandlers = {
  toggleRail: () => void;
  startNewTask: () => void;
  showAllTasks: () => void;
  createList: () => void;
  switchList: (listId: string) => void;
  renameList: (listId: string) => void;
  toggleListVisibility: (listId: string) => void;
  archiveList: (listId: string) => void;
  restoreArchivedList: (listId: string) => void;
  moveListInOrder: (listId: string, direction: -1 | 1) => void;
  requestDeleteList: (listId: string) => void;
};

const NO_STATS = { active: 0, completed: 0 };

export const ListRail = memo(function ListRail({ lists, archivedLists, listStats, activeListId, allTasksActive, allTasksCount, searchQuery, collapsed, handlers }: {
  lists: StickyList[];
  archivedLists: StickyList[];
  listStats: BoardModel["listStats"];
  activeListId: string | null;
  allTasksActive: boolean;
  allTasksCount: number;
  searchQuery: string;
  collapsed: boolean;
  handlers: ListRailHandlers;
}) {
  return (
    <aside className="list-rail" aria-label="Sticky lists">
      <div className="brand-block">
        <button
          className="rail-menu-button"
          type="button"
          onClick={handlers.toggleRail}
          aria-label={collapsed ? "Expand list sidebar" : "Collapse list sidebar"}
          aria-expanded={!collapsed}
        >
          <Menu size={20} />
        </button>
        <div className="brand-symbol" aria-hidden="true">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/brand/sticky-192.png" width={30} height={30} alt="" style={{ display: "block", borderRadius: 6 }} />
        </div>
        <h1>Sticky</h1>
      </div>

      <button className="new-list-button" type="button" onClick={handlers.startNewTask} aria-label="Create task">
        <Plus size={20} />
        <span>Create</span>
      </button>

      <nav className="rail-primary-nav" aria-label="Task shortcuts">
        <button
          type="button"
          className={allTasksActive ? "active" : ""}
          onClick={handlers.showAllTasks}
          aria-label={`Show all tasks, ${allTasksCount} active tasks`}
        >
          <Check size={16} />
          <span>All tasks</span>
          <AnimatedNumber value={allTasksCount} className="rail-count" />
        </button>
      </nav>

      <div className="rail-section-heading">
        <span>Lists</span>
        <button type="button" onClick={handlers.createList} aria-label="New list"><Plus size={16} /></button>
      </div>

      <SortableContext items={lists.map((list) => list.id)} strategy={rectSortingStrategy}>
        <nav className="list-stack">
          {lists.map((list, index) => (
            <SortableListItem
              key={list.id}
              list={list}
              active={list.id === activeListId}
              stats={listStats.get(list.id) ?? NO_STATS}
              searchQuery={searchQuery}
              canMoveUp={index > 0}
              canMoveDown={index < lists.length - 1}
              onToggleBoardVisibility={() => handlers.toggleListVisibility(list.id)}
              onSelect={() => handlers.switchList(list.id)}
              onRename={() => handlers.renameList(list.id)}
              onArchive={() => handlers.archiveList(list.id)}
              onMoveUp={() => handlers.moveListInOrder(list.id, -1)}
              onMoveDown={() => handlers.moveListInOrder(list.id, 1)}
              onDelete={() => handlers.requestDeleteList(list.id)}
            />
          ))}
        </nav>
      </SortableContext>

      {archivedLists.length ? (
        <>
          <div className="rail-section-heading archived-heading">
            <span>Archived</span>
            <strong>{archivedLists.length}</strong>
          </div>
          <nav className="archived-list-stack" aria-label="Archived lists">
            {archivedLists.map((list) => (
              <ArchivedListItem
                key={list.id}
                list={list}
                stats={listStats.get(list.id) ?? NO_STATS}
                searchQuery={searchQuery}
                onRestore={() => handlers.restoreArchivedList(list.id)}
                onDelete={() => handlers.requestDeleteList(list.id)}
              />
            ))}
          </nav>
        </>
      ) : null}

      <button className="rail-add-list-button" type="button" onClick={handlers.createList} aria-label="Add list">
        <Plus size={18} />
        Add list
      </button>
    </aside>
  );
});
