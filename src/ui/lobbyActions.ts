import type { Locale } from '../i18n/messages.ts';
import {
  PublicLobbyBrowser,
  PublicLobbyPublisher,
  type LobbyBrowserStatus,
} from '../net/lobbyClient.ts';
import type { LobbyEntry } from '../net/publicLobby.ts';
import type { RoomSession } from './session.ts';
import { resolveConfiguredNetworkSettings, savePublicPeer } from './storage.ts';

export interface LobbyControllerDeps {
  getSession: () => RoomSession | null;
  getLocale: () => Locale;
  getNetworkDrafts: () => { webrtcTimeoutDraft: string; mqttBrokersDraft: string; mqttConnectTimeoutMs: number };
  isDisposed: () => boolean;
  isPublicPanelOpen: () => boolean;
  onRender: () => void;
  onPublicBoardChange: () => void;
}

export class LobbyController {
  private readonly deps: LobbyControllerDeps;
  private browser: PublicLobbyBrowser | null = null;
  status: LobbyBrowserStatus = 'idle';
  entries: LobbyEntry[] = [];

  constructor(deps: LobbyControllerDeps) {
    this.deps = deps;
  }

  findEntry(roomId: string | undefined): LobbyEntry | undefined {
    return roomId ? this.entries.find((item) => item.roomId === roomId) : undefined;
  }

  startBrowser(): void {
    this.stopBrowser();
    const { webrtcTimeoutDraft, mqttBrokersDraft, mqttConnectTimeoutMs } = this.deps.getNetworkDrafts();
    const { mqttBrokers } = resolveConfiguredNetworkSettings(webrtcTimeoutDraft, mqttBrokersDraft);
    this.browser = new PublicLobbyBrowser({
      brokers: mqttBrokers,
      connectTimeoutMs: mqttConnectTimeoutMs,
      onStatus: (status) => {
        if (this.deps.isDisposed() || !this.deps.isPublicPanelOpen()) return;
        this.status = status;
        this.deps.onPublicBoardChange();
      },
      onUpdate: (entries) => {
        if (this.deps.isDisposed() || !this.deps.isPublicPanelOpen()) return;
        this.entries = entries;
        this.deps.onPublicBoardChange();
      },
    });
    void this.browser.start();
  }

  stopBrowser(): void {
    if (this.browser) {
      this.browser.dispose();
      this.browser = null;
    }
    this.status = 'idle';
    this.entries = [];
  }

  async publishCurrentRoom(): Promise<void> {
    const current = this.deps.getSession();
    if (!current || !current.freshHost || current.started || current.lobbyPublishing) return;
    if (current.lobbyPublisher?.isActive()) return;

    current.isPublic = true;
    current.sync.enableStrictPeerLock();
    savePublicPeer(current.roomId);
    current.lobbyPublishing = true;
    current.lobbyError = false;
    this.deps.onRender();

    const { webrtcTimeoutDraft, mqttBrokersDraft, mqttConnectTimeoutMs } = this.deps.getNetworkDrafts();
    const { mqttBrokers } = resolveConfiguredNetworkSettings(webrtcTimeoutDraft, mqttBrokersDraft);
    const publisher = new PublicLobbyPublisher({
      listing: current.lobbyListing,
      roomId: current.roomId,
      roomSecret: current.roomSecret,
      code: current.shortCode,
      locale: this.deps.getLocale(),
      brokers: mqttBrokers,
      connectTimeoutMs: mqttConnectTimeoutMs,
    });
    current.lobbyPublisher = publisher;

    try {
      await publisher.publish();
      if (this.deps.isDisposed() || this.deps.getSession() !== current || current.lobbyPublisher !== publisher) {
        await publisher.unpublish();
        return;
      }
      current.lobbyPublishing = false;
      current.lobbyError = false;
      this.deps.onRender();
    } catch {
      await publisher.unpublish();
      if (this.deps.isDisposed() || this.deps.getSession() !== current || current.lobbyPublisher !== publisher) {
        return;
      }
      current.lobbyPublisher = null;
      current.lobbyPublishing = false;
      current.lobbyError = true;
      this.deps.onRender();
    }
  }

  async unpublishCurrentRoom(): Promise<void> {
    const current = this.deps.getSession();
    if (!current) return;
    const publisher = current.lobbyPublisher;
    current.lobbyPublisher = null;
    current.lobbyPublishing = false;
    current.lobbyError = false;
    this.deps.onRender();
    if (publisher) {
      await publisher.unpublish();
    }
  }

  unpublishBackground(session: RoomSession | null): void {
    const pub = session?.lobbyPublisher;
    if (pub && session) {
      session.lobbyPublisher = null;
      session.lobbyPublishing = false;
      void pub.unpublish();
    }
  }
}
