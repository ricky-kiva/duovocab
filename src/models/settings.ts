import type { ExportFormat } from './vocab';

export interface ExportOptionConfig {
  readonly format: ExportFormat;
  readonly visible: boolean;
}

export interface PlatformInfo {
  readonly isFirefox: boolean;
  readonly isFirefoxMobile: boolean;
  readonly isIos: boolean;
}

export interface ConnectionState {
  readonly googleSheetsConnected: boolean;
  readonly googleAccessToken?: string;
  readonly googleTokenExpiresAt?: number; // epoch ms
  readonly googleSpreadsheetId?: string;
  readonly googleSpreadsheetUrl?: string;
  readonly googleSheetTabs?: Readonly<Record<string, number>>; // courseKey -> numeric gid
  readonly ankiConnectConnected: boolean;
  readonly ankiConnectUrl: string;       // default 'http://127.0.0.1:8765'
}

export type AccordionStates = Readonly<Record<string, boolean>>;

export const DEFAULT_GOOGLE_CLIENT_ID =
  '864815415076-dnae8qbtm7uqskr2k4437vl7dcd6lj4b.apps.googleusercontent.com';

export interface AppSettings {
  readonly simplifyRomanization: boolean;    // default false
  readonly disableRomanization: boolean;     // default false
  readonly ankiDeckTitle: string;            // default 'Duovocab'
  readonly exportOptions: readonly ExportOptionConfig[]; // default: csv(true), xlsx(true), apkg(true), tsv(false)
  readonly includeNonDuolingoWords: boolean; // default true
  readonly selectedCourseId?: string;
  readonly selectedFromLanguage?: string;
  readonly selectedLearningLanguage?: string;
}

export const DEFAULT_EXPORT_OPTIONS: readonly ExportOptionConfig[] = [
  { format: 'csv', visible: true },
  { format: 'xlsx', visible: true },
  { format: 'apkg', visible: true },
  { format: 'tsv', visible: false },
];

export const DEFAULT_APP_SETTINGS: AppSettings = {
  simplifyRomanization: false,
  disableRomanization: false,
  ankiDeckTitle: 'Duovocab',
  exportOptions: DEFAULT_EXPORT_OPTIONS,
  includeNonDuolingoWords: true,
};

export const DEFAULT_CONNECTION_STATE: ConnectionState = {
  googleSheetsConnected: false,
  ankiConnectConnected: false,
  ankiConnectUrl: 'http://127.0.0.1:8765',
};

export function detectPlatform(userAgent?: string): PlatformInfo {
  const ua = userAgent ?? (typeof navigator !== 'undefined' ? navigator.userAgent : '');
  const isFirefox = /firefox|fxios/i.test(ua);
  const isIos = /iphone|ipad|ipod|fxios/i.test(ua);
  const isFirefoxMobile = isFirefox && /android|mobile|tablet|fxios/i.test(ua);

  return {
    isFirefox,
    isFirefoxMobile,
    isIos,
  };
}
