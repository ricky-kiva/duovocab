import { describe, expect, it, vi } from 'vitest';
import {
  DefaultSheetsRepository,
  GoogleAuthError,
  type SheetMetadata,
  type SheetRowData,
} from '../src/repositories/sheets.repo';

interface RecordedCall {
  readonly url: string;
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body: unknown;
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function createMockFetch(
  handler: (call: RecordedCall) => Response | Promise<Response>,
): { readonly fetchFn: typeof fetch; readonly calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const fetchFn: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = init?.method ?? 'GET';
    const headers: Record<string, string> = {};
    if (init?.headers) {
      const h = new Headers(init.headers);
      h.forEach((value, key) => {
        headers[key.toLowerCase()] = value;
      });
    }
    let body: unknown = undefined;
    if (typeof init?.body === 'string' && init.body.length > 0) {
      body = JSON.parse(init.body) as unknown;
    }
    const call: RecordedCall = { url, method, headers, body };
    calls.push(call);
    return handler(call);
  };
  return { fetchFn, calls };
}

describe('sheets.repo', () => {
  describe('ensureDuovocabSpreadsheet', () => {
    it('creates Drive folder Duovocab, Spreadsheet Duovocab inside it, and per-course tab when absent', async () => {
      const { fetchFn, calls } = createMockFetch((call) => {
        if (call.url.startsWith('https://www.googleapis.com/drive/v3/files') && call.method === 'GET') {
          return jsonResponse(200, { files: [] });
        }
        if (call.url.startsWith('https://www.googleapis.com/drive/v3/files') && call.method === 'POST') {
          const payload = call.body as { mimeType?: string; parents?: string[] };
          if (payload.mimeType === 'application/vnd.google-apps.folder') {
            return jsonResponse(200, { id: 'folder-123' });
          }
          if (payload.mimeType === 'application/vnd.google-apps.spreadsheet') {
            expect(payload.parents).toEqual(['folder-123']);
            return jsonResponse(200, {
              id: 'sheet-456',
              webViewLink: 'https://docs.google.com/spreadsheets/d/sheet-456/edit',
            });
          }
        }
        if (call.url.startsWith('https://sheets.googleapis.com/v4/spreadsheets/sheet-456?') && call.method === 'GET') {
          return jsonResponse(200, {
            spreadsheetUrl: 'https://docs.google.com/spreadsheets/d/sheet-456/edit',
            sheets: [{ properties: { sheetId: 0, title: 'Sheet1' } }],
          });
        }
        if (call.url === 'https://sheets.googleapis.com/v4/spreadsheets/sheet-456:batchUpdate' && call.method === 'POST') {
          return jsonResponse(200, {
            replies: [{ addSheet: { properties: { sheetId: 789, title: 'en->ko' } } }],
          });
        }
        throw new Error(`Unexpected fetch call: ${call.method} ${call.url}`);
      });

      const repo = new DefaultSheetsRepository({ fetchFn });
      const meta = await repo.ensureDuovocabSpreadsheet('token-abc', 'en->ko');

      expect(meta).toEqual({
        spreadsheetId: 'sheet-456',
        spreadsheetUrl: 'https://docs.google.com/spreadsheets/d/sheet-456/edit',
        sheetId: 789,
        sheetTitle: 'EN -> KO',
      });

      expect(calls).toHaveLength(6);
      expect(calls.every((c) => c.headers['authorization'] === 'Bearer token-abc')).toBe(true);
      const addSheetCall = calls[5]!;
      expect(addSheetCall.body).toEqual({
        requests: [{ addSheet: { properties: { title: 'EN -> KO' } } }],
      });
    });

    it('reuses existing folder, spreadsheet, and course tab without creating duplicates', async () => {
      const { fetchFn, calls } = createMockFetch((call) => {
        if (call.url.startsWith('https://www.googleapis.com/drive/v3/files') && call.method === 'GET') {
          const decoded = decodeURIComponent(call.url);
          if (decoded.includes('application/vnd.google-apps.folder')) {
            return jsonResponse(200, { files: [{ id: 'folder-existing', name: 'Duovocab' }] });
          }
          if (decoded.includes('application/vnd.google-apps.spreadsheet')) {
            expect(decoded).toContain("'folder-existing' in parents");
            return jsonResponse(200, {
              files: [
                {
                  id: 'sheet-existing',
                  name: 'Duovocab',
                  webViewLink: 'https://docs.google.com/spreadsheets/d/sheet-existing',
                },
              ],
            });
          }
        }
        if (call.url.startsWith('https://sheets.googleapis.com/v4/spreadsheets/sheet-existing?') && call.method === 'GET') {
          return jsonResponse(200, {
            spreadsheetUrl: 'https://docs.google.com/spreadsheets/d/sheet-existing',
            sheets: [
              { properties: { sheetId: 0, title: 'EN -> ES' } },
              { properties: { sheetId: 42, title: 'EN -> JA' } },
            ],
          });
        }
        throw new Error(`Unexpected fetch call: ${call.method} ${call.url}`);
      });

      const repo = new DefaultSheetsRepository({ fetchFn });
      const meta = await repo.ensureDuovocabSpreadsheet('token-xyz', 'en->es');

      expect(meta).toEqual({
        spreadsheetId: 'sheet-existing',
        spreadsheetUrl: 'https://docs.google.com/spreadsheets/d/sheet-existing',
        sheetId: 0,
        sheetTitle: 'EN -> ES',
      });
      expect(calls).toHaveLength(3);
    });

    it('renames an existing legacy tab (en->ko or en→ko) to standardized EN -> KO without touching user sheets', async () => {
      const { fetchFn, calls } = createMockFetch((call) => {
        if (call.url.startsWith('https://sheets.googleapis.com/v4/spreadsheets/sheet-1?') && call.method === 'GET') {
          return jsonResponse(200, {
            spreadsheetUrl: 'https://docs.google.com/spreadsheets/d/sheet-1',
            sheets: [
              { properties: { sheetId: 7, title: 'en→ko' } },
              { properties: { sheetId: 9, title: 'My Notes' } },
            ],
          });
        }
        if (call.url === 'https://sheets.googleapis.com/v4/spreadsheets/sheet-1:batchUpdate' && call.method === 'POST') {
          return jsonResponse(200, { replies: [{}] });
        }
        throw new Error(`Unexpected fetch call: ${call.method} ${call.url}`);
      });

      const repo = new DefaultSheetsRepository({ fetchFn });
      const meta = await repo.ensureCourseSheetTab(
        'token-1',
        'sheet-1',
        'https://docs.google.com/spreadsheets/d/sheet-1',
        'en->ko',
      );

      expect(meta).toEqual({
        spreadsheetId: 'sheet-1',
        spreadsheetUrl: 'https://docs.google.com/spreadsheets/d/sheet-1',
        sheetId: 7,
        sheetTitle: 'EN -> KO',
      });
      expect(calls[1]!.body).toEqual({
        requests: [
          {
            updateSheetProperties: {
              properties: { sheetId: 7, title: 'EN -> KO' },
              fields: 'title',
            },
          },
        ],
      });
    });

    it('creates a new course tab in an existing spreadsheet when switching courses', async () => {
      const { fetchFn } = createMockFetch((call) => {
        if (call.url.startsWith('https://sheets.googleapis.com/v4/spreadsheets/sheet-1?') && call.method === 'GET') {
          return jsonResponse(200, {
            spreadsheetUrl: 'https://docs.google.com/spreadsheets/d/sheet-1',
            sheets: [{ properties: { sheetId: 0, title: 'EN -> KO' } }],
          });
        }
        if (call.url === 'https://sheets.googleapis.com/v4/spreadsheets/sheet-1:batchUpdate' && call.method === 'POST') {
          return jsonResponse(200, {
            replies: [{ addSheet: { properties: { sheetId: 202, title: 'EN -> FR' } } }],
          });
        }
        throw new Error(`Unexpected fetch call: ${call.method} ${call.url}`);
      });

      const repo = new DefaultSheetsRepository({ fetchFn });
      const meta = await repo.ensureCourseSheetTab(
        'token-1',
        'sheet-1',
        'https://docs.google.com/spreadsheets/d/sheet-1',
        'en->fr',
      );

      expect(meta).toEqual({
        spreadsheetId: 'sheet-1',
        spreadsheetUrl: 'https://docs.google.com/spreadsheets/d/sheet-1',
        sheetId: 202,
        sheetTitle: 'EN -> FR',
      });
    });

    it('throws GoogleAuthError(401) when Drive or Sheets responds with HTTP 401', async () => {
      const { fetchFn } = createMockFetch(() =>
        jsonResponse(401, { error: { code: 401, message: 'Invalid Credentials' } }),
      );

      const repo = new DefaultSheetsRepository({ fetchFn });
      await expect(repo.ensureDuovocabSpreadsheet('expired-token', 'en->ko')).rejects.toMatchObject({
        name: 'GoogleAuthError',
        status: 401,
      });

      try {
        await repo.readAllRows('expired-token', 'sheet-1', 'en->ko');
        expect.unreachable('Expected GoogleAuthError');
      } catch (err) {
        expect(err).toBeInstanceOf(GoogleAuthError);
        expect((err as GoogleAuthError).status).toBe(401);
      }
    });

    it('throws GoogleAuthError(401) immediately when accessToken is empty', async () => {
      const fetchSpy = vi.fn<typeof fetch>();
      const repo = new DefaultSheetsRepository({ fetchFn: fetchSpy });

      await expect(repo.ensureDuovocabSpreadsheet('   ', 'en->ko')).rejects.toBeInstanceOf(
        GoogleAuthError,
      );
      expect(fetchSpy).not.toHaveBeenCalled();
    });
  });

  describe('readAllRows', () => {
    it('reads 4-column layout (Word, Translation, Romanization, Tags) using single-quoted A1 sheet name', async () => {
      const { fetchFn, calls } = createMockFetch(() =>
        jsonResponse(200, {
          range: "'en->ko'!A1:D4",
          values: [
            ['Word', 'Translation', 'Romanization', 'Tags'],
            ['한국어', 'Korean', 'hangukeo', 'duo, core'],
            ['책', 'book'],
            ['', '', '', ''],
            ['물', '', '', 'manual'],
          ],
        }),
      );

      const repo = new DefaultSheetsRepository({ fetchFn });
      const result = await repo.readAllRows('tok', 'sheet-1', 'en->ko');

      expect(decodeURIComponent(calls[0]!.url)).toContain("values/'en->ko'!A:D");
      expect(result.includeRomanizationHeader).toBe(true);
      expect(result.rows).toEqual([
        { word: '한국어', translation: 'Korean', romanization: 'hangukeo', tags: 'duo, core' },
        { word: '책', translation: 'book', romanization: '', tags: '' },
        { word: '물', translation: '', romanization: '', tags: 'manual' },
      ]);
    });

    it('reads 3-column layout (Word, Translation, Tags) with includeRomanizationHeader: false', async () => {
      const { fetchFn } = createMockFetch(() =>
        jsonResponse(200, {
          values: [
            ['Word', 'Translation', 'Tags'],
            ['hola', 'hello', 'duo, basics'],
            ['gato', 'cat', 'manual'],
          ],
        }),
      );

      const repo = new DefaultSheetsRepository({ fetchFn });
      const result = await repo.readAllRows('tok', 'sheet-1', 'en->es');

      expect(result.includeRomanizationHeader).toBe(false);
      expect(result.rows).toEqual([
        { word: 'hola', translation: 'hello', romanization: '', tags: 'duo, basics' },
        { word: 'gato', translation: 'cat', romanization: '', tags: 'manual' },
      ]);
    });

    it('returns empty rows when sheet is blank', async () => {
      const { fetchFn } = createMockFetch(() => jsonResponse(200, { range: "'en->ko'!A1:D1" }));

      const repo = new DefaultSheetsRepository({ fetchFn });
      const result = await repo.readAllRows('tok', 'sheet-1', 'en->ko');

      expect(result).toEqual({
        includeRomanizationHeader: true,
        rows: [],
      });
    });
  });

  describe('writeSanitizedSheet', () => {
    const meta: SheetMetadata = {
      spreadsheetId: 'sheet-99',
      spreadsheetUrl: 'https://docs.google.com/spreadsheets/d/sheet-99',
      sheetId: 12,
      sheetTitle: 'en->ko',
    };

    it('writes 4-column values and sends single batchUpdate resizing grid, bolding header row 0, and bolding duo textFormatRuns', async () => {
      const rows: SheetRowData[] = [
        { word: '한국어', translation: 'Korean', romanization: 'hangukeo', tags: 'duo, core' },
        { word: '사과', translation: 'apple', romanization: 'sagwa', tags: 'duo' },
        { word: '커피', translation: 'coffee', romanization: 'keopi', tags: 'drink' },
      ];

      const { fetchFn, calls } = createMockFetch(() => jsonResponse(200, {}));
      const repo = new DefaultSheetsRepository({ fetchFn });

      await repo.writeSanitizedSheet('tok-1', meta, rows, { includeRomanizationColumn: true });

      expect(calls).toHaveLength(2);

      const valuesCall = calls[0]!;
      expect(valuesCall.method).toBe('PUT');
      expect(decodeURIComponent(valuesCall.url)).toContain("values/'en->ko'!A1:D4");
      expect(valuesCall.body).toEqual({
        range: "'en->ko'!A1:D4",
        majorDimension: 'ROWS',
        values: [
          ['Word', 'Translation', 'Romanization', 'Tags'],
          ['한국어', 'Korean', 'hangukeo', 'duo, core'],
          ['사과', 'apple', 'sagwa', 'duo'],
          ['커피', 'coffee', 'keopi', 'drink'],
        ],
      });

      const batchCall = calls[1]!;
      expect(batchCall.method).toBe('POST');
      expect(batchCall.url).toBe('https://sheets.googleapis.com/v4/spreadsheets/sheet-99:batchUpdate');

      const requests = (batchCall.body as { requests: Array<Record<string, unknown>> }).requests;

      expect(requests).toContainEqual({
        updateSheetProperties: {
          properties: {
            sheetId: 12,
            gridProperties: { rowCount: 4, columnCount: 4 },
          },
          fields: 'gridProperties.rowCount,gridProperties.columnCount',
        },
      });

      expect(requests).toContainEqual({
        repeatCell: {
          range: {
            sheetId: 12,
            startRowIndex: 0,
            endRowIndex: 1,
            startColumnIndex: 0,
            endColumnIndex: 4,
          },
          cell: {
            userEnteredFormat: {
              textFormat: { bold: true },
            },
          },
          fields: 'userEnteredFormat.textFormat.bold',
        },
      });

      expect(requests).toContainEqual({
        repeatCell: {
          range: {
            sheetId: 12,
            startRowIndex: 1,
            endRowIndex: 4,
            startColumnIndex: 0,
            endColumnIndex: 4,
          },
          cell: {
            userEnteredFormat: {
              textFormat: { bold: false },
            },
          },
          fields: 'userEnteredFormat.textFormat.bold',
        },
      });

      expect(requests).toContainEqual({
        updateCells: {
          range: {
            sheetId: 12,
            startRowIndex: 1,
            endRowIndex: 3,
            startColumnIndex: 3,
            endColumnIndex: 4,
          },
          rows: [
            {
              values: [
                {
                  userEnteredValue: { stringValue: 'duo, core' },
                  textFormatRuns: [
                    { startIndex: 0, format: { bold: true } },
                    { startIndex: 3, format: { bold: false } },
                  ],
                },
              ],
            },
            {
              values: [
                {
                  userEnteredValue: { stringValue: 'duo' },
                  textFormatRuns: [{ startIndex: 0, format: { bold: true } }],
                },
              ],
            },
          ],
          fields: 'userEnteredValue,textFormatRuns',
        },
      });
    });

    it('writes 3-column layout when includeRomanizationColumn is false and resets grid to 3 columns', async () => {
      const rows: SheetRowData[] = [
        { word: 'hola', translation: 'hello', romanization: 'ignored', tags: 'duo, travel' },
      ];

      const { fetchFn, calls } = createMockFetch(() => jsonResponse(200, {}));
      const repo = new DefaultSheetsRepository({ fetchFn });

      await repo.writeSanitizedSheet('tok-1', meta, rows, { includeRomanizationColumn: false });

      const valuesCall = calls[0]!;
      expect(decodeURIComponent(valuesCall.url)).toContain("values/'en->ko'!A1:C2");
      expect(valuesCall.body).toEqual({
        range: "'en->ko'!A1:C2",
        majorDimension: 'ROWS',
        values: [
          ['Word', 'Translation', 'Tags'],
          ['hola', 'hello', 'duo, travel'],
        ],
      });

      const requests = (calls[1]!.body as { requests: Array<Record<string, unknown>> }).requests;
      expect(requests).toContainEqual({
        updateSheetProperties: {
          properties: {
            sheetId: 12,
            gridProperties: { rowCount: 2, columnCount: 3 },
          },
          fields: 'gridProperties.rowCount,gridProperties.columnCount',
        },
      });
      expect(requests).toContainEqual({
        updateCells: {
          range: {
            sheetId: 12,
            startRowIndex: 1,
            endRowIndex: 2,
            startColumnIndex: 2,
            endColumnIndex: 3,
          },
          rows: [
            {
              values: [
                {
                  userEnteredValue: { stringValue: 'duo, travel' },
                  textFormatRuns: [
                    { startIndex: 0, format: { bold: true } },
                    { startIndex: 3, format: { bold: false } },
                  ],
                },
              ],
            },
          ],
          fields: 'userEnteredValue,textFormatRuns',
        },
      });
    });

    it('throws GoogleAuthError(401) if write receives HTTP 401', async () => {
      const { fetchFn } = createMockFetch(() =>
        jsonResponse(401, { error: { code: 401, message: 'Unauthorized' } }),
      );
      const repo = new DefaultSheetsRepository({ fetchFn });

      await expect(
        repo.writeSanitizedSheet('bad-tok', meta, [], { includeRomanizationColumn: true }),
      ).rejects.toBeInstanceOf(GoogleAuthError);
    });

    it('handles empty rows and sheetId 0 cleanly by resizing rowCount to 1', async () => {
      const zeroMeta: SheetMetadata = { ...meta, sheetId: 0 };
      const { fetchFn, calls } = createMockFetch(() => jsonResponse(200, {}));
      const repo = new DefaultSheetsRepository({ fetchFn });

      await repo.writeSanitizedSheet('tok-1', zeroMeta, [], { includeRomanizationColumn: true });

      expect(calls).toHaveLength(2);
      const requests = (calls[1]!.body as { requests: Array<Record<string, unknown>> }).requests;
      expect(requests).toHaveLength(2);
      expect(requests[0]).toEqual({
        updateSheetProperties: {
          properties: { sheetId: 0, gridProperties: { rowCount: 1, columnCount: 4 } },
          fields: 'gridProperties.rowCount,gridProperties.columnCount',
        },
      });
    });

    it('groups non-contiguous duo rows into separate updateCells requests', async () => {
      const rows: SheetRowData[] = [
        { word: 'a', translation: '1', romanization: '', tags: 'duo' },
        { word: 'b', translation: '2', romanization: '', tags: 'manual' },
        { word: 'c', translation: '3', romanization: '', tags: 'duo, extra' },
      ];
      const { fetchFn, calls } = createMockFetch(() => jsonResponse(200, {}));
      const repo = new DefaultSheetsRepository({ fetchFn });

      await repo.writeSanitizedSheet('tok-1', meta, rows, { includeRomanizationColumn: false });

      const requests = (calls[1]!.body as { requests: Array<Record<string, unknown>> }).requests;
      const updateCellsRequests = requests.filter((r) => 'updateCells' in r);
      expect(updateCellsRequests).toHaveLength(2);
    });
  });

  describe('sheet listing and cleanup', () => {
    it('lists sheet tab summaries with sheetId, title, and index', async () => {
      const { fetchFn } = createMockFetch(() =>
        jsonResponse(200, {
          sheets: [
            { properties: { sheetId: 0, title: 'Sheet1', index: 0 } },
            { properties: { sheetId: 11, title: 'EN -> KO', index: 1 } },
          ],
        }),
      );
      const repo = new DefaultSheetsRepository({ fetchFn });

      expect(await repo.listSheetTabs('tok', 'sheet-1')).toEqual([
        { sheetId: 0, title: 'Sheet1', index: 0 },
        { sheetId: 11, title: 'EN -> KO', index: 1 },
      ]);
    });

    it('deletes unused empty Sheet1 when another sheet exists', async () => {
      const { fetchFn, calls } = createMockFetch((call) => {
        if (call.url.includes('fields=sheets')) {
          return jsonResponse(200, {
            sheets: [
              { properties: { sheetId: 0, title: 'Sheet1', index: 0 } },
              { properties: { sheetId: 42, title: 'EN -> KO', index: 1 } },
            ],
          });
        }
        if (call.url.includes('/values/')) {
          return jsonResponse(200, { range: "'Sheet1'!A1:Z1" });
        }
        if (call.url.endsWith(':batchUpdate')) {
          return jsonResponse(200, { replies: [{}] });
        }
        throw new Error(`Unexpected call: ${call.method} ${call.url}`);
      });

      const repo = new DefaultSheetsRepository({ fetchFn });
      const deleted = await repo.deleteUnusedDefaultSheet1('tok', 'sheet-1');

      expect(deleted).toBe(true);
      const batchCall = calls.find((c) => c.url.endsWith(':batchUpdate'));
      expect(batchCall?.body).toEqual({
        requests: [{ deleteSheet: { sheetId: 0 } }],
      });
    });

    it('preserves Sheet1 if it contains user data or is the only sheet', async () => {
      const repoWithData = new DefaultSheetsRepository({
        fetchFn: createMockFetch((call) => {
          if (call.url.includes('fields=sheets')) {
            return jsonResponse(200, {
              sheets: [
                { properties: { sheetId: 0, title: 'Sheet1', index: 0 } },
                { properties: { sheetId: 42, title: 'EN -> KO', index: 1 } },
              ],
            });
          }
          return jsonResponse(200, { values: [['My custom note']] });
        }).fetchFn,
      });
      expect(await repoWithData.deleteUnusedDefaultSheet1('tok', 'sheet-1')).toBe(false);

      const repoSoleSheet = new DefaultSheetsRepository({
        fetchFn: createMockFetch(() =>
          jsonResponse(200, {
            sheets: [{ properties: { sheetId: 0, title: 'Sheet1', index: 0 } }],
          }),
        ).fetchFn,
      });
      expect(await repoSoleSheet.deleteUnusedDefaultSheet1('tok', 'sheet-1')).toBe(false);
    });

    it('cleanupDuovocabSheets removes only unused Sheet1 and irrelevant Duovocab-managed tabs, never user sheets', async () => {
      const { fetchFn, calls } = createMockFetch((call) => {
        if (call.url.includes('fields=sheets')) {
          return jsonResponse(200, {
            sheets: [
              { properties: { sheetId: 0, title: 'Sheet1', index: 0 } },
              { properties: { sheetId: 10, title: 'EN -> KO', index: 1 } },
              { properties: { sheetId: 20, title: 'en->fr', index: 2 } },
              { properties: { sheetId: 30, title: 'Grammar Notes', index: 3 } },
              { properties: { sheetId: 40, title: 'Sheet2', index: 4 } },
            ],
          });
        }
        if (call.url.includes('/values/')) {
          return jsonResponse(200, {});
        }
        if (call.url.endsWith(':batchUpdate')) {
          return jsonResponse(200, { replies: [{}, {}] });
        }
        throw new Error(`Unexpected call: ${call.method} ${call.url}`);
      });

      const repo = new DefaultSheetsRepository({ fetchFn });
      const removed = await repo.cleanupDuovocabSheets('tok', 'sheet-1', {
        keepSheetTitles: ['EN -> KO'],
      });

      expect(removed).toEqual(['Sheet1', 'en->fr']);
      const batchCall = calls.find((c) => c.url.endsWith(':batchUpdate'));
      expect(batchCall?.body).toEqual({
        requests: [
          { deleteSheet: { sheetId: 0 } },
          { deleteSheet: { sheetId: 20 } },
        ],
      });
    });

    it('cleanupDuovocabSheets preserves non-empty Duovocab-managed tabs while deleting empty legacy tabs', async () => {
      const { fetchFn, calls } = createMockFetch((call) => {
        if (call.url.includes('fields=sheets')) {
          return jsonResponse(200, {
            sheets: [
              { properties: { sheetId: 10, title: 'EN -> KO', index: 0 } },
              { properties: { sheetId: 20, title: 'EN -> DE', index: 1 } },
              { properties: { sheetId: 30, title: 'en->fr', index: 2 } },
              { properties: { sheetId: 40, title: 'My Custom Tab', index: 3 } },
            ],
          });
        }
        if (call.url.includes('/values/')) {
          const decoded = decodeURIComponent(call.url);
          if (decoded.includes("'EN -> DE'")) {
            return jsonResponse(200, {
              values: [
                ['Word', 'Translation', 'Tags'],
                ['Apfel', 'apple', 'duo'],
              ],
            });
          }
          return jsonResponse(200, {});
        }
        if (call.url.endsWith(':batchUpdate')) {
          return jsonResponse(200, { replies: [{}] });
        }
        throw new Error(`Unexpected call: ${call.method} ${call.url}`);
      });

      const repo = new DefaultSheetsRepository({ fetchFn });
      const removed = await repo.cleanupDuovocabSheets('tok', 'sheet-1', {
        keepSheetTitles: ['EN -> KO'],
      });

      expect(removed).toEqual(['en->fr']);
      const batchCall = calls.find((c) => c.url.endsWith(':batchUpdate'));
      expect(batchCall?.body).toEqual({
        requests: [{ deleteSheet: { sheetId: 30 } }],
      });
    });
  });
});
