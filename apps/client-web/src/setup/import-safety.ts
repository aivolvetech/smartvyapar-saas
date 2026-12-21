/** A preview belongs to the entire request, including its organization and stock context. */
export function importSnapshot(payload: object): string {
  return JSON.stringify(payload);
}

/** Keep the same key after an uncertain network result; never silently create a new posting. */
export function createImportAttempt(keyFactory: () => string) {
  let snapshot: string | null = null;
  let key: string | null = null;
  let completed = false;
  return {
    reset() { snapshot = null; key = null; completed = false; },
    keyFor(payload: object): string {
      const next = importSnapshot(payload);
      if (next !== snapshot) {
        snapshot = next;
        key = keyFactory();
        completed = false;
      }
      return key!;
    },
    complete(payload: object) {
      if (snapshot === importSnapshot(payload)) completed = true;
    },
    isComplete(payload: object) {
      return completed && snapshot === importSnapshot(payload);
    }
  };
}

export const MAX_CSV_BYTES = 2 * 1024 * 1024;

export function validateCsvFile(file: { name: string; size: number }): string | null {
  if (!/\.csv$/i.test(file.name)) return 'Choose a CSV file. Export Excel workbooks as CSV first.';
  if (file.size === 0) return 'This file is empty. Choose a CSV containing your records.';
  if (file.size > MAX_CSV_BYTES) return 'The CSV exceeds 2 MB. Split it into smaller imports (up to 500 rows each).';
  return null;
}
