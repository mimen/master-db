export type FontSource = string | number | { readonly uri?: string | null; readonly display?: FontDisplay };

const loaded = new Set<string>();

export function resolveFontUri(source: FontSource): string | null {
  if (typeof source === "string") return source || null;
  if (source && typeof source === "object" && typeof source.uri === "string") {
    return source.uri || null;
  }
  return null;
}

export function isLoaded(fontFamily: string): boolean {
  return loaded.has(fontFamily);
}

export async function loadAsync(
  fontFamilyOrMap: string | Record<string, FontSource>,
  source?: FontSource,
): Promise<void> {
  const map: Record<string, FontSource> =
    typeof fontFamilyOrMap === "string"
      ? source !== undefined
        ? { [fontFamilyOrMap]: source }
        : {}
      : fontFamilyOrMap;

  if (typeof FontFace === "undefined" || typeof document === "undefined" || !document.fonts) {
    for (const family of Object.keys(map)) loaded.add(family);
    return;
  }

  await Promise.all(
    Object.entries(map).map(async ([family, fontSource]) => {
      if (loaded.has(family)) return;
      const uri = resolveFontUri(fontSource);
      if (!uri) return;
      const descriptors: FontFaceDescriptors =
        typeof fontSource === "object" && fontSource !== null && fontSource.display
          ? { display: fontSource.display }
          : { display: "auto" };
      const face = new FontFace(family, `url("${uri}")`, descriptors);
      document.fonts.add(face);
      await face.load();
      loaded.add(family);
    }),
  );
}
