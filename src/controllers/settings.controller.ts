import {
  DEFAULT_APP_SETTINGS,
  DEFAULT_CONNECTION_STATE,
  DEFAULT_EXPORT_OPTIONS,
  type AppSettings,
  type ConnectionState,
  type ExportOptionConfig,
} from '../models/settings';
import type { ExportFormat } from '../models/vocab';
import { isNonRomanLanguage } from '../services/romanize.service';
import type { ControllerContext } from './types';

export interface SettingsState {
  readonly settings: AppSettings;
  readonly connections: ConnectionState;
  readonly learningLanguage?: string;
  readonly isNonRomanCourse: boolean;
  readonly statusMessage?: string;
  readonly errorMessage?: string;
}

export type SettingsUpdatePatch = Partial<
  Pick<
    AppSettings,
    | 'simplifyRomanization'
    | 'disableRomanization'
    | 'ankiDeckTitle'
    | 'includeNonDuolingoWords'
  >
>;

export type SettingsStateListener = (state: SettingsState) => void;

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
  private readonly listeners = new Set<SettingsStateListener>();
  private state: SettingsState;

  constructor(ctx: ControllerContext) {
    this.ctx = ctx;
    const initialCourse = this.resolveCourseScriptState(DEFAULT_APP_SETTINGS);
    this.state = {
      settings: {
        ...DEFAULT_APP_SETTINGS,
        exportOptions: DEFAULT_EXPORT_OPTIONS.map((opt) => ({ ...opt })),
      },
      connections: { ...DEFAULT_CONNECTION_STATE },
      ...(initialCourse.learningLanguage !== undefined
        ? { learningLanguage: initialCourse.learningLanguage }
        : {}),
      isNonRomanCourse: initialCourse.isNonRomanCourse,
    };
  }

  private resolveCourseScriptState(settings: AppSettings): {
    readonly learningLanguage?: string;
    readonly isNonRomanCourse: boolean;
  } {
    const activeCourse = this.ctx.getActiveCourse?.() ?? null;
    const learningLanguage =
      activeCourse?.learningLanguage?.trim() ||
      settings.selectedLearningLanguage?.trim() ||
      undefined;
    return {
      ...(learningLanguage !== undefined ? { learningLanguage } : {}),
      isNonRomanCourse: learningLanguage ? isNonRomanLanguage(learningLanguage) : true,
    };
  }

  refreshForCourse(): SettingsState {
    const courseState = this.resolveCourseScriptState(this.state.settings);
    if (
      courseState.learningLanguage === this.state.learningLanguage &&
      courseState.isNonRomanCourse === this.state.isNonRomanCourse
    ) {
      return this.state;
    }

    const nextState: SettingsState = {
      ...this.state,
      ...(courseState.learningLanguage !== undefined
        ? { learningLanguage: courseState.learningLanguage }
        : { learningLanguage: undefined }),
      isNonRomanCourse: courseState.isNonRomanCourse,
    };
    this.setState(nextState);
    return nextState;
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

      const courseState = this.resolveCourseScriptState(settings);
      const nextState: SettingsState = {
        ...this.state,
        settings,
        connections,
        ...(courseState.learningLanguage !== undefined
          ? { learningLanguage: courseState.learningLanguage }
          : { learningLanguage: undefined }),
        isNonRomanCourse: courseState.isNonRomanCourse,
        statusMessage: undefined,
        errorMessage: undefined,
      };
      this.setState(nextState);
      this.ctx.onLoadingChange({ loading: false, error: '' });
      return nextState;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to load settings.';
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

  private async persistSettingsPatch(patch: Partial<AppSettings>): Promise<SettingsState> {
    try {
      const updatedSettings = await this.ctx.storageRepo.saveSettings(patch);
      const nextState: SettingsState = {
        ...this.state,
        settings: updatedSettings,
        statusMessage: undefined,
        errorMessage: undefined,
      };
      this.setState(nextState);
      this.ctx.onLoadingChange({ loading: false, error: '' });
      return nextState;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to save settings.';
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
    };

    return this.persistSettingsPatch(normalizedPatch);
  }

  async toggleExportVisibility(format: ExportFormat): Promise<SettingsState> {
    const current = ensureAllExportFormats(this.state.settings.exportOptions);
    const updatedOptions = current.map((item) =>
      item.format === format ? { ...item, visible: !item.visible } : item,
    );

    return this.persistSettingsPatch({
      exportOptions: updatedOptions,
    });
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

    return this.persistSettingsPatch({
      exportOptions: reordered,
    });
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
