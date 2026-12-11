import { forwardRef, useEffect, useLayoutEffect, useRef, useSyncExternalStore, type ComponentProps, type Ref } from "react";
import { View, type StyleProp, type ViewStyle } from "react-native";

export type AnimationCallback = (finished?: boolean, current?: number) => void;
export type EasingFunction = (t: number) => number;

export interface WithSpringConfig {
  stiffness?: number;
  damping?: number;
  mass?: number;
  velocity?: number;
  duration?: number;
  energyThreshold?: number;
  reduceMotion?: ReduceMotion;
}

export interface WithTimingConfig {
  duration?: number;
  easing?: EasingFunction;
  reduceMotion?: ReduceMotion;
}

export enum ReduceMotion {
  System = "system",
  Always = "always",
  Never = "never",
}

export interface SharedValue<T = number> {
  value: T;
  get(): T;
  set(next: T | ((prev: T) => T)): void;
}

const ANIM_BRAND = Symbol("reanimated-web-anim");
const STYLE_BRAND = Symbol("reanimated-web-style");

type SpringAnim = {
  readonly [ANIM_BRAND]: "spring";
  readonly toValue: number;
  readonly config: WithSpringConfig;
  readonly callback?: AnimationCallback;
};

type TimingAnim = {
  readonly [ANIM_BRAND]: "timing";
  readonly toValue: number;
  readonly config: WithTimingConfig;
  readonly callback?: AnimationCallback;
};

type RepeatAnim = {
  readonly [ANIM_BRAND]: "repeat";
  readonly inner: TimingAnim | SpringAnim;
  readonly reps: number;
  readonly reverse: boolean;
  readonly callback?: AnimationCallback;
};

type DelayAnim = {
  readonly [ANIM_BRAND]: "delay";
  readonly delayMs: number;
  readonly inner: AnyAnim;
};

type AnyAnim = SpringAnim | TimingAnim | RepeatAnim | DelayAnim;

function isAnim(value: unknown): value is AnyAnim {
  return typeof value === "object" && value !== null && ANIM_BRAND in value;
}

function systemReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function shouldSkipMotion(setting?: ReduceMotion): boolean {
  if (setting === ReduceMotion.Always) return true;
  if (setting === ReduceMotion.Never) return false;
  return systemReducedMotion();
}

function subscribeReducedMotion(onChange: () => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => undefined;
  const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
  mq.addEventListener("change", onChange);
  return () => mq.removeEventListener("change", onChange);
}

export function useReducedMotion(): boolean {
  return useSyncExternalStore(subscribeReducedMotion, systemReducedMotion, () => false);
}

const linear: EasingFunction = (t) => t;
const quad: EasingFunction = (t) => t * t;
const cubic: EasingFunction = (t) => t * t * t;
const ease: EasingFunction = (t) => (t < 0.5 ? 2 * t * t : 1 - ((-2 * t + 2) ** 2) / 2);

export const Easing = {
  linear,
  quad,
  cubic,
  ease,
  in: (fn: EasingFunction): EasingFunction => fn,
  out: (fn: EasingFunction): EasingFunction => (t) => 1 - fn(1 - t),
  inOut: (fn: EasingFunction): EasingFunction => (t) => (t < 0.5 ? fn(t * 2) / 2 : 1 - fn((1 - t) * 2) / 2),
};

export function runOnJS<Args extends unknown[], R>(fn: (...args: Args) => R): (...args: Args) => R {
  return fn;
}

export function withSpring(toValue: number, config: WithSpringConfig = {}, callback?: AnimationCallback): number {
  return { [ANIM_BRAND]: "spring", toValue, config, callback } as unknown as number;
}

export function withTiming(toValue: number, config: WithTimingConfig = {}, callback?: AnimationCallback): number {
  return { [ANIM_BRAND]: "timing", toValue, config, callback } as unknown as number;
}

export function withRepeat(animation: number, numberOfReps = 2, reverse = false, callback?: AnimationCallback): number {
  const inner = animation as unknown as TimingAnim | SpringAnim;
  return { [ANIM_BRAND]: "repeat", inner, reps: numberOfReps, reverse, callback } as unknown as number;
}

export function withDelay(delayMs: number, nextAnimation: number): number {
  const inner = nextAnimation as unknown as AnyAnim;
  return { [ANIM_BRAND]: "delay", delayMs, inner } as unknown as number;
}

