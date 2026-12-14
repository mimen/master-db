import {
  Children,
  createContext,
  isValidElement,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ComponentType,
  type JSX,
  type ReactNode,
} from "react";
import { Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";

import TabsLayout from "../../app/(tabs)/_layout";
import ContactsTabScreen from "../../app/(tabs)/contacts";
import IndexTabScreen from "../../app/(tabs)/index";
import MailTabScreen from "../../app/(tabs)/mail";
import { FocusContext, HeaderHeightContext, useNavTheme } from "./react-navigation.web";
import {
  LocalParamsContext,
  router,
  useGlobalSearchParams,
  useLocalSearchParams,
  usePathname,
  useStackState,
  type Href,
  type StackEntry,
} from "./store.web";

function lazyScreen(load: () => Promise<{ default: ComponentType }>): ComponentType {
  let loaded: ComponentType | null = null;
  let pending: Promise<ComponentType> | null = null;
  const listeners = new Set<() => void>();
  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener);
    if (!loaded) {
      void (pending ??= load().then(
        (mod) => {
          loaded = mod.default;
          for (const current of listeners) current();
          return loaded;
        },
        (err: unknown) => {
          pending = null;
          throw err;
        },
      )).catch(() => undefined);
    }
    return () => {
      listeners.delete(listener);
    };
  };
  const getSnapshot = (): ComponentType | null => loaded;
  return function LazyScreen() {
    const Screen = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
    return Screen ? <Screen /> : <View style={styles.fill} />;
  };
}

export { router, useGlobalSearchParams, useLocalSearchParams, usePathname };
export type { Href };

export function Redirect({ href }: { readonly href: Href }): null {
  useEffect(() => {
    router.replace(href);
  }, [href]);
  return null;
}

export interface StackScreenOptions {
  readonly headerShown?: boolean;
  readonly title?: string;
  readonly headerTitle?: string | (() => ReactNode);
  readonly headerTitleAlign?: "left" | "center";
  readonly headerLeft?: () => ReactNode;
  readonly headerRight?: () => ReactNode;
  readonly presentation?: string;
  readonly headerBackButtonDisplayMode?: string;
  readonly freezeOnBlur?: boolean;
}

interface HeaderStore {
  subscribe: (listener: () => void) => () => void;
  get: () => StackScreenOptions;
  set: (options: StackScreenOptions | null) => void;
}

const EMPTY_OPTIONS: StackScreenOptions = {};

function createHeaderStore(): HeaderStore {
  let override: StackScreenOptions | null = null;
  const listeners = new Set<() => void>();
  return {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    get: () => override ?? EMPTY_OPTIONS,
    set: (next) => {
      override = next;
      for (const listener of listeners) listener();
    },
  };
}

const ScreenHeaderContext = createContext<HeaderStore | null>(null);

const STACK_ROUTES: Record<string, ComponentType> = {
  "(tabs)": TabsLayout,
  "c/[conversationId]": lazyScreen(() => import("../../app/c/[conversationId]")),
  "chat/[guid]": lazyScreen(() => import("../../app/chat/[guid]")),
  search: lazyScreen(() => import("../../app/search")),
  "new-chat": lazyScreen(() => import("../../app/new-chat")),
  "chat-info": lazyScreen(() => import("../../app/chat-info")),
  scheduled: lazyScreen(() => import("../../app/scheduled")),
  agent: lazyScreen(() => import("../../app/agent")),
  forward: lazyScreen(() => import("../../app/forward")),
  person: lazyScreen(() => import("../../app/person")),
  settings: lazyScreen(() => import("../../app/settings")),
  "ui-gallery": lazyScreen(() => import("../../app/ui-gallery")),
};

function matchStackRoute(pathname: string): string {
  if (pathname === "/" || pathname === "/mail" || pathname === "/contacts") return "(tabs)";
  if (pathname.startsWith("/c/")) return "c/[conversationId]";
  if (pathname.startsWith("/chat/")) return "chat/[guid]";
  const slug = pathname.slice(1);
  if (Object.hasOwn(STACK_ROUTES, slug)) return slug;
  return "(tabs)";
}

const HEADER_HEIGHT = 64;

