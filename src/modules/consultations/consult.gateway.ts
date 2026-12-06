import { Logger, UsePipes, ValidationPipe } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import {
  ConnectedSocket,
  MessageBody,
  type OnGatewayConnection,
  type OnGatewayInit,
  SubscribeMessage,
  WebSocketGateway,
  WsException,
} from '@nestjs/websockets';
import { type Namespace, type Socket } from 'socket.io';
import { type AccessTokenPayload } from '../../common/auth/auth-user';
import { AppException } from '../../common/exceptions/app.exception';
import { CONSULT_NAMESPACE, ConsultEventsService, roomOf } from './consult-events.service';
import { ConsultationsService } from './consultations.service';
import { SendMessageDto } from './dto/consultation.dto';

interface SocketData {
  userId: string;
}

interface RoomPayload {
  consultationId: string;
}

/**
 * Live consult chat. Connect to namespace `/consult` with `auth: { token: <access token> }`, then:
 * - emit `join` { consultationId } → ack with the consultation; you receive `message`, `typing`, `read`, `status`, `prescription`
 * - emit `message` { consultationId, clientMessageId, body, attachmentFileIds } → ack with the saved message
 * - emit `typing` { consultationId } and `read` { consultationId }
 * Errors arrive as an `exception` event (same body as REST errors).
 */
@WebSocketGateway({ namespace: CONSULT_NAMESPACE, cors: { origin: true, credentials: true } })
@UsePipes(
  new ValidationPipe({
    whitelist: true,
    transform: true,
    exceptionFactory: (errors) =>
      new WsException({ code: 'VALIDATION_FAILED', details: errors.map((e) => e.constraints) }),
  }),
)
export class ConsultGateway implements OnGatewayInit, OnGatewayConnection {
  private readonly logger = new Logger(ConsultGateway.name);

  constructor(
    private readonly jwt: JwtService,
    private readonly consultations: ConsultationsService,
    private readonly events: ConsultEventsService,
  ) {}

  afterInit(server: Namespace): void {
    this.events.attach(server);
  }

  async handleConnection(client: Socket): Promise<void> {
    const auth = client.handshake.auth as { token?: string };
    const header = client.handshake.headers.authorization;
    const token =
      auth?.token ??
      (typeof client.handshake.query.token === 'string'
        ? client.handshake.query.token
        : undefined) ??
      (header?.startsWith('Bearer ') ? header.slice(7) : undefined);
    if (!token) return this.reject(client, 'Authentication required');
    try {
      const payload = await this.jwt.verifyAsync<AccessTokenPayload>(token);
      (client.data as SocketData).userId = payload.sub;
    } catch {
      this.reject(client, 'Access token is invalid or expired');
    }
  }

  @SubscribeMessage('join')
  async join(
    @ConnectedSocket() client: Socket,
    @MessageBody() body: RoomPayload,
  ): Promise<unknown> {
    const userId = this.userOf(client);
    const consultation = await this.consultations.join(userId, String(body?.consultationId ?? ''));
    await client.join(roomOf(consultation.id));
    client
      .to(roomOf(consultation.id))
      .emit('presence', { consultationId: consultation.id, userId, online: true });
    return consultation;
  }

  @SubscribeMessage('leave')
  async leave(
    @ConnectedSocket() client: Socket,
    @MessageBody() body: RoomPayload,
  ): Promise<{ left: boolean }> {
    const room = roomOf(String(body?.consultationId ?? ''));
    await client.leave(room);
    client.to(room).emit('presence', {
      consultationId: body?.consultationId,
      userId: this.userOf(client),
      online: false,
    });
    return { left: true };
  }

  @SubscribeMessage('message')
  async message(
    @ConnectedSocket() client: Socket,
    @MessageBody() body: SendMessageDto & RoomPayload,
  ): Promise<unknown> {
    const userId = this.userOf(client);
    const { consultationId, ...dto } = body;
    return this.consultations.send(userId, String(consultationId ?? ''), dto);
  }

  @SubscribeMessage('typing')
  typing(@ConnectedSocket() client: Socket, @MessageBody() body: RoomPayload): void {
    const room = roomOf(String(body?.consultationId ?? ''));
    if (client.rooms.has(room))
      client
        .to(room)
        .emit('typing', { consultationId: body.consultationId, userId: this.userOf(client) });
  }

  @SubscribeMessage('read')
  async read(
    @ConnectedSocket() client: Socket,
    @MessageBody() body: RoomPayload,
  ): Promise<{ marked: number }> {
    return {
      marked: await this.consultations.markRead(
        this.userOf(client),
        String(body?.consultationId ?? ''),
      ),
    };
  }

  private userOf(client: Socket): string {
    const userId = (client.data as Partial<SocketData>).userId;
    if (!userId)
      throw new WsException({ code: 'UNAUTHORIZED', message: 'Authentication required' });
    return userId;
  }

  private reject(client: Socket, message: string): void {
    client.emit('exception', new AppException(401, 'UNAUTHORIZED', message).getResponse());
    client.disconnect(true);
    this.logger.debug(`Rejected socket ${client.id}: ${message}`);
  }
}
