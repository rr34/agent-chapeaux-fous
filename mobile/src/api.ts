import type { CorrespondenceBatch } from '../modules/time-v3-native/src/TimeV3NativeModule';
import { productionServerUrl } from './config';
import type { AgentContact, AgentRequest, ConnectionSettings, Health, MusicFile, MusicNarration, PreparedConcert } from './types';

export type CorrespondenceSyncResult = {
  protocol: 'timev3.android-correspondence-sync';
  version: 1;
  status: 'complete';
  synchronizedAtUtc: string;
  contacts: {
    received: number;
    created: number;
    updated: number;
    matched: number;
    observationsCreated: number;
    methodsCreated: number;
  };
  correspondence: {
    received: number;
    created: number;
    updated: number;
    deduplicated: number;
  };
};

const developmentHttpHosts = new Set(['localhost', '127.0.0.1', '10.0.2.2']);

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number | null = null,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

type DevicePairing = {
  deviceCode: string;
  userCode: string;
  expiresIn: number;
  interval: number;
  verificationUri: string;
  verificationUriComplete: string;
};

type DevicePairingResult = {
  pending: boolean;
  interval?: number;
  token?: string;
};

async function pairingRequest<T>(path: string, body: unknown): Promise<T> {
  const response = await fetch(`${productionServerUrl}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body),
  });
  const result = await response.json().catch(() => ({})) as { error?: unknown };
  if (!response.ok && response.status !== 202) {
    throw new ApiError(result.error ? String(result.error) : `Server returned HTTP ${response.status}.`, response.status);
  }
  return result as T;
}

export function beginDevicePairing(): Promise<DevicePairing> {
  return pairingRequest('/api/device/pairings', { deviceName: 'Time V3 mobile app' });
}

export function pollDevicePairing(deviceCode: string): Promise<DevicePairingResult> {
  return pairingRequest('/api/device/pairings/token', { deviceCode });
}

export function normalizeBaseUrl(value: string): string {
  const candidate = value.trim().replace(/\/+$/, '');
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new ApiError('Enter a complete server URL, such as https://agent.example.com.');
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new ApiError('The server URL cannot contain credentials, a query, or a fragment.');
  }
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && developmentHttpHosts.has(parsed.hostname))) {
    throw new ApiError('Use HTTPS. Plain HTTP is allowed only for localhost or the Android emulator.');
  }
  return parsed.toString().replace(/\/+$/, '');
}

export async function requestJson<T>(
  settings: ConnectionSettings,
  path: string,
  init: RequestInit = {},
  timeoutMs = 15_000,
): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${settings.baseUrl}${path}`, {
      ...init,
      cache: 'no-store',
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${settings.deviceCredential}`,
        ...init.headers,
      },
    });
    let body: unknown = {};
    try {
      body = await response.json();
    } catch {
      // A useful HTTP error is returned below when a proxy sends non-JSON.
    }
    if (!response.ok) {
      const message = typeof body === 'object' && body !== null && 'error' in body
        ? String((body as { error: unknown }).error)
        : `Server returned HTTP ${response.status}.`;
      throw new ApiError(message, response.status);
    }
    return body as T;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (controller.signal.aborted || (error instanceof Error && error.name === 'AbortError')) {
      throw new ApiError(`The server did not respond within ${Math.round(timeoutMs / 1_000)} seconds.`);
    }
    throw new ApiError(error instanceof Error ? error.message : 'Could not reach the server.');
  } finally {
    clearTimeout(timeout);
  }
}

export async function verifyConnection(settings: ConnectionSettings): Promise<Health> {
  const health = await requestJson<Health>(settings, '/health');
  await requestJson<{ requests: AgentRequest[] }>(settings, '/api/requests?limit=1');
  return health;
}

export async function fetchRequests(settings: ConnectionSettings, limit = 40): Promise<AgentRequest[]> {
  const result = await requestJson<{ requests: AgentRequest[] }>(
    settings,
    `/api/requests?limit=${Math.min(100, Math.max(1, limit))}`,
  );
  return result.requests;
}

export async function fetchContacts(
  settings: ConnectionSettings,
  deviceId: string | null,
): Promise<AgentContact[]> {
  const path = deviceId
    ? `/api/mobile/contacts?deviceId=${encodeURIComponent(deviceId)}&limit=10000`
    : '/api/contacts?scope=active&limit=10000';
  const result = await requestJson<{ contacts: AgentContact[] }>(settings, path);
  return result.contacts;
}

export async function updateAgentContact(
  settings: ConnectionSettings,
  contact: AgentContact,
  updates: Partial<Pick<AgentContact,
    'displayName' | 'givenName' | 'familyName' | 'organizationName' | 'birthDate' | 'notes' | 'methods' | 'tags'>>,
): Promise<AgentContact> {
  const result = await requestJson<{ contact: AgentContact }>(settings, `/api/contacts/${contact.id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ version: contact.version, ...updates }),
  });
  return result.contact;
}

