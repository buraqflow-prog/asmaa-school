import * as fs from 'node:fs';
import * as path from 'node:path';
import { SupabaseClient } from '@supabase/supabase-js';
import {
  AdaptivePolicyConfig,
  AdaptiveTraceRecord,
  ChildProfile,
} from '../types';
import { DEFAULT_ADAPTIVE_POLICY } from './adaptiveEngine';
import {
  DualSyncDatabase,
  SUPABASE_ADAPTIVE_MIGRATION_SQL,
  StorageLike,
} from './database';
import {
  ADAPTIVE_TRACE_CSV_COLUMNS,
  buildAdaptiveTracesCsvContent,
  buildAdaptiveTracesCsvFilename,
  buildFullBackupFilename,
  copyTextSafely,
} from './researchExportService';

function assertCondition(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`Assertion failed: ${message}`);
  }
}

class MockStorage implements StorageLike {
  private data = new Map<string, string>();
  public getItem(key: string): string | null {
    return this.data.has(key) ? this.data.get(key)! : null;
  }
  public setItem(key: string, value: string): void {
    this.data.set(key, value);
  }
  public removeItem(key: string): void {
    this.data.delete(key);
  }
}

function createOfflineMockSupabase(): SupabaseClient {
  const errResp = async () => ({
    data: null,
    error: { code: 'NETWORK_ERROR', message: 'Offline test mode' },
  });
  const selectChain = () => ({
    order: () => ({
      then: (resolve: (v: unknown) => unknown) => errResp().then(resolve),
      limit: errResp,
    }),
    limit: () => ({
      abortSignal: errResp,
      then: (resolve: (v: unknown) => unknown) => errResp().then(resolve),
    }),
    eq: () => ({
      order: () => ({
        then: (resolve: (v: unknown) => unknown) => errResp().then(resolve),
        limit: errResp,
      }),
      limit: errResp,
    }),
  });

  return {
    from: () => ({
      select: selectChain,
      upsert: errResp,
      insert: errResp,
      update: () => ({ eq: errResp }),
      delete: () => ({ eq: errResp }),
    }),
  } as unknown as SupabaseClient;
}

/**
 * Strict RFC-4180 CSV parser to verify lossless round-trip of Arabic text,
 * commas, escaped double quotes, embedded newlines, and JSON object/array cells.
 */
function parseCsvRfc4180(csvWithPossibleBom: string): string[][] {
  const text = csvWithPossibleBom.startsWith('\uFEFF')
    ? csvWithPossibleBom.slice(1)
    : csvWithPossibleBom;

  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r' && next === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      i += 1;
    } else if (ch === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }

  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

const SAMPLE_POLICY: AdaptivePolicyConfig = {
  ...DEFAULT_ADAPTIVE_POLICY,
  policy_version: 'POLICY-v1.0-DEFAULT',
  updated_at: '2026-12-23T08:00:00.000Z',
};