interface InternalSharedValue<T> extends SharedValue<T> {
  _subscribe(listener: () => void): () => void;
  _cancel(): void;
}

let activeTracker: Set<InternalSharedValue<unknown>> | null = null;

function runTracked<R>(fn: () => R, deps: Set<InternalSharedValue<unknown>>): R {
  const previous = activeTracker;
  activeTracker = deps;
  try {
    return fn();
  } finally {
    activeTracker = previous;
  }
}

function createSharedValue<T>(initialValue: T): InternalSharedValue<T> {
  let current = initialValue;
  let stopActive: ((completed: boolean) => void) | null = null;
  const listeners = new Set<() => void>();

  const notify = () => {
    for (const listener of listeners) listener();
  };

  const setImmediate = (next: T) => {
    if (Object.is(current, next)) return;
    current = next;
    notify();
  };

  const cancel = () => {
    const stop = stopActive;
    stopActive = null;
    stop?.(false);
  };

  const isInstantInner = (inner: TimingAnim | SpringAnim): boolean => {
    if (typeof requestAnimationFrame !== "function") return true;
    if (inner[ANIM_BRAND] === "timing") {
      return (inner.config.duration ?? 300) <= 0 || shouldSkipMotion(inner.config.reduceMotion);
    }
    return inner.config.duration === 0 || shouldSkipMotion(inner.config.reduceMotion);
  };

  const runTiming = (
    from: number,
    to: number,
    config: WithTimingConfig,
    onDone: (finished: boolean) => void,
  ): ((completed: boolean) => void) => {
    const duration = config.duration ?? 300;
    const easing = config.easing ?? Easing.inOut(Easing.quad);
    if (duration <= 0 || shouldSkipMotion(config.reduceMotion) || typeof requestAnimationFrame !== "function") {
      setImmediate(to as T);
      queueMicrotask(() => onDone(true));
      return () => undefined;
    }
    let rafId = 0;
    let alive = true;
    const startAt = performance.now();
    const step = (now: number) => {
      if (!alive) return;
      const t = Math.min(1, Math.max(0, (now - startAt) / duration));
      setImmediate((from + (to - from) * easing(t)) as T);
      if (t >= 1) {
        alive = false;
        onDone(true);
        return;
      }
      rafId = requestAnimationFrame(step);
    };
    rafId = requestAnimationFrame(step);
    return (completed) => {
      if (!alive) return;
      alive = false;
      cancelAnimationFrame(rafId);
      onDone(completed);
    };
  };

  const runSpring = (
    from: number,
    to: number,
    config: WithSpringConfig,
    onDone: (finished: boolean) => void,
  ): ((completed: boolean) => void) => {
    if (config.duration === 0 || shouldSkipMotion(config.reduceMotion) || typeof requestAnimationFrame !== "function") {
      setImmediate(to as T);
      queueMicrotask(() => onDone(true));
      return () => undefined;
    }
    const stiffness = config.stiffness ?? 180;
    const damping = config.damping ?? 20;
    const mass = config.mass ?? 1;
    const threshold = config.energyThreshold ?? 6e-4;
    let x = from;
    let v = config.velocity ?? 0;
    let rafId = 0;
    let alive = true;
    let lastAt = performance.now();

    const step = (now: number) => {
      if (!alive) return;
      const dtTotal = Math.min(0.064, Math.max(0.001, (now - lastAt) / 1000));
      lastAt = now;
      const subSteps = Math.max(1, Math.ceil(dtTotal / (1 / 240)));
      const dt = dtTotal / subSteps;
      for (let i = 0; i < subSteps; i++) {
        const force = -stiffness * (x - to) - damping * v;
        v += (force / mass) * dt;
        x += v * dt;
      }
      const dist = Math.abs(x - to);
      const speed = Math.abs(v);
      const scale = Math.max(1, Math.abs(to - from));
      if (dist <= threshold * scale && speed <= threshold * scale * 10) {
        alive = false;
        setImmediate(to as T);
        onDone(true);
        return;
      }
      setImmediate(x as T);
      rafId = requestAnimationFrame(step);
    };
    rafId = requestAnimationFrame(step);
    return (completed) => {
      if (!alive) return;
      alive = false;
      cancelAnimationFrame(rafId);
      onDone(completed);
    };
  };

  const startAnim = (anim: AnyAnim) => {
    const startVal = typeof current === "number" ? current : 0;
    if (anim[ANIM_BRAND] === "delay") {
      if (anim.delayMs <= 0) {
        startAnim(anim.inner);
        return;
      }
      let alive = true;
      const timer = setTimeout(() => {
        if (!alive) return;
        alive = false;
        stopActive = null;
        startAnim(anim.inner);
      }, anim.delayMs);
      stopActive = () => {
        if (!alive) return;
        alive = false;
        clearTimeout(timer);
      };
      return;
    }
    if (anim[ANIM_BRAND] === "timing") {
      let stop: ((completed: boolean) => void) | null = null;
      stop = runTiming(startVal, anim.toValue, anim.config, (finished) => {
        if (stopActive === stop) stopActive = null;
        anim.callback?.(finished, current as number);
      });
      stopActive = stop;
      return;
    }
    if (anim[ANIM_BRAND] === "spring") {
      let stop: ((completed: boolean) => void) | null = null;
      stop = runSpring(startVal, anim.toValue, anim.config, (finished) => {
        if (stopActive === stop) stopActive = null;
        anim.callback?.(finished, current as number);
      });
      stopActive = stop;
      return;
    }
    // Repeat
    const { inner, reps, reverse, callback } = anim;
    const origin = startVal;
    let count = 0;
    let alive = true;
    let innerStop: ((completed: boolean) => void) | null = null;
    let stop: ((completed: boolean) => void) | null = null;
    const nextRep = () => {
      if (!alive) return;
      if (reps >= 0 && count >= reps) {
        alive = false;
        if (stopActive === stop) stopActive = null;
        callback?.(true, current as number);
        return;
      }
      if (reps < 0 && isInstantInner(inner)) {
        alive = false;
        if (stopActive === stop) stopActive = null;
        setImmediate(inner.toValue as T);
        queueMicrotask(() => callback?.(true, current as number));
        return;
      }
      const goingBack = reverse && count % 2 === 1;
      const from = goingBack ? inner.toValue : origin;
      const to = goingBack ? origin : inner.toValue;
      setImmediate(from as T);
      count++;
      const done = (finished: boolean) => {
        if (!finished || !alive) return;
        nextRep();
      };
      innerStop = inner[ANIM_BRAND] === "timing"
        ? runTiming(from, to, inner.config, done)
        : runSpring(from, to, inner.config, done);
    };
    stop = (completed) => {
      if (!alive) return;
      alive = false;
      innerStop?.(false);
      callback?.(completed, current as number);
    };
    stopActive = stop;
    nextRep();
  };

  const sv: InternalSharedValue<T> = {
    get value() {
      activeTracker?.add(sv as InternalSharedValue<unknown>);
      return current;
    },
    set value(next: T) {
      cancel();
      if (isAnim(next)) {
        startAnim(next);
        return;
      }
      setImmediate(next);
    },
    get() {
      return sv.value;
    },
    set(next) {
      sv.value = typeof next === "function" ? (next as (prev: T) => T)(current) : next;
    },
    _subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    _cancel: cancel,
  };
  return sv;
}

