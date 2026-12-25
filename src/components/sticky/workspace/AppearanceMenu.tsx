"use client";

import { AccentWheel } from "@/components/sticky/AccentWheel";
import { InterfaceSizeSlider } from "@/components/sticky/InterfaceSizeSlider";
import { AnimatedNumber } from "@/components/sticky/motion";
import type { useMobileWorkspaceZoom } from "@/components/sticky/useMobileWorkspaceZoom";
import { WORKSPACE_AUTO_BIAS_MAX, WORKSPACE_AUTO_BIAS_MIN, WORKSPACE_SCALE_MAX, WORKSPACE_SCALE_MIN, WORKSPACE_SCALE_PRESETS, WORKSPACE_SCALE_STEP, describeDisplay, detectWorkspaceBaseline } from "@/lib/sticky/workspace-scale";
import type { StickyPreferences, StickyUser } from "@/types/sticky";
import { LogOut, Minus, PlugZap, Plus, Settings2 } from "lucide-react";

export function AppearanceMenu({ user, preferences, mobileZoom, viewport, resolvedScale, accentHue, onPreferences, onStepScale, onAccentChange, onOpenConnections, onSignOut }: {
  user: StickyUser;
  preferences: StickyPreferences;
  mobileZoom: ReturnType<typeof useMobileWorkspaceZoom>;
  viewport: { width: number; height: number; pixelRatio: number };
  resolvedScale: number;
  accentHue: number;
  onPreferences: (patch: Partial<StickyPreferences>) => void;
  onStepScale: (delta: number) => void;
  onAccentChange: (hue: number) => void;
  onOpenConnections: () => void;
  onSignOut: () => void;
}) {
  return (
    <details className="appearance-menu profile-appearance-menu">
      <summary
        className="appearance-trigger profile-chip profile-appearance-trigger"
        aria-label="Open appearance settings"
      >
        <Settings2 className="profile-settings-icon" size={17} aria-hidden="true" />
      </summary>
      <div className="preference-controls" aria-label="Workspace appearance">
        <div className="profile-card">
          <span className="profile-card-avatar" aria-hidden="true">
            {(user.displayName || user.email || "AR").slice(0, 2).toUpperCase()}
            <i className="profile-card-status" />
          </span>
          <div className="profile-card-identity">
            <strong title={user.email}>
              {user.displayName || user.email}
            </strong>
            <span>{user.email}</span>
            <small>Operator online</small>
          </div>
        </div>
        <div className="appearance-group">
          <span className="appearance-group-label">Interface size</span>
          {mobileZoom.enabled ? (
            <div className="interface-scale-control">
              <div className="interface-scale-summary"><span>Pinch to resize</span><strong>{Math.round(mobileZoom.scale * 100)}%</strong></div>
              <InterfaceSizeSlider className="" min={60} max={140} step={5} value={Math.round(mobileZoom.scale * 100)} label="Mobile interface size" onChange={(value) => mobileZoom.resize(value / 100)} />
              <button type="button" className="secondary-action compact" onClick={mobileZoom.reset}>Reset size</button>
            </div>
          ) : <>
          <div className="segmented-control interface-size-mode" aria-label="Interface sizing mode">
            {(["auto", "manual"] as const).map((sizeMode) => (
              <button
                key={sizeMode}
                type="button"
                className={preferences.interfaceSizeMode === sizeMode ? "active" : ""}
                aria-pressed={preferences.interfaceSizeMode === sizeMode}
                onClick={() => onPreferences({ interfaceSizeMode: sizeMode })}
              >
                {sizeMode === "auto" ? "Auto" : "Manual"}
              </button>
            ))}
          </div>
          <div className="interface-scale-control">
            <div className="interface-scale-readout">
              <span className="interface-scale-live">
                <AnimatedNumber value={resolvedScale} />
                <i>%</i>
              </span>
              <span className="interface-scale-caption">
                {preferences.interfaceSizeMode === "auto"
                  ? `${describeDisplay(viewport.width, viewport.height, viewport.pixelRatio)} · ${viewport.width}×${viewport.height}${viewport.pixelRatio > 1 ? ` @${viewport.pixelRatio}x` : ""}`
                  : "Manual · Ctrl ± · Ctrl wheel"}
              </span>
            </div>
            {preferences.interfaceSizeMode === "auto" ? (
              <>
                <InterfaceSizeSlider
                  min={WORKSPACE_AUTO_BIAS_MIN}
                  max={WORKSPACE_AUTO_BIAS_MAX}
                  step={5}
                  value={preferences.interfaceAutoBias}
                  label="Automatic interface size adjustment"
                  onChange={(value) => onPreferences({ interfaceAutoBias: value })}
                />
                <div className="interface-scale-ends" aria-hidden="true">
                  <span>Tighter</span>
                  <span>Detected {detectWorkspaceBaseline(viewport.width, viewport.height, viewport.pixelRatio)}%</span>
                  <span>Roomier</span>
                </div>
              </>
            ) : (
              <>
                <div className="interface-scale-presets" aria-label="Interface size presets">
                  {WORKSPACE_SCALE_PRESETS.map((value, index) => (
                    <span key={value} style={{ display: "contents" }}>
                      {index ? <i aria-hidden="true">·</i> : null}
                      <button
                        type="button"
                        className={preferences.interfaceScale === value ? "active" : ""}
                        aria-pressed={preferences.interfaceScale === value}
                        onClick={() => onPreferences({ interfaceScale: value })}
                      >
                        {value}%
                      </button>
                    </span>
                  ))}
                </div>
                <div className="interface-scale-stepper">
                  <button type="button" aria-label="Smaller interface" onClick={() => onStepScale(-WORKSPACE_SCALE_STEP)}>
                    <Minus size={14} aria-hidden="true" />
                  </button>
                  <InterfaceSizeSlider
                    min={WORKSPACE_SCALE_MIN}
                    max={WORKSPACE_SCALE_MAX}
                    step={WORKSPACE_SCALE_STEP}
                    value={preferences.interfaceScale}
                    label="Manual interface size"
                    onChange={(value) => onPreferences({ interfaceScale: value })}
                  />
                  <button type="button" aria-label="Larger interface" onClick={() => onStepScale(WORKSPACE_SCALE_STEP)}>
                    <Plus size={14} aria-hidden="true" />
                  </button>
                </div>
                <div className="interface-scale-ends" aria-hidden="true">
                  <span>{WORKSPACE_SCALE_MIN}%</span>
                  <span>100%</span>
                  <span>{WORKSPACE_SCALE_MAX}%</span>
                </div>
              </>
            )}
          </div>
          </>}
        </div>
        <div className="appearance-group">
          <span className="appearance-group-label">Accent</span>
          <AccentWheel hue={accentHue} onChange={onAccentChange} />
        </div>
        <div className="preference-actions">
          <button className="preference-connections-button" type="button" onClick={() => onOpenConnections()}>
            <PlugZap size={16} aria-hidden="true" />
            Connections
          </button>
          <button className="preference-signout-button" type="button" onClick={onSignOut}>
            <LogOut size={16} aria-hidden="true" />
            Sign out
          </button>
        </div>
      </div>
    </details>
  );
}