const SAMPLE_TRACE: AdaptiveTraceRecord = {
  trace_id: 'TRC-P4-001',
  turn_id: 'TRN-P4-001',
  observation_id: 'OBS-P4-001',
  session_id: 'SES-P4-001',
  child_id: 'CH-401',
  child_alias: '🌟 سلمى "الهادئة"',
  activity_id: 'greeting',
  variation: 'تحية الصباح، مع زميلة',
  step_id: 2,
  objective_id: 'OBJ-GRT-V1-S2',
  composite_key: 'CH-401::greeting::تحية الصباح، مع زميلة::2::OBJ-GRT-V1-S2',
  policy_version: SAMPLE_POLICY.policy_version,
  policy_snapshot: { ...SAMPLE_POLICY },
  observed_behavior: 'محاولة جزئية',
  communication_channels: ['اختيار صورة', 'إشارة'],
  primary_communication_channel: 'اختيار صورة',
  response_independence: 'بمساعدة',
  support_types: ['تلميح بصري', 'تبسيط لغوي'],
  primary_support_type: 'تلميح بصري',
  child_requests: ['طلب المساعدة'],
  sensory_context: ['تشتت بصري من البطاقات', 'بيئة هادئة ومناسبة'],
  evidence_record: {
    greeting_response_provided: true,
    appropriate_channel_used: false,
    note_nested: 'دليل "مهم"، يحتوي على\nسطر جديد',
  } as unknown as AdaptiveTraceRecord['evidence_record'],
  suggested_objective_achieved: false,
  objective_achieved: true,
  teacher_overrode_achievement: true,
  triggered_rule_id: 'R5_PARTIAL_OR_MISSING_EVIDENCE',
  secondary_rule_ids: ['R2_SENSORY_VISUAL'],
  recommended_ui_supports: ['visual_target_highlight', 'two_card_reduction'],
  recommended_linguistic_strategy: 'binary_choice_phrasing',
  rule_based_reason: 'رُصد "تشتت بصري"، لذا يوصى بتقليص البطاقات.\nمع إبقاء النبرة هادئة.',
  teacher_decision: 'modified',
  applied_ui_supports: ['two_card_reduction'],
  applied_linguistic_strategy: 'core_reduction',
  displayed_prompt_text: 'قُلْ "صَبَاحُ الخَيْر"، أو أشر للبطاقة!',
  prompt_source: 'fallback_safe',
  linguistic_change_note: 'تم تقصير الجملة\nإلى كلمتين فقط',
  parent_turn_id: 'TRN-P4-000',
  next_turn_outcome: 'pending',
  wait_elapsed_sec: 12,
  reference_wait_time_sec: 10,
  created_at: '2026-12-23T08:10:00.000Z',
  updated_at: '2026-12-23T08:12:00.000Z',
};

const SAMPLE_CHILD: ChildProfile = {
  child_id: 'CH-401',
  alias: 'سلمى',
  avatar_symbol: '🌟',
  age_band: '6-8',
  communication_mode: 'لفظي',
  language_level: 2,
  wait_time: 10,
  preferences: {
    sensory_notes: 'تفضل الهدوء',
    calm_reinforcer: 'نجمة هادئة',
    avoid_triggers: 'الأصوات الحادة',
  },
  created_at: '2026-12-23T08:00:00.000Z',
};

