import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import ExcelJS from "exceljs";
import { createExcelConnector } from "./db-excel.js";

test("Excel connector reads multiple sheets from a streamed workbook with shared strings", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "tfai-excel-"));
  const filePath = path.join(dir, "export.xlsx");
  try {
    const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({ filename: filePath, useSharedStrings: true });
    const orders = workbook.addWorksheet("Orders");
    orders.addRow(["Order", "Total"]).commit();
    orders.addRow([1001, 42]).commit();
    orders.commit();
    const returns = workbook.addWorksheet("Returns");
    returns.addRow(["Order", "Reason"]).commit();
    returns.commit();
    await workbook.commit();

    const sheets = await createExcelConnector({ filePath }).listCollections();
    assert.deepEqual(
      sheets.map((sheet) => [sheet.name, sheet.columns.map((column) => column.name)]),
      [["Orders", ["Order", "Total"]], ["Returns", ["Order", "Reason"]]],
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
