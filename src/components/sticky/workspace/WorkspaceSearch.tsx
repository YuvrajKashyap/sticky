"use client";

import type * as React from "react";
import { HighlightText } from "./HighlightText";
import type { SearchResultItem } from "./types";
import { plural } from "@/lib/sticky/workspace-helpers";
import { ChevronDown, ChevronRight, ChevronUp, Layers3, Search, X } from "lucide-react";
import { useEffect, useState } from "react";

export function WorkspaceSearch({ text, query, results, matchCount, focused, inputRef, onTextChange, onFocusedChange, onReveal }: {
  text: string;
  query: string;
  results: SearchResultItem[];
  matchCount: number;
  focused: boolean;
  inputRef: React.RefObject<HTMLInputElement | null>;
  onTextChange: (text: string) => void;
  onFocusedChange: (focused: boolean) => void;
  onReveal: (result: SearchResultItem, openTask: boolean) => void;
}) {
  // The highlighted result belongs to one query; a new query starts over.
  const [position, setPosition] = useState({ query: "", index: -1 });
  const resultIndex = position.query === query ? position.index : -1;
  const setResultIndex = (index: number) => setPosition({ query, index });
  const expanded = focused || Boolean(query);
  const summary = matchCount ? `${matchCount} ${plural(matchCount, "match", "matches")}` : "No matches";

  useEffect(() => {
    if (!focused) return;
    const timer = window.setTimeout(() => inputRef.current?.focus({ preventScroll: true }), 0);
    return () => window.clearTimeout(timer);
  }, [focused, inputRef]);

  function cycle(direction: 1 | -1) {
    if (!results.length) return;
    const next = resultIndex < 0
      ? direction === 1 ? 0 : results.length - 1
      : (resultIndex + direction + results.length) % results.length;
    setResultIndex(next);
    onReveal(results[next], false);
    window.setTimeout(() => {
      document.querySelectorAll<HTMLElement>(".search-result-row")[next]?.scrollIntoView({ block: "nearest" });
    }, 0);
  }

  return (
    <div
      className="workspace-find-anchor"
      onFocusCapture={() => onFocusedChange(true)}
      onBlurCapture={(event) => {
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) {
          onFocusedChange(false);
        }
      }}
    >
      <div className={`search-control workspace-find-control${expanded ? " expanded" : ""}`}>
        <button
          className="workspace-find-trigger"
          type="button"
          aria-label="Open workspace search"
          onClick={() => onFocusedChange(true)}
        >
          <Search size={17} />
        </button>
        <input
          ref={inputRef}
          value={text}
          onChange={(event) => onTextChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              if (text) {
                onTextChange("");
              } else {
                event.currentTarget.blur();
              }
              return;
            }
            if (event.key === "Enter") {
              event.preventDefault();
              cycle(event.shiftKey ? -1 : 1);
              return;
            }
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              cycle(event.key === "ArrowDown" ? 1 : -1);
            }
          }}
          type="search"
          placeholder="Find in workspace"
          aria-label="Find in workspace"
        />
        {expanded && text ? (
          <button
            className="workspace-find-clear"
            type="button"
            aria-label="Clear workspace search"
            onClick={() => {
              onTextChange("");
              inputRef.current?.focus();
            }}
          >
            <X size={14} />
          </button>
        ) : null}
        {expanded && query ? (
          <span
            className={`search-match-count${query && !matchCount ? " empty" : ""}`}
            aria-live="polite"
          >
            {summary}
          </span>
        ) : null}
      </div>
      {focused && query ? (
        <div className="search-results-panel" role="region" aria-label="Search results">
          <header className="search-results-head">
            <span className="search-results-count" aria-live="polite">
              {results.length
                ? `${resultIndex >= 0 ? `${resultIndex + 1} / ` : ""}${
                    results.length
                  } ${plural(results.length, "result")}`
                : "No results"}
            </span>
            <div className="search-results-cycle">
              <button
                type="button"
                aria-label="Previous search result"
                disabled={!results.length}
                onClick={() => cycle(-1)}
              >
                <ChevronUp size={15} />
              </button>
              <button
                type="button"
                aria-label="Next search result"
                disabled={!results.length}
                onClick={() => cycle(1)}
              >
                <ChevronDown size={15} />
              </button>
            </div>
          </header>
          {results.length ? (
            <ul className="search-results-list">
              {results.map((result, index) => (
                <li key={result.key}>
                  <button
                    type="button"
                    className={`search-result-row color-${result.color}${
                      index === resultIndex ? " active" : ""
                    }${result.isCompleted ? " done" : ""}`}
                    onClick={() => {
                      setResultIndex(index);
                      onReveal(result, result.kind === "task");
                    }}
                  >
                    <i aria-hidden="true" />
                    <span className="search-result-main">
                      <span className="search-result-title">
                        <HighlightText text={result.title} query={query} />
                      </span>
                      <span className="search-result-detail">{result.detail}</span>
                    </span>
                    {result.kind === "list" ? (
                      <Layers3 size={14} aria-hidden="true" />
                    ) : (
                      <ChevronRight size={14} aria-hidden="true" />
                    )}
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="search-results-empty">
              Nothing matches &ldquo;{text.trim()}&rdquo; yet.
            </p>
          )}
        </div>
      ) : null}
    </div>
  );
}
