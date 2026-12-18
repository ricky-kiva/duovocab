export interface SheetRowData {
  readonly word: string;
  readonly translation: string;
  readonly romanization: string;
  readonly tags: string;
}

export interface SheetMetadata {
  readonly spreadsheetId: string;
  readonly spreadsheetUrl: string;
  readonly sheetId: number;
  readonly sheetTitle: string;
}

export class GoogleAuthError extends Error {
  readonly status: number;

  constructor(status = 401, message = 'Google authentication failed or expired.') {
    super(message);
    this.name = 'GoogleAuthError';
    this.status = status;
  }
}

export interface SheetsRepository {
  ensureDuovocabSpreadsheet(accessToken: string, courseKey: string): Promise<SheetMetadata>;
  ensureCourseSheetTab(
    accessToken: string,
    spreadsheetId: string,
    spreadsheetUrl: string,
    courseKey: string,
  ): Promise<SheetMetadata>;
  readAllRows(
    accessToken: string,
    spreadsheetId: string,
    sheetTitle: string,
  ): Promise<{
    readonly includeRomanizationHeader: boolean;
    readonly rows: readonly SheetRowData[];
  }>;
  writeSanitizedSheet(
    accessToken: string,
    meta: SheetMetadata,
    rows: readonly SheetRowData[],
    options: { readonly includeRomanizationColumn: boolean },
  ): Promise<void>;
}

export interface SheetsRepositoryDeps {
  readonly fetchFn?: typeof fetch;
}