export function useSharedValue<T>(initialValue: T): SharedValue<T> {
  const ref = useRef<InternalSharedValue<T> | null>(null);
  if (ref.current === null) ref.current = createSharedValue(initialValue);
  useEffect(() => () => ref.current?._cancel(), []);
  return ref.current;
}

export function cancelAnimation<T>(sharedValue: SharedValue<T>): void {
  (sharedValue as InternalSharedValue<T>)?._cancel?.();
}

type AnimatedStyleUpdater = () => Record<string, unknown>;
type AnimatedStyleDescriptor = { readonly [STYLE_BRAND]: AnimatedStyleUpdater };

function isAnimatedStyle(value: unknown): value is AnimatedStyleDescriptor {
  return typeof value === "object" && value !== null && STYLE_BRAND in value;
}

export function useAnimatedStyle<T extends Record<string, unknown>>(updater: () => T): T {
  return { [STYLE_BRAND]: updater } as unknown as T;
}

export function useAnimatedReaction<T>(
  prepare: () => T,
  react: (current: T, previous: T | null) => void,
): void {
  const prepareRef = useRef(prepare);
  const reactRef = useRef(react);
  useLayoutEffect(() => {
    prepareRef.current = prepare;
    reactRef.current = react;
  });
  useEffect(() => {
    const deps = new Set<InternalSharedValue<unknown>>();
    let prev: T | null = null;
    const unsubs = new Map<InternalSharedValue<unknown>, () => void>();
    const sync = () => {
      const nextDeps = new Set<InternalSharedValue<unknown>>();
      const next = runTracked(() => prepareRef.current(), nextDeps);
      for (const dep of nextDeps) {
        if (!unsubs.has(dep)) unsubs.set(dep, dep._subscribe(sync));
      }
      if (!Object.is(next, prev)) {
        const before = prev;
        prev = next;
        reactRef.current(next, before);
      }
    };
    const initial = runTracked(() => prepareRef.current(), deps);
    prev = initial;
    for (const dep of deps) unsubs.set(dep, dep._subscribe(sync));
    return () => {
      for (const unsub of unsubs.values()) unsub();
    };
  }, []);
}

