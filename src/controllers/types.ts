import type { ConnectionState } from '../models/settings';
import type { BackgroundRequest, OperationStatus } from '../models/sync';
import type { DuolingoCourse } from '../models/vocab';
import type { AnkiRepository } from '../repositories/anki.repo';
import type { DuolingoRepository } from '../repositories/duolingo.repo';
import type { SheetsRepository } from '../repositories/sheets.repo';
import type { StorageRepository } from '../repositories/storage.repo';
import type { SyncService } from '../services/sync.service';

export type TabId = 'home' | 'spreadsheet' | 'settings';

export interface ControllerContext {
  readonly storageRepo: StorageRepository;
  readonly duolingoRepo: DuolingoRepository;
  readonly sheetsRepo: SheetsRepository;
  readonly ankiRepo: AnkiRepository;
  readonly syncService: SyncService;
  readonly sendBackgroundMessage: <T>(req: BackgroundRequest) => Promise<T>;
  readonly onLoadingChange: (status: OperationStatus) => void;
  readonly onConnectionsChanged: (connections: ConnectionState) => Promise<void> | void;
  readonly onCourseChanged?: (course: DuolingoCourse | null) => Promise<void> | void;
  readonly getActiveCourse?: () => DuolingoCourse | null;
  readonly onNavigateTab?: (tab: TabId) => void;
  readonly runBackgroundJobs?: boolean;
}

export interface TabView {
  mount(container: HTMLElement): void;
  unmount(): void;
}

export interface PopupViewFactories {
  readonly createHomeView?: (ctx: ControllerContext) => TabView;
  readonly createSpreadsheetView?: (ctx: ControllerContext) => TabView;
  readonly createSettingsView?: (ctx: ControllerContext) => TabView;
}
