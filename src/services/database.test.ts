import { SupabaseClient } from '@supabase/supabase-js';
import {
  AdaptivePolicyConfig,
  AdaptiveTraceRecord,
  ObservationRecord,
  SessionRecord,
  TurnRecord,
} from '../types';
import {
  buildCompositeObjectiveKey,
  computePolicyVersion,
  DEFAULT_ADAPTIVE_POLICY,
} from './adaptiveEngine';
import {
  classifySupabaseError,
  DualSyncDatabase,
  STORAGE_KEYS,
  StorageLike,
  SUPABASE_ADAPTIVE_MIGRATION_SQL,
  TABLE_PRIMARY_KEYS,
} from './database';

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

type MockMode =
  | 'online_ok'
  | 'network_offline'
  | 'missing_table'
  | 'missing_column'
  | 'schema_data_error';

interface UpsertCallRecord {
  table: string;
  payload: Record<string, unknown>;
  options?: { onConflict?: string };
}

interface MockSupabaseController {
  client: SupabaseClient;
  setMode(mode: MockMode): void;
  setTableMode(table: string, mode: MockMode): void;
  remoteStore: Record<string, Array<Record<string, unknown>>>;
  callCounts: Record<string, number>;
  upsertCalls: UpsertCallRecord[];
}

function createMockSupabase(initialMode: MockMode = 'online_ok'): MockSupabaseController {
  let globalMode: MockMode = initialMode;
  const tableModes: Record<string, MockMode> = {};
  const remoteStore: Record<string, Array<Record<string, unknown>>> = {
    children: [],
    sessions: [],
    turns: [],
    observations: [],
    system_events: [],
    adaptive_traces: [],
  };
  const callCounts: Record<string, number> = {};
  const upsertCalls: UpsertCallRecord[] = [];

  function getEffectiveMode(table: string): MockMode {
    return tableModes[table] || globalMode;
  }

  function makeErrorForMode(table: string, mode: MockMode) {
    if (mode === 'network_offline') {
      return {
        code: 'NETWORK_ERROR',
        message: 'TypeError: Failed to fetch',
      };
    }
    if (mode === 'missing_table') {
      return {
        code: '42P01',
        message: `relation "public.${table}" does not exist`,
      };
    }
    if (mode === 'missing_column') {
      return {
        code: 'PGRST204',
        message: `Could not find the 'policy_version' column of '${table}' in the schema cache`,
      };
    }
    if (mode === 'schema_data_error') {
      return {
        code: '22P02',
        message: 'invalid input syntax for type json',
      };
    }
    return null;
  }

  function getPrimaryKeyField(table: string): string {
    switch (table) {
      case 'children':
        return 'child_id';
      case 'sessions':
        return 'session_id';
      case 'turns':
        return 'turn_id';
      case 'observations':
        return 'observation_id';
      case 'system_events':
        return 'event_id';
      case 'adaptive_traces':
        return 'trace_id';
      default:
        return 'id';
    }
  }

  const client = {
    from(table: string) {
      callCounts[table] = (callCounts[table] || 0) + 1;
      const mode = getEffectiveMode(table);

      const upsertOrInsert = async (
        payload: Record<string, unknown>,
        options?: { onConflict?: string }
      ) => {
        upsertCalls.push({ table, payload, options });
        if (
          mode === 'missing_column' &&
          table === 'sessions' &&
          !('policy_version' in payload)
        ) {
          // Base session fallback without policy_version succeeds!
        } else {
          const err = makeErrorForMode(table, mode);
          if (err) return { data: null, error: err };
        }

        const list = remoteStore[table] || (remoteStore[table] = []);
        // Simulate real Supabase observations table where legacy PK is `obs_id`
        // unless `onConflict: 'observation_id'` is explicitly supplied.
        const pk =
          options?.onConflict ||
          (table === 'observations' ? 'obs_id' : getPrimaryKeyField(table));
        const pkVal = payload[pk];
        const idx =
          pkVal !== undefined && pkVal !== null
            ? list.findIndex((r) => r[pk] === pkVal)
            : -1;
        if (idx >= 0) {
          list[idx] = { ...list[idx], ...payload };
        } else {
          list.unshift({ ...payload });
        }
        return { data: [payload], error: null };
      };

      return {
        select() {
          const runSelect = async () => {
            const err = makeErrorForMode(table, mode);
            if (err) return { data: null, error: err };
            return { data: [...(remoteStore[table] || [])], error: null };
          };
          return {
            order() {
              return {
                then: (resolve: (val: unknown) => unknown) => runSelect().then(resolve),
                limit() {
                  return runSelect();
                },
              };
            },
            limit() {
              return {
                abortSignal() {
                  return runSelect();
                },
                then: (resolve: (val: unknown) => unknown) => runSelect().then(resolve),
              };
            },
          };
        },
        upsert: upsertOrInsert,
        insert: upsertOrInsert,
        update(updates: Record<string, unknown>) {
          return {
            async eq(pkField: string, pkVal: unknown) {
              const err = makeErrorForMode(table, mode);
              if (err) return { data: null, error: err };
              const list = remoteStore[table] || [];
              const idx = list.findIndex((r) => r[pkField] === pkVal);
              if (idx >= 0) {
                list[idx] = { ...list[idx], ...updates };
              }
              return { data: null, error: null };
            },
          };
        },
        delete() {
          return {
            async eq(pkField: string, pkVal: unknown) {
              const err = makeErrorForMode(table, mode);
              if (err) return { data: null, error: err };
              remoteStore[table] = (remoteStore[table] || []).filter(
                (r) => r[pkField] !== pkVal
              );
              return { data: null, error: null };
            },
          };
        },
      };
    },
  } as unknown as SupabaseClient;

  return {
    client,
    setMode(m: MockMode) {
      globalMode = m;
    },
    setTableMode(table: string, m: MockMode) {
      tableModes[table] = m;
    },
    remoteStore,
    callCounts,
    upsertCalls,
  };
}