const UNITLESS = new Set(["opacity", "zIndex", "flex", "flexGrow", "flexShrink", "fontWeight"]);

function toCssTransform(transforms: unknown): string {
  if (!Array.isArray(transforms)) return typeof transforms === "string" ? transforms : "";
  const parts: string[] = [];
  for (const item of transforms) {
    if (!item || typeof item !== "object") continue;
    for (const [key, raw] of Object.entries(item as Record<string, unknown>)) {
      if (typeof raw === "number") {
        const unit = key.startsWith("translate") || key === "perspective"
          ? "px"
          : key.startsWith("rotate") || key.startsWith("skew")
            ? "deg"
            : "";
        parts.push(`${key}(${raw}${unit})`);
      } else if (typeof raw === "string") {
        parts.push(`${key}(${raw})`);
      }
    }
  }
  return parts.join(" ");
}

function applyAnimatedStylesToDom(
  el: HTMLElement,
  merged: Record<string, unknown>,
  prevKeys: Set<string>,
): void {
  const nextKeys = new Set<string>();
  const style = el.style as unknown as Record<string, string>;
  for (const [key, val] of Object.entries(merged)) {
    if (val === undefined || val === null) continue;
    nextKeys.add(key);
    if (key === "transform") {
      style.transform = toCssTransform(val);
    } else if (typeof val === "number") {
      style[key] = UNITLESS.has(key) ? String(val) : `${val}px`;
    } else {
      style[key] = String(val);
    }
  }
  for (const oldKey of prevKeys) {
    if (!nextKeys.has(oldKey)) style[oldKey] = "";
  }
  prevKeys.clear();
  for (const key of nextKeys) prevKeys.add(key);
}

interface EnteringAnimation {
  readonly kind: "fade" | "fadeUp";
  readonly delayMs: number;
  readonly durationMs: number;
  delay(ms: number): EnteringAnimation;
  duration(ms: number): EnteringAnimation;
  springify(): EnteringAnimation;
  damping(d: number): EnteringAnimation;
}

function makeEntering(kind: "fade" | "fadeUp", delayMs = 0, durationMs = 220): EnteringAnimation {
  return {
    kind,
    delayMs,
    durationMs,
    delay: (ms) => makeEntering(kind, ms, durationMs),
    duration: (ms) => makeEntering(kind, delayMs, ms),
    springify: () => makeEntering(kind, delayMs, durationMs),
    damping: () => makeEntering(kind, delayMs, durationMs),
  };
}

export const FadeIn: EnteringAnimation = makeEntering("fade");
export const FadeInUp: EnteringAnimation = makeEntering("fadeUp");

function splitStyles(
  input: StyleProp<ViewStyle>,
  staticOut: unknown[],
  updatersOut: AnimatedStyleUpdater[],
): void {
  if (!input) return;
  if (Array.isArray(input)) {
    for (const item of input) splitStyles(item as StyleProp<ViewStyle>, staticOut, updatersOut);
    return;
  }
  if (isAnimatedStyle(input)) {
    updatersOut.push(input[STYLE_BRAND]);
    return;
  }
  staticOut.push(input);
}

type AnimatedViewProps = ComponentProps<typeof View> & {
  entering?: EnteringAnimation;
  exiting?: unknown;
  layout?: unknown;
};