function StackHeader({
  merged,
  canGoBack,
}: {
  readonly merged: StackScreenOptions;
  readonly canGoBack: boolean;
}): JSX.Element | null {
  const navTheme = useNavTheme();
  if (merged.headerShown === false) return null;
  const centered = merged.headerTitleAlign === "center";
  const leftNode = merged.headerLeft !== undefined
    ? merged.headerLeft()
    : canGoBack
      ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Go back"
            onPress={() => router.back()}
            hitSlop={8}
            style={styles.defaultBack}
          >
            <Text style={[styles.defaultBackIcon, { color: navTheme.colors.text }]}>←</Text>
          </Pressable>
        )
      : null;
  const rightNode = merged.headerRight?.() ?? null;
  const titleNode = typeof merged.headerTitle === "function"
    ? merged.headerTitle()
    : (
        <Text numberOfLines={1} style={[styles.headerTitle, { color: navTheme.colors.text }]}>
          {merged.headerTitle ?? merged.title ?? ""}
        </Text>
      );
  return (
    <View
      style={[
        styles.header,
        {
          backgroundColor: navTheme.colors.card,
          borderBottomColor: navTheme.colors.border,
        },
      ]}
    >
      {(centered || leftNode !== null) ? <View style={styles.headerLeft}>{leftNode}</View> : null}
      <View style={[styles.headerCenter, centered ? styles.headerCenterCentered : styles.headerCenterLeft]}>
        {titleNode}
      </View>
      {(centered || rightNode !== null) ? <View style={styles.headerRight}>{rightNode}</View> : null}
    </View>
  );
}

function StackScreen({ options }: { readonly name?: string; readonly options?: StackScreenOptions }): null {
  const store = useContext(ScreenHeaderContext);
  useLayoutEffect(() => {
    if (!store) return;
    store.set(options ?? {});
  });
  useEffect(() => {
    if (!store) return;
    return () => store.set(null);
  }, [store]);
  return null;
}

function StackEntryScene({
  entry,
  routeName,
  baseOptions,
  isTop,
  canGoBack,
}: {
  readonly entry: StackEntry;
  readonly routeName: string;
  readonly baseOptions: StackScreenOptions;
  readonly isTop: boolean;
  readonly canGoBack: boolean;
}): JSX.Element | null {
  const Screen = STACK_ROUTES[routeName];
  const store = useMemo(() => createHeaderStore(), []);
  const override = useSyncExternalStore(store.subscribe, store.get, store.get);
  if (!Screen) return null;
  const merged: StackScreenOptions = { ...baseOptions, ...override };
  return (
    <LocalParamsContext.Provider value={entry.params}>
      <ScreenHeaderContext.Provider value={store}>
        <FocusContext.Provider value={isTop}>
          <HeaderHeightContext.Provider value={merged.headerShown === false ? 0 : HEADER_HEIGHT}>
            <View style={[styles.fill, !isTop && styles.hidden]}>
              <StackHeader merged={merged} canGoBack={canGoBack} />
              <View style={styles.fill}>
                <Screen />
              </View>
            </View>
          </HeaderHeightContext.Provider>
        </FocusContext.Provider>
      </ScreenHeaderContext.Provider>
    </LocalParamsContext.Provider>
  );
}

function StackRoot({
  screenOptions,
  children,
}: {
  readonly screenOptions?: StackScreenOptions;
  readonly children?: ReactNode;
}): JSX.Element {
  const { current, stack } = useStackState();
  const activeRoute = matchStackRoute(current.pathname);

  const declaredOptions = new Map<string, StackScreenOptions>();
  Children.forEach(children, (child) => {
    if (!isValidElement<{ name?: string; options?: StackScreenOptions }>(child)) return;
    if (child.props.name) declaredOptions.set(child.props.name, child.props.options ?? {});
  });

  // Keep (tabs) and every pushed stack entry mounted behind the top route (hidden via display: none)
  // so phone list scroll offsets, thread history, and Convex subscriptions survive back navigation.
  const isTabs = activeRoute === "(tabs)";
  const topIndex = stack.length - 1;
  // matchStackRoute sends an unknown path to the tabs, but the wide shell cannot project it
  // and draws nothing, so give it the URL of the screen it falls back to.
  const unknownPath = isTabs && !Object.values(TAB_ROUTES).some((tab) => tab.path === current.pathname);

  return (
    <View style={styles.fill}>
      {unknownPath ? <Redirect href="/" /> : null}
      <FocusContext.Provider value={isTabs}>
        <View style={[styles.fill, !isTabs && styles.hidden]}>
          <TabsLayout />
        </View>
      </FocusContext.Provider>
      {stack.map((entry, idx) => {
        const routeName = matchStackRoute(entry.pathname);
        if (routeName === "(tabs)") return null;
        const baseOptions: StackScreenOptions = {
          ...screenOptions,
          ...(routeName === "ui-gallery" ? { headerShown: false } : {}),
          ...(declaredOptions.get(routeName) ?? {}),
        };
        return (
          <StackEntryScene
            key={entry.key}
            entry={entry}
            routeName={routeName}
            baseOptions={baseOptions}
            isTop={idx === topIndex}
            canGoBack={idx > 0}
          />
        );
      })}
    </View>
  );
}

export const Stack = Object.assign(StackRoot, { Screen: StackScreen });

const TAB_ROUTES: Record<string, { readonly path: string; readonly Component: ComponentType }> = {
  index: { path: "/", Component: IndexTabScreen },
  mail: { path: "/mail", Component: MailTabScreen },
  contacts: { path: "/contacts", Component: ContactsTabScreen },
};

