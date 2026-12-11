export interface DocumentPickerAsset {
  readonly uri: string;
  readonly name: string;
  readonly mimeType?: string;
  readonly size?: number;
}

export interface DocumentPickerResult {
  readonly canceled: boolean;
  readonly assets: DocumentPickerAsset[] | null;
}

export function getDocumentAsync(options?: { readonly multiple?: boolean }): Promise<DocumentPickerResult> {
  if (typeof document === "undefined") {
    return Promise.resolve({ canceled: true, assets: null });
  }
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = options?.multiple ?? false;
    input.onchange = () => {
      const files = Array.from(input.files ?? []);
      if (files.length === 0) {
        resolve({ canceled: true, assets: null });
        return;
      }
      resolve({
        canceled: false,
        assets: files.map((file) => ({
          uri: URL.createObjectURL(file),
          name: file.name,
          mimeType: file.type || "application/octet-stream",
          size: file.size,
        })),
      });
    };
    input.oncancel = () => resolve({ canceled: true, assets: null });
    input.click();
  });
}
