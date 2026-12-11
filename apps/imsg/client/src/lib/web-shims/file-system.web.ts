export const cacheDirectory: string | null = null;

export const EncodingType = {
  UTF8: "utf8",
  Base64: "base64",
} as const;

export async function writeAsStringAsync(): Promise<void> {
  // Native cache files are not used on web.
}

export async function deleteAsync(): Promise<void> {
  // Native cache files are not used on web.
}