export async function fetchMusic(settings: ConnectionSettings): Promise<MusicFile[]> {
  const result = await requestJson<{ files: MusicFile[]; supportsDirectDelivery?: boolean }>(settings, '/api/music?limit=500');
  return result.files.map((file) => ({ ...file, supportsDirectDelivery: result.supportsDirectDelivery }));
}

export async function directMusicUrl(settings: ConnectionSettings, file: MusicFile) {
  if (!file.supportsDirectDelivery) return null;
  const result = await requestJson<{ url: string; direct: boolean }>(settings, `${file.streamUrl}?delivery=url`);
  if (!result.direct) return null;
  if (!/^https:\/\/[a-z0-9.-]+\.r2\.cloudflarestorage\.com\//iu.test(result.url)) {
    throw new ApiError('The server returned an invalid R2 playback URL.');
  }
  return result.url;
}

export function musicSource(settings: ConnectionSettings, file: MusicFile, directUrl: string | null) {
  if (directUrl) return { uri: directUrl, name: file.title };
  return {
    uri: `${settings.baseUrl}${file.streamUrl}`,
    headers: { Authorization: `Bearer ${settings.deviceCredential}` },
    name: file.title,
  };
}

export function narrationSource(settings: ConnectionSettings, narration: MusicNarration, title: string) {
  return {
    uri: `${settings.baseUrl}${narration.streamUrl}`,
    headers: { Authorization: `Bearer ${settings.deviceCredential}` },
    name: title,
  };
}

export async function generateMusicNarration(
  settings: ConnectionSettings,
  text: string,
): Promise<MusicNarration> {
  const result = await requestJson<{ narration: MusicNarration }>(settings, '/api/music/narrations', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text }),
  }, 120_000);
  return result.narration;
}

export async function createPreparedConcert(
  settings: ConnectionSettings,
  input: {
    voiceVolume: number;
    items: Array<
      | { kind: 'narration'; queueIndex: number; text: string; sourceNarrationId: string }
      | { kind: 'music'; queueIndex: number; fileId: number }
    >;
  },
): Promise<PreparedConcert> {
  const result = await requestJson<{ concert: PreparedConcert }>(settings, '/api/music/prepared-concerts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  }, 120_000);
  return result.concert;
}

export async function discardPreparedConcert(settings: ConnectionSettings, concertId: string): Promise<void> {
  await requestJson(settings, `/api/music/prepared-concerts/${encodeURIComponent(concertId)}`, { method: 'DELETE' });
}

export function preparedConcertSource(settings: ConnectionSettings, streamUrl: string, name: string) {
  return { uri: `${settings.baseUrl}${streamUrl}`, name };
}

export async function submitText(settings: ConnectionSettings, text: string): Promise<{ requestId: string }> {
  return requestJson(settings, '/api/requests', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text }),
  });
}

export async function submitVoice(
  settings: ConnectionSettings,
  recordingUri: string,
): Promise<{ requestId: string; fileId: number }> {
  const recordingResponse = await fetch(recordingUri);
  const audio = await recordingResponse.blob();
  return requestJson(settings, '/api/voice', {
    method: 'POST',
    headers: { 'Content-Type': audio.type || 'audio/mp4' },
    body: audio,
  }, 60_000);
}

export async function synchronizeCorrespondence(
  settings: ConnectionSettings,
  batch: CorrespondenceBatch,
): Promise<CorrespondenceSyncResult> {
  return requestJson(settings, '/api/mobile/correspondence-sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      protocol: 'timev3.android-correspondence-sync',
      version: 1,
      deviceId: batch.deviceId,
      contacts: batch.contacts,
      correspondence: batch.correspondence,
    }),
  }, 180_000);
}

