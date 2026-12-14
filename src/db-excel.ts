import { UserError } from "./errors.js";
import type { DbCollection, StructuredDbConnector } from "./db-connector.js";

type WorksheetLike = {
  name: string;
  getRow(n: number): { eachCell(opts: { includeEmpty: boolean }, fn: (cell: { text?: string }, col: number) => void): void };
};

type WorkbookLike = {
  worksheets: WorksheetLike[];
  xlsx: { readFile(path: string): Promise<void> };
};

export function createExcelConnector(config: { filePath: string }): StructuredDbConnector {
  return {
    kind: "excel",
    label: "Excel",
    describe() {
      return {
        kind: "excel",
        label: "Excel",
        target: config.filePath,
        authMode: "none",
      };
    },
    async ping() {
      await loadWorkbook(config.filePath);
    },
    async listCollections() {
      const workbook = await loadWorkbook(config.filePath);
      return workbook.worksheets.map((sheet) => ({
        name: sheet.name,
        columns: headerColumns(sheet),
      }));
    },
  };
}

async function loadWorkbook(filePath: string): Promise<WorkbookLike> {
  const excel = await import("exceljs");
  const Workbook = resolveWorkbook(excel);
  const workbook = new Workbook();
  try {
    await workbook.xlsx.readFile(filePath);
  } catch {
    throw new UserError(`Could not open ${filePath}. Check the path and that it is an Excel .xlsx file.`);
  }
  return workbook;
}

function resolveWorkbook(excel: unknown): new () => WorkbookLike {
  const mod = excel as { Workbook?: new () => WorkbookLike; default?: { Workbook?: new () => WorkbookLike } };
  const Workbook = mod.Workbook ?? mod.default?.Workbook;
  if (!Workbook) throw new UserError("Excel support is not installed. Run npm install in the ToolFuse folder and try again.");
  return Workbook;
}

function headerColumns(sheet: WorksheetLike): DbCollection["columns"] {
  const columns: DbCollection["columns"] = [];
  sheet.getRow(1).eachCell({ includeEmpty: false }, (cell, colNumber) => {
    const name = cell.text?.trim() || `column_${colNumber}`;
    columns.push({ name, type: "text" });
  });
  return columns;
}
