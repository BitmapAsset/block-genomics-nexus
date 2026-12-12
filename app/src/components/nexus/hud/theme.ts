/*
 * Colour tokens and Tailwind class strings for the new world HUD overlays
 * (onboarding hint and control legend). Existing HUD surfaces keep their
 * current colours in this step.
 */

export const HUD_NEAR_BLACK = '#07080C';
export const HUD_ACTION_FROM = '#F7931A';
export const HUD_ACTION_TO = '#FFB84D';
export const HUD_LIVE_CYAN = '#38E8FF';

export const HUD_COLORS = {
  nearBlack: HUD_NEAR_BLACK,
  actionFrom: HUD_ACTION_FROM,
  actionTo: HUD_ACTION_TO,
  liveData: HUD_LIVE_CYAN,
} as const;

/** Base translucent near-black glass token for new HUD surfaces. */
export const HUD_GLASS = 'bg-[#07080C]/88 border-white/10';

/** Responsive panel surface: solid below md to keep mobile GPU memory low. */
export const HUD_GLASS_PANEL =
  `${HUD_GLASS} border max-md:bg-[#07080C]/95 md:backdrop-blur-md`;

/** Primary orange call-to-action pill with high-contrast dark ink. */
export const HUD_ACTION_BUTTON =
  'bg-gradient-to-r from-[#F7931A] to-[#FFB84D] text-[#07080C] font-semibold hover:brightness-105';

/** Active outline and tint for toggled controls on new surfaces. */
export const HUD_ACTION_ACTIVE =
  'border-[#F7931A] bg-[#F7931A]/15 text-[#FFB84D]';

/** Secondary button styling on new dark overlays. */
export const HUD_SECONDARY_BUTTON =
  'border border-white/15 bg-white/5 text-white/90 font-medium hover:bg-white/10 hover:text-white';

/** Live telemetry cyan text and focus outline for new overlays. */
export const HUD_LIVE_DATA = 'text-[#38E8FF] tabular-nums';
export const HUD_FOCUS_RING =
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#38E8FF]';

/** Keycap pill used inside the control legend. */
export const HUD_KEYCAP =
  'inline-flex h-5 min-w-[20px] items-center justify-center rounded border border-white/15 bg-white/10 px-1.5 font-mono text-[11px] font-semibold leading-none text-white/85';