const AnimatedView = forwardRef<View, AnimatedViewProps>(function AnimatedView(
  { style, entering, exiting: _exiting, layout: _layout, ...rest },
  forwardedRef: Ref<View>,
) {
  const nodeRef = useRef<HTMLElement | null>(null);
  const prevKeysRef = useRef<Set<string>>(new Set());
  const staticParts: unknown[] = [];
  const updaters: AnimatedStyleUpdater[] = [];
  splitStyles(style, staticParts, updaters);

  const initialDeps = new Set<InternalSharedValue<unknown>>();
  const evaluated = updaters.length > 0
    ? runTracked(() => Object.assign({}, ...updaters.map((u) => u())), initialDeps)
    : null;

  const updatersRef = useRef(updaters);
  const unsubsRef = useRef<Map<InternalSharedValue<unknown>, () => void>>(new Map());
  const flushRef = useRef<() => void>(() => undefined);
  useLayoutEffect(() => {
    updatersRef.current = updaters;
    if (evaluated) {
      prevKeysRef.current = new Set(Object.keys(evaluated));
    }
    const unsubs = unsubsRef.current;
    const flush = () => {
      const el = nodeRef.current;
      const nextDeps = new Set<InternalSharedValue<unknown>>();
      const merged = runTracked(() => Object.assign({}, ...updatersRef.current.map((u) => u())), nextDeps);
      for (const dep of nextDeps) {
        if (!unsubs.has(dep)) unsubs.set(dep, dep._subscribe(() => flushRef.current()));
      }
      if (el) applyAnimatedStylesToDom(el, merged, prevKeysRef.current);
    };
    flushRef.current = flush;
    for (const [dep, unsub] of unsubs) {
      if (!initialDeps.has(dep)) {
        unsub();
        unsubs.delete(dep);
      }
    }
    if (updaters.length > 0) {
      for (const dep of initialDeps) {
        if (!unsubs.has(dep)) unsubs.set(dep, dep._subscribe(() => flushRef.current()));
      }
    }
  });

  useEffect(() => {
    const unsubs = unsubsRef.current;
    return () => {
      for (const unsub of unsubs.values()) unsub();
      unsubs.clear();
    };
  }, []);

  // Optional entering transition (FadeIn / FadeInUp), skipped under prefers-reduced-motion.
  const enteringRef = useRef(entering);
  useLayoutEffect(() => {
    const initialEntering = enteringRef.current;
    if (!initialEntering || shouldSkipMotion(ReduceMotion.System)) return;
    const el = nodeRef.current;
    if (!el) return;
    el.style.opacity = "0";
    if (initialEntering.kind === "fadeUp") el.style.transform = "translateY(12px)";
    let raf2 = 0;
    let clearTimer: ReturnType<typeof setTimeout> | undefined;
    const raf1 = requestAnimationFrame(() => {
      el.style.transition = `opacity ${initialEntering.durationMs}ms ease-out ${initialEntering.delayMs}ms, transform ${initialEntering.durationMs}ms ease-out ${initialEntering.delayMs}ms`;
      raf2 = requestAnimationFrame(() => {
        el.style.opacity = "1";
        if (initialEntering.kind === "fadeUp") el.style.transform = "translateY(0px)";
        clearTimer = setTimeout(() => {
          el.style.transition = "";
          if (initialEntering.kind === "fadeUp") el.style.transform = "";
        }, initialEntering.delayMs + initialEntering.durationMs + 30);
      });
    });
    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
      if (clearTimer !== undefined) clearTimeout(clearTimer);
    };
  }, []);

  const setRef = (node: View | null) => {
    nodeRef.current = typeof HTMLElement !== "undefined" && node instanceof HTMLElement ? node : null;
    if (typeof forwardedRef === "function") forwardedRef(node);
    else if (forwardedRef && typeof forwardedRef === "object") {
      (forwardedRef as { current: View | null }).current = node;
    }
  };

  const mergedStyle = evaluated ? [...staticParts, evaluated] : staticParts;
  return <View ref={setRef} style={mergedStyle as StyleProp<ViewStyle>} {...rest} />;
});

/** Stubs imported by react-native-gesture-handler's reanimatedWrapper on web. */
export function setGestureState(): void {
  // No-op on web.
}

export function useEvent<T extends (...args: unknown[]) => unknown>(handler: T): T {
  return handler;
}

const Animated = { View: AnimatedView };
export default Animated;