function activeTabName(pathname: string): string {
  if (pathname === "/mail") return "mail";
  if (pathname === "/contacts") return "contacts";
  return "index";
}

interface TabScreenOptions {
  readonly title?: string;
  readonly headerShown?: boolean;
  readonly lazy?: boolean;
  readonly sceneStyle?: StyleProp<ViewStyle>;
  readonly tabBarStyle?: StyleProp<ViewStyle>;
}

interface TabBarInput {
  readonly state: { readonly index: number; readonly routes: readonly { readonly key: string; readonly name: string }[] };
  readonly navigation: { readonly navigate: (name: string) => void };
  readonly descriptors: Record<string, { readonly options: TabScreenOptions }>;
}

function TabsScreen(_props: { readonly name: string; readonly options?: TabScreenOptions }): null {
  return null;
}

function TabsRoot({
  tabBar,
  screenOptions,
  children,
}: {
  readonly tabBar?: (props: TabBarInput) => ReactNode;
  readonly screenOptions?: TabScreenOptions | ((input: { readonly navigation: { readonly isFocused: () => boolean } }) => TabScreenOptions);
  readonly children?: ReactNode;
}): JSX.Element {
  const pathname = usePathname();
  const active = activeTabName(pathname);
  const [visited, setVisited] = useState<ReadonlySet<string>>(() => new Set([active]));
  if (!visited.has(active)) {
    const next = new Set(visited);
    next.add(active);
    setVisited(next);
  }

  const tabs: Array<{ readonly key: string; readonly name: string; readonly options: TabScreenOptions }> = [];
  Children.forEach(children, (child) => {
    if (!isValidElement<{ name?: string; options?: TabScreenOptions }>(child)) return;
    if (child.props.name && Object.hasOwn(TAB_ROUTES, child.props.name)) {
      tabs.push({ key: child.props.name, name: child.props.name, options: child.props.options ?? {} });
    }
  });
  if (tabs.length === 0) {
    for (const name of Object.keys(TAB_ROUTES)) tabs.push({ key: name, name, options: {} });
  }

  const activeIndex = Math.max(0, tabs.findIndex((t) => t.name === active));
  const descriptors: Record<string, { readonly options: TabScreenOptions }> = {};
  for (const tab of tabs) {
    const focused = tab.name === active;
    const resolved = typeof screenOptions === "function"
      ? screenOptions({ navigation: { isFocused: () => focused } })
      : (screenOptions ?? {});
    descriptors[tab.key] = { options: { ...resolved, ...tab.options } };
  }

  const navigation = useMemo(
    () => ({
      navigate: (name: string) => {
        const entry = TAB_ROUTES[name];
        if (entry) router.replace(entry.path);
      },
    }),
    [],
  );

  return (
    <View style={styles.fill}>
      {tabs.map((tab) => {
        const lazy = descriptors[tab.key]?.options.lazy !== false;
        if (lazy && !visited.has(tab.name)) return null;
        const focused = tab.name === active;
        const Screen = TAB_ROUTES[tab.name]!.Component;
        const sceneStyle = descriptors[tab.key]?.options.sceneStyle;
        return (
          <FocusContext.Provider key={tab.key} value={focused}>
            <View
              style={[
                StyleSheet.absoluteFill,
                sceneStyle,
                !focused && styles.inactiveTab,
              ]}
            >
              <Screen />
            </View>
          </FocusContext.Provider>
        );
      })}
      {tabBar?.({
        state: { index: activeIndex, routes: tabs.map((t) => ({ key: t.key, name: t.name })) },
        navigation,
        descriptors,
      })}
    </View>
  );
}

export const Tabs = Object.assign(TabsRoot, { Screen: TabsScreen });

const styles = StyleSheet.create({
  fill: { flex: 1 },
  hidden: { display: "none" },
  inactiveTab: { visibility: "hidden", pointerEvents: "none" } as unknown as ViewStyle,
  header: {
    height: HEADER_HEIGHT,
    flexDirection: "row",
    alignItems: "center",
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 8,
    flexShrink: 0,
  },
  headerLeft: { minWidth: 44, alignItems: "flex-start", justifyContent: "center" },
  headerCenter: { flex: 1, justifyContent: "center", paddingHorizontal: 12 },
  headerCenterCentered: { alignItems: "center" },
  headerCenterLeft: { alignItems: "flex-start" },
  headerRight: { minWidth: 44, alignItems: "flex-end", justifyContent: "center" },
  headerTitle: { fontSize: 18, fontWeight: "500" },
  defaultBack: { paddingHorizontal: 10, paddingVertical: 6, justifyContent: "center", alignItems: "center" },
  defaultBackIcon: { fontSize: 22, lineHeight: 24 },
});
