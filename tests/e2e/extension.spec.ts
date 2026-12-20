import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { chromium, expect, test, type BrowserContext, type Worker } from '@playwright/test';

const DIST_DIR = resolve(process.cwd(), 'dist');

interface RecordedAnkiRequest {
  readonly action: string;
  readonly version: number;
  readonly params?: Record<string, unknown>;
}

interface MockAnkiServer {
  readonly url: string;
  readonly requests: RecordedAnkiRequest[];
  readonly waitForAddNotes: Promise<RecordedAnkiRequest>;
  readonly releaseAddNotes: () => void;
  close(): Promise<void>;
}

function startMockAnkiServer(): Promise<MockAnkiServer> {
  const requests: RecordedAnkiRequest[] = [];
  let resolveEntered!: (req: RecordedAnkiRequest) => void;
  let release!: () => void;
  let addNotesEntered = false;

  const waitForAddNotes = new Promise<RecordedAnkiRequest>((r) => {
    resolveEntered = r;
  });
  const addNotesGate = new Promise<void>((r) => {
    release = r;
  });

  const server = http.createServer(async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const rawBody = Buffer.concat(chunks).toString('utf8');
    const body = JSON.parse(rawBody) as RecordedAnkiRequest;
    requests.push(body);

    const sendJson = (result: unknown) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ result, error: null }));
    };

    switch (body.action) {
      case 'version':
        sendJson(6);
        return;
      case 'deckNames':
        sendJson(['Default']);
        return;
      case 'createDeck':
        sendJson(1700000001);
        return;
      case 'modelNames':
        sendJson(['Basic (and reversed card)']);
        return;
      case 'findNotes':
      case 'findCards':
      case 'notesInfo':
        sendJson([]);
        return;
      case 'changeDeck':
      case 'updateNoteFields':
      case 'updateNoteTags':
        sendJson(null);
        return;
      case 'addNotes': {
        if (!addNotesEntered) {
          addNotesEntered = true;
          resolveEntered(body);
        }
        await addNotesGate;
        const notes = (body.params?.notes ?? []) as unknown[];
        sendJson(notes.map((_, idx) => 9001 + idx));
        return;
      }
      default:
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ result: null, error: `Unsupported action: ${body.action}` }));
    }
  });

  return new Promise<MockAnkiServer>((resolveServer, rejectServer) => {
    server.once('error', rejectServer);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address() as AddressInfo;
      resolveServer({
        url: `http://127.0.0.1:${address.port}`,
        requests,
        waitForAddNotes,
        releaseAddNotes: () => release(),
        close: () =>
          new Promise<void>((resolveClose) => {
            release();
            server.close(() => resolveClose());
          }),
      });
    });
  });
}

async function launchExtensionContext(): Promise<{
  readonly context: BrowserContext;
  readonly serviceWorker: Worker;
  readonly extensionId: string;
}> {
  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: true,
    args: [
      `--disable-extensions-except=${DIST_DIR}`,
      `--load-extension=${DIST_DIR}`,
    ],
  });

  let [serviceWorker] = context.serviceWorkers();
  if (!serviceWorker) {
    serviceWorker = await context.waitForEvent('serviceworker');
  }
  const extensionId = serviceWorker.url().split('/')[2] ?? '';
  if (!extensionId) {
    await context.close();
    throw new Error(`Could not parse extensionId from service worker URL: ${serviceWorker.url()}`);
  }
  return { context, serviceWorker, extensionId };
}

