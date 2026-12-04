import path from "node:path";
import { fileURLToPath } from "node:url";

const moduleDirectory = path.dirname(fileURLToPath(import.meta.url));

export const repositoryRoot = path.resolve(moduleDirectory, "..");
export const baselineFilename = path.join(repositoryRoot, "db", "mariadb", "0001-baseline.sql");

// These schema-69 tables remain part of the bootstrap and historical migrations.
export const retiredPaymentTables = Object.freeze([
  "payment_invoice_line_receipts_join", "payment_invoice_lines", "payment_invoices", "payment_provider_accounts",
]);
