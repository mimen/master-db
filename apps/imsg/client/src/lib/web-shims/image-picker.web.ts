export interface ImagePickerAsset {
  readonly uri: string;
  readonly fileName?: string;
  readonly mimeType?: string;
  readonly fileSize?: number;
}

export interface ImagePickerResult {
  readonly canceled: boolean;
  readonly assets: ImagePickerAsset[] | null;
}

function pickFromFileInput(accept: string, multiple: boolean): Promise<ImagePickerResult> {
  if (typeof document === "undefined") {
    return Promise.resolve({ canceled: true, assets: null });
  }
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = accept;
    input.multiple = multiple;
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
          fileName: file.name,
          mimeType: file.type || "application/octet-stream",
          fileSize: file.size,
        })),
      });
    };
    input.oncancel = () => resolve({ canceled: true, assets: null });
    input.click();
  });
}

export function launchImageLibraryAsync(options?: {
  readonly allowsMultipleSelection?: boolean;
}): Promise<ImagePickerResult> {
  return pickFromFileInput("image/*,video/*", options?.allowsMultipleSelection ?? false);
}

export async function requestCameraPermissionsAsync(): Promise<{ granted: boolean; status: "granted" | "denied" }> {
  return { granted: true, status: "granted" };
}

export function launchCameraAsync(): Promise<ImagePickerResult> {
  return pickFromFileInput("image/*,video/*", false);
}
