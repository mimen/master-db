export const ImpactFeedbackStyle = {
  Light: "light",
  Medium: "medium",
  Heavy: "heavy",
  Rigid: "rigid",
  Soft: "soft",
} as const;

export const NotificationFeedbackType = {
  Success: "success",
  Warning: "warning",
  Error: "error",
} as const;

export async function impactAsync(): Promise<void> {
  // No-op on web.
}

export async function notificationAsync(): Promise<void> {
  // No-op on web.
}

export async function selectionAsync(): Promise<void> {
  // No-op on web.
}
