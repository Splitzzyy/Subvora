import { Tabs } from 'expo-router';
import type { BottomTabBarProps } from 'expo-router/tabs';
import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, Keyboard, Pressable, useWindowDimensions, View } from 'react-native';
import Reanimated, { Extrapolation, interpolate, ReduceMotion, useAnimatedReaction, useAnimatedStyle, useSharedValue, withSpring, withTiming, type SharedValue } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as haptics from '@/lib/haptics';
import { useReducedMotion } from '@/lib/motion';
import { motion, shape, space, useTheme } from '@/theme';
import { FabButton, Icon, Text, TOUCH, type IconName } from '@/ui';
import { useObstruction } from '@/ui/obstructions';
import {
  TAB_BAR_PADDING, TAB_INDICATOR, TAB_ITEM_COLLAPSED, TAB_ITEM_MAX_WIDTH, TAB_LABEL_GAP,
  TabBarFabContext, TabBarScrollContext, useTabBarGeometry, type TabBarFab, type TabBarScroll,
} from '@/ui/tabBar';

/**
 * Three destinations (#279): the places people go every time. Categories and Payment sources are
 * set-up lists, reached from Settings.
 */
const DESTINATIONS: Record<string, { title: string; icon: IconName; selected: IconName }> = {
  index: { title: 'Home', icon: 'home-variant-outline', selected: 'home-variant' },
  subscriptions: { title: 'Subscriptions', icon: 'calendar-sync-outline', selected: 'calendar-sync' },
  settings: { title: 'Settings', icon: 'cog-outline', selected: 'cog' },
};

const FAB_SIZE = 56;

/** Hidden while the keyboard is up, as the stock bar's tabBarHideOnKeyboard did. */
function useKeyboardVisible() {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const show = Keyboard.addListener('keyboardDidShow', () => setVisible(true));
    const hide = Keyboard.addListener('keyboardDidHide', () => setVisible(false));
    return () => { show.remove(); hide.remove(); };
  }, []);
  return visible;
}

/**
 * The pill behind the selected icon. It always has its colour and only fades (Android dropped the
 * corner radius when a background appeared on an existing view), and grows out from the icon as
 * M3's indicator does. Native driver: opacity and scale only. Its size follows the bar's collapse
 * through the parent.
 */
function ActiveIndicator({ focused }: { focused: boolean }) {
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  const [p] = useState(() => new Animated.Value(focused ? 1 : 0));
  useEffect(() => {
    if (reduced) p.setValue(focused ? 1 : 0);
    else Animated.spring(p, { toValue: focused ? 1 : 0, ...motion.spatialFast, useNativeDriver: true }).start();
  }, [focused, reduced, p]);
  return (
    <Animated.View style={{
      position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, borderRadius: shape.full,
      backgroundColor: colors.secondaryContainer,
      opacity: p.interpolate({ inputRange: [0, 1], outputRange: [0, 1], extrapolate: 'clamp' }),
      transform: [{ scaleX: p.interpolate({ inputRange: [0, 1], outputRange: [0.4, 1] }) }],
    }} />
  );
}

/**
 * The floating tab bar, on every window size: a pill over the content (which scrolls behind it)
 * that shrinks to its icons while the current tab scrolls down and grows back on the way up or at
 * the top (`src/ui/tabBar.ts` decides; this only animates). Sizes spring on the UI thread.
 * Reduced motion: nothing moves or resizes, the labels just fade.
 */
