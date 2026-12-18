import {
  DEFAULT_APP_SETTINGS,
  DEFAULT_CONNECTION_STATE,
  DEFAULT_EXPORT_OPTIONS,
  type AppSettings,
  type ConnectionState,
  type ExportOptionConfig,
} from '../models/settings';
import type { BackgroundGoogleAuthResponse } from '../models/sync';
import type { ExportFormat } from '../models/vocab';
import type { ControllerContext } from './types';

export interface SettingsState {
  readonly settings: AppSettings;
  readonly connections: ConnectionState;
  readonly redirectUrl: string;
  readonly defaultGoogleClientId: string;
  readonly statusMessage?: string;
  readonly errorMessage?: string;
}

export type SettingsUpdatePatch = Partial<
  Pick<
    AppSettings,
    | 'simplifyRomanization'
    | 'disableRomanization'
    | 'ankiDeckTitle'
    | 'hideHomeConnections'
    | 'googleClientId'
    | 'includeNonDuolingoWords'
  >
>;

export type SettingsStateListener = (state: SettingsState) => void;

export interface SettingsControllerDeps {
  readonly getRedirectUrl?: () => string;
  readonly defaultGoogleClientId?: string;
}

interface ExtensionIdentityGlobalShape {
  readonly browser?: {
    readonly identity?: {
      readonly getRedirectURL?: (path?: string) => string;
    };
  };
  readonly chrome?: {
    readonly identity?: {
      readonly getRedirectURL?: (path?: string) => string;
    };
  };
}

const REDIRECT_URL_FALLBACK = 'Unavailable (open inside browser extension popup)';

function resolveEnvDefaultGoogleClientId(): string {
  const env = (import.meta as unknown as { readonly env?: { readonly VITE_GOOGLE_CLIENT_ID?: string } }).env;
  return typeof env?.VITE_GOOGLE_CLIENT_ID === 'string' ? env.VITE_GOOGLE_CLIENT_ID.trim() : '';
}

function resolveExtensionRedirectUrl(customGetter?: () => string): string {
  if (customGetter) {
    try {
      const value = customGetter().trim();
      if (value.length > 0) {
        return value;
      }
    } catch {
      return REDIRECT_URL_FALLBACK;
    }
  }

  const g = globalThis as unknown as ExtensionIdentityGlobalShape;
  const getters = [g.browser?.identity?.getRedirectURL, g.chrome?.identity?.getRedirectURL];
  for (const getter of getters) {
    if (typeof getter !== 'function') {
      continue;
    }
    try {
      const value = getter().trim();
      if (value.length > 0) {
        return value;
      }
    } catch {
      // Fall through to next available API or fallback string
    }
  }

  return REDIRECT_URL_FALLBACK;
}

function ensureAllExportFormats(options: readonly ExportOptionConfig[]): ExportOptionConfig[] {
  const result: ExportOptionConfig[] = [];
  const seen = new Set<ExportFormat>();

  for (const item of options) {
    if (!seen.has(item.format)) {
      seen.add(item.format);
      result.push({ format: item.format, visible: item.visible });
    }
  }

  for (const fallback of DEFAULT_EXPORT_OPTIONS) {
    if (!seen.has(fallback.format)) {
      seen.add(fallback.format);
      result.push({ ...fallback });
    }
  }

  return result;
}

export class SettingsController {
  private readonly ctx: ControllerContext;
  private readonly deps: SettingsControllerDeps;
  private readonly listeners = new Set<SettingsStateListener>();
  private state: SettingsState;

  constructor(ctx: ControllerContext, deps: SettingsControllerDeps = {}) {
    this.ctx = ctx;
    this.deps = deps;
    this.state = {
      settings: {
        ...DEFAULT_APP_SETTINGS,
        exportOptions: DEFAULT_EXPORT_OPTIONS.map((opt) => ({ ...opt })),
      },
      connections: { ...DEFAULT_CONNECTION_STATE },
      redirectUrl: resolveExtensionRedirectUrl(deps.getRedirectUrl),
      defaultGoogleClientId:
        deps.defaultGoogleClientId !== undefined
          ? deps.defaultGoogleClientId.trim()
          : resolveEnvDefaultGoogleClientId(),
    };
  }

  getState(): SettingsState {
    return this.state;
  }

