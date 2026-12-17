import { execFileSync } from "node:child_process";

export function importWorkbook(sheets: Record<string, (string | number)[][]>) {
  return execFileSync(process.env.ERP_E2E_PYTHON ?? "python3", ["-c", `
import json, sys
from openpyxl import Workbook
book = Workbook()
book.remove(book.active)
for title, rows in json.load(sys.stdin).items():
    sheet = book.create_sheet(title)
    for row in rows:
        sheet.append(row)
book.save(sys.stdout.buffer)
`], { input: JSON.stringify(sheets), timeout: 30000 });
}
