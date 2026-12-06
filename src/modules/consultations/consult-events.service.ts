import { Injectable } from '@nestjs/common';
import { type Namespace } from 'socket.io';

export const CONSULT_NAMESPACE = '/consult';
export const roomOf = (consultationId: string): string => `consult:${consultationId}`;

/**
 * Lets services broadcast to consultation rooms without depending on the gateway.
 * Single-instance fan-out; add @socket.io/redis-adapter to scale horizontally.
 */
@Injectable()
export class ConsultEventsService {
  private server: Namespace | null = null;

  attach(server: Namespace): void {
    this.server = server;
  }

  emit(consultationId: string, event: string, payload: unknown): void {
    this.server?.to(roomOf(consultationId)).emit(event, payload);
  }

  /** Is any socket of this user currently in the room (to skip push notifications)? */
  async isUserOnline(consultationId: string, userId: string): Promise<boolean> {
    if (!this.server) return false;
    const sockets = await this.server.in(roomOf(consultationId)).fetchSockets();
    return sockets.some((socket) => (socket.data as { userId?: string }).userId === userId);
  }
}