  subscribe(listener: SettingsStateListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private setState(next: SettingsState): void {
    this.state = next;
    for (const listener of this.listeners) {
      listener(next);
    }
  }

  async init(): Promise<SettingsState> {
    this.ctx.onLoadingChange({ loading: true, label: 'Loading settings...' });
    try {
      const [settings, connections] = await Promise.all([
        this.ctx.storageRepo.getSettings(),
        this.ctx.storageRepo.getConnectionState(),
      ]);

      const nextState: SettingsState = {
        ...this.state,
        settings,
        connections,
        redirectUrl: resolveExtensionRedirectUrl(this.deps.getRedirectUrl),
        errorMessage: undefined,
      };
      this.setState(nextState);
      this.ctx.onLoadingChange({ loading: false, error: '' });
      return nextState;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to load settings.';
      const nextState: SettingsState = {
        ...this.state,
        errorMessage: message,
      };
      this.setState(nextState);
      this.ctx.onLoadingChange({ loading: false, error: message });
      return nextState;
    }
  }

  async updateSetting(patch: SettingsUpdatePatch): Promise<SettingsState> {
    const normalizedPatch: Partial<AppSettings> = {
      ...patch,
      ...(patch.ankiDeckTitle !== undefined
        ? {
            ankiDeckTitle:
              patch.ankiDeckTitle.trim().length > 0
                ? patch.ankiDeckTitle.trim()
                : DEFAULT_APP_SETTINGS.ankiDeckTitle,
          }
        : {}),
      ...(patch.googleClientId !== undefined
        ? {
            googleClientId:
              patch.googleClientId.trim().length > 0
                ? patch.googleClientId.trim()
                : undefined,
          }
        : {}),
    };

    try {
      const updatedSettings = await this.ctx.storageRepo.saveSettings(normalizedPatch);
      const nextState: SettingsState = {
        ...this.state,
        settings: updatedSettings,
        errorMessage: undefined,
      };
      this.setState(nextState);
      return nextState;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to save settings.';
      const nextState: SettingsState = {
        ...this.state,
        errorMessage: message,
      };
      this.setState(nextState);
      this.ctx.onLoadingChange({ loading: false, error: message });
      return nextState;
    }
  }

  async toggleExportVisibility(format: ExportFormat): Promise<SettingsState> {
    const current = ensureAllExportFormats(this.state.settings.exportOptions);
    const updatedOptions = current.map((item) =>
      item.format === format ? { ...item, visible: !item.visible } : item,
    );

    const updatedSettings = await this.ctx.storageRepo.saveSettings({
      exportOptions: updatedOptions,
    });
    const nextState: SettingsState = {
      ...this.state,
      settings: updatedSettings,
      errorMessage: undefined,
    };
    this.setState(nextState);
    return nextState;
  }

  async reorderExport(format: ExportFormat, direction: 'up' | 'down'): Promise<SettingsState> {
    const current = ensureAllExportFormats(this.state.settings.exportOptions);
    const index = current.findIndex((item) => item.format === format);
    if (index === -1) {
      return this.state;
    }

    const targetIndex = direction === 'up' ? index - 1 : index + 1;
    if (targetIndex < 0 || targetIndex >= current.length) {
      return this.state;
    }

    const reordered = [...current];
    const movingItem = reordered[index]!;
    const swapItem = reordered[targetIndex]!;
    reordered[index] = swapItem;
    reordered[targetIndex] = movingItem;

    const updatedSettings = await this.ctx.storageRepo.saveSettings({
      exportOptions: reordered,
    });
    const nextState: SettingsState = {
      ...this.state,
      settings: updatedSettings,
      errorMessage: undefined,
    };
    this.setState(nextState);
    return nextState;
  }

  async connectGoogle(): Promise<SettingsState> {
    const clientId =
      this.state.settings.googleClientId?.trim() || this.state.defaultGoogleClientId;
    if (!clientId) {
      const message =
        'Google OAuth Client ID is required. Enter your Client ID in Settings first.';
      const nextState: SettingsState = {
        ...this.state,
        statusMessage: undefined,
        errorMessage: message,
      };
      this.setState(nextState);
      this.ctx.onLoadingChange({ loading: false, error: message });
      return nextState;
    }

    this.ctx.onLoadingChange({ loading: true, label: 'Connecting Google Sheets...' });
    try {
      const authResponse = await this.ctx.sendBackgroundMessage<BackgroundGoogleAuthResponse>({
        type: 'DUOVOCAB_GOOGLE_AUTH',
        interactive: true,
        clientId,
      });

      if (!authResponse.ok) {
        const nextState: SettingsState = {
          ...this.state,
          statusMessage: undefined,
          errorMessage: authResponse.error,
        };
        this.setState(nextState);
        this.ctx.onLoadingChange({ loading: false, error: authResponse.error });
        return nextState;
      }

      const updatedConnections = await this.ctx.storageRepo.saveConnectionState({
        googleSheetsConnected: true,
        googleAccessToken: authResponse.accessToken,
        googleTokenExpiresAt: authResponse.expiresAt,
      });

      await this.ctx.onConnectionsChanged(updatedConnections);

      const nextState: SettingsState = {
        ...this.state,
        connections: updatedConnections,
        statusMessage: 'Connected to Google Sheets.',
        errorMessage: undefined,
      };
      this.setState(nextState);
      this.ctx.onLoadingChange({ loading: false, error: '' });
      return nextState;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Google authentication failed.';
      const nextState: SettingsState = {
        ...this.state,
        statusMessage: undefined,
        errorMessage: message,
      };
      this.setState(nextState);
      this.ctx.onLoadingChange({ loading: false, error: message });
      return nextState;
    }
  }

  async connectAnki(): Promise<SettingsState> {
    this.ctx.onLoadingChange({ loading: true, label: 'Checking AnkiConnect...' });
    try {
      const baseUrl = this.state.connections.ankiConnectUrl || DEFAULT_CONNECTION_STATE.ankiConnectUrl;
      const version = await this.ctx.ankiRepo.checkConnection(baseUrl);
      if (version === null) {
        const message =
          'Could not reach AnkiConnect. Open Anki with AnkiConnect installed and try again.';
        const nextState: SettingsState = {
          ...this.state,
          statusMessage: undefined,
          errorMessage: message,
        };
        this.setState(nextState);
        this.ctx.onLoadingChange({ loading: false, error: message });
        return nextState;
      }

      const updatedConnections = await this.ctx.storageRepo.saveConnectionState({
        ankiConnectConnected: true,
        ankiConnectUrl: baseUrl,
      });

      await this.ctx.onConnectionsChanged(updatedConnections);

      const nextState: SettingsState = {
        ...this.state,
        connections: updatedConnections,
        statusMessage: `Connected to AnkiConnect (v${version}).`,
        errorMessage: undefined,
      };
      this.setState(nextState);
      this.ctx.onLoadingChange({ loading: false, error: '' });
      return nextState;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to connect to AnkiConnect.';
      const nextState: SettingsState = {
        ...this.state,
        statusMessage: undefined,
        errorMessage: message,
      };
      this.setState(nextState);
      this.ctx.onLoadingChange({ loading: false, error: message });
      return nextState;
    }
  }

  async disconnectGoogle(): Promise<SettingsState> {
    this.ctx.onLoadingChange({ loading: true, label: 'Disconnecting Google Sheets...' });
    try {
      const updatedConnections = await this.ctx.storageRepo.clearGoogleConnection();
      await this.ctx.onConnectionsChanged(updatedConnections);

      const nextState: SettingsState = {
        ...this.state,
        connections: updatedConnections,
        statusMessage: 'Disconnected from Google Sheets.',
        errorMessage: undefined,
      };
      this.setState(nextState);
      this.ctx.onLoadingChange({ loading: false, error: '' });
      return nextState;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to disconnect Google Sheets.';
      const nextState: SettingsState = {
        ...this.state,
        statusMessage: undefined,
        errorMessage: message,
      };
      this.setState(nextState);
      this.ctx.onLoadingChange({ loading: false, error: message });
      return nextState;
    }
  }

  async disconnectAnki(): Promise<SettingsState> {
    this.ctx.onLoadingChange({ loading: true, label: 'Disconnecting AnkiConnect...' });
    try {
      const updatedConnections = await this.ctx.storageRepo.clearAnkiConnection();
      await this.ctx.onConnectionsChanged(updatedConnections);

      const nextState: SettingsState = {
        ...this.state,
        connections: updatedConnections,
        statusMessage: 'Disconnected from AnkiConnect.',
        errorMessage: undefined,
      };
      this.setState(nextState);
      this.ctx.onLoadingChange({ loading: false, error: '' });
      return nextState;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to disconnect AnkiConnect.';
      const nextState: SettingsState = {
        ...this.state,
        statusMessage: undefined,
        errorMessage: message,
      };
      this.setState(nextState);
      this.ctx.onLoadingChange({ loading: false, error: message });
      return nextState;
    }
  }
}
