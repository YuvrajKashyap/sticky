"use client";

 

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { WorkspaceRecords } from "@sticky/data";
import { createStickyPlatformClient, type StickyPlatformClient } from "@/lib/sticky/api-client";
import { isRetryableRequestError } from "@/lib/sticky/api-request";
import { mapWorkspaceRecords } from "@/lib/sticky/mappers";
import { userFacingStickySaveMessage } from "@/lib/sticky/messages";
import { createId, normalizeWorkspaceForInitialLoad, nowIso } from "@/lib/sticky/workspace-helpers";
import { WorkspacePersistence, type StalledSave } from "@/lib/sticky/workspace-persistence";
import type { AppMode, StickyLaunchIntent, StickyWorkspaceData } from "@/types/sticky";
import { hasUnsavedDrafts } from "./useDraft";
import type { SaveState } from "./types";
import type { useToasts } from "./useToasts";

const DEMO_STORAGE_KEY = "sticky.demo.workspace.v2";

type Update = (current: StickyWorkspaceData) => StickyWorkspaceData;
type Save = (client: StickyPlatformClient) => unknown;

export type WorkspaceChange = {
  /** Shown when the change cannot be saved: "<label> did not save". */
  label: string;
  update: Update;
  save: Save;
  /** Repeated quick changes with the same key are sent as one save. */
  burst?: { key: string; delayMs: number };
  /** Offered when the change is refused, for example to get typed text back. */
  recover?: { actionLabel: string; run: () => void };
  undo?: {
    title: string;
    body?: string;
    /** Show the Undo message now. Quiet edits stay reachable with Ctrl+Z. */
    announce?: boolean;
    update: Update;
    save: Save;
    after?: () => void;
  };
};

export type WorkspaceStore = ReturnType<typeof useWorkspaceStore>;

function failedResult(value: unknown): string | null {
  for (const result of Array.isArray(value) ? value : [value]) {
    const error = (result as { error?: { message?: string } | null } | null)?.error;
    if (error?.message) return error.message;
  }
  return null;
}

/** Keeps references that did not change, so untouched lists do not re-render. */
function reuseUnchanged(previous: StickyWorkspaceData, next: StickyWorkspaceData): StickyWorkspaceData {
  const result = { ...next } as Record<string, unknown>;
  for (const [key, value] of Object.entries(next)) {
    const before = previous[key as keyof StickyWorkspaceData] as unknown;
    if (Array.isArray(value) && Array.isArray(before) && value.length === before.length && value.every((row, index) => row === before[index])) {
      result[key] = before;
    }
  }
  return result as StickyWorkspaceData;
}

