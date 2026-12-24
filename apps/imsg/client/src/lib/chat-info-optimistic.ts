import { formatAddress } from "@shared/address";
import type { Contact } from "@shared/types";

export interface ChatInfoData {
  displayName: string | null;
  isGroup: boolean;
  participants: Contact[];
}

/** Optimistically adds a participant if not already present (case-insensitive on address). */
export function addParticipantOptimistic(info: ChatInfoData, address: string): ChatInfoData {
  const trimmed = address.trim();
  const needle = trimmed.toLowerCase();
  if (!needle) return info;
  if (info.participants.some((p) => p.address.toLowerCase() === needle)) return info;
  return {
    ...info,
    participants: [...info.participants, { address: trimmed, name: formatAddress(trimmed) }],
  };
}

/** Optimistically removes a participant by address (case-insensitive). */
export function removeParticipantOptimistic(info: ChatInfoData, address: string): ChatInfoData {
  const needle = address.trim().toLowerCase();
  const next = info.participants.filter((p) => p.address.toLowerCase() !== needle);
  if (next.length === info.participants.length) return info;
  return { ...info, participants: next };
}
