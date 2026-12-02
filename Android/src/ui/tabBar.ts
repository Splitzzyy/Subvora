import { createContext, useCallback, useContext } from 'react';
import { useWindowDimensions } from 'react-native';
import { useAnimatedScrollHandler, useSharedValue, type ScrollEvent, type SharedValue } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { space } from '@/theme';
import type { IconName } from '.';

/**
 * The floating tab bar's geometry and the scroll signal that collapses it. The bar itself is
 * `src/app/(tabs)/_layout.tsx`; this module is what screens and overlays need to stay clear of it.
 */

/** Scroll this far against the bar's state before it changes: the hysteresis that stops jitter flicker. */
const THRESHOLD = 24;

export const TAB_INDICATOR = { width: 56, height: 32, collapsedWidth: 48, collapsedHeight: 40 };
/** Padding inside the pill, around the items. */
export const TAB_BAR_PADDING = space.sm;
/** Item padding above the indicator and below the label, expanded. */
const ITEM_PADDING = space.sm;
export const TAB_LABEL_GAP = space.xs;
/** Collapsed items: the 48dp touch target, a little wider for the indicator. */
export const TAB_ITEM_COLLAPSED = { width: 56, height: 48 };
/** Expanded items share the bar's width up to this, so a tablet gets a pill, not a 1200dp strip. */
export const TAB_ITEM_MAX_WIDTH = 120;
/** Labels grow with the system font size up to this; past it they shrink to fit instead. */
const LABEL_MAX_SCALE = 1.3;

/**
 * Sizes as numbers, not measured, so the first frame is already right (no layout jump). The label
 * line is scaled here and drawn with font scaling off for the same reason: `maxFontSizeMultiplier`
 * caps the glyphs but not the line height.
 */
export function useTabBarGeometry() {
  const { fontScale } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const labelScale = Math.min(fontScale, LABEL_MAX_SCALE);
  const labelHeight = Math.ceil(16 * labelScale);
  const expandedItem = ITEM_PADDING + TAB_INDICATOR.height + TAB_LABEL_GAP + labelHeight + ITEM_PADDING;
  const expandedHeight = expandedItem + 2 * TAB_BAR_PADDING;
  const collapsedHeight = TAB_ITEM_COLLAPSED.height + 2 * TAB_BAR_PADDING;
  /** Above the gesture handle / home indicator. */
  const bottom = insets.bottom + space.md;
  return {
    labelScale, labelHeight, expandedHeight, collapsedHeight, bottom,
    /** What content and overlays leave free at the bottom: always the expanded bar, so nothing moves when it shrinks. */
    clearance: expandedHeight + bottom,
  };
}

export type TabBarScroll = {
  /** 1 while the current tab's bar is collapsed. Its target state; the bar springs towards it. */
  collapsed: SharedValue<number>;
  /** False while a screen reader runs: the bar stays expanded. */
  enabled: SharedValue<boolean>;
  clearance: number;
};

/** Provided by the tabs layout. Null outside it (auth screens, detail screens), where there is no bar. */
export const TabBarScrollContext = createContext<TabBarScroll | null>(null);

/** Bottom room a screen or FAB leaves for the bar; 0 outside the tabs. */
export const useTabBarClearance = () => useContext(TabBarScrollContext)?.clearance ?? 0;

/**
 * A worklet that feeds one scroll view's events to the bar, for composing into a scroll handler
 * that does other things too (`Screen`'s collapsing title). Each scroll view keeps its own anchor.
 */
export function useTabBarScrollTracker() {
  const ctx = useContext(TabBarScrollContext);
  const collapsed = ctx?.collapsed;
  const enabled = ctx?.enabled;
  // The furthest point reached in the current direction; moving THRESHOLD back from it flips the bar.
  const anchor = useSharedValue(0);
  return useCallback((e: ScrollEvent) => {
    'worklet';
    if (!collapsed || !enabled) return;
    // Clamped, so an overscroll bounce at either end is not read as a direction change.
    const max = Math.max(0, e.contentSize.height - e.layoutMeasurement.height);
    const y = Math.min(Math.max(e.contentOffset.y, 0), max);
    const state = collapsed.get();
    const from = anchor.get();
    if (y <= 0 || !enabled.get()) {
      if (state !== 0) collapsed.set(0);
      anchor.set(y);
    } else if (state === 1) {
      if (y > from) anchor.set(y);
      else if (from - y > THRESHOLD) { collapsed.set(0); anchor.set(y); }
    } else if (y < from) anchor.set(y);
    else if (y - from > THRESHOLD) { collapsed.set(1); anchor.set(y); }
  }, [collapsed, enabled, anchor]);
}

/** One line for any Reanimated FlatList/ScrollView on a tab screen: `onScroll={useTabBarScroll()}`. */
export function useTabBarScroll() {
  const track = useTabBarScrollTracker();
  return useAnimatedScrollHandler({ onScroll: (e) => { track(e); } });
}

/** The FAB a tab screen shows; the floating bar draws it beside itself (M3 Expressive's toolbar + FAB pairing). */
export type TabBarFab = { icon: IconName; label: string; onPress: () => void; disabled?: boolean };

/** Set by the tabs layout: a tab screen's Fab registers here instead of floating over the list. */
export const TabBarFabContext = createContext<((fab: TabBarFab | null) => void) | null>(null);