export function useWorkspaceStore({
  initialData,
  initialLaunchIntent,
  mode,
  toasts,
}: {
  initialData: StickyWorkspaceData;
  initialLaunchIntent?: StickyLaunchIntent;
  mode: AppMode;
  toasts: ReturnType<typeof useToasts>;
}) {
  const { pushToast, recordUndo, forgetUndo } = toasts;
  const [workspace, setWorkspaceState] = useState(() => normalizeWorkspaceForInitialLoad(initialData, initialLaunchIntent));
  const [demoReady, setDemoReady] = useState(mode !== "demo");
  const [stalled, setStalled] = useState<StalledSave | null>(null);
  const [saveState, setSaveState] = useState<SaveState>({
    pending: 0,
    lastSavedAt: mode === "demo" ? nowIso() : null,
    error: null,
  });
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const workspaceRef = useRef(workspace);
  const requestedHistoryRef = useRef(new Set(initialData.history?.loadedListIds ?? []));
  const reconcileRef = useRef<() => Promise<boolean>>(async () => false);
  const client = useMemo(() => (mode === "supabase" ? createStickyPlatformClient() : null), [mode]);

  const setWorkspace = useCallback((update: StickyWorkspaceData | Update) => {
    const current = workspaceRef.current;
    const next = typeof update === "function" ? update(current) : update;
    if (next === current) return;
    workspaceRef.current = reuseUnchanged(current, next);
    setWorkspaceState(workspaceRef.current);
  }, []);
  const getWorkspace = useCallback(() => workspaceRef.current, []);
  const [persistence] = useState(() => new WorkspacePersistence(getWorkspace, setWorkspace, {
    isRetryable: isRetryableRequestError,
    onStall: setStalled,
  }));
  const reconcile = useCallback(() => reconcileRef.current(), []);

  useEffect(() => {
    if (mode !== "supabase" || !client) return;
    const platform = client;
    let disposed = false;
    let refreshing = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let channel: ReturnType<typeof platform.realtime.channel> | null = null;
    persistence.setActive(true);

    async function reconcileWorkspace() {
      if (disposed || persistence.busy || refreshing) return false;
      refreshing = true;
      try {
        const applied = await persistence.refresh(async () => {
          const query = new URLSearchParams({ completedListIds: [...requestedHistoryRef.current].join(",") });
          const snapshot = mapWorkspaceRecords(await platform.request<WorkspaceRecords>(`/api/v1/workspace/board?${query}`));
          return {
            user: initialData.user,
            ...snapshot,
            // List selection is navigation local to this tab. Normal launches
            // must keep opening All tasks, even if another tab selected a list.
            userState: { ...snapshot.userState, selectedListId: workspaceRef.current.userState.selectedListId },
          };
        });
        if (applied && !disposed) setHistoryError(null);
        return applied;
      } catch (error) {
        if (!disposed) setHistoryError("Could not refresh tasks. Retry when your connection is back.");
        console.warn("Sticky workspace reconciliation failed", error);
        return false;
      } finally {
        refreshing = false;
      }
    }
    reconcileRef.current = reconcileWorkspace;
    function requestReconciliation() {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => { void reconcileWorkspace(); }, 150);
    }
    async function connectRealtime() {
      try {
        await platform.authenticateRealtime();
        if (disposed) return;
        channel = platform.realtime
          .channel(`sticky:${initialData.user.id}`, { config: { private: true } })
          .on("broadcast", { event: "*" }, requestReconciliation)
          .subscribe((status) => {
            if (status === "SUBSCRIBED") requestReconciliation();
          });
      } catch (error) {
        console.warn("Sticky realtime connection failed", error);
        requestReconciliation();
      }
    }
    function reconcileVisibleWorkspace() {
      if (document.visibilityState === "visible") requestReconciliation();
    }
    window.addEventListener("focus", reconcileVisibleWorkspace);
    window.addEventListener("online", requestReconciliation);
    document.addEventListener("visibilitychange", reconcileVisibleWorkspace);
    void connectRealtime();
    const rolloverTimer = window.setInterval(reconcileVisibleWorkspace, 60_000);
    return () => {
      window.clearInterval(rolloverTimer);
      disposed = true;
      persistence.setActive(false);
      reconcileRef.current = async () => false;
      if (timer) clearTimeout(timer);
      window.removeEventListener("focus", reconcileVisibleWorkspace);
      window.removeEventListener("online", requestReconciliation);
      document.removeEventListener("visibilitychange", reconcileVisibleWorkspace);
      if (channel) void platform.realtime.removeChannel(channel);
    };
  }, [client, initialData.user, mode, persistence]);

  // Saving picks up by itself as soon as the connection returns.
  useEffect(() => {
    if (!stalled) return;
    window.addEventListener("online", stalled.retry);
    return () => window.removeEventListener("online", stalled.retry);
  }, [stalled]);

  useEffect(() => {
    function warnBeforeLeaving(event: BeforeUnloadEvent) {
      if (hasUnsavedDrafts() || (mode === "supabase" && persistence.busy)) event.preventDefault();
    }
    window.addEventListener("beforeunload", warnBeforeLeaving);
    return () => window.removeEventListener("beforeunload", warnBeforeLeaving);
  }, [mode, persistence]);

  useEffect(() => {
    if (mode !== "demo") return;
    const stored = window.localStorage.getItem(DEMO_STORAGE_KEY);
    if (stored) {
      try {
        const data = { ...initialData, ...(JSON.parse(stored) as StickyWorkspaceData) };
        setWorkspace(normalizeWorkspaceForInitialLoad(data, initialLaunchIntent));
      } catch {
        window.localStorage.removeItem(DEMO_STORAGE_KEY);
      }
    }
     
    setDemoReady(true);
  }, [initialData, initialLaunchIntent, mode, setWorkspace]);

  useEffect(() => {
    if (mode !== "demo" || !demoReady) return;
    window.localStorage.setItem(DEMO_STORAGE_KEY, JSON.stringify(workspace));
     
    setSaveState((current) => ({ ...current, lastSavedAt: nowIso(), error: null }));
  }, [demoReady, mode, workspace]);

  const persist = useCallback(async (
    label: string,
    save: Save,
    before: StickyWorkspaceData,
    burst?: WorkspaceChange["burst"],
    recover?: WorkspaceChange["recover"],
  ) => {
    if (mode !== "supabase") return true;
    setSaveState((current) => ({ ...current, pending: current.pending + 1 }));
    let saveError: string | null = null;
    try {
      await persistence.save(before, async (saveId) => {
        if (!client) throw new Error("Sticky is not connected in this environment.");
        const failure = failedResult(await client.withKeys(saveId, async () => save(client)));
        if (failure) throw new Error(failure);
      }, burst);
    } catch (error) {
      saveError = userFacingStickySaveMessage(error instanceof Error ? error.message : null);
      pushToast({ title: `${label} did not save`, body: saveError, actionLabel: recover?.actionLabel, onAction: recover?.run });
    }
    setSaveState((current) => ({
      pending: Math.max(0, current.pending - 1),
      lastSavedAt: saveError ? current.lastSavedAt : nowIso(),
      error: saveError ?? current.error,
    }));
    if (!persistence.busy) {
      void reconcileRef.current().then((refreshed) => {
        if (refreshed) setSaveState((current) => ({ ...current, error: null }));
      });
    }
    return !saveError;
  }, [client, mode, persistence, pushToast]);

  /**
   * The one way to change the workspace: show it now, save it in order, and
   * remember how to take back exactly this change. Resolves to false when the
   * change was refused and has been removed again.
   */
  const commit = useCallback(function run(change: WorkspaceChange): Promise<boolean> {
    const before = workspaceRef.current;
    setWorkspace(change.update);
    if (workspaceRef.current === before) return Promise.resolve(true);
    const saved = persist(change.label, change.save, before, change.burst, change.recover);
    const { undo } = change;
    if (undo) {
      const id = createId();
      recordUndo({
        id,
        title: undo.title,
        body: undo.body,
        run: () => {
          void run({
            label: `Undo (${undo.title.toLowerCase()})`,
            update: undo.update,
            // Nothing reached the server if the change itself was refused.
            save: async (platform) => ((await saved) ? undo.save(platform) : null),
          });
          undo.after?.();
        },
      }, undo.announce ?? false);
      void saved.then((ok) => { if (!ok) forgetUndo(id); });
    }
    return saved;
  }, [forgetUndo, persist, recordUndo, setWorkspace]);

  const ensureHistory = useCallback(async (ids: string[]) => {
    if (mode !== "supabase") return true;
    const missing = () => {
      const loaded = new Set(workspaceRef.current.history?.loadedListIds ?? []);
      return ids.filter((id) => !loaded.has(id));
    };
    if (!missing().length) return true;
    missing().forEach((id) => requestedHistoryRef.current.add(id));
    setHistoryLoading(true);
    try {
      // Another refresh or save can be running. Wait for it and ask again
      // rather than quietly doing nothing.
      for (let attempt = 0; attempt < 20; attempt += 1) {
        await persistence.whenIdle();
        await reconcileRef.current();
        if (!missing().length) return true;
        await new Promise((resolve) => setTimeout(resolve, 150));
      }
      return false;
    } finally {
      setHistoryLoading(false);
    }
  }, [mode, persistence]);

  const dismissSaveError = useCallback(() => setSaveState((current) => ({ ...current, error: null })), []);

  /** Clears the demo copy; signed-in data always lives on the server. */
  const resetDemo = useCallback(() => window.localStorage.removeItem(DEMO_STORAGE_KEY), []);

  return {
    workspace, getWorkspace, setWorkspace, commit, client, reconcile, ensureHistory,
    historyLoading, historyError, saveState, dismissSaveError, stalled, demoReady, resetDemo,
  };
}