function createSampleTrace(overrides: Partial<AdaptiveTraceRecord> = {}): AdaptiveTraceRecord {
  const basePolicy: AdaptivePolicyConfig = {
    ...DEFAULT_ADAPTIVE_POLICY,
    maxNoResponseAttemptsBeforeDelegate: 3,
  };
  basePolicy.policy_version = computePolicyVersion(basePolicy);

  const child_id = overrides.child_id || 'CH-101';
  const activity_id = overrides.activity_id || 'greeting';
  const variation = overrides.variation || 'تحية الصباح';
  const step_id = overrides.step_id ?? 1;
  const objective_id = overrides.objective_id || 'OBJ_GREET_MORN_S1';

  return {
    trace_id: overrides.trace_id || 'TRC-1001',
    turn_id: overrides.turn_id || 'TRN-1001',
    observation_id: overrides.observation_id || 'OBS-1001',
    session_id: overrides.session_id || 'SES-1001',
    child_id,
    child_alias: '🌟 نجم 1',
    activity_id,
    variation,
    step_id,
    objective_id,
    composite_key: buildCompositeObjectiveKey({
      child_id,
      activity_id,
      variation,
      step_id,
      objective_id,
    }),
    policy_version: basePolicy.policy_version,
    policy_snapshot: basePolicy,
    observed_behavior: 'محاولة جزئية',
    communication_channels: ['اختيار صورة'],
    primary_communication_channel: 'اختيار صورة',
    response_independence: 'مستقل',
    support_types: ['بدون دعم إضافي'],
    primary_support_type: 'بدون دعم إضافي',
    child_requests: [],
    sensory_context: ['تشتت بصري من البطاقات'],
    evidence_record: {
      greeting_response_provided: false,
      appropriate_channel_used: true,
    },
    suggested_objective_achieved: false,
    objective_achieved: false,
    teacher_overrode_achievement: false,
    triggered_rule_id: 'R5_PARTIAL_OR_MISSING_EVIDENCE',
    secondary_rule_ids: ['R2_SENSORY_VISUAL'],
    recommended_ui_supports: ['two_card_reduction', 'visual_target_highlight'],
    recommended_linguistic_strategy: 'binary_choice_phrasing',
    rule_based_reason: 'توصية تجريبية للمحاولة الأولى.',
    teacher_decision: 'accepted',
    applied_ui_supports: ['two_card_reduction', 'visual_target_highlight'],
    applied_linguistic_strategy: 'binary_choice_phrasing',
    displayed_prompt_text: 'أَهْلاً يَا صَدِيقِي، صَبَاحُ الخَيْرْ.',
    prompt_source: 'static',
    linguistic_change_note: null,
    parent_turn_id: null,
    next_turn_outcome: 'pending',
    wait_elapsed_sec: 9,
    reference_wait_time_sec: 10,
    created_at: '2026-12-06T10:00:00.000Z',
    updated_at: '2026-12-06T10:00:00.000Z',
    ...overrides,
  };
}

