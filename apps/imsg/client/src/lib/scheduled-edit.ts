import type { ScheduledMessageStatus } from "@shared/types";

export function scheduledStatusLabel(status: ScheduledMessageStatus): string {
  switch (status) {
    case "pending":
      return "Scheduled";
    case "in-progress":
      return "Sending…";
    case "complete":
      return "Sent";
    case "failed":
    case "interrupted":
    case "expired":
      return "Not sent";
  }
}
