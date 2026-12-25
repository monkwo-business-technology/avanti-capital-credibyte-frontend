/**
 * Notification outbox administration. The outbox itself lives outside the domain model (backend table); resending a
 * failed message is still an operation, so it is permission-checked and audited here, in the same way as commands.
 */
import { audit, guard, type CommandResult, type Ctx } from "./commands";

export type OutboxResend = { id: string; event: string; channel: string; recipient: string };

/** Records an administrator's request to resend an outbox message (the API then re-queues it). */
export function recordNotificationResend(ctx: Ctx, msg: OutboxResend): CommandResult {
  guard(ctx, "notifications.outbox.retry", "NOTIFICATION_RESEND", "Notification", msg.id, msg.event);
  audit(ctx, {
    action: "NOTIFICATION_RESEND",
    entityType: "Notification",
    entityId: msg.id,
    entityLabel: msg.event,
    summary: `Resend of ${msg.channel.toLowerCase()} notification "${msg.event}" to ${msg.recipient} requested`,
  });
  return { message: "Message queued to be sent again." };
}
