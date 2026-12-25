"use client";

import { HighlightText } from "./HighlightText";
import { PLATE_VISIBLE_LIMITS, type PlateTaskGroup, visualVariant } from "@/lib/sticky/workspace-helpers";
import { Check, ChevronDown, ChevronRight } from "lucide-react";
import { useState } from "react";

export function PlateTaskGroups({
  groups,
  searchQuery,
  selectedTaskId,
  onOpenTask,
  onCompleteTask,
}: {
  groups: PlateTaskGroup[];
  searchQuery: string;
  selectedTaskId: string | null;
  onOpenTask: (taskId: string) => void;
  onCompleteTask: (taskId: string) => void;
}) {
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const toggle = (name: string) => setExpanded((current) => {
    const next = new Set(current);
    if (!next.delete(name)) next.add(name);
    return next;
  });

  return (
    <div className="plate-groups" role="list">
      {groups.map((group) => {
        const limit = PLATE_VISIBLE_LIMITS[group.name] ?? group.tasks.length;
        const isExpanded = expanded.has(group.name);
        const visibleLimit = isExpanded ? group.tasks.length : limit;
        const hiddenCount = Math.max(0, group.tasks.length - limit);
        const visibleTasks = group.tasks.slice(0, visibleLimit);
        const collapsed = visibleLimit === 0;

        return (
          <section
            key={group.name}
            className={`plate-group color-${group.color}${collapsed ? " collapsed" : ""}`}
            data-paper-variant={visualVariant(group.name, 3)}
            role="listitem"
            >
              <header className="plate-group-title">
                {collapsed ? <ChevronRight size={16} aria-hidden="true" /> : <ChevronDown size={16} aria-hidden="true" />}
                <span>
                  <HighlightText text={group.name} query={searchQuery} />
                </span>
              </header>
            {visibleTasks.length ? (
              <div className="plate-group-tasks">
                {visibleTasks.map((task) => (
                  <article
                    key={task.id}
                    className={`plate-task-row color-${task.color}${task.id === selectedTaskId ? " selected" : ""}`}
                    data-task-id={task.id}
                    data-paper-variant={visualVariant(task.id, 3)}
                  >
                    <button
                      className="task-check"
                      type="button"
                      onClick={() => onCompleteTask(task.id)}
                      aria-label={`Complete ${task.title}`}
                    >
                      <Check size={16} />
                    </button>
                    <button className="plate-task-title" type="button" onClick={() => onOpenTask(task.id)}>
                      <HighlightText text={task.title} query={searchQuery} />
                    </button>
                  </article>
                ))}
              </div>
            ) : null}
            {hiddenCount ? (
              <button
                className="plate-show-more"
                type="button"
                aria-expanded={isExpanded}
                aria-label={isExpanded ? `Show fewer tasks in ${group.name}` : `Show ${hiddenCount} more in ${group.name}`}
                onClick={() => toggle(group.name)}
              >
                {isExpanded ? "Show less" : `Show ${hiddenCount} more`}
              </button>
            ) : null}
          </section>
        );
      })}
    </div>
  );
}