export async function runPhase2ATests(): Promise<{ passed: number; results: string[] }> {
  const results: string[] = [];
  let passed = 0;

  async function test(name: string, fn: () => Promise<void> | void) {
    await fn();
    passed += 1;
    results.push(`PASS [${passed}]: ${name}`);
  }

  // 1. حفظ AdaptiveTrace محلياً واسترجاعه حسب الطفل والجلسة
  await test('1. حفظ AdaptiveTrace محلياً واسترجاعه حسب الطفل والجلسة (Local storage & filtering)', async () => {
    const storage = new MockStorage();
    const mockSupa = createMockSupabase('network_offline');
    const dbInstance = new DualSyncDatabase({
      client: mockSupa.client,
      storage,
    });

    const trace1 = createSampleTrace({
      trace_id: 'TRC-1',
      turn_id: 'TRN-1',
      child_id: 'CH-101',
      session_id: 'SES-A',
    });
    const trace2 = createSampleTrace({
      trace_id: 'TRC-2',
      turn_id: 'TRN-2',
      child_id: 'CH-102',
      session_id: 'SES-B',
    });

    await dbInstance.insertAdaptiveTrace(trace1);
    await dbInstance.insertAdaptiveTrace(trace2);

    const allTraces = await dbInstance.getAdaptiveTraces();
    assertCondition(allTraces.length === 2, `Expected 2 local traces, got ${allTraces.length}`);

    const ch101Traces = await dbInstance.getAdaptiveTracesByChild('CH-101');
    assertCondition(
      ch101Traces.length === 1 && ch101Traces[0].trace_id === 'TRC-1',
      'Must filter accurately by child_id'
    );

    const sesBTraces = await dbInstance.getAdaptiveTracesBySession('SES-B');
    assertCondition(
      sesBTraces.length === 1 && sesBTraces[0].trace_id === 'TRC-2',
      'Must filter accurately by session_id'
    );
  });

  // 2. استرجاع السجلات وفق المفتاح المركب
  await test('2. استرجاع السجلات وفق المفتاح المركب (getAdaptiveTracesByObjective)', async () => {
    const storage = new MockStorage();
    const mockSupa = createMockSupabase('online_ok');
    const dbInstance = new DualSyncDatabase({
      client: mockSupa.client,
      storage,
    });

    const traceColors = createSampleTrace({
      trace_id: 'TRC-COL-1',
      turn_id: 'TRN-COL-1',
      child_id: 'CH-101',
      activity_id: 'classroom_participation',
      variation: 'ألوان',
      step_id: 1,
      objective_id: 'OBJ_PART_COLORS_S1',
    });
    const traceAnimals = createSampleTrace({
      trace_id: 'TRC-ANI-1',
      turn_id: 'TRN-ANI-1',
      child_id: 'CH-101',
      activity_id: 'classroom_participation',
      variation: 'حيوانات مألوفة',
      step_id: 1,
      objective_id: 'OBJ_PART_ANIMALS_S1',
    });

    await dbInstance.insertAdaptiveTrace(traceColors);
    await dbInstance.insertAdaptiveTrace(traceAnimals);

    const matchingColors = await dbInstance.getAdaptiveTracesByObjective({
      child_id: 'CH-101',
      activity_id: 'classroom_participation',
      variation: 'ألوان',
      step_id: 1,
      objective_id: 'OBJ_PART_COLORS_S1',
    });

    assertCondition(
      matchingColors.length === 1 && matchingColors[0].trace_id === 'TRC-COL-1',
      'getAdaptiveTracesByObjective must isolate by the 5-part composite key'
    );
  });

  // 3. تحديث السجل السابق باستخدام parent_turn_id
  await test('3. تحديث السجل السابق باستخدام parent_turn_id (Automatic next_turn_outcome linkage)', async () => {
    const storage = new MockStorage();
    const mockSupa = createMockSupabase('online_ok');
    const dbInstance = new DualSyncDatabase({
      client: mockSupa.client,
      storage,
    });

    const parentTrace = createSampleTrace({
      trace_id: 'TRC-PARENT',
      turn_id: 'TRN-PARENT',
      observed_behavior: 'محاولة جزئية',
      objective_achieved: false,
      next_turn_outcome: 'pending',
    });
    await dbInstance.insertAdaptiveTrace(parentTrace);

    const followUpSuccessTrace = createSampleTrace({
      trace_id: 'TRC-CHILD',
      turn_id: 'TRN-CHILD',
      parent_turn_id: 'TRN-PARENT',
      observed_behavior: 'تحقق الهدف',
      objective_achieved: true,
      evidence_record: {
        greeting_response_provided: true,
        appropriate_channel_used: true,
      },
      created_at: '2026-12-06T10:02:00.000Z',
    });
    await dbInstance.insertAdaptiveTrace(followUpSuccessTrace);

    const traces = await dbInstance.getAdaptiveTraces();
    const updatedParent = traces.find((t) => t.trace_id === 'TRC-PARENT')!;
    assertCondition(
      updatedParent.next_turn_outcome === 'improved_achieved',
      `Expected parent next_turn_outcome to be 'improved_achieved', got '${updatedParent.next_turn_outcome}'`
    );
  });

  // 4. إضافة سجل إلى طابور المزامنة عند انقطاع الإنترنت
  await test('4. إضافة سجل إلى طابور المزامنة عند انقطاع الإنترنت (Offline queueing)', async () => {
    const storage = new MockStorage();
    const mockSupa = createMockSupabase('network_offline');
    const dbInstance = new DualSyncDatabase({
      client: mockSupa.client,
      storage,
    });

    const trace = createSampleTrace({
      trace_id: 'TRC-OFFLINE-1',
      turn_id: 'TRN-OFFLINE-1',
    });
    await dbInstance.insertAdaptiveTrace(trace);

    const queue = dbInstance.getSyncQueue();
    assertCondition(queue.length === 1, `Expected 1 item in sync_queue, got ${queue.length}`);
    assertCondition(
      queue[0].table === 'adaptive_traces' &&
        queue[0].recordId === 'TRC-OFFLINE-1' &&
        queue[0].status === 'pending_retry' &&
        queue[0].lastErrorCategory === 'network_offline',
      'Queued item must record table=adaptive_traces, status=pending_retry, and category=network_offline'
    );
  });

  // 5. عدم حذف سجل عند غياب جدول Supabase وعدم الدخول في حلقة لا نهائية
  await test('5. عدم حذف سجل عند غياب جدول Supabase وعدم تكرار المحاولة التلقائية اللانهائية', async () => {
    const storage = new MockStorage();
    const mockSupa = createMockSupabase('missing_table');
    const dbInstance = new DualSyncDatabase({
      client: mockSupa.client,
      storage,
    });

    const trace = createSampleTrace({
      trace_id: 'TRC-NO-TABLE-1',
      turn_id: 'TRN-NO-TABLE-1',
    });
    await dbInstance.insertAdaptiveTrace(trace);

    const queueAfterInsert = dbInstance.getSyncQueue();
    assertCondition(
      queueAfterInsert.length === 1 &&
        queueAfterInsert[0].status === 'blocked_missing_table' &&
        queueAfterInsert[0].lastErrorCategory === 'missing_table',
      'Missing table must classify as blocked_missing_table and retain record in sync_queue'
    );

    const callsBeforeFlush = mockSupa.callCounts['adaptive_traces'] || 0;
    // Standard automatic flushSyncQueue() must NOT re-send blocked_missing_table items in an infinite loop
    const remainingAfterAutoFlush = await dbInstance.flushSyncQueue();
    const callsAfterFlush = mockSupa.callCounts['adaptive_traces'] || 0;

    assertCondition(
      remainingAfterAutoFlush.length === 1,
      'flushSyncQueue must NOT delete blocked_missing_table item'
    );
    assertCondition(
      callsAfterFlush === callsBeforeFlush,
      'flushSyncQueue must skip blocked items during automatic flushes to prevent infinite retry loops'
    );
  });

  // 6. إعادة المزامنة بعد عودة الاتصال أو إصلاح الجدول
  await test('6. إعادة المزامنة بعد عودة الاتصال وإصلاح الجدول (Reconnect & retry flush)', async () => {
    const storage = new MockStorage();
    const mockSupa = createMockSupabase('network_offline');
    const dbInstance = new DualSyncDatabase({
      client: mockSupa.client,
      storage,
    });

    const trace = createSampleTrace({
      trace_id: 'TRC-RECONNECT-1',
      turn_id: 'TRN-RECONNECT-1',
    });
    await dbInstance.insertAdaptiveTrace(trace);
    assertCondition(dbInstance.getSyncQueue().length === 1, 'Item must be queued while offline');

    // Now restore online status
    mockSupa.setMode('online_ok');
    const remaining = await dbInstance.flushSyncQueue();
    assertCondition(remaining.length === 0, 'Queue must be empty after successful online flush');
    assertCondition(
      mockSupa.remoteStore['adaptive_traces'].length === 1 &&
        mockSupa.remoteStore['adaptive_traces'][0].trace_id === 'TRC-RECONNECT-1',
      'Remote adaptive_traces store must now contain TRC-RECONNECT-1'
    );
  });

  // 7. عدم تكرار السجلات محلياً وفي طابور المزامنة وعند الدمج
  await test('7. عدم تكرار السجلات (Deduplication in localStorage, sync_queue, and remote merge)', async () => {
    const storage = new MockStorage();
    const mockSupa = createMockSupabase('network_offline');
    const dbInstance = new DualSyncDatabase({
      client: mockSupa.client,
      storage,
    });

    const trace = createSampleTrace({
      trace_id: 'TRC-DUP-1',
      turn_id: 'TRN-DUP-1',
    });
    await dbInstance.insertAdaptiveTrace(trace);
    await dbInstance.insertAdaptiveTrace({
      ...trace,
      teacher_decision: 'modified',
    });
    await dbInstance.updateAdaptiveTrace('TRC-DUP-1', {
      next_turn_outcome: 'partial_progress',
    });

    const localTraces = await dbInstance.getAdaptiveTraces();
    assertCondition(
      localTraces.length === 1,
      `Expected 1 deduplicated trace locally, got ${localTraces.length}`
    );

    const queue = dbInstance.getSyncQueue();
    assertCondition(
      queue.length === 1,
      `Expected 1 deduplicated item in sync_queue, got ${queue.length}`
    );
    assertCondition(
      queue[0].payload.next_turn_outcome === 'partial_progress',
      'Deduplicated queue item must hold the latest payload'
    );
  });

  // 8. عدم فقدان البيانات عند حدوث خطأ في المخطط أو عمود ناقص
  await test('8. عدم فقدان البيانات عند حدوث خطأ في المخطط أو عمود ناقص (Missing column & schema error resilience)', async () => {
    const storage = new MockStorage();
    const mockSupa = createMockSupabase('online_ok');
    mockSupa.setTableMode('sessions', 'missing_column');
    mockSupa.setTableMode('adaptive_traces', 'schema_data_error');

    const dbInstance = new DualSyncDatabase({
      client: mockSupa.client,
      storage,
    });

    const session: SessionRecord = {
      session_id: 'SES-MIG-1',
      activity_id: 'greeting',
      variation: 'تحية الصباح',
      participating_children: ['CH-101'],
      status: 'active',
      started_at: '2026-12-06T10:00:00.000Z',
    };
    await dbInstance.saveSession(session);

    // Base session row should still have synced to remoteStore['sessions'], while full session is queued as blocked_missing_column
    assertCondition(
      mockSupa.remoteStore['sessions'].length === 1 &&
        mockSupa.remoteStore['sessions'][0].session_id === 'SES-MIG-1',
      'Base session columns must sync even when policy_version column is missing'
    );

    const trace = createSampleTrace({
      trace_id: 'TRC-SCHEMA-ERR',
      turn_id: 'TRN-SCHEMA-ERR',
    });
    await dbInstance.insertAdaptiveTrace(trace);

    const queue = dbInstance.getSyncQueue();
    const sessionQueueItem = queue.find((q) => q.table === 'sessions')!;
    const traceQueueItem = queue.find((q) => q.table === 'adaptive_traces')!;

    assertCondition(
      sessionQueueItem.status === 'blocked_missing_column' &&
        sessionQueueItem.lastErrorCategory === 'missing_column',
      'Session item must be retained with status=blocked_missing_column'
    );
    assertCondition(
      traceQueueItem.status === 'blocked_schema_or_data' &&
        traceQueueItem.lastErrorCategory === 'schema_or_data_error',
      'Trace item must be retained with status=blocked_schema_or_data'
    );

    // Once schema issue is resolved and retryBlockedSyncQueue() is called, both sync and clear!
    mockSupa.setTableMode('sessions', 'online_ok');
    mockSupa.setTableMode('adaptive_traces', 'online_ok');
    const afterRetry = await dbInstance.retryBlockedSyncQueue();
    assertCondition(
      afterRetry.length === 0,
      'retryBlockedSyncQueue must flush all previously blocked items once schema is fixed'
    );
  });

  // 9. استرجاع getTurns من المصدرين المحلي والسحابي دون تكرار
  await test('9. استرجاع getTurns من المصدرين المحلي والسحابي دون تكرار (getTurns local + cloud merge)', async () => {
    const storage = new MockStorage();
    const mockSupa = createMockSupabase('online_ok');

    // Seed 2 turns in remote cloud store (1 overlapping, 1 cloud-only)
    const remoteOnlyTurn: TurnRecord = {
      turn_id: 'TRN-CLOUD-ONLY',
      session_id: 'SES-100',
      child_id: 'CH-102',
      child_alias: '🌿 غصن 2',
      activity_id: 'turn_taking',
      variation: 'الألوان',
      step_id: 1,
      prompt_text: 'دَوْرُكَ الآنْ.',
      prompt_source: 'static',
      response_type: 'اختيار صورة',
      initiation_type: 'استجابة بعد التعليمة',
      support_level: 'مستقل',
      interaction_partner: 'أسماء',
      peer_cooperation: null,
      wait_elapsed_sec: 5,
      recorded_by: 'teacher',
      created_at: '2026-12-06T09:00:00.000Z',
    };
    const sharedTurnCloudBase: TurnRecord = {
      ...remoteOnlyTurn,
      turn_id: 'TRN-SHARED',
      created_at: '2026-12-06T09:30:00.000Z',
    };
    mockSupa.remoteStore['turns'].push(remoteOnlyTurn as unknown as Record<string, unknown>);
    mockSupa.remoteStore['turns'].push(sharedTurnCloudBase as unknown as Record<string, unknown>);

    const dbInstance = new DualSyncDatabase({
      client: mockSupa.client,
      storage,
    });

    // Insert local turn with extended adaptive fields for TRN-SHARED + a local-only turn
    await dbInstance.insertTurn({
      ...sharedTurnCloudBase,
      objective_id: 'OBJ_TURN_COLORS_S1',
      observed_behavior: 'تحقق الهدف',
    });
    await dbInstance.insertTurn({
      ...remoteOnlyTurn,
      turn_id: 'TRN-LOCAL-ONLY',
      created_at: '2026-12-06T09:45:00.000Z',
    });

    const mergedTurns = await dbInstance.getTurns();
    assertCondition(
      mergedTurns.length === 3,
      `Expected 3 merged deduplicated turns, got ${mergedTurns.length}`
    );

    const sharedMerged = mergedTurns.find((t) => t.turn_id === 'TRN-SHARED')!;
    assertCondition(
      sharedMerged.objective_id === 'OBJ_TURN_COLORS_S1' &&
        sharedMerged.observed_behavior === 'تحقق الهدف',
      'Merged turn must preserve richer local adaptive fields'
    );
  });

  // 10. الاحتفاظ بـ policy_version وpolicy_snapshot وعدم تلويث observations.edit_history
  await test('10. الاحتفاظ بـ policy_version وpolicy_snapshot وعدم استخدام observations.edit_history لبيانات التكيف', async () => {
    const storage = new MockStorage();
    const mockSupa = createMockSupabase('online_ok');
    const dbInstance = new DualSyncDatabase({
      client: mockSupa.client,
      storage,
    });

    const customPolicy = dbInstance.savePolicyConfig({
      ...DEFAULT_ADAPTIVE_POLICY,
      maxNoResponseAttemptsBeforeDelegate: 4,
      allowRhythmicClozeForNonVerbal: true,
      updated_at: '2026-12-06T11:00:00.000Z',
    });

    assertCondition(
      customPolicy.policy_version.includes('NR4') &&
        customPolicy.policy_version.includes('RC1'),
      `Expected custom policy_version to reflect NR4 and RC1, got ${customPolicy.policy_version}`
    );

    const trace = createSampleTrace({
      trace_id: 'TRC-POLICY-CHECK',
      turn_id: 'TRN-POLICY-CHECK',
      policy_version: customPolicy.policy_version,
      policy_snapshot: customPolicy,
    });
    await dbInstance.insertAdaptiveTrace(trace);
    await dbInstance.updateAdaptiveTrace('TRC-POLICY-CHECK', {
      teacher_decision: 'accepted',
    });

    const savedTraces = await dbInstance.getAdaptiveTraces({
      trace_id: 'TRC-POLICY-CHECK',
    });
    assertCondition(
      savedTraces.length === 1,
      `Expected getAdaptiveTraces({ trace_id }) to return 1 record, got ${savedTraces.length}`
    );
    const verifiedTrace = savedTraces[0]!;

    assertCondition(
      verifiedTrace.policy_version === customPolicy.policy_version &&
        verifiedTrace.policy_snapshot.maxNoResponseAttemptsBeforeDelegate === 4,
      'policy_version and policy_snapshot must be preserved across insert and update'
    );

    // Ensure observations.edit_history remains purely for human observation edits
    const obs: ObservationRecord = {
      observation_id: 'OBS-CLEAN-1',
      session_id: 'SES-1001',
      turn_id: 'TRN-POLICY-CHECK',
      child_id: 'CH-101',
      child_alias: '🌟 نجم 1',
      activity_id: 'greeting',
      step_id: 1,
      response_type: 'اختيار صورة',
      initiation_type: 'استجابة بعد التعليمة',
      support_level: 'مستقل',
      interaction_partner: 'أسماء',
      peer_cooperation: null,
      note_text: 'ملاحظة تربوية أولية.',
      source: 'teacher',
      recorded_by: 'teacher',
      edit_history: [],
      created_at: '2026-12-06T10:00:00.000Z',
      updated_at: '2026-12-06T10:00:00.000Z',
    };
    await dbInstance.insertObservation(obs);
    const allObs = await dbInstance.getObservations();
    const fetchedObs = allObs.find((o) => o.observation_id === 'OBS-CLEAN-1')!;
    assertCondition(
      Array.isArray(fetchedObs.edit_history) && fetchedObs.edit_history.length === 0,
      'observations.edit_history must remain completely untouched by adaptive trace data'
    );

    // Verify SQL Migration script content and error classification helper
    assertCondition(
      SUPABASE_ADAPTIVE_MIGRATION_SQL.includes('CREATE TABLE IF NOT EXISTS public.adaptive_traces') &&
        SUPABASE_ADAPTIVE_MIGRATION_SQL.includes('ADD COLUMN IF NOT EXISTS policy_version'),
      'Migration SQL must be idempotent and include adaptive_traces and sessions policy columns'
    );

    assertCondition(
      classifySupabaseError({ code: '42P01', message: 'relation does not exist' }).category ===
        'missing_table',
      'classifySupabaseError must detect missing_table'
    );
  });

  // 11. تحديث السجل الأب الموجود في Supabase فقط (غير موجود في localStorage) عند وصول محاولة تالية مرتبطة عبر parent_turn_id
  await test('11. تحديث next_turn_outcome للسجل الأب الموجود في Supabase Mock فقط عند وصول محاولة مرتبطة عبر parent_turn_id', async () => {
    const storage = new MockStorage();
    const mockSupa = createMockSupabase('online_ok');

    // Seed parent trace ONLY in Supabase remoteStore (NOT in localStorage)
    const cloudOnlyParentTrace = createSampleTrace({
      trace_id: 'TRC-CLOUD-PARENT-1',
      turn_id: 'TRN-CLOUD-PARENT-1',
      observation_id: 'OBS-CLOUD-PARENT-1',
      observed_behavior: 'عدم ظهور استجابة',
      objective_achieved: false,
      suggested_objective_achieved: false,
      triggered_rule_id: 'R7_NO_RESPONSE_SCAFFOLD',
      next_turn_outcome: 'pending',
      created_at: '2026-12-06T10:00:00.000Z',
      updated_at: '2026-12-06T10:00:00.000Z',
    });
    mockSupa.remoteStore['adaptive_traces'].push(
      cloudOnlyParentTrace as unknown as Record<string, unknown>
    );

    const dbInstance = new DualSyncDatabase({
      client: mockSupa.client,
      storage,
    });

    // Confirm localStorage initially does NOT have TRC-CLOUD-PARENT-1
    const rawBefore = JSON.parse(
      storage.getItem(STORAGE_KEYS.adaptive_traces) || '[]'
    ) as AdaptiveTraceRecord[];
    assertCondition(
      !rawBefore.some((t) => t.trace_id === 'TRC-CLOUD-PARENT-1'),
      'Precondition: parent trace must exist ONLY in Supabase Mock and not in localStorage'
    );

    // Insert follow-up trace linked via parent_turn_id = 'TRN-CLOUD-PARENT-1'
    const followUpTrace = createSampleTrace({
      trace_id: 'TRC-FOLLOWUP-CHILD-2',
      turn_id: 'TRN-FOLLOWUP-CHILD-2',
      observation_id: 'OBS-FOLLOWUP-CHILD-2',
      parent_turn_id: 'TRN-CLOUD-PARENT-1',
      observed_behavior: 'تحقق الهدف',
      objective_achieved: true,
      suggested_objective_achieved: true,
      triggered_rule_id: 'R3_OBJECTIVE_ACHIEVED',
      created_at: '2026-12-06T10:03:00.000Z',
      updated_at: '2026-12-06T10:03:00.000Z',
    });

    await dbInstance.insertAdaptiveTrace(followUpTrace);

    // 1. Verify local copy of parent trace is now present and updated with next_turn_outcome = 'improved_achieved'
    const localAfter = JSON.parse(
      storage.getItem(STORAGE_KEYS.adaptive_traces) || '[]'
    ) as AdaptiveTraceRecord[];
    const localParent = localAfter.find((t) => t.trace_id === 'TRC-CLOUD-PARENT-1');
    assertCondition(
      Boolean(localParent) && localParent!.next_turn_outcome === 'improved_achieved',
      `Expected local copy of cloud parent trace to be retrieved and updated to 'improved_achieved', got ${localParent?.next_turn_outcome}`
    );

    // 2. Verify cloud copy in Supabase Mock is also updated with next_turn_outcome = 'improved_achieved'
    const remoteParent = mockSupa.remoteStore['adaptive_traces'].find(
      (r) => r.trace_id === 'TRC-CLOUD-PARENT-1'
    );
    assertCondition(
      Boolean(remoteParent) && remoteParent!.next_turn_outcome === 'improved_achieved',
      `Expected cloud copy of parent trace in Supabase Mock to be updated to 'improved_achieved', got ${remoteParent?.next_turn_outcome}`
    );

    // 3. Verify that calling updateParentTraceOutcome with a non-existent turn_id returns null without creating a dummy record
    const countBeforeMissing = localAfter.length;
    const missingResult = await dbInstance.updateParentTraceOutcome(
      'TRN-NON-EXISTENT-999',
      'no_change'
    );
    const localAfterMissing = JSON.parse(
      storage.getItem(STORAGE_KEYS.adaptive_traces) || '[]'
    ) as AdaptiveTraceRecord[];
    assertCondition(
      missingResult === null && localAfterMissing.length === countBeforeMissing,
      'updateParentTraceOutcome must return null and never create a dummy record when parent turn_id does not exist'
    );
  });

  // 13. التحقق من تمرير onConflict الصحيح لكل جدول في flushSyncQueue ومنع تكرار observations
  await test('13. تمرير onConflict الصحيح لكل الجداول في flushSyncQueue ومنع تكرار observations عند إعادة المزامنة', async () => {
    const expectedKeys = {
      children: 'child_id',
      sessions: 'session_id',
      turns: 'turn_id',
      observations: 'observation_id',
      system_events: 'event_id',
      adaptive_traces: 'trace_id',
    } as const;

    for (const [table, key] of Object.entries(expectedKeys)) {
      assertCondition(
        TABLE_PRIMARY_KEYS[table as keyof typeof expectedKeys] === key,
        `TABLE_PRIMARY_KEYS.${table} must be '${key}', got '${TABLE_PRIMARY_KEYS[table as keyof typeof expectedKeys]}'`
      );
    }

    const storage = new MockStorage();
    const mockSupa = createMockSupabase('online_ok');
    const dbInstance = new DualSyncDatabase({
      client: mockSupa.client,
      storage,
    });

    // Seed pending upsert queue items for all 6 tables WITHOUT explicit primaryKey
    // (verifies fallback to TABLE_PRIMARY_KEYS[item.table])
    const seededQueue = [
      {
        id: 'Q-CH',
        table: 'children',
        action: 'upsert',
        recordId: 'CH-OC-1',
        payload: { child_id: 'CH-OC-1', alias: 'أمين' },
        retryCount: 0,
        status: 'pending_retry',
        queuedAt: '2027-01-01T10:00:00.000Z',
      },
      {
        id: 'Q-SES',
        table: 'sessions',
        action: 'upsert',
        recordId: 'SES-OC-1',
        payload: { session_id: 'SES-OC-1', status: 'active' },
        retryCount: 0,
        status: 'pending_retry',
        queuedAt: '2027-01-01T10:00:01.000Z',
      },
      {
        id: 'Q-TRN',
        table: 'turns',
        action: 'upsert',
        recordId: 'TRN-OC-1',
        payload: { turn_id: 'TRN-OC-1', session_id: 'SES-OC-1' },
        retryCount: 0,
        status: 'pending_retry',
        queuedAt: '2027-01-01T10:00:02.000Z',
      },
      {
        id: 'Q-OBS',
        table: 'observations',
        action: 'upsert',
        recordId: 'OBS-OC-1',
        payload: {
          obs_id: 'LEGACY-OBS-A',
          observation_id: 'OBS-OC-1',
          notes: 'المحاولة الأولى',
        },
        retryCount: 0,
        status: 'pending_retry',
        queuedAt: '2027-01-01T10:00:03.000Z',
      },
      {
        id: 'Q-EVT',
        table: 'system_events',
        action: 'upsert',
        recordId: 'EVT-OC-1',
        payload: { event_id: 'EVT-OC-1', event_type: 'INFO' },
        retryCount: 0,
        status: 'pending_retry',
        queuedAt: '2027-01-01T10:00:04.000Z',
      },
      {
        id: 'Q-TRC',
        table: 'adaptive_traces',
        action: 'upsert',
        recordId: 'TRC-OC-1',
        payload: { trace_id: 'TRC-OC-1', turn_id: 'TRN-OC-1' },
        retryCount: 0,
        status: 'pending_retry',
        queuedAt: '2027-01-01T10:00:05.000Z',
      },
    ];
    storage.setItem(STORAGE_KEYS.sync_queue, JSON.stringify(seededQueue));

    const remainingFirst = await dbInstance.flushSyncQueue();
    assertCondition(remainingFirst.length === 0, 'All 6 queued items must succeed when online');

    for (const [table, expectedKey] of Object.entries(expectedKeys)) {
      const call = mockSupa.upsertCalls.find((c) => c.table === table);
      assertCondition(
        Boolean(call) && call!.options?.onConflict === expectedKey,
        `Expected ${table}.upsert to be called with { onConflict: '${expectedKey}' }, got ${JSON.stringify(call?.options)}`
      );
    }

    // Retry the SAME observation_id with a different legacy obs_id and updated notes
    // -> must update the existing record in place without creating a duplicate row
    storage.setItem(
      STORAGE_KEYS.sync_queue,
      JSON.stringify([
        {
          id: 'Q-OBS-RETRY',
          table: 'observations',
          action: 'upsert',
          recordId: 'OBS-OC-1',
          primaryKey: 'observation_id',
          payload: {
            obs_id: 'LEGACY-OBS-B',
            observation_id: 'OBS-OC-1',
            notes: 'تحديث بعد إعادة المزامنة',
          },
          retryCount: 1,
          status: 'pending_retry',
          queuedAt: '2027-01-01T10:01:00.000Z',
        },
      ])
    );

    const remainingRetry = await dbInstance.flushSyncQueue();
    assertCondition(remainingRetry.length === 0, 'Retried observation must succeed when online');
    assertCondition(
      mockSupa.remoteStore['observations'].length === 1 &&
        mockSupa.remoteStore['observations'][0].observation_id === 'OBS-OC-1' &&
        mockSupa.remoteStore['observations'][0].notes === 'تحديث بعد إعادة المزامنة',
      `Retrying same observation_id must not create duplicates; got ${JSON.stringify(mockSupa.remoteStore['observations'])}`
    );

    // Failed observation upsert must stay in sync_queue with classified error details
    mockSupa.setTableMode('observations', 'schema_data_error');
    storage.setItem(
      STORAGE_KEYS.sync_queue,
      JSON.stringify([
        {
          id: 'Q-OBS-FAIL',
          table: 'observations',
          action: 'upsert',
          recordId: 'OBS-OC-FAIL',
          payload: {
            observation_id: 'OBS-OC-FAIL',
            notes: 'بيانات غير متوافقة',
          },
          retryCount: 0,
          status: 'pending_retry',
          queuedAt: '2027-01-01T10:02:00.000Z',
        },
      ])
    );

    const remainingFail = await dbInstance.flushSyncQueue();
    assertCondition(
      remainingFail.length === 1 &&
        remainingFail[0].recordId === 'OBS-OC-FAIL' &&
        remainingFail[0].retryCount === 1 &&
        remainingFail[0].status === 'blocked_schema_or_data' &&
        remainingFail[0].lastErrorCategory === 'schema_or_data_error' &&
        Boolean(remainingFail[0].lastErrorMessage),
      `Failed observation upsert must be retained with error classification and message, got ${JSON.stringify(remainingFail)}`
    );

    const failedCall = mockSupa.upsertCalls[mockSupa.upsertCalls.length - 1];
    assertCondition(
      failedCall.table === 'observations' &&
        failedCall.options?.onConflict === 'observation_id',
      `Failed observation upsert must still pass { onConflict: 'observation_id' }, got ${JSON.stringify(failedCall)}`
    );
  });

  return { passed, results };
}

const runAll = async () => {
  const summary = await runPhase2ATests();
  for (const line of summary.results) {
    console.log(line);
  }
  console.log(`\nALL ${summary.passed} PHASE 2-A DATABASE & SYNC TESTS PASSED SUCCESSFULLY.`);
};

runAll();
