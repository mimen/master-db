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
import { StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";

import TabsLayout from "../../app/(tabs)/_layout";
import ContactsTabScreen from "../../app/(tabs)/contacts";
import IndexTabScreen from "../../app/(tabs)/index";
import MailTabScreen from "../../app/(tabs)/mail";
import AgentScreen from "../../app/agent";
import ConversationScreen from "../../app/c/[conversationId]";
import ChatInfoScreen from "../../app/chat-info";
import LegacyChatRedirect from "../../app/chat/[guid]";
import ForwardScreen from "../../app/forward";
import NewChatScreen from "../../app/new-chat";
import PersonScreen from "../../app/person";
import ScheduledScreen from "../../app/scheduled";
import SearchScreen from "../../app/search";
import SettingsScreen from "../../app/settings";
import UiGalleryScreen from "../../app/ui-gallery";
import { FocusContext, HeaderHeightContext, useNavTheme } from "./react-navigation.web";
import {
  router,
  useGlobalSearchParams,
  useLocalSearchParams,
  usePathname,
  type Href,
} from "./store.web";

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
  "c/[conversationId]": ConversationScreen,
  "chat/[guid]": LegacyChatRedirect,
  search: SearchScreen,
  "new-chat": NewChatScreen,
  "chat-info": ChatInfoScreen,
  scheduled: ScheduledScreen,
  agent: AgentScreen,
  forward: ForwardScreen,
  person: PersonScreen,
  settings: SettingsScreen,
  "ui-gallery": UiGalleryScreen,
};

function matchStackRoute(pathname: string): string {
  if (pathname === "/" || pathname === "/mail" || pathname === "/contacts") return "(tabs)";
  if (pathname.startsWith("/c/")) return "c/[conversationId]";
  if (pathname.startsWith("/chat/")) return "chat/[guid]";
  const slug = pathname.slice(1);
  if (Object.hasOwn(STACK_ROUTES, slug)) return slug;
  return "(tabs)";
}

const HEADER_HEIGHT = 56;

function StackHeader({
  baseOptions,
  store,
}: {
  readonly baseOptions: StackScreenOptions;
  readonly store: HeaderStore;
}): JSX.Element | null {
  const override = useSyncExternalStore(store.subscribe, store.get, store.get);
  const navTheme = useNavTheme();
  const merged: StackScreenOptions = { ...baseOptions, ...override };
  if (merged.headerShown === false) return null;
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
      <View style={styles.headerLeft}>{merged.headerLeft?.()}</View>
      <View style={[styles.headerCenter, merged.headerTitleAlign === "left" && styles.headerCenterLeft]}>
        {titleNode}
      </View>
      <View style={styles.headerRight}>{merged.headerRight?.()}</View>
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

function StackRoot({
  screenOptions,
  children,
}: {
  readonly screenOptions?: StackScreenOptions;
  readonly children?: ReactNode;
}): JSX.Element {
  const pathname = usePathname();
  const activeRoute = matchStackRoute(pathname);
  const store = useMemo(() => createHeaderStore(), []);

  const declaredOptions = new Map<string, StackScreenOptions>();
  Children.forEach(children, (child) => {
    if (!isValidElement<{ name?: string; options?: StackScreenOptions }>(child)) return;
    if (child.props.name) declaredOptions.set(child.props.name, child.props.options ?? {});
  });

  const baseOptions: StackScreenOptions = {
    ...screenOptions,
    ...(activeRoute === "ui-gallery" ? { headerShown: false } : {}),
    ...(declaredOptions.get(activeRoute) ?? {}),
  };

  // Keep (tabs) mounted behind pushed routes so phone list scroll offsets survive back navigation.
  const isTabs = activeRoute === "(tabs)";
  const ActiveScreen = !isTabs ? STACK_ROUTES[activeRoute] : null;

  return (
    <View style={styles.fill}>
      <FocusContext.Provider value={isTabs}>
        <View style={[styles.fill, !isTabs && styles.hidden]}>
          <TabsLayout />
        </View>
      </FocusContext.Provider>
      {ActiveScreen ? (
        <ScreenHeaderContext.Provider value={store}>
          <FocusContext.Provider value={true}>
            <HeaderHeightContext.Provider value={baseOptions.headerShown === false ? 0 : HEADER_HEIGHT}>
              <View style={styles.fill}>
                <StackHeader baseOptions={baseOptions} store={store} />
                <View style={styles.fill}>
                  <ActiveScreen />
                </View>
              </View>
            </HeaderHeightContext.Provider>
          </FocusContext.Provider>
        </ScreenHeaderContext.Provider>
      ) : null}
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
        if (!visited.has(tab.name)) return null;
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
  headerCenter: { flex: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: 8 },
  headerCenterLeft: { alignItems: "flex-start" },
  headerRight: { minWidth: 44, alignItems: "flex-end", justifyContent: "center" },
  headerTitle: { fontSize: 17, fontWeight: "600" },
});