function FloatingTabBar({ state, navigation, fab }: BottomTabBarProps & { fab: TabBarFab | null }) {
  const { colors, hex } = useTheme();
  const reduced = useReducedMotion();
  const { collapsed, enabled } = useContext(TabBarScrollContext)!;
  const g = useTabBarGeometry();
  const { width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const keyboard = useKeyboardVisible();
  useObstruction('navBar', true);

  const n = state.routes.length;
  // A screen's FAB sits beside the bar (M3 Expressive's toolbar + FAB), so the bar gives it room.
  const fabRoom = fab ? FAB_SIZE + space.md : 0;
  const wide = Math.min(width - insets.left - insets.right - 2 * space.lg - fabRoom, n * TAB_ITEM_MAX_WIDTH + 2 * TAB_BAR_PADDING);
  const narrow = n * TAB_ITEM_COLLAPSED.width + 2 * TAB_BAR_PADDING;

  // Each tab keeps its own state: park the one being left, restore the one arriving.
  const memory = useRef<Record<string, number>>({});
  const activeKey = state.routes[state.index].key;
  const shown = useRef(activeKey);
  useEffect(() => {
    if (shown.current === activeKey) return;
    memory.current[shown.current] = collapsed.get();
    collapsed.set(enabled.get() ? memory.current[activeKey] ?? 0 : 0);
    shown.current = activeKey;
  }, [activeKey, collapsed, enabled]);

  // The bar mounts with the tabs, before anything has scrolled: expanded.
  const progress = useSharedValue(0);
  useAnimatedReaction(() => collapsed.get(), (target, previous) => {
    if (target === previous) return;
    progress.set(reduced ? withTiming(target, { duration: motion.fadeMs, reduceMotion: ReduceMotion.Never }) : withSpring(target, motion.spatialDefault));
  }, [reduced]);

  const barStyle = useAnimatedStyle(() => {
    // Reduced motion keeps the expanded size; only the labels go, as a plain fade (Reanimated would
    // otherwise skip even that: ReduceMotion.Never on it above).
    const t = reduced ? 0 : progress.get();
    return {
      width: interpolate(t, [0, 1], [wide, narrow]),
      height: interpolate(t, [0, 1], [g.expandedHeight, g.collapsedHeight]),
    };
  });

  if (keyboard) return null;
  return (
    <View pointerEvents="box-none" style={{
      position: 'absolute', left: 0, right: 0, bottom: g.bottom, flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: space.md,
    }}>
      <Reanimated.View accessibilityRole="tablist" style={[{
        flexDirection: 'row', padding: TAB_BAR_PADDING, borderRadius: shape.full,
        // The palette's hex (not wallpaper PlatformColors) so an alpha can be appended: ~95% (rows scrolling behind stay out of the way) and ~20%.
        backgroundColor: `${hex.surfaceContainer}F2`, borderWidth: 1, borderColor: colors.outlineVariant,
        boxShadow: [{ offsetX: 0, offsetY: 2, blurRadius: 8, color: `${hex.shadow}33` }],
      }, barStyle]}>
        {state.routes.map((route, index) => {
          const focused = state.index === index;
          const d = DESTINATIONS[route.name] ?? { title: route.name, icon: 'circle-outline', selected: 'circle' };
          const onPress = () => {
            const event = navigation.emit({ type: 'tabPress', target: route.key, canPreventDefault: true });
            if (event.defaultPrevented) return;
            // Collapsed, a tap just navigates. The current tab, tapped again, expands the bar; its
            // screen scrolls to the top on the same event (Screen's useScrollToTop).
            if (!focused) navigation.navigate(route.name, route.params);
            else {
              collapsed.set(0);
              // Settings is a stack: its tab, tapped again, goes back to its top.
              if ((route.state?.index ?? 0) > 0) navigation.navigate(route.name, { screen: 'index' });
            }
          };
          return (
            <TabItem key={route.key} title={d.title} icon={focused ? d.selected : d.icon} focused={focused}
              progress={progress} reduced={reduced} labelHeight={g.labelHeight} labelScale={g.labelScale} onPress={onPress} />
          );
        })}
      </Reanimated.View>
      {fab ? <FabButton icon={fab.icon} label={fab.label} onPress={fab.onPress} disabled={fab.disabled} /> : null}
    </View>
  );
}

function TabItem({ title, icon, focused, progress, reduced, labelHeight, labelScale, onPress }: {
  title: string; icon: IconName; focused: boolean; progress: SharedValue<number>; reduced: boolean;
  labelHeight: number; labelScale: number; onPress: () => void;
}) {
  const { colors } = useTheme();
  const indicator = useAnimatedStyle(() => {
    const t = reduced ? 0 : progress.get();
    return {
      width: interpolate(t, [0, 1], [TAB_INDICATOR.width, TAB_INDICATOR.collapsedWidth]),
      height: interpolate(t, [0, 1], [TAB_INDICATOR.height, TAB_INDICATOR.collapsedHeight]),
    };
  });
  const label = useAnimatedStyle(() => ({
    // Gone in the first half of the move, so it never visibly squashes; a plain cross-fade when reduced.
    opacity: reduced ? 1 - progress.get() : interpolate(progress.get(), [0, 0.5], [1, 0], Extrapolation.CLAMP),
    height: reduced ? labelHeight + TAB_LABEL_GAP : interpolate(progress.get(), [0, 1], [labelHeight + TAB_LABEL_GAP, 0], Extrapolation.CLAMP),
  }));
  return (
    <Pressable
      onPress={onPress}
      // The label stays the accessible name while it is hidden.
      accessibilityRole="tab" accessibilityState={{ selected: focused }} accessibilityLabel={title}
      android_ripple={{ color: colors.outlineVariant, borderless: true, radius: TOUCH / 2 + space.sm }}
      style={{ flex: 1, minWidth: TOUCH, minHeight: TOUCH, alignItems: 'center', justifyContent: 'center' }}
    >
      <Reanimated.View style={[{ alignItems: 'center', justifyContent: 'center' }, indicator]}>
        <ActiveIndicator focused={focused} />
        <Icon name={icon} size={24} color={focused ? colors.onSecondaryContainer : colors.onSurfaceVariant} />
      </Reanimated.View>
      <Reanimated.View style={[{ overflow: 'hidden', alignSelf: 'stretch', justifyContent: 'flex-end' }, label]}>
        <Text variant={focused ? 'labelMediumEmphasized' : 'labelMedium'} color={focused ? colors.primary : colors.onSurfaceVariant}
          // Pre-scaled (useTabBarGeometry) so the line is the height the bar was sized for. It
          // spans the item, not its own text, so with large text it shrinks to fit rather than clip.
          allowFontScaling={false} style={{ fontSize: 12 * labelScale, lineHeight: labelHeight, textAlign: 'center' }}
          numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.6}>{title}</Text>
      </Reanimated.View>
    </Pressable>
  );
}