const DRIVE_FILES_URL = 'https://www.googleapis.com/drive/v3/files';
const SHEETS_API_BASE = 'https://sheets.googleapis.com/v4/spreadsheets';
const DRIVE_FOLDER_MIME = 'application/vnd.google-apps.folder';
const DRIVE_SPREADSHEET_MIME = 'application/vnd.google-apps.spreadsheet';
const DUOVOCAB_NAME = 'Duovocab';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function escapeDriveQueryLiteral(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function formatA1SheetTitle(sheetTitle: string): string {
  return `'${sheetTitle.replace(/'/g, "''")}'`;
}

function buildDefaultSpreadsheetUrl(spreadsheetId: string): string {
  return `https://docs.google.com/spreadsheets/d/${encodeURIComponent(spreadsheetId)}`;
}

function startsWithDuoTag(tags: string): boolean {
  return /^duo(?:\s*,|$)/i.test(tags);
}

interface TextFormatRun {
  readonly startIndex: number;
  readonly format: { readonly bold: boolean };
}

interface CellDataPayload {
  readonly userEnteredValue: { readonly stringValue: string };
  readonly textFormatRuns: readonly TextFormatRun[];
}

function buildDuoTagCellPayload(tags: string): CellDataPayload {
  const textFormatRuns: TextFormatRun[] =
    tags.length > 3
      ? [
          { startIndex: 0, format: { bold: true } },
          { startIndex: 3, format: { bold: false } },
        ]
      : [{ startIndex: 0, format: { bold: true } }];

  return {
    userEnteredValue: { stringValue: tags },
    textFormatRuns,
  };
}

interface ColumnMapping {
  readonly hasHeader: boolean;
  readonly includeRomanizationHeader: boolean;
  readonly wordIdx: number;
  readonly translationIdx: number;
  readonly romanizationIdx: number;
  readonly tagsIdx: number;
}

function resolveColumnMapping(rawValues: readonly (readonly unknown[])[]): ColumnMapping {
  const firstRow = rawValues[0] ?? [];
  const normalizedHeader = firstRow.map((cell) => String(cell ?? '').trim().toLowerCase());

  const wordHeaderIdx = normalizedHeader.indexOf('word');
  const translationHeaderIdx = normalizedHeader.indexOf('translation');
  const romanizationHeaderIdx = normalizedHeader.indexOf('romanization');
  const tagsHeaderIdx = normalizedHeader.indexOf('tags');

  const hasHeader =
    wordHeaderIdx !== -1 ||
    translationHeaderIdx !== -1 ||
    romanizationHeaderIdx !== -1 ||
    tagsHeaderIdx !== -1;

  if (hasHeader) {
    const includeRomanizationHeader = romanizationHeaderIdx !== -1;
    return {
      hasHeader: true,
      includeRomanizationHeader,
      wordIdx: wordHeaderIdx !== -1 ? wordHeaderIdx : 0,
      translationIdx: translationHeaderIdx !== -1 ? translationHeaderIdx : 1,
      romanizationIdx: romanizationHeaderIdx,
      tagsIdx:
        tagsHeaderIdx !== -1
          ? tagsHeaderIdx
          : includeRomanizationHeader
            ? 3
            : 2,
    };
  }

  const maxCols = rawValues.reduce((max, row) => Math.max(max, row.length), 0);
  const includeRomanizationHeader = maxCols >= 4;
  return {
    hasHeader: false,
    includeRomanizationHeader,
    wordIdx: 0,
    translationIdx: 1,
    romanizationIdx: includeRomanizationHeader ? 2 : -1,
    tagsIdx: includeRomanizationHeader ? 3 : 2,
  };
}

function readCellString(row: readonly unknown[], index: number): string {
  if (index < 0 || index >= row.length) {
    return '';
  }
  const value = row[index];
  return value === undefined || value === null ? '' : String(value);
}

export class DefaultSheetsRepository implements SheetsRepository {
  private readonly fetchFn?: typeof fetch;

  constructor(deps: SheetsRepositoryDeps = {}) {
    this.fetchFn = deps.fetchFn;
  }

  private getFetch(): typeof fetch {
    const fn = this.fetchFn ?? globalThis.fetch;
    if (typeof fn !== 'function') {
      throw new Error('Fetch API is unavailable.');
    }
    return fn;
  }

  private async requestJson(
    url: string,
    accessToken: string,
    init: RequestInit = {},
  ): Promise<unknown> {
    const cleanToken = accessToken.trim();
    if (!cleanToken) {
      throw new GoogleAuthError(401, 'Missing Google OAuth access token.');
    }

    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${cleanToken}`);
    if (init.body !== undefined && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }

    const fn = this.getFetch();
    const response = await fn(url, {
      ...init,
      headers,
    });

    if (response.status === 401) {
      throw new GoogleAuthError(401, 'Google OAuth token expired or unauthorized (HTTP 401).');
    }

    if (!response.ok) {
      let detail = '';
      try {
        detail = await response.text();
      } catch {
        detail = '';
      }
      throw new Error(
        `Google API request failed with HTTP ${response.status}${detail ? `: ${detail}` : ''}`,
      );
    }

    if (response.status === 204) {
      return {};
    }

    const text = await response.text();
    if (!text) {
      return {};
    }
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new Error('Unexpected non-JSON response received from Google API.');
    }
  }

  private async findOrCreateFolder(accessToken: string): Promise<string> {
    const query = `name = '${escapeDriveQueryLiteral(DUOVOCAB_NAME)}' and mimeType = '${DRIVE_FOLDER_MIME}' and trashed = false`;
    const listUrl =
      `${DRIVE_FILES_URL}?q=${encodeURIComponent(query)}` +
      `&fields=${encodeURIComponent('files(id,name)')}&spaces=drive`;

    const listBody = await this.requestJson(listUrl, accessToken, { method: 'GET' });
    if (isRecord(listBody) && Array.isArray(listBody.files)) {
      for (const file of listBody.files) {
        if (isRecord(file) && typeof file.id === 'string' && file.id.length > 0) {
          return file.id;
        }
      }
    }

    const createUrl = `${DRIVE_FILES_URL}?fields=${encodeURIComponent('id')}`;
    const created = await this.requestJson(createUrl, accessToken, {
      method: 'POST',
      body: JSON.stringify({
        name: DUOVOCAB_NAME,
        mimeType: DRIVE_FOLDER_MIME,
      }),
    });

    if (!isRecord(created) || typeof created.id !== 'string' || created.id.length === 0) {
      throw new Error('Failed to create Google Drive Duovocab folder.');
    }

    return created.id;
  }

  private async findOrCreateSpreadsheet(
    accessToken: string,
    folderId: string,
  ): Promise<{ readonly id: string; readonly url: string }> {
    const query =
      `name = '${escapeDriveQueryLiteral(DUOVOCAB_NAME)}' ` +
      `and mimeType = '${DRIVE_SPREADSHEET_MIME}' ` +
      `and '${escapeDriveQueryLiteral(folderId)}' in parents ` +
      `and trashed = false`;
    const listUrl =
      `${DRIVE_FILES_URL}?q=${encodeURIComponent(query)}` +
      `&fields=${encodeURIComponent('files(id,name,webViewLink)')}&spaces=drive`;

    const listBody = await this.requestJson(listUrl, accessToken, { method: 'GET' });
    if (isRecord(listBody) && Array.isArray(listBody.files)) {
      for (const file of listBody.files) {
        if (isRecord(file) && typeof file.id === 'string' && file.id.length > 0) {
          const url =
            typeof file.webViewLink === 'string' && file.webViewLink.length > 0
              ? file.webViewLink
              : buildDefaultSpreadsheetUrl(file.id);
          return { id: file.id, url };
        }
      }
    }

    const createUrl = `${DRIVE_FILES_URL}?fields=${encodeURIComponent('id,webViewLink')}`;
    const created = await this.requestJson(createUrl, accessToken, {
      method: 'POST',
      body: JSON.stringify({
        name: DUOVOCAB_NAME,
        mimeType: DRIVE_SPREADSHEET_MIME,
        parents: [folderId],
      }),
    });

    if (!isRecord(created) || typeof created.id !== 'string' || created.id.length === 0) {
      throw new Error('Failed to create Google Spreadsheet Duovocab.');
    }

    const url =
      typeof created.webViewLink === 'string' && created.webViewLink.length > 0
        ? created.webViewLink
        : buildDefaultSpreadsheetUrl(created.id);

    return { id: created.id, url };
  }

  async ensureDuovocabSpreadsheet(accessToken: string, courseKey: string): Promise<SheetMetadata> {
    const folderId = await this.findOrCreateFolder(accessToken);
    const spreadsheet = await this.findOrCreateSpreadsheet(accessToken, folderId);
    return this.ensureCourseSheetTab(accessToken, spreadsheet.id, spreadsheet.url, courseKey);
  }

  async ensureCourseSheetTab(
    accessToken: string,
    spreadsheetId: string,
    spreadsheetUrl: string,
    courseKey: string,
  ): Promise<SheetMetadata> {
    const metaUrl =
      `${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}` +
      `?fields=${encodeURIComponent('spreadsheetUrl,sheets(properties(sheetId,title))')}`;

    const body = await this.requestJson(metaUrl, accessToken, { method: 'GET' });
    const resolvedUrl =
      isRecord(body) && typeof body.spreadsheetUrl === 'string' && body.spreadsheetUrl.length > 0
        ? body.spreadsheetUrl
        : spreadsheetUrl || buildDefaultSpreadsheetUrl(spreadsheetId);

    if (isRecord(body) && Array.isArray(body.sheets)) {
      for (const sheet of body.sheets) {
        if (!isRecord(sheet) || !isRecord(sheet.properties)) {
          continue;
        }
        const title = sheet.properties.title;
        const sheetId = sheet.properties.sheetId;
        if (title === courseKey && typeof sheetId === 'number' && Number.isFinite(sheetId)) {
          return {
            spreadsheetId,
            spreadsheetUrl: resolvedUrl,
            sheetId,
            sheetTitle: courseKey,
          };
        }
      }
    }

    const batchUrl = `${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}:batchUpdate`;
    const batchRes = await this.requestJson(batchUrl, accessToken, {
      method: 'POST',
      body: JSON.stringify({
        requests: [
          {
            addSheet: {
              properties: { title: courseKey },
            },
          },
        ],
      }),
    });

    if (isRecord(batchRes) && Array.isArray(batchRes.replies) && isRecord(batchRes.replies[0])) {
      const addSheetReply = batchRes.replies[0].addSheet;
      if (isRecord(addSheetReply) && isRecord(addSheetReply.properties)) {
        const sheetId = addSheetReply.properties.sheetId;
        if (typeof sheetId === 'number' && Number.isFinite(sheetId)) {
          return {
            spreadsheetId,
            spreadsheetUrl: resolvedUrl,
            sheetId,
            sheetTitle: courseKey,
          };
        }
      }
    }

    throw new Error(`Failed to create worksheet tab "${courseKey}" in spreadsheet.`);
  }

  async readAllRows(
    accessToken: string,
    spreadsheetId: string,
    sheetTitle: string,
  ): Promise<{
    readonly includeRomanizationHeader: boolean;
    readonly rows: readonly SheetRowData[];
  }> {
    const a1Range = `${formatA1SheetTitle(sheetTitle)}!A:D`;
    const url =
      `${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(a1Range)}` +
      '?majorDimension=ROWS';

    const body = await this.requestJson(url, accessToken, { method: 'GET' });
    if (!isRecord(body) || !Array.isArray(body.values) || body.values.length === 0) {
      return {
        includeRomanizationHeader: true,
        rows: [],
      };
    }

    const rawValues = body.values.filter((row): row is unknown[] => Array.isArray(row));
    if (rawValues.length === 0) {
      return {
        includeRomanizationHeader: true,
        rows: [],
      };
    }

    const mapping = resolveColumnMapping(rawValues);
    const startIndex = mapping.hasHeader ? 1 : 0;
    const rows: SheetRowData[] = [];

    for (let i = startIndex; i < rawValues.length; i++) {
      const rawRow = rawValues[i]!;
      const word = readCellString(rawRow, mapping.wordIdx);
      const translation = readCellString(rawRow, mapping.translationIdx);
      const romanization = readCellString(rawRow, mapping.romanizationIdx);
      const tags = readCellString(rawRow, mapping.tagsIdx);

      if (
        word.trim().length === 0 &&
        translation.trim().length === 0 &&
        romanization.trim().length === 0 &&
        tags.trim().length === 0
      ) {
        continue;
      }

      rows.push({
        word,
        translation,
        romanization,
        tags,
      });
    }

    return {
      includeRomanizationHeader: mapping.includeRomanizationHeader,
      rows,
    };
  }

  async writeSanitizedSheet(
    accessToken: string,
    meta: SheetMetadata,
    rows: readonly SheetRowData[],
    options: { readonly includeRomanizationColumn: boolean },
  ): Promise<void> {
    const includeRom = options.includeRomanizationColumn;
    const header = includeRom
      ? ['Word', 'Translation', 'Romanization', 'Tags']
      : ['Word', 'Translation', 'Tags'];
    const colCount = header.length;
    const lastCol = includeRom ? 'D' : 'C';
    const tagsColIndex = includeRom ? 3 : 2;
    const totalRows = rows.length + 1;

    const values: string[][] = [header];
    for (const row of rows) {
      if (includeRom) {
        values.push([row.word, row.translation, row.romanization, row.tags]);
      } else {
        values.push([row.word, row.translation, row.tags]);
      }
    }

    const a1Range = `${formatA1SheetTitle(meta.sheetTitle)}!A1:${lastCol}${totalRows}`;
    const valuesUrl =
      `${SHEETS_API_BASE}/${encodeURIComponent(meta.spreadsheetId)}/values/${encodeURIComponent(a1Range)}` +
      '?valueInputOption=RAW';

    await this.requestJson(valuesUrl, accessToken, {
      method: 'PUT',
      body: JSON.stringify({
        range: a1Range,
        majorDimension: 'ROWS',
        values,
      }),
    });

    const requests: Array<Record<string, unknown>> = [
      {
        updateSheetProperties: {
          properties: {
            sheetId: meta.sheetId,
            gridProperties: {
              rowCount: Math.max(totalRows, 1),
              columnCount: colCount,
            },
          },
          fields: 'gridProperties.rowCount,gridProperties.columnCount',
        },
      },
      {
        repeatCell: {
          range: {
            sheetId: meta.sheetId,
            startRowIndex: 0,
            endRowIndex: 1,
            startColumnIndex: 0,
            endColumnIndex: colCount,
          },
          cell: {
            userEnteredFormat: {
              textFormat: { bold: true },
            },
          },
          fields: 'userEnteredFormat.textFormat.bold',
        },
      },
    ];

    if (rows.length > 0) {
      requests.push({
        repeatCell: {
          range: {
            sheetId: meta.sheetId,
            startRowIndex: 1,
            endRowIndex: totalRows,
            startColumnIndex: 0,
            endColumnIndex: colCount,
          },
          cell: {
            userEnteredFormat: {
              textFormat: { bold: false },
            },
          },
          fields: 'userEnteredFormat.textFormat.bold',
        },
      });

      let runStart = -1;
      let runRows: Array<{ readonly values: readonly [CellDataPayload] }> = [];

      const flushRun = (runEnd: number): void => {
        if (runStart === -1 || runRows.length === 0) {
          return;
        }
        requests.push({
          updateCells: {
            range: {
              sheetId: meta.sheetId,
              startRowIndex: 1 + runStart,
              endRowIndex: 1 + runEnd,
              startColumnIndex: tagsColIndex,
              endColumnIndex: tagsColIndex + 1,
            },
            rows: runRows,
            fields: 'userEnteredValue,textFormatRuns',
          },
        });
        runStart = -1;
        runRows = [];
      };

      for (let i = 0; i < rows.length; i++) {
        const row = rows[i]!;
        if (startsWithDuoTag(row.tags)) {
          if (runStart === -1) {
            runStart = i;
          }
          runRows.push({
            values: [buildDuoTagCellPayload(row.tags)],
          });
        } else {
          flushRun(i);
        }
      }
      flushRun(rows.length);
    }

    const batchUrl = `${SHEETS_API_BASE}/${encodeURIComponent(meta.spreadsheetId)}:batchUpdate`;
    await this.requestJson(batchUrl, accessToken, {
      method: 'POST',
      body: JSON.stringify({ requests }),
    });
  }
}
