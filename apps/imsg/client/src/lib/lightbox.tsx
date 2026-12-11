import { createContext, useCallback, useContext, useState } from "react";
import { LightboxModal } from "@/components/lazy-surfaces";

export interface LightboxMedia {
  guid: string;
  originalUrl?: string | null;
  thumbUrl?: string | null;
  isVideo: boolean;
}

type OpenLightbox = (items: LightboxMedia[], index: number) => void;

const LightboxContext = createContext<OpenLightbox>(() => undefined);

export function useLightbox(): OpenLightbox {
  return useContext(LightboxContext);
}

/** Full-screen media viewer: loads its modal chunk on first open. */
export function LightboxProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = useState<LightboxMedia[]>([]);
  const [index, setIndex] = useState(0);
  const [mounted, setMounted] = useState(false);

  const open = useCallback<OpenLightbox>((media, start) => {
    if (media.length === 0) return;
    setMounted(true);
    setItems(media);
    setIndex(Math.max(0, start));
  }, []);

  const close = useCallback(() => setItems([]), []);
  const go = useCallback(
    (delta: number) => setIndex((i) => Math.max(0, Math.min(items.length - 1, i + delta))),
    [items.length],
  );

  return (
    <LightboxContext.Provider value={open}>
      {children}
      {mounted && <LightboxModal items={items} index={index} onClose={close} onNavigate={go} />}
    </LightboxContext.Provider>
  );
}
