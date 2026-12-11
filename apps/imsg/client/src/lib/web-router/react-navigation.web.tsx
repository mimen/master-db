import { createContext, useContext, type ReactNode } from "react";

export const DefaultTheme = {
  dark: false,
  colors: {
    primary: "rgb(0, 122, 255)",
    background: "rgb(242, 242, 242)",
    card: "rgb(255, 255, 255)",
    text: "rgb(28, 28, 30)",
    border: "rgb(216, 216, 216)",
    notification: "rgb(255, 59, 48)",
  },
};

export const DarkTheme = {
  dark: true,
  colors: {
    primary: "rgb(10, 132, 255)",
    background: "rgb(1, 1, 1)",
    card: "rgb(18, 18, 18)",
    text: "rgb(229, 229, 231)",
    border: "rgb(39, 39, 41)",
    notification: "rgb(255, 69, 58)",
  },
};

export type Theme = typeof DefaultTheme;

const ThemeContext = createContext<Theme>(DefaultTheme);
export const FocusContext = createContext<boolean>(true);
export const HeaderHeightContext = createContext<number>(0);

export function ThemeProvider({ value, children }: { readonly value: Theme; readonly children: ReactNode }): React.JSX.Element {
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useNavTheme(): Theme {
  return useContext(ThemeContext);
}

export function useIsFocused(): boolean {
  return useContext(FocusContext);
}

export function useHeaderHeight(): number {
  return useContext(HeaderHeightContext);
}