test.describe('Chromium MV3 Extension E2E', () => {
  test('loads popup cleanly with 0 console/CSP errors, compiles sql-wasm.wasm, and registers DNR rules', async () => {
    const { context, serviceWorker, extensionId } = await launchExtensionContext();
    try {
      // Wait for background startup DNR rule registration
      await expect
        .poll(async () =>
          serviceWorker.evaluate(async () => {
            const rules = await chrome.declarativeNetRequest.getSessionRules();
            return rules.map((r) => r.id).sort((a, b) => a - b);
          }),
        )
        .toEqual([1, 2]);

      const dnrRules = await serviceWorker.evaluate(async () =>
        chrome.declarativeNetRequest.getSessionRules(),
      );
      expect(dnrRules.every((rule) => rule.action.type === 'modifyHeaders')).toBe(true);

      const page = await context.newPage();
      const consoleErrors: string[] = [];
      const pageErrors: string[] = [];
      const cspViolations: string[] = [];

      page.on('console', (msg) => {
        if (msg.type() === 'error') {
          consoleErrors.push(msg.text());
        }
      });
      page.on('pageerror', (err) => pageErrors.push(err.message));

      await page.addInitScript(() => {
        (window as unknown as { __cspViolations: string[] }).__cspViolations = [];
        document.addEventListener('securitypolicyviolation', (e) => {
          (window as unknown as { __cspViolations: string[] }).__cspViolations.push(
            `${e.violatedDirective}: ${e.blockedURI}`,
          );
        });
      });

      await page.goto(`chrome-extension://${extensionId}/popup.html`);
      await expect(page.locator('.brand-wordmark')).toHaveText('Duovocab');
      await expect(page.locator('#tab-home')).toBeVisible();
      await expect(page.locator('#tab-settings')).toBeVisible();

      // Compile local bundled sql-wasm.wasm directly under real MV3 CSP
      const wasmCompiled = await page.evaluate(async () => {
        const wasmUrl = chrome.runtime.getURL('assets/sql-wasm.wasm');
        const res = await fetch(wasmUrl);
        if (!res.ok) {
          throw new Error(`Failed to fetch sql-wasm.wasm: HTTP ${res.status}`);
        }
        const bytes = await res.arrayBuffer();
        const mod = await WebAssembly.compile(bytes);
        return mod instanceof WebAssembly.Module;
      });
      expect(wasmCompiled).toBe(true);

      const reportedViolations = await page.evaluate(
        () => (window as unknown as { __cspViolations: string[] }).__cspViolations,
      );
      cspViolations.push(...reportedViolations);

      expect(cspViolations).toEqual([]);
      expect(pageErrors).toEqual([]);
      expect(consoleErrors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test('completes AnkiConnect addNotes in background service worker after popup closes mid-flight and hydrates status on reopen', async () => {
    const mockAnki = await startMockAnkiServer();
    const { context, serviceWorker, extensionId } = await launchExtensionContext();
    try {
      // Seed extension storage and stub ONLY www.duolingo.com fetches inside the SW
      // so AnkiConnect HTTP requests traverse the real Chromium network stack to mockAnki.
      await serviceWorker.evaluate(async (ankiUrl) => {
        await chrome.storage.local.set({
          duovocab_settings: {
            simplifyRomanization: false,
            disableRomanization: false,
            ankiDeckTitle: 'Duovocab',
            exportOptions: [
              { format: 'csv', visible: true },
              { format: 'xlsx', visible: true },
              { format: 'apkg', visible: true },
              { format: 'tsv', visible: false },
            ],
            includeNonDuolingoWords: true,
            selectedCourseId: 'DUOLINGO_KO_EN',
            selectedFromLanguage: 'en',
            selectedLearningLanguage: 'ko',
          },
          duovocab_connections: {
            googleSheetsConnected: false,
            ankiConnectConnected: true,
            ankiConnectUrl: ankiUrl,
          },
        });

        const realFetch = globalThis.fetch.bind(globalThis);
        globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
          if (url.startsWith('https://www.duolingo.com/')) {
            if (url.includes('learned-lexemes')) {
              return new Response(
                JSON.stringify({
                  learnedLexemes: [
                    { text: '이에요', translations: ['is, am, are'], isNew: false },
                    { text: '예요', translations: ['is, am, are'], isNew: false },
                  ],
                  pagination: {
                    totalLexemes: 2,
                    requestedPageSize: 50,
                    pageSize: 2,
                    previousStartIndex: null,
                    nextStartIndex: null,
                  },
                }),
                { status: 200, headers: { 'Content-Type': 'application/json' } },
              );
            }
            if (url.includes('fields=id,currentCourseId,courses,currentCourse')) {
              return new Response(
                JSON.stringify({
                  id: 12345,
                  currentCourseId: 'DUOLINGO_KO_EN',
                  courses: [
                    {
                      id: 'DUOLINGO_KO_EN',
                      title: 'Korean',
                      fromLanguage: 'en',
                      learningLanguage: 'ko',
                    },
                  ],
                  currentCourse: {
                    pathSectioned: [
                      {
                        units: [
                          {
                            levels: [
                              {
                                state: 'passed',
                                finishedSessions: 4,
                                pathLevelMetadata: { skillId: 'skill-1', crownLevelIndex: 0 },
                              },
                            ],
                          },
                        ],
                      },
                    ],
                  },
                }),
                { status: 200, headers: { 'Content-Type': 'application/json' } },
              );
            }
            return new Response(
              JSON.stringify({
                id: 12345,
                username: 'e2e_user',
                currentCourseId: 'DUOLINGO_KO_EN',
                courses: [
                  {
                    id: 'DUOLINGO_KO_EN',
                    title: 'Korean',
                    fromLanguage: 'en',
                    learningLanguage: 'ko',
                  },
                ],
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            );
          }
          return realFetch(input, init);
        };
      }, mockAnki.url);

      // Pretend jwt_token cookie exists for Duolingo auth check
      await context.addCookies([
        {
          name: 'jwt_token',
          value: 'eyJhbGciOiJub25lIn0.eyJzdWIiOjEyMzQ1fQ.',
          domain: '.duolingo.com',
          path: '/',
          secure: true,
        },
      ]);

      const popup1 = await context.newPage();
      await popup1.goto(`chrome-extension://${extensionId}/popup.html`);
      await expect(popup1.locator('#btn-sync')).toBeVisible();

      // Trigger real Sync flow via UI click
      await popup1.locator('#btn-sync').click();

      // Wait until the real MV3 service worker sends addNotes over HTTP to mock AnkiConnect
      const addNotesReq = await mockAnki.waitForAddNotes;
      expect(addNotesReq.version).toBe(6);
      expect(addNotesReq.action).toBe('addNotes');
      const sentNotes = (addNotesReq.params?.notes ?? []) as Array<{
        deckName: string;
        modelName: string;
        fields: { Front: string; Back: string };
        options?: { allowDuplicate?: boolean; duplicateScope?: string };
      }>;
      expect(sentNotes).toHaveLength(2);
      expect(sentNotes.every((n) => n.deckName === 'Korean [Duovocab]')).toBe(true);
      expect(sentNotes.every((n) => n.modelName === 'Basic (and reversed card)')).toBe(true);
      expect(
        sentNotes.every(
          (n) => n.options?.allowDuplicate === true && n.options?.duplicateScope === 'deck',
        ),
      ).toBe(true);
      expect(sentNotes.every((n) => n.fields.Back.includes('<summary style="font-size: 0.8em;">'))).toBe(true);

      // ACTUALLY CLOSE the popup mid-flight while addNotes is still hanging!
      await popup1.close();

      // Release the blocked AnkiConnect response and confirm the background worker finishes
      mockAnki.releaseAddNotes();

      await expect
        .poll(async () =>
          serviceWorker.evaluate(async () => {
            const data = await chrome.storage.local.get('duovocab_background_jobs');
            const jobs = data.duovocab_background_jobs as
              | { sync?: { status?: string; message?: string } }
              | undefined;
            return jobs?.sync;
          }),
        )
        .toEqual(
          expect.objectContaining({
            status: 'succeeded',
            message: 'Anki: 2 added, 0 updated, 0 unchanged.',
          }),
        );

      // Reopen a brand-new popup page and verify it hydrates the completed sync status
      const popup2 = await context.newPage();
      await popup2.goto(`chrome-extension://${extensionId}/popup.html`);
      await expect(
        popup2.getByText('Anki: 2 added, 0 updated, 0 unchanged.'),
      ).toBeVisible();
      await popup2.close();
    } finally {
      await context.close();
      await mockAnki.close();
    }
  });
});
