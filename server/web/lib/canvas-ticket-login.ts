import { adminLoginActive, memberLoginActive } from '@/lib/auth';
import type { AppFrameTicket } from '@/lib/auth/tokens';

/**
 * The login a canvas's frame ticket names, looked up again: the frame is read
 * in that login's own scope, so one that lost the canvas since the ticket was
 * made loses it here too. `refused`: what the route's 401 says.
 */
export async function canvasTicketLogin(
  ticket: AppFrameTicket,
): Promise<{ login: string } | { refused: string }> {
  if (ticket.shareId) return { refused: 'frame ticket required' };
  if (ticket.actorId) {
    return (await adminLoginActive(ticket.actorId))
      ? { login: ticket.actorId }
      : { refused: 'admin session required' };
  }
  if (ticket.loginId && ticket.clientEpoch === undefined) {
    return (await memberLoginActive(ticket.loginId))
      ? { login: ticket.loginId }
      : { refused: 'member session required' };
  }
  return { refused: 'frame ticket required' };
}
