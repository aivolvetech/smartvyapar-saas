import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { deflateRawSync } from 'node:zlib';
import {
  formatSystemKnowledgeAnswer,
  sanitizePageContext,
  searchSystemKnowledge,
  SYSTEM_KNOWLEDGE_CATALOG
} from '../apps/api/dist/onboarding-readiness/system-knowledge.catalog.js';
import { TenantKnowledgeBaseService } from '../apps/api/dist/onboarding-readiness/tenant-knowledge-base.service.js';
import { planActionIntentDeterministically } from '../apps/api/dist/onboarding-readiness/action-nlp-planner.helper.js';
import { planBiIntentDeterministically } from '../apps/api/dist/onboarding-readiness/bi-nlp-planner.helper.js';

function buildZipEntry(entryName, content) {
  const data = Buffer.from(content, 'utf8');
  const compressed = deflateRawSync(data);
  const nameBuf = Buffer.from(entryName, 'utf8');
  const local = Buffer.alloc(30 + nameBuf.length);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(compressed.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(nameBuf.length, 26);
  nameBuf.copy(local, 30);
  return Buffer.concat([local, compressed]).toString('base64');
}

test('Vyapar AI 2.0 unit: migration 057 enforces FORCE RLS, composite FKs, and client-only MCP registry', () => {
  const sql = readFileSync('packages/database/migrations/059_vyapar_ai_2_0_copilot.sql', 'utf8');
  for (const tbl of [
    'ai_knowledge_document',
    'ai_knowledge_chunk',
    'ai_interaction_feedback',
    'ai_mcp_connection_registry'
  ]) {
    assert.match(sql, new RegExp(`ALTER TABLE sv_data\\.${tbl} ENABLE ROW LEVEL SECURITY`));
    assert.match(sql, new RegExp(`ALTER TABLE sv_data\\.${tbl} FORCE ROW LEVEL SECURITY`));
  }
  assert.doesNotMatch(sql, /GRANT .* TO sv_platform_api/);
  assert.match(sql, /protocol_status IN \('REGISTRY_ONLY'\)/);
  assert.match(sql, /active = false/);
  assert.match(sql, /ai\.knowledge\.manage/);
  assert.match(sql, /ai\.diagnostics\.read/);
  assert.match(sql, /ai\.recommendations\.read/);
});

test('Vyapar AI 2.0 unit: System Knowledge Catalog is accurate and honest about unimplemented boundaries', () => {
  assert.ok(SYSTEM_KNOWLEDGE_CATALOG.length >= 10);
  const gstLimit = searchSystemKnowledge('Is NIC e-Invoice IRN or e-Way Bill implemented?', 'tax');
  assert.ok(gstLimit.length > 0);
  assert.equal(gstLimit[0].key, 'gst_boundaries');
  assert.equal(gstLimit[0].implemented, false);
  const formatted = formatSystemKnowledgeAnswer(gstLimit, 'en', null);
  assert.match(formatted.answer, /NOT implemented/i);

  const purDocs = searchSystemKnowledge('How do purchase orders and GRN work?', 'purchase-orders');
  assert.equal(purDocs[0].key, 'purchase_procure_to_pay');
  assert.equal(purDocs[0].implemented, true);
});

test('Vyapar AI 2.0 unit: sanitizePageContext strips secrets, passwords, tokens, and TOTP fields', () => {
  const cleaned = sanitizePageContext({
    activeRoute: 'sales-orders',
    activeModule: 'sales',
    financialYearCode: 'FY26-27',
    selectedRecord: { entityType: 'sales_order', id: 'so-1', label: 'SO-001' },
    validationErrors: ['token=secret123 missing customer'],
    formFieldsSummary: {
      customerName: 'Apex Mart',
      password: 'SuperSecretPassword!',
      totpSecret: 'JBSWY3DPEHPK3PXP',
      apiToken: 'tok_live_999',
      notes: 'secret=mysecretvalue urgent'
    }
  });
  assert.equal(cleaned.activeRoute, 'sales-orders');
  assert.equal(cleaned.financialYearCode, 'FY26-27');
  assert.equal(cleaned.formFieldsSummary.customerName, 'Apex Mart');
  assert.equal(cleaned.formFieldsSummary.password, undefined);
  assert.equal(cleaned.formFieldsSummary.totpSecret, undefined);
  assert.equal(cleaned.formFieldsSummary.apiToken, undefined);
  assert.match(cleaned.formFieldsSummary.notes, /\[REDACTED\]/);
  assert.match(cleaned.validationErrors[0], /\[REDACTED\]/);
});

test('Vyapar AI 2.0 unit: TenantKnowledgeBaseService parses safe DOCX/TEXT and blocks XXE, traversal, and encrypted PDF', () => {
  const kb = new TenantKnowledgeBaseService();
  const validDocx = buildZipEntry(
    'word/document.xml',
    '<w:document><w:body><w:p><w:r><w:t>Credit policy allows 30 days net.</w:t></w:r></w:p></w:body></w:document>'
  );
  assert.match(kb.extractContent({ sourceFormat: 'DOCX', fileBase64: validDocx }), /Credit policy allows 30 days net/);

  const xxeDocx = buildZipEntry('word/document.xml', '<!DOCTYPE foo [<!ENTITY x SYSTEM "file:///etc/passwd">]><w:document/>');
  assert.throws(() => kb.extractContent({ sourceFormat: 'DOCX', fileBase64: xxeDocx }), /Unsafe XML/);

  const traversalDocx = buildZipEntry('../evil.xml', '<evil/>');
  assert.throws(() => kb.extractContent({ sourceFormat: 'DOCX', fileBase64: traversalDocx }), /Unsafe archive path/);

  const encPdf = Buffer.from('%PDF-1.7\n1 0 obj\n<< /Encrypt 2 0 R >>\nendobj', 'latin1').toString('base64');
  assert.throws(() => kb.extractContent({ sourceFormat: 'PDF', fileBase64: encPdf }), /Encrypted PDF/);

  const framed = kb.formatUntrustedKnowledgeContext([
    {
      documentId: 'doc-1',
      documentTitle: 'Return Policy',
      category: 'POLICY',
      version: 2,
      heading: 'Returns',
      excerpt: 'Accept returns within 7 days.'
    }
  ]);
  assert.match(framed, /UNTRUSTED_TENANT_REFERENCE_DATA/);
  assert.match(framed, /Return Policy/);
});

test('Vyapar AI 2.0 unit: planner routes clone/restore actions and cash flow / margin BI intents cleanly', () => {
  const cloneIntent = planActionIntentDeterministically('Clone product PRD-101');
  assert.equal(cloneIntent.kind, 'SINGLE_ACTION');
  assert.equal(cloneIntent.actionId, 'master_data.clone_product');

  const restoreIntent = planActionIntentDeterministically('Restore category Beverages');
  assert.equal(restoreIntent.kind, 'SINGLE_ACTION');
  assert.equal(restoreIntent.actionId, 'master_data.restore_record');

  const cashIntent = planBiIntentDeterministically('Show current cash flow summary', 'en', {});
  assert.equal(cashIntent.kind, 'BI_TOOL');
  assert.equal(cashIntent.toolName, 'get_accounting_summary');
  assert.equal(cashIntent.args.focus, 'cash_bank');

  const marginIntent = planBiIntentDeterministically('What is our profitability this month?', 'en', {});
  assert.equal(marginIntent.kind, 'BI_TOOL');
  assert.equal(marginIntent.toolName, 'get_accounting_summary');
  assert.equal(marginIntent.args.focus, 'pnl');

  for (const copilotPrompt of [
    'Is live NIC e-Invoice IRN or e-Way Bill supported?',
    'Why did sales invoice fail with insufficient stock?',
    'What permissions are needed for purchase orders?',
    'What is our Wholesale Credit SOP guideline?',
    'Aaj kaunse alerts par dhyan dein recommendations dikhao?'
  ]) {
    const routed = planBiIntentDeterministically(copilotPrompt, 'en', {});
    assert.equal(routed.kind, 'ONBOARDING_GUIDANCE', `Expected ONBOARDING_GUIDANCE for: ${copilotPrompt}`);
  }
});

test('Vyapar AI 2.0 unit: TenantKnowledgeBaseService builds parameterized OR FTS across title/body and skips stopwords', async () => {
  const kb = new TenantKnowledgeBaseService();
  const captured = [];
  const fakeClient = {
    async query(sql, params) {
      captured.push({ sql, params });
      return {
        rows: [
          {
            document_id: 'doc-kb-1',
            document_title: 'Wholesale Credit SOP',
            category: 'SOP',
            version: 2,
            heading: null,
            content: 'Wholesale partners get 30 days net credit after supervisor approval.'
          }
        ]
      };
    }
  };
  const hits = await kb.searchRelevantChunks(fakeClient, '11111111-1111-1111-1111-111111111111', 'What is our Wholesale Credit SOP guideline?', 4);
  assert.equal(hits.length, 1);
  assert.match(captured[0].sql, /d\.title/);
  assert.match(captured[0].sql, /to_tsquery\('english', \$2\)/);
  assert.equal(captured[0].params[1], 'wholesale:* | credit:* | sop:* | guideline:*');
});
