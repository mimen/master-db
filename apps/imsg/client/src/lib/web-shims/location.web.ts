export const Accuracy = {
  Lowest: 1,
  Low: 2,
  Balanced: 3,
  High: 4,
  Highest: 5,
  BestForNavigation: 6,
} as const;

export async function requestForegroundPermissionsAsync(): Promise<{ status: "granted" | "denied"; granted: boolean }> {
  if (typeof navigator === "undefined" || !navigator.geolocation) {
    return { status: "denied", granted: false };
  }
  return { status: "granted", granted: true };
}

export function getCurrentPositionAsync(options?: { accuracy?: number }): Promise<{
  coords: { latitude: number; longitude: number; accuracy: number | null };
  timestamp: number;
}> {
  return new Promise((resolve, reject) => {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      reject(new Error("Geolocation unavailable"));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) =>
        resolve({
          coords: {
            latitude: pos.coords.latitude,
            longitude: pos.coords.longitude,
            accuracy: pos.coords.accuracy,
          },
          timestamp: pos.timestamp,
        }),
      (err) => reject(new Error(err.message)),
      { enableHighAccuracy: (options?.accuracy ?? Accuracy.Balanced) >= Accuracy.High },
    );
  });
}
