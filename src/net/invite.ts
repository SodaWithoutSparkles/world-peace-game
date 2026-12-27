import QRCode from 'qrcode';
import type { InviteParams } from './types.ts';

function randomHex(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  globalThis.crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

export function generateRoomId(): string {
  return `wp-${randomHex(6)}`;
}

export function generateRoomSecret(): string {
  return randomHex(16);
}

export function stripJoinPath(pathname: string): string {
  return pathname.replace(/\/(?:join(?:\/index\.html|\/)?|index\.html)$/, '/');
}

export function buildInviteUrl(baseUrl: string, roomId: string, roomSecret: string): string {
  if (typeof baseUrl !== 'string' || baseUrl.trim().length === 0) {
    throw new Error('baseUrl must be a non-empty string');
  }
  if (typeof roomId !== 'string' || roomId.trim().length === 0) {
    throw new Error('roomId must be a non-empty string');
  }
  if (typeof roomSecret !== 'string' || roomSecret.trim().length === 0) {
    throw new Error('roomSecret must be a non-empty string');
  }
  // ponytail: route invites via static join/index.html so social crawlers get invite OG tags without sending #room/#k to any server
  const url = new URL(baseUrl.split('#')[0]);
  const cleanPath = stripJoinPath(url.pathname);
  url.pathname = `${cleanPath.endsWith('/') ? cleanPath : `${cleanPath}/`}join/`;
  return `${url.toString()}#room=${encodeURIComponent(roomId)}&k=${encodeURIComponent(roomSecret)}`;
}

export function parseInviteParams(urlOrHash: string): InviteParams | null {
  if (typeof urlOrHash !== 'string') {
    return null;
  }
  const trimmed = urlOrHash.trim();
  if (trimmed.length === 0) {
    return null;
  }

  let paramSource = '';
  const hashIndex = trimmed.indexOf('#');
  if (hashIndex >= 0) {
    paramSource = trimmed.slice(hashIndex + 1);
  } else if (trimmed.includes('room=') && trimmed.includes('k=')) {
    const queryIndex = trimmed.indexOf('?');
    paramSource = queryIndex >= 0 ? trimmed.slice(queryIndex + 1) : trimmed;
  } else {
    return null;
  }

  if (paramSource.startsWith('?')) {
    paramSource = paramSource.slice(1);
  }

  const params = new URLSearchParams(paramSource);
  const roomId = params.get('room')?.trim() ?? '';
  const roomSecret = params.get('k')?.trim() ?? '';
  if (roomId.length === 0 || roomSecret.length === 0) {
    return null;
  }

  return { roomId, roomSecret };
}

export async function generateInviteQrSvg(inviteUrl: string): Promise<string> {
  if (typeof inviteUrl !== 'string' || inviteUrl.trim().length === 0) {
    throw new Error('inviteUrl must be a non-empty string');
  }
  return QRCode.toString(inviteUrl, {
    type: 'svg',
    margin: 2,
    color: {
      dark: '#212531',
      light: '#fffef6',
    },
  });
}
