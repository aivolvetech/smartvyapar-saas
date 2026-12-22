// Desktop-compatible quick order input, not a transaction posting API.
// Every resolved product still goes through the ordinary authorized sales save.
export type QuickOrderRow = {
  rowNumber: number;
  productCode: string;
  quantity: string;
  error?: string;
};

export function parseQuickOrderCsv(raw: string): QuickOrderRow[] {
  if (!raw.trim() || new TextEncoder().encode(raw).length > 2_000_000)
    throw new Error('Choose a nonempty CSV up to 2 MB.');
  // Two columns only; quoted commas and escaped quotes are supported. Multiline cells are not needed for product codes.
  function cells(line: string): string[] {
    const result: string[] = [];
    let i = 0;
    while (i <= line.length) {
      let value = '';
      if (line[i] === '"') {
        i++;
        let closed = false;
        while (i < line.length) {
          if (line[i] === '"') {
            if (line[i + 1] === '"') {
              value += '"';
              i += 2;
              continue;
            }
            i++;
            closed = true;
            break;
          }
          value += line[i++];
        }
        if (!closed || (i < line.length && line[i] !== ',')) throw new Error('Invalid quoted cell');
      } else {
        while (i < line.length && line[i] !== ',') {
          if (line[i] === '"') throw new Error('Unexpected quote');
          value += line[i++];
        }
      }
      result.push(value.trim());
      if (i === line.length) break;
      i++;
    }
    return result;
  }
  const physicalRows = raw.replace(/^\uFEFF/, '').split(/\r?\n/);
  const headers = cells(physicalRows.shift() ?? '').map((h) =>
    h.toLowerCase().replace(/[ _-]/g, '')
  );
  const codeIndex = headers.findIndex((h) => h === 'productcode' || h === 'itemcode');
  const qtyIndex = headers.findIndex((h) => h === 'quantity' || h === 'qty');
  if (headers.length !== 2 || codeIndex < 0 || qtyIndex < 0)
    throw new Error('CSV must contain ProductCode and Quantity columns only.');
  const rows: QuickOrderRow[] = [];
  for (const [index, line] of physicalRows.entries()) {
    if (!line.trim()) continue;
    let values: string[];
    try {
      values = cells(line);
    } catch {
      rows.push({
        rowNumber: index + 2,
        productCode: '',
        quantity: '',
        error: 'Invalid CSV syntax'
      });
      continue;
    }
    if (values.every((v) => !v)) continue;
    const productCode = values[codeIndex] ?? '',
      quantity = values[qtyIndex] ?? '';
    const error =
      values.length !== 2
        ? 'Expected two columns'
        : !productCode
          ? 'Product code is required'
          : !/^\d{1,12}(\.\d{1,6})?$/.test(quantity) || !/[1-9]/.test(quantity)
            ? 'Quantity must be positive (up to 6 decimal places)'
            : undefined;
    rows.push({ rowNumber: index + 2, productCode, quantity, error });
    if (rows.length > 100) throw new Error('Maximum 100 lines per sales document.');
  }
  if (!rows.length) throw new Error('CSV contains no product rows.');
  return rows;
}