async function runTests() {
  const results: Array<{ name: string; passed: boolean; error?: string }> = [];
  let fetchCallCount = 0;
  const originalFetch = globalThis.fetch;

  globalThis.fetch = (async () => {
    fetchCallCount += 1;
    throw new Error('Phase 4 must NEVER invoke fetch / Gemini!');
  }) as unknown as typeof fetch;

  async function testCase(name: string, fn: () => Promise<void>) {
    try {
      await fn();
      results.push({ name, passed: true });
    } catch (err) {
      results.push({
        name,
        passed: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  try {
    // 1. All 42 AdaptiveTraceRecord fields exist in ADAPTIVE_TRACE_CSV_COLUMNS & CSV header
    await testCase(
      '1. CSV columns preserve all 42 AdaptiveTraceRecord technical fields without omission',
      async () => {
        const expectedKeys = Object.keys(SAMPLE_TRACE) as (keyof AdaptiveTraceRecord)[];
        for (const key of expectedKeys) {
          assertCondition(
            ADAPTIVE_TRACE_CSV_COLUMNS.includes(key),
            `Missing field "${key}" in ADAPTIVE_TRACE_CSV_COLUMNS`
          );
        }
        assertCondition(
          new Set(ADAPTIVE_TRACE_CSV_COLUMNS).size === ADAPTIVE_TRACE_CSV_COLUMNS.length,
          'ADAPTIVE_TRACE_CSV_COLUMNS must have no duplicate columns'
        );
        assertCondition(
          ADAPTIVE_TRACE_CSV_COLUMNS.length === 42,
          `Expected 42 columns, got ${ADAPTIVE_TRACE_CSV_COLUMNS.length}`
        );
      }
    );

    // 2. UTF-8 BOM + lossless RFC-4180 CSV round-trip for Arabic, commas, quotes, newlines, arrays, and nested JSON objects
    await testCase(
      '2. CSV export uses UTF-8 BOM and round-trips Arabic, commas, quotes, newlines, arrays, and nested JSON losslessly',
      async () => {
        const csv = buildAdaptiveTracesCsvContent([SAMPLE_TRACE]);
        assertCondition(csv.startsWith('\uFEFF'), 'CSV must start with UTF-8 BOM');

        const parsed = parseCsvRfc4180(csv);
        assertCondition(parsed.length === 2, `Expected 2 CSV rows (header + 1), got ${parsed.length}`);

        const headers = parsed[0];
        const values = parsed[1];
        assertCondition(headers.length === 42 && values.length === 42, 'Header and value counts must both equal 42');

        const rowMap = new Map<string, string>();
        headers.forEach((h, idx) => rowMap.set(h, values[idx]));

        assertCondition(
          rowMap.get('child_alias') === SAMPLE_TRACE.child_alias,
          'Arabic child_alias with quotes must round-trip intact'
        );
        assertCondition(
          rowMap.get('variation') === SAMPLE_TRACE.variation,
          'Arabic variation with comma must round-trip intact'
        );
        assertCondition(
          rowMap.get('rule_based_reason') === SAMPLE_TRACE.rule_based_reason,
          'rule_based_reason with quotes, comma, and newline must round-trip intact'
        );
        assertCondition(
          rowMap.get('linguistic_change_note') === SAMPLE_TRACE.linguistic_change_note,
          'linguistic_change_note with newline must round-trip intact'
        );
        assertCondition(
          JSON.stringify(JSON.parse(rowMap.get('policy_snapshot')!)) ===
            JSON.stringify(SAMPLE_TRACE.policy_snapshot),
          'policy_snapshot nested JSON must round-trip losslessly'
        );
        assertCondition(
          JSON.stringify(JSON.parse(rowMap.get('evidence_record')!)) ===
            JSON.stringify(SAMPLE_TRACE.evidence_record),
          'evidence_record nested JSON (with quotes/comma/newline) must round-trip losslessly'
        );
        assertCondition(
          JSON.stringify(JSON.parse(rowMap.get('communication_channels')!)) ===
            JSON.stringify(SAMPLE_TRACE.communication_channels),
          'communication_channels array must serialize as valid JSON'
        );
        assertCondition(
          JSON.stringify(JSON.parse(rowMap.get('support_types')!)) ===
            JSON.stringify(SAMPLE_TRACE.support_types),
          'support_types array must serialize as valid JSON'
        );
        assertCondition(
          JSON.stringify(JSON.parse(rowMap.get('secondary_rule_ids')!)) ===
            JSON.stringify(SAMPLE_TRACE.secondary_rule_ids),
          'secondary_rule_ids array must serialize as valid JSON'
        );
        assertCondition(
          rowMap.get('parent_turn_id') === 'TRN-P4-000',
          'parent_turn_id must match'
        );
        assertCondition(
          rowMap.get('wait_elapsed_sec') === '12' &&
            rowMap.get('reference_wait_time_sec') === '10',
          'wait timings must match'
        );
      }
    );

    // 3. Export does not mutate source records & handles null/empty fields cleanly
    await testCase(
      '3. CSV export never mutates source records and safely handles null/empty fields',
      async () => {
        const nullableTrace: AdaptiveTraceRecord = {
          ...SAMPLE_TRACE,
          trace_id: 'TRC-P4-NULL',
          secondary_rule_ids: undefined,
          recommended_linguistic_strategy: null,
          applied_linguistic_strategy: null,
          linguistic_change_note: null,
          parent_turn_id: null,
          child_requests: [],
        };
        const snapshotBefore = JSON.stringify([SAMPLE_TRACE, nullableTrace]);
        const csv = buildAdaptiveTracesCsvContent([SAMPLE_TRACE, nullableTrace]);
        const snapshotAfter = JSON.stringify([SAMPLE_TRACE, nullableTrace]);

        assertCondition(snapshotBefore === snapshotAfter, 'CSV export must never mutate original records');
        const rows = parseCsvRfc4180(csv);
        assertCondition(rows.length === 3, 'Expected header + 2 rows');
        const headers = rows[0];
        const nullRow = rows[2];
        const nullMap = new Map<string, string>();
        headers.forEach((h, i) => nullMap.set(h, nullRow[i]));
        assertCondition(nullMap.get('parent_turn_id') === '', 'null parent_turn_id should export as empty string');
        assertCondition(
          nullMap.get('recommended_linguistic_strategy') === '',
          'null recommended_linguistic_strategy should export as empty string'
        );
        assertCondition(nullMap.get('child_requests') === '[]', 'empty array should export as []');
      }
    );

    // 4. Date-stamped filenames
    await testCase(
      '4. Export filenames clearly include export date YYYY-MM-DD',
      async () => {
        const fixedDate = new Date('2026-12-23T12:00:00.000Z');
        const csvName = buildAdaptiveTracesCsvFilename(fixedDate);
        const jsonName = buildFullBackupFilename(fixedDate);
        assertCondition(
          csvName.includes('2026-12-23') && csvName.endsWith('.csv'),
          `Unexpected CSV filename: ${csvName}`
        );
        assertCondition(
          jsonName.includes('2026-12-23') && jsonName.endsWith('.json'),
          `Unexpected JSON backup filename: ${jsonName}`
        );
      }
    );

    // 5. Full JSON backup via db.exportFullBackupJSON() contains all 7 collections
    await testCase(
      '5. db.exportFullBackupJSON() contains children, sessions, turns, observations, adaptive_traces, system_events, and policy_config',
      async () => {
        const database = new DualSyncDatabase({
          client: createOfflineMockSupabase(),
          storage: new MockStorage(),
        });
        await database.upsertChild(SAMPLE_CHILD);
        await database.insertAdaptiveTrace(SAMPLE_TRACE);

        const rawJson = database.exportFullBackupJSON();
        const parsed = JSON.parse(rawJson) as Record<string, unknown>;

        const requiredKeys = [
          'children',
          'sessions',
          'turns',
          'observations',
          'adaptive_traces',
          'system_events',
          'policy_config',
        ];

        for (const key of requiredKeys) {
          assertCondition(
            Object.prototype.hasOwnProperty.call(parsed, key),
            `Backup JSON missing required collection "${key}"`
          );
        }

        const traces = parsed.adaptive_traces as AdaptiveTraceRecord[];
        assertCondition(
          Array.isArray(traces) && traces.some((t) => t.trace_id === 'TRC-P4-001'),
          'Backup JSON adaptive_traces must contain inserted trace record'
        );
        const exportedTrace = traces.find((t) => t.trace_id === 'TRC-P4-001')!;
        assertCondition(
          exportedTrace.policy_version === SAMPLE_TRACE.policy_version &&
            exportedTrace.evidence_record &&
            exportedTrace.policy_snapshot.policy_version === SAMPLE_TRACE.policy_version,
          'Backup JSON adaptive trace must retain policy_version, policy_snapshot, and evidence_record'
        );
      }
    );

    // 6. Safe SQL Migration copy never executes SQL and reports Arabic success/failure cleanly
    await testCase(
      '6. copyTextSafely() copies SUPABASE_ADAPTIVE_MIGRATION_SQL without executing SQL and handles unavailable clipboard',
      async () => {
        assertCondition(
          SUPABASE_ADAPTIVE_MIGRATION_SQL.includes('CREATE TABLE IF NOT EXISTS public.adaptive_traces'),
          'SUPABASE_ADAPTIVE_MIGRATION_SQL should contain expected migration text'
        );

        let copiedText = '';
        const originalNavigatorDescriptor = Object.getOwnPropertyDescriptor(
          globalThis,
          'navigator'
        );

        Object.defineProperty(globalThis, 'navigator', {
          configurable: true,
          value: {
            clipboard: {
              writeText: async (text: string) => {
                copiedText = text;
              },
            },
          },
        });

        try {
          const okRes = await copyTextSafely(SUPABASE_ADAPTIVE_MIGRATION_SQL);
          assertCondition(okRes.ok === true, 'Clipboard mock copy should succeed');
          assertCondition(
            copiedText === SUPABASE_ADAPTIVE_MIGRATION_SQL,
            'Copied text must match SUPABASE_ADAPTIVE_MIGRATION_SQL verbatim'
          );

          // Unavailable clipboard case must return graceful Arabic error (never throw)
          Object.defineProperty(globalThis, 'navigator', {
            configurable: true,
            value: {},
          });
          const failRes = await copyTextSafely(SUPABASE_ADAPTIVE_MIGRATION_SQL);
          assertCondition(
            failRes.ok === false && Boolean(failRes.errorMessage && failRes.errorMessage.length > 0),
            'Unavailable clipboard must return ok=false with clear Arabic errorMessage'
          );
        } finally {
          if (originalNavigatorDescriptor) {
            Object.defineProperty(globalThis, 'navigator', originalNavigatorDescriptor);
          } else {
            delete (globalThis as Record<string, unknown>).navigator;
          }
        }
      }
    );

    // 7. Static integrity check on LogsAndExportView.tsx (old tabs preserved, new tabs/buttons present, read-only, zero DB import)
    await testCase(
      '7. LogsAndExportView.tsx preserves legacy tabs/exports, adds Phase 4 UI labels, has zero direct database imports, and forbids trace edit/delete',
      async () => {
        const viewPath = path.resolve(
          process.cwd(),
          'src/components/LogsAndExportView.tsx'
        );
        const src = fs.readFileSync(viewPath, 'utf8');

        assertCondition(
          !/from\s+['"]\.\.?\/.*database['"]/.test(src),
          'LogsAndExportView.tsx must NOT import database directly'
        );

        const requiredLabels = [
          'السجلات التكيفية البحثية (Adaptive Traces)',
          'تصدير السجلات التكيفية CSV',
          'تحميل نسخة احتياطية كاملة JSON',
          'إعداد قاعدة بيانات Supabase',
          'نسخ SQL Migration',
          'جدول تفاعل الأطفال وملاحظات المعلم',
          'سجل أحداث النظام والذكاء الاصطناعي',
          'تحميل التقرير لبرنامج Excel (CSV)',
        ];
        for (const label of requiredLabels) {
          assertCondition(
            src.includes(label),
            `LogsAndExportView.tsx missing required label: "${label}"`
          );
        }

        // Verify all 42 technical field names are rendered in detail rows
        for (const field of ADAPTIVE_TRACE_CSV_COLUMNS) {
          assertCondition(
            src.includes(field),
            `LogsAndExportView.tsx detail view missing field "${field}"`
          );
        }

        // Ensure no delete/update handlers for adaptive traces were introduced
        assertCondition(
          !src.includes('deleteAdaptiveTrace') && !src.includes('updateAdaptiveTrace'),
          'LogsAndExportView.tsx must remain read-only for Adaptive Traces'
        );

        // Verify CSV & JSON export buttons are disabled while adaptiveTracesLoading
        assertCondition(
          /onClick=\{handleExportAdaptiveTracesCSV\}\s+disabled=\{adaptiveTracesLoading\}/.test(
            src
          ),
          'CSV export button must have disabled={adaptiveTracesLoading}'
        );
        assertCondition(
          /onClick=\{handleDownloadFullBackupJSON\}\s+disabled=\{adaptiveTracesLoading\}/.test(
            src
          ),
          'JSON backup export button must have disabled={adaptiveTracesLoading}'
        );
        assertCondition(
          src.includes('الحقول التقنية والتربوية والبحثية الكاملة') &&
            !src.includes('والتشخيصية'),
          'LogsAndExportView.tsx must use pedagogical/research phrasing instead of diagnostic wording'
        );
      }
    );

    assertCondition(
      fetchCallCount === 0,
      `Phase 4 must make 0 fetch/Gemini calls, got ${fetchCallCount}`
    );
  } finally {
    globalThis.fetch = originalFetch;
  }

  let passedCount = 0;
  for (const r of results) {
    if (r.passed) {
      passedCount += 1;
      console.log(`PASS: ${r.name}`);
    } else {
      console.error(`FAIL: ${r.name}\n  -> ${r.error}`);
    }
  }

  console.log(`\nPhase 4 Summary: ${passedCount}/${results.length} passed`);
  console.log(`Fetch/Gemini call count: ${fetchCallCount}`);

  if (passedCount !== results.length) {
    process.exit(1);
  }
}

runTests().catch((err) => {
  console.error('Unhandled test runner error:', err);
  process.exit(1);
});
