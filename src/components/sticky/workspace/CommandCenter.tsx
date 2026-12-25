"use client";

import { useDialogFocus } from "@/components/sticky/useDialogFocus";
import type { CommandItem } from "./types";
import { springs } from "@/components/sticky/motion";
import { motion } from "framer-motion";
import { CalendarDays, ChevronRight, Command as CommandIcon, Layers3, Monitor, Search, X } from "lucide-react";
import { useRef, useState } from "react";

/** Lists actions, lists and tasks for a query; it owns the query and highlight. */
export function CommandCenter({ commands, onClose }: { commands: CommandItem[]; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const dialogRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  useDialogFocus(dialogRef, true, onClose, inputRef);

  const search = query.trim().toLowerCase();
  const items = commands
    .filter((item) => !search || `${item.title} ${item.detail} ${item.keywords}`.toLowerCase().includes(search))
    .slice(0, 10);
  const selectedIndex = items.length ? Math.min(index, items.length - 1) : -1;

  function onRun(item: CommandItem) {
    onClose();
    item.run();
  }

  const selectedItem = selectedIndex >= 0 ? items[selectedIndex] : null;
  const listboxId = "sticky-command-results";
  const selectedOptionId = selectedItem ? `sticky-command-option-${selectedIndex}` : undefined;

  function iconFor(item: CommandItem) {
    if (item.kind === "list") {
      return <Layers3 size={17} />;
    }

    if (item.kind === "task") {
      return <CalendarDays size={17} />;
    }

    if (item.kind === "preference") {
      return <Monitor size={17} />;
    }

    return <CommandIcon size={17} />;
  }

  return (
    <div className="dialog-backdrop" role="presentation">
      <motion.div
        ref={dialogRef}
        id="sticky-command-dialog"
        className="sticky-dialog command-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Command center"
        initial={{ opacity: 0, y: 20, scale: 0.96 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 12, scale: 0.97 }}
        transition={springs.paper}
      >
        <div className="command-head">
          <div>
            <p className="eyebrow">Command center</p>
            <h3>Move fast</h3>
          </div>
          <button className="icon-chip" type="button" onClick={onClose} aria-label="Close command center">
            <X size={18} />
          </button>
        </div>

        <label className="command-search">
          <Search size={17} />
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setIndex(0);
            }}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                setIndex(Math.min(selectedIndex + 1, Math.max(items.length - 1, 0)));
              }

              if (event.key === "ArrowUp") {
                event.preventDefault();
                setIndex(Math.max(selectedIndex - 1, 0));
              }

              if (event.key === "Enter" && selectedItem) {
                event.preventDefault();
                onRun(selectedItem);
              }
            }}
            type="search"
            placeholder="Search tasks, lists, or actions"
            aria-label="Search commands"
            role="combobox"
            aria-expanded="true"
            aria-controls={listboxId}
            aria-activedescendant={selectedOptionId}
            aria-autocomplete="list"
          />
          <kbd className="command-kbd" aria-hidden="true">Esc</kbd>
        </label>

        <div id={listboxId} className="command-list" role="listbox" aria-label="Command results">
          {items.length ? (
            items.map((item, index) => (
              <motion.button
                key={item.id}
                id={`sticky-command-option-${index}`}
                className={`command-item ${index === selectedIndex ? "active" : ""}`}
                type="button"
                role="option"
                aria-selected={index === selectedIndex}
                onMouseEnter={() => setIndex(index)}
                onClick={() => onRun(item)}
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ ...springs.snappy, delay: Math.min(index * 0.022, 0.2) }}
              >
                {index === selectedIndex ? (
                  <motion.span
                    className="command-active-pill"
                    layoutId="command-active-pill"
                    transition={springs.snappy}
                    aria-hidden="true"
                  />
                ) : null}
                <span className={`command-item-icon ${item.color ? `color-${item.color}` : ""}`}>
                  {iconFor(item)}
                </span>
                <span className="command-item-copy">
                  <strong>{item.title}</strong>
                  <small>{item.detail}</small>
                </span>
                <ChevronRight size={16} />
              </motion.button>
            ))
          ) : (
            <div className="command-empty">
              <Search size={19} />
              <strong>No command found</strong>
            </div>
          )}
        </div>
      </motion.div>
    </div>
  );
}
