"use client";

import { useState } from "react";
import { buildDayWindows, cleanLabels } from "@/lib/spots-session-generator";
import type { CreateFormState } from "@/lib/create-form-state";

const QUICK_PICKS = ["Elders", "Sisters"];

const inputCls =
  "w-full min-w-0 text-sm text-[#0D2B35] px-3 py-[10px] rounded-xl bg-white outline-none transition-all border-[1.5px] border-[rgba(14,150,176,0.22)] focus:border-[#0E96B0] focus:shadow-[0_0_0_3px_rgba(14,150,176,0.12)] placeholder:text-[#5A8399] placeholder:opacity-70";

interface Props {
  state: CreateFormState;
  set: (patch: Partial<CreateFormState>) => void;
  /** Closing sentence of the help text. Create points at Capacity; edit keeps each slot's own capacity. */
  capacityNote?: string;
  /** Edit page only: shows the checkbox disabled with this muted line under it. */
  lockedNote?: string;
}

function dateText(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
}

function has(list: string[], label: string): boolean {
  return list.some((l) => l.trim().toLowerCase() === label.trim().toLowerCase());
}

function toggle(list: string[], label: string): string[] {
  return has(list, label)
    ? list.filter((l) => l.trim().toLowerCase() !== label.trim().toLowerCase())
    : cleanLabels([...list, label]);
}

function Chip({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={on}
      className={`px-3.5 min-h-[36px] rounded-full text-[13px] font-semibold transition-colors touch-manipulation ${
        on
          ? "bg-gradient-to-br from-[#0E96B0] to-[#08647E] text-white"
          : "bg-[#F4FAFB] border-[1.5px] border-[rgba(14,150,176,0.22)] text-[#2E5566] hover:border-[#0E96B0]"
      }`}
    >
      {children}
    </button>
  );
}

export default function SlotLabelsEditor({ state, set, capacityNote = "People per slot still comes from Capacity.", lockedNote }: Props) {
  const [custom, setCustom] = useState("");
  const perDay = state.spotsLabelMode === "perDay";
  const dates = perDay ? Array.from(new Set(buildDayWindows(state).map((w) => w.date))).sort() : [];
  const [activeDate, setActiveDate] = useState<string | null>(null);
  const target = perDay ? (activeDate && dates.includes(activeDate) ? activeDate : dates[0] ?? null) : null;

  const current = perDay ? (target ? state.spotsDayLabels[target] ?? [] : []) : state.spotsLabels;
  const write = (next: string[]) => {
    if (perDay) {
      if (target) set({ spotsDayLabels: { ...state.spotsDayLabels, [target]: next } });
    } else {
      set({ spotsLabels: next });
    }
  };

  const all = cleanLabels([
    ...QUICK_PICKS,
    ...state.spotsLabels,
    ...Object.values(state.spotsDayLabels).flat(),
  ]);
  const customs = all.filter((l) => !has(QUICK_PICKS, l));

  const add = () => {
    const v = custom.trim();
    if (!v) return;
    write(cleanLabels([...current, v]));
    setCustom("");
  };

  return (
    <div className="space-y-3">
      <label className={`inline-flex items-center gap-2 select-none ${lockedNote ? "cursor-not-allowed" : "cursor-pointer"}`}>
        <input
          type="checkbox"
          checked={lockedNote ? false : state.spotsLabelsOn}
          disabled={!!lockedNote}
          onChange={(e) => set({ spotsLabelsOn: e.target.checked })}
          className="w-4 h-4 rounded border-[rgba(14,150,176,0.4)] text-[#0E96B0] focus:ring-[#0E96B0]"
        />
        <span className="text-[13px] font-medium text-[#2E5566]">
          Add a label to each slot <span className="font-normal text-[#5A8399]">(optional)</span>
        </span>
      </label>
      {lockedNote && <p className="text-[12px] text-[#5A8399]">{lockedNote}</p>}

      {state.spotsLabelsOn && (
        <div className="rounded-xl border border-[rgba(14,150,176,0.18)] bg-[#F4FAFB] p-3 space-y-3">
          <div role="group" aria-label="Where labels apply" className="inline-flex p-1 bg-white rounded-xl border border-[rgba(14,150,176,0.18)]">
            {([
              ["every", "Every date"],
              ["perDay", "Set labels per day"],
            ] as const).map(([mode, text]) => (
              <button
                key={mode}
                type="button"
                aria-pressed={state.spotsLabelMode === mode}
                onClick={() => set({ spotsLabelMode: mode })}
                className={`px-3 py-1.5 rounded-lg text-[13px] font-medium ${
                  state.spotsLabelMode === mode ? "bg-[#E6F7FB] text-[#0D2B35] shadow-sm" : "text-[#5A8399]"
                }`}
              >
                {text}
              </button>
            ))}
          </div>

          {perDay && (
            <div>
              <p className="text-[12px] text-[#5A8399] mb-1.5">Pick a date, then choose its labels.</p>
              {dates.length === 0 ? (
                <p className="text-[12px] text-[#5A8399]">Choose your dates above first.</p>
              ) : (
                <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto">
                  {dates.map((d) => {
                    const n = cleanLabels(state.spotsDayLabels[d] ?? []).length;
                    return (
                      <button
                        key={d}
                        type="button"
                        onClick={() => setActiveDate(d)}
                        aria-pressed={d === target}
                        className={`px-2.5 py-1 rounded-lg text-[12px] border ${
                          d === target ? "bg-white border-[#0E96B0] text-[#0D2B35] font-semibold" : "bg-white/60 border-[rgba(14,150,176,0.2)] text-[#2E5566]"
                        }`}
                      >
                        {dateText(d)}
                        {n > 0 && <span className="ml-1 text-[#0E96B0]">{n}</span>}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {(!perDay || target) && (
            <>
              <div>
                <div className="text-[11px] font-semibold uppercase tracking-[0.4px] text-[#5A8399] mb-1.5">
                  Quick picks{perDay && target ? ` for ${dateText(target)}` : ""}
                </div>
                <div className="flex flex-wrap gap-2">
                  {[...QUICK_PICKS, ...customs].map((l) => (
                    <Chip key={l} on={has(current, l)} onClick={() => write(toggle(current, l))}>
                      {l}
                    </Chip>
                  ))}
                </div>
              </div>
              <div>
                <label htmlFor="slot-label-custom" className="block text-[11px] font-semibold uppercase tracking-[0.4px] text-[#5A8399] mb-1.5">
                  Or type your own
                </label>
                <div className="flex gap-2">
                  <input
                    id="slot-label-custom"
                    value={custom}
                    maxLength={60}
                    onChange={(e) => setCustom(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        add();
                      }
                    }}
                    placeholder="Youth, Relief Society, choir"
                    className={inputCls}
                  />
                  <button
                    type="button"
                    onClick={add}
                    className="px-4 rounded-xl text-[13px] font-semibold text-[#0E96B0] border-[1.5px] border-[rgba(14,150,176,0.35)] bg-white hover:bg-[#E6F7FB]"
                  >
                    Add
                  </button>
                </div>
              </div>
            </>
          )}
          <p className="text-[12px] text-[#5A8399]">
            {perDay
              ? "Each date gets one slot per label chosen for it, at the same time. A date with no label keeps one plain slot."
              : "Each date gets one slot per chosen label, at the same time."}{" "}
            {capacityNote}
          </p>
        </div>
      )}
    </div>
  );
}
