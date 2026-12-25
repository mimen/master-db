import { Platform, StyleSheet, View } from "react-native";

const NO_DRAG = { dataSet: { tauriDragRegion: "false" } } as object;

export interface SidebarResizeHandleProps {
  readonly width: number;
  readonly onResize: (next: number) => void;
}

/** Ends the drag in progress; only one pointer drags at a time. */
let endDrag: (() => void) | undefined;
/** One function for good, so it acts only when the handle goes, not on the renders a drag causes. */
const endOnUnmount = (node: View | null): void => { if (!node) endDrag?.(); };

/** Drag the list/detail divider to resize the sidebar. The 6px hit area is invisible; the pane border draws the line. */
export function SidebarResizeHandle({ width, onResize }: SidebarResizeHandleProps): React.JSX.Element {
  const onPointerDown = (event: { nativeEvent: { pageX: number } }): void => {
    if (typeof window === "undefined") return;
    endDrag?.();
    const offset = width - event.nativeEvent.pageX;
    // The pointer crosses page text during a drag; without this the drag also selects it.
    const body = document.body.style;
    const priorSelect = body.userSelect;
    body.userSelect = "none";
    const drag = new AbortController();
    const listen = { signal: drag.signal };
    endDrag = () => {
      endDrag = undefined;
      body.userSelect = priorSelect;
      drag.abort();
    };
    window.addEventListener("pointermove", (e) => onResize(offset + e.pageX), listen);
    for (const end of ["pointerup", "pointercancel", "blur"]) window.addEventListener(end, endDrag, listen);
  };

  return (
    <View
      ref={endOnUnmount}
      accessibilityRole="adjustable"
      accessibilityLabel="Resize sidebar"
      {...NO_DRAG}
      onStartShouldSetResponder={() => true}
      onResponderGrant={(e) => onPointerDown(e)}
      style={[
        styles.handle,
        Platform.OS === "web"
          ? ({ cursor: "col-resize", userSelect: "none" } as object)
          : null,
      ]}
    />
  );
}

const styles = StyleSheet.create({
  // Inside the edge: the list pane clips overflow, so a handle hanging past it is half unreachable.
  handle: {
    bottom: 0,
    position: "absolute",
    right: 0,
    top: 0,
    width: 6,
    zIndex: 20,
  },
});
