import type { ConnectionState } from '../models/settings';
import type { BackgroundRequest, OperationStatus } from '../models/sync';
import type { DuolingoCourse } from '../models/vocab';
import { DefaultAnkiRepository } from '../repositories/anki.repo';
import { DefaultDuolingoRepository } from '../repositories/duolingo.repo';
import { DefaultSheetsRepository } from '../repositories/sheets.repo';
import { StorageRepository } from '../repositories/storage.repo';
import { SyncService } from '../services/sync.service';
import type { ControllerContext, PopupViewFactories, TabId, TabView } from '../controllers/types';

interface RuntimeApiLike {
  sendMessage<T = unknown>(message: unknown, callback?: (response: T) => void): Promise<T> | void;
  readonly lastError?: { readonly message?: string };
}

interface ExtensionRuntimeGlobalShape {
  readonly browser?: { readonly runtime?: RuntimeApiLike };
  readonly chrome?: { readonly runtime?: RuntimeApiLike };
}

export interface PopupShellHandle {
  readonly context: ControllerContext;
  switchTab(tab: TabId): void;
  getActiveTab(): TabId;
  destroy(): void;
}

export function sendExtensionBackgroundMessage<T>(req: BackgroundRequest): Promise<T> {
  const g = globalThis as unknown as ExtensionRuntimeGlobalShape;
  const browserRuntime = g.browser?.runtime;
  if (browserRuntime && typeof browserRuntime.sendMessage === 'function') {
    const result = browserRuntime.sendMessage<T>(req);
    if (result && typeof (result as Promise<T>).then === 'function') {
      return result as Promise<T>;
    }
  }

  const chromeRuntime = g.chrome?.runtime;
  if (chromeRuntime && typeof chromeRuntime.sendMessage === 'function') {
    return new Promise<T>((resolve, reject) => {
      try {
        const maybePromise = chromeRuntime.sendMessage<T>(req, (response: T) => {
          const err = g.chrome?.runtime?.lastError;
          if (err) {
            reject(new Error(err.message ?? 'Extension runtime message failed.'));
          } else {
            resolve(response);
          }
        });
        if (maybePromise && typeof (maybePromise as Promise<T>).then === 'function') {
          (maybePromise as Promise<T>).then(resolve, reject);
        }
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  return Promise.reject(
    new Error('Browser extension runtime messaging API is unavailable in this environment.'),
  );
}

function createPlaceholderView(doc: Document, title: string, message: string): TabView {
  let wrapper: HTMLElement | null = null;
  return {
    mount(container: HTMLElement): void {
      const box = doc.createElement('div');
      box.className = 'panel-section';

      const heading = doc.createElement('h2');
      heading.className = 'section-heading';
      heading.textContent = title;

      const body = doc.createElement('p');
      body.className = 'body-muted';
      body.textContent = message;

      box.appendChild(heading);
      box.appendChild(body);
      wrapper = box;
      container.appendChild(box);
    },
    unmount(): void {
      if (wrapper && wrapper.parentNode) {
        wrapper.parentNode.removeChild(wrapper);
      }
      wrapper = null;
    },
  };
}

function setElementVisible(el: HTMLElement | null, visible: boolean): void {
  if (!el) {
    return;
  }
  el.hidden = !visible;
  el.classList.toggle('is-hidden', !visible);
}

export async function initPopupShell(
  doc: Document = document,
  overrides: Partial<ControllerContext> & PopupViewFactories = {},
): Promise<PopupShellHandle> {
  const tabHomeBtn = doc.getElementById('tab-home') as HTMLButtonElement | null;
  const tabSpreadsheetBtn = doc.getElementById('tab-spreadsheet') as HTMLButtonElement | null;
  const tabSettingsBtn = doc.getElementById('tab-settings') as HTMLButtonElement | null;
  const tabPanel = doc.getElementById('tab-panel');
  const globalLoadingEl = doc.getElementById('global-loading');
  const globalLoadingLabelEl = doc.getElementById('global-loading-label');
  const globalErrorEl = doc.getElementById('global-error');

  if (!tabPanel) {
    throw new Error('Popup shell mount failed: #tab-panel element was not found.');
  }

  const storageRepo = overrides.storageRepo ?? new StorageRepository();
  const duolingoRepo = overrides.duolingoRepo ?? new DefaultDuolingoRepository();
  const sheetsRepo = overrides.sheetsRepo ?? new DefaultSheetsRepository();
  const ankiRepo = overrides.ankiRepo ?? new DefaultAnkiRepository();
  const syncService =
    overrides.syncService ??
    new SyncService({
      storageRepo,
      sheetsRepo,
      ankiRepo,
    });

  let activeTab: TabId = 'home';
  let activeCourse: DuolingoCourse | null = null;
  let mountedView: TabView | null = null;
  let destroyed = false;

  const viewCache = new Map<TabId, TabView>();

  const tabButtons: ReadonlyArray<{ readonly id: TabId; readonly btn: HTMLButtonElement | null }> = [
    { id: 'home', btn: tabHomeBtn },
    { id: 'spreadsheet', btn: tabSpreadsheetBtn },
    { id: 'settings', btn: tabSettingsBtn },
  ];

  const handleLoadingChange = (status: OperationStatus): void => {
    if (destroyed) {
      return;
    }

    setElementVisible(globalLoadingEl, status.loading);
    if (globalLoadingLabelEl) {
      globalLoadingLabelEl.textContent = status.label && status.label.trim().length > 0
        ? status.label
        : 'Loading...';
    } else if (globalLoadingEl) {
      globalLoadingEl.textContent = status.loading
        ? (status.label && status.label.trim().length > 0 ? status.label : 'Loading...')
        : '';
    }

    if (globalErrorEl) {
      if (typeof status.error === 'string' && status.error.trim().length > 0) {
        globalErrorEl.textContent = status.error;
        setElementVisible(globalErrorEl, true);
      } else if (status.loading || status.error === '') {
        globalErrorEl.textContent = '';
        setElementVisible(globalErrorEl, false);
      }
    }

    overrides.onLoadingChange?.(status);
  };

  const getOrCreateView = (tab: TabId): TabView => {
    const cached = viewCache.get(tab);
    if (cached) {
      return cached;
    }

    let created: TabView;
    if (tab === 'home') {
      created = overrides.createHomeView
        ? overrides.createHomeView(context)
        : createPlaceholderView(doc, 'Home', 'Duovocab home view is ready.');
    } else if (tab === 'spreadsheet') {
      created = overrides.createSpreadsheetView
        ? overrides.createSpreadsheetView(context)
        : createPlaceholderView(doc, 'Spreadsheet', 'Google Sheets vocabulary view is ready.');
    } else {
      created = overrides.createSettingsView
        ? overrides.createSettingsView(context)
        : createPlaceholderView(doc, 'Settings', 'Duovocab settings view is ready.');
    }

    viewCache.set(tab, created);
    return created;
  };

  const updateTabAttributes = (targetTab: TabId): void => {
    for (const item of tabButtons) {
      if (!item.btn) {
        continue;
      }
      const isActive = item.id === targetTab;
      item.btn.classList.toggle('is-active', isActive);
      item.btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
      item.btn.tabIndex = isActive ? 0 : -1;
    }
    tabPanel.setAttribute('aria-labelledby', `tab-${targetTab}`);
  };

  const switchTab = (requestedTab: TabId): void => {
    if (destroyed) {
      return;
    }

    let nextTab = requestedTab;
    if (nextTab === 'spreadsheet' && tabSpreadsheetBtn?.hidden) {
      nextTab = 'home';
    }

    if (mountedView && activeTab === nextTab && tabPanel.childNodes.length > 0) {
      updateTabAttributes(nextTab);
      return;
    }

    if (mountedView) {
      mountedView.unmount();
      mountedView = null;
    }
    tabPanel.replaceChildren();

    activeTab = nextTab;
    updateTabAttributes(nextTab);

    const view = getOrCreateView(nextTab);
    mountedView = view;
    view.mount(tabPanel);
    overrides.onNavigateTab?.(nextTab);
  };

  const handleConnectionsChanged = async (connections: ConnectionState): Promise<void> => {
    if (destroyed) {
      return;
    }

    if (tabSpreadsheetBtn) {
      const showSpreadsheet = connections.googleSheetsConnected === true;
      setElementVisible(tabSpreadsheetBtn, showSpreadsheet);
      if (!showSpreadsheet && activeTab === 'spreadsheet') {
        switchTab('home');
      }
    }

    if (overrides.onConnectionsChanged) {
      await overrides.onConnectionsChanged(connections);
    }
  };

  const handleCourseChanged = async (course: DuolingoCourse | null): Promise<void> => {
    activeCourse = course;
    if (overrides.onCourseChanged) {
      await overrides.onCourseChanged(course);
    }
  };

  const context: ControllerContext = {
    storageRepo,
    duolingoRepo,
    sheetsRepo,
    ankiRepo,
    syncService,
    sendBackgroundMessage: overrides.sendBackgroundMessage ?? sendExtensionBackgroundMessage,
    onLoadingChange: handleLoadingChange,
    onConnectionsChanged: handleConnectionsChanged,
    onCourseChanged: handleCourseChanged,
    getActiveCourse: overrides.getActiveCourse ?? (() => activeCourse),
    onNavigateTab: switchTab,
  };

  const cleanups: Array<() => void> = [];

  for (const item of tabButtons) {
    const btn = item.btn;
    if (!btn) {
      continue;
    }
    const onClick = (): void => {
      switchTab(item.id);
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      const visibleTabs = tabButtons.filter((entry) => entry.btn && !entry.btn.hidden);
      const currentIdx = visibleTabs.findIndex((entry) => entry.id === item.id);
      if (currentIdx === -1 || visibleTabs.length === 0) {
        return;
      }

      let nextIdx: number | null = null;
      if (event.key === 'ArrowRight') {
        nextIdx = (currentIdx + 1) % visibleTabs.length;
      } else if (event.key === 'ArrowLeft') {
        nextIdx = (currentIdx - 1 + visibleTabs.length) % visibleTabs.length;
      } else if (event.key === 'Home') {
        nextIdx = 0;
      } else if (event.key === 'End') {
        nextIdx = visibleTabs.length - 1;
      }

      if (nextIdx !== null) {
        event.preventDefault();
        const target = visibleTabs[nextIdx];
        if (target?.btn) {
          switchTab(target.id);
          target.btn.focus();
        }
      }
    };

    btn.addEventListener('click', onClick);
    btn.addEventListener('keydown', onKeyDown);
    cleanups.push(() => {
      btn.removeEventListener('click', onClick);
      btn.removeEventListener('keydown', onKeyDown);
    });
  }

  try {
    const initialConnections = await storageRepo.getConnectionState();
    await handleConnectionsChanged(initialConnections);
  } catch {
    setElementVisible(tabSpreadsheetBtn, false);
  }

  switchTab('home');

  return {
    context,
    switchTab,
    getActiveTab: () => activeTab,
    destroy(): void {
      if (destroyed) {
        return;
      }
      destroyed = true;
      for (const cleanup of cleanups) {
        cleanup();
      }
      if (mountedView) {
        mountedView.unmount();
        mountedView = null;
      }
      viewCache.clear();
      tabPanel.replaceChildren();
    },
  };
}

function bootstrapPopup(): void {
  if (typeof document === 'undefined' || document.getElementById('tab-panel') === null) {
    return;
  }
  void initPopupShell(document);
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootstrapPopup);
  } else {
    bootstrapPopup();
  }
}