export default function TabsLayout() {
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  const { clearance } = useTabBarGeometry();
  const collapsed = useSharedValue(0);
  const enabled = useSharedValue(true);
  // A screen reader reads and moves through the bar; it never collapses while one runs.
  useEffect(() => {
    const apply = (on: boolean) => { enabled.set(!on); if (on) collapsed.set(0); };
    AccessibilityInfo.isScreenReaderEnabled().then(apply).catch(() => undefined);
    const sub = AccessibilityInfo.addEventListener('screenReaderChanged', apply);
    return () => sub.remove();
  }, [collapsed, enabled]);
  const scroll = useMemo<TabBarScroll>(() => ({ collapsed, enabled, clearance }), [collapsed, enabled, clearance]);
  const [fab, setFab] = useState<TabBarFab | null>(null);
  return (
    <TabBarScrollContext.Provider value={scroll}>
      <TabBarFabContext.Provider value={setFab}>
        <Tabs
          // Back walks the tabs you actually visited before leaving the app, not straight to Home.
          backBehavior="history"
          tabBar={(props) => <FloatingTabBar {...props} fab={fab} />}
          // M3 fades between top-level destinations rather than sliding: they are peers, not a sequence.
          screenOptions={{ headerShown: false, sceneStyle: { backgroundColor: colors.surface }, animation: reduced ? 'none' : 'fade' }}
          screenListeners={{ tabPress: () => haptics.tick() }}
        >
          {Object.entries(DESTINATIONS).map(([name, { title }]) => <Tabs.Screen key={name} name={name} options={{ title }} />)}
        </Tabs>
      </TabBarFabContext.Provider>
    </TabBarScrollContext.Provider>
  );
}
