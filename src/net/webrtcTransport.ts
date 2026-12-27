import { joinRoom, type Room } from 'trystero';
import type {
  TransportAdapter,
  WebRtcTransportOptions,
  WireMessage,
} from './types.ts';

export const DEFAULT_WEBRTC_APP_ID = 'world-peace-ink-v1';

type TrysteroDataPayload =
  | null
  | string
  | number
  | boolean
  | TrysteroDataPayload[]
  | { [key: string]: TrysteroDataPayload };

export function createWebRtcTransport(
  options: WebRtcTransportOptions,
): TransportAdapter {
  const messageHandlers = new Set<(message: WireMessage, peerId: string) => void>();
  const peerJoinHandlers = new Set<(peerId: string) => void>();
  const peerLeaveHandlers = new Set<(peerId: string) => void>();
  const errorHandlers = new Set<(error: Error) => void>();

  let disconnected = false;

  const room: Room = joinRoom(
    {
      appId: options.appId ?? DEFAULT_WEBRTC_APP_ID,
      password: options.roomSecret,
    },
    options.roomId,
    (details) => {
      const err = new Error(`WebRTC room join error: ${details.error}`);
      for (const handler of errorHandlers) {
        handler(err);
      }
    },
  );

  const [sendAction, getAction] = room.makeAction<TrysteroDataPayload>('wp');

  getAction((data, peerId) => {
    if (disconnected) {
      return;
    }
    const msg = data as unknown as WireMessage;
    for (const handler of messageHandlers) {
      handler(msg, peerId);
    }
  });

  room.onPeerJoin((peerId) => {
    if (disconnected) {
      return;
    }
    for (const handler of peerJoinHandlers) {
      handler(peerId);
    }
  });

  room.onPeerLeave((peerId) => {
    if (disconnected) {
      return;
    }
    for (const handler of peerLeaveHandlers) {
      handler(peerId);
    }
  });

  return {
    kind: 'webrtc',
    async send(message: WireMessage): Promise<void> {
      if (disconnected) {
        return;
      }
      await sendAction(message as unknown as TrysteroDataPayload);
    },
    onMessage(handler): void {
      messageHandlers.add(handler);
    },
    onPeerJoin(handler): void {
      peerJoinHandlers.add(handler);
    },
    onPeerLeave(handler): void {
      peerLeaveHandlers.add(handler);
    },
    onError(handler): void {
      errorHandlers.add(handler);
    },
    async disconnect(): Promise<void> {
      if (disconnected) {
        return;
      }
      disconnected = true;
      messageHandlers.clear();
      peerJoinHandlers.clear();
      peerLeaveHandlers.clear();
      errorHandlers.clear();
      await room.leave();
    },
  };
}
