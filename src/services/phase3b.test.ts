import * as fs from 'node:fs';
import * as path from 'node:path';
import { SupabaseClient } from '@supabase/supabase-js';
import { ACTIVITIES_CURRICULUM } from '../data/curriculum';
import {
  AdaptivePolicyConfig,
  AdaptiveTraceRecord,
  ChildProfile,
} from '../types';
import { DualSyncDatabase, StorageLike } from './database';
import {
  extractPendingTraces,
  isRhythmicClozeAllowedForTrace,
  loadPendingAdaptiveTraces,
  resolveTraceCurriculumLabels,
  submitTeacherDecision,
} from './teacherDecisionService';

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

function createDb(storage = new MockStorage()): {
  database: DualSyncDatabase;
  storage: MockStorage;
} {
  return {
    database: new DualSyncDatabase({
      client: createOfflineMockSupabase(),
      storage,
    }),
    storage,
  };
}

const DEFAULT_POLICY: AdaptivePolicyConfig = {
  policy_version: 'POLICY-v1.0-DEFAULT',
  updated_at: '2026-12-01T08:00:00.000Z',
  autoMatchInitialPromptToLanguageLevel: true,
  maxNoResponseAttemptsBeforeDelegate: 2,
  enablePromptFadingAfterHumanHelp: true,
  defaultLinguisticStrategyForRepeatSpeech: 'linguistic_modeling',
  allowRhythmicClozeForNonVerbal: false,
  recommendTwoCardReductionOnVisualDistraction: true,
  recommendAudioSlowdownOnSoundSensitivity: true,
  recommendedSlowPlaybackRate: 0.75,
};

const POLICY_ALLOW_CLOZE: AdaptivePolicyConfig = {
  ...DEFAULT_POLICY,
  policy_version: 'POLICY-v1.1-CLOZE-ON',
  allowRhythmicClozeForNonVerbal: true,
};

const VERBAL_CHILD: ChildProfile = {
  child_id: 'CH-201',
  alias: 'ليان',
  avatar_symbol: '⭐',
  age_band: '6-8',
  communication_mode: 'لفظي',
  language_level: 2,
  wait_time: 10,
  preferences: {
    sensory_notes: 'هادئة',
    calm_reinforcer: 'بطاقة نجمة',
    avoid_triggers: 'الأصوات العالية',
  },
  created_at: '2026-12-01T08:00:00.000Z',
};

const NON_VERBAL_CHILD: ChildProfile = {
  child_id: 'CH-202',
  alias: 'كريم',
  avatar_symbol: '🐢',
  age_band: '9-10',
  communication_mode: 'بصري / بطاقات',
  language_level: 1,
  wait_time: 12,
  preferences: {
    sensory_notes: 'حساس لتكدس البطاقات',
    calm_reinforcer: 'استراحة هادئة',
    avoid_triggers: 'الضغط اللفظي',
  },
  created_at: '2026-12-01T08:00:00.000Z',
};

const GREETING_ACT = ACTIVITIES_CURRICULUM[0];
const GREETING_VAR = GREETING_ACT.variations[0];
const GREETING_STEP = GREETING_VAR.steps[0];

const TURNS_ACT = ACTIVITIES_CURRICULUM[1];
const TURNS_VAR = TURNS_ACT.variations[0];
const TURNS_STEP = TURNS_VAR.steps[1];

function makePendingTrace(
  overrides: Partial<AdaptiveTraceRecord> = {}
): AdaptiveTraceRecord {
  const traceId =
    overrides.trace_id || `TRC-TEST-${Math.random().toString(36).slice(2, 8)}`;
  return {
    trace_id: traceId,
    turn_id: overrides.turn_id || `TRN-${traceId}`,
    observation_id: overrides.observation_id || `OBS-${traceId}`,
    session_id: overrides.session_id || 'SES-3B-TEST',
    child_id: overrides.child_id || VERBAL_CHILD.child_id,
    child_alias: overrides.child_alias || VERBAL_CHILD.alias,
    activity_id: overrides.activity_id || GREETING_ACT.id,
    variation: overrides.variation || GREETING_VAR.variationId,
    step_id: overrides.step_id || GREETING_STEP.step_id,
    objective_id: overrides.objective_id || GREETING_STEP.objective.objective_id,
    composite_key: `${overrides.child_id || VERBAL_CHILD.child_id}|${
      overrides.activity_id || GREETING_ACT.id
    }|${overrides.variation || GREETING_VAR.variationId}|${
      overrides.step_id || GREETING_STEP.step_id
    }|${overrides.objective_id || GREETING_STEP.objective.objective_id}`,
    policy_version: overrides.policy_version || DEFAULT_POLICY.policy_version,
    policy_snapshot: overrides.policy_snapshot || { ...DEFAULT_POLICY },
    observed_behavior: overrides.observed_behavior || 'محاولة جزئية',
    communication_channels: overrides.communication_channels || ['إشارة'],
    primary_communication_channel:
      overrides.primary_communication_channel || 'إشارة',
    response_independence: overrides.response_independence || 'بمساعدة',
    support_types: overrides.support_types || ['تلميح بصري'],
    primary_support_type: overrides.primary_support_type || 'تلميح بصري',
    child_requests: overrides.child_requests || [],
    sensory_context: overrides.sensory_context || [],
    evidence_record: overrides.evidence_record || {
      greeting_response_provided: false,
      appropriate_channel_used: true,
    },
    suggested_objective_achieved: false,
    objective_achieved: false,
    teacher_overrode_achievement: false,
    triggered_rule_id: overrides.triggered_rule_id || 'R5_PARTIAL_OR_MISSING_EVIDENCE',
    secondary_rule_ids: overrides.secondary_rule_ids || [],
    recommended_ui_supports: overrides.recommended_ui_supports || [
      'visual_target_highlight',
      'two_card_reduction',
    ],
    recommended_linguistic_strategy:
      overrides.recommended_linguistic_strategy !== undefined
        ? overrides.recommended_linguistic_strategy
        : 'binary_choice_phrasing',
    rule_based_reason:
      overrides.rule_based_reason ||
      'أظهر الطفل استجابة جزئية؛ يُوصى بإبراز البطاقة المستهدفة وتبسيط الخيارات إلى بطاقتين.',
    teacher_decision: overrides.teacher_decision || 'pending',
    applied_ui_supports: overrides.applied_ui_supports || [],
    applied_linguistic_strategy:
      overrides.applied_linguistic_strategy !== undefined
        ? overrides.applied_linguistic_strategy
        : null,
    displayed_prompt_text: GREETING_STEP.defaultPrompt,
    prompt_source: 'static',
    linguistic_change_note: null,
    parent_turn_id: null,
    next_turn_outcome: 'pending',
    wait_elapsed_sec: 10,
    reference_wait_time_sec: 10,
    created_at: overrides.created_at || '2026-12-22T10:00:00.000Z',
    updated_at: overrides.updated_at || '2026-12-22T10:00:00.000Z',
  };
}

async function runTests() {
  const originalFetch = globalThis.fetch;
  let fetchCallCount = 0;
  globalThis.fetch = (async () => {
    fetchCallCount += 1;
    throw new Error('Unexpected fetch/Gemini call during Phase 3-B!');
  }) as unknown as typeof fetch;

  let passed = 0;
  const runCase = async (name: string, fn: () => Promise<void> | void) => {
    await fn();
    passed += 1;
    console.log(`  PASS ${passed}. ${name}`);
  };

  const samples: {
    before: AdaptiveTraceRecord | null;
    after: AdaptiveTraceRecord | null;
    decisionEvent: unknown;
  } = {
    before: null,
    after: null,
    decisionEvent: null,
  };

  try {
    console.log('Running Phase 3-B Teacher Decision Management tests...');

    // Case 1: Accept sets teacher_decision = accepted
    await runCase('1. Accept sets teacher_decision=accepted', async () => {
      const { database } = createDb();
      await database.upsertChild(VERBAL_CHILD);
      const trace = makePendingTrace({
        trace_id: 'TRC-ACCEPT-001',
        recommended_ui_supports: ['visual_target_highlight', 'two_card_reduction'],
        recommended_linguistic_strategy: 'binary_choice_phrasing',
      });
      await database.insertAdaptiveTrace(trace);
      const res = await submitTeacherDecision(
        { trace_id: trace.trace_id, decision: 'accepted' },
        database
      );
      assertCondition(res.ok === true, 'Accept should succeed');
      assertCondition(
        res.updatedTrace?.teacher_decision === 'accepted',
        'teacher_decision must be accepted'
      );
    });

    // Case 2: Accept copies recommended_ui_supports into applied_ui_supports
    await runCase(
      '2. Accept copies recommended_ui_supports into applied_ui_supports (separate copy)',
      async () => {
        const { database } = createDb();
        await database.upsertChild(VERBAL_CHILD);
        const trace = makePendingTrace({
          trace_id: 'TRC-ACCEPT-002',
          recommended_ui_supports: ['visual_target_highlight', 'two_card_reduction'],
          recommended_linguistic_strategy: 'binary_choice_phrasing',
        });
        await database.insertAdaptiveTrace(trace);
        const res = await submitTeacherDecision(
          { trace_id: trace.trace_id, decision: 'accepted' },
          database
        );
        assertCondition(
          JSON.stringify(res.updatedTrace!.applied_ui_supports) ===
            JSON.stringify(['visual_target_highlight', 'two_card_reduction']),
          'applied_ui_supports must copy recommended_ui_supports'
        );
        assertCondition(
          res.updatedTrace!.applied_ui_supports !==
            res.updatedTrace!.recommended_ui_supports,
          'applied_ui_supports should be a separate array copy'
        );
      }
    );

    // Case 3: Accept copies recommended_linguistic_strategy into applied_linguistic_strategy
    await runCase(
      '3. Accept copies recommended_linguistic_strategy into applied_linguistic_strategy',
      async () => {
        const { database } = createDb();
        await database.upsertChild(VERBAL_CHILD);
        const trace = makePendingTrace({
          trace_id: 'TRC-ACCEPT-003',
          recommended_ui_supports: ['visual_target_highlight'],
          recommended_linguistic_strategy: 'binary_choice_phrasing',
        });
        await database.insertAdaptiveTrace(trace);
        const res = await submitTeacherDecision(
          { trace_id: trace.trace_id, decision: 'accepted' },
          database
        );
        assertCondition(
          res.updatedTrace!.applied_linguistic_strategy ===
            'binary_choice_phrasing',
          'applied_linguistic_strategy must copy recommended_linguistic_strategy'
        );
      }
    );

    // Case 4: Modify sets teacher_decision = modified
    await runCase('4. Modify sets teacher_decision=modified', async () => {
      const { database } = createDb();
      await database.upsertChild(VERBAL_CHILD);
      const trace = makePendingTrace({
        trace_id: 'TRC-MODIFY-001',
        recommended_ui_supports: ['visual_target_highlight', 'two_card_reduction'],
        recommended_linguistic_strategy: 'binary_choice_phrasing',
      });
      samples.before = structuredClone(trace);
      await database.insertAdaptiveTrace(trace);

      const res = await submitTeacherDecision(
        {
          trace_id: trace.trace_id,
          decision: 'modified',
          appliedUiSupports: [
            'motor_gesture_guidance',
            'audio_sensory_adjustment',
          ],
          appliedLinguisticStrategy: 'core_reduction',
          teacherNote: 'تم استبدال الدعم ليناسب استجابة الطفلة اليوم وتخفيف المثيرات السمعية.',
        },
        database
      );
      assertCondition(res.ok === true, 'Modify should succeed');
      assertCondition(
        res.updatedTrace!.teacher_decision === 'modified',
        'teacher_decision must be modified'
      );
      assertCondition(
        JSON.stringify(res.updatedTrace!.applied_ui_supports) ===
          JSON.stringify(['motor_gesture_guidance', 'audio_sensory_adjustment']),
        'applied_ui_supports must store teacher selections'
      );
      assertCondition(
        res.updatedTrace!.applied_linguistic_strategy === 'core_reduction',
        'applied_linguistic_strategy must store teacher choice'
      );

      samples.after = structuredClone(res.updatedTrace!);
      const events = await database.getSystemEvents();
      samples.decisionEvent = events.find((e) => e.event_type === 'TEACHER_DECISION');
    });

    // Case 5: Modifying supports leaves recommended_ui_supports untouched
    await runCase(
      '5. Modifying UI supports leaves original recommended_ui_supports untouched',
      async () => {
        assertCondition(
          samples.after !== null &&
            JSON.stringify(samples.after.recommended_ui_supports) ===
              JSON.stringify(['visual_target_highlight', 'two_card_reduction']),
          'original recommended_ui_supports must remain untouched'
        );
      }
    );

    // Case 6: Modifying strategy leaves recommended_linguistic_strategy untouched
    await runCase(
      '6. Modifying strategy leaves original recommended_linguistic_strategy untouched',
      async () => {
        assertCondition(
          samples.after !== null &&
            samples.after.recommended_linguistic_strategy ===
              'binary_choice_phrasing',
          'original recommended_linguistic_strategy must remain untouched'
        );
      }
    );

    // Case 7: Modify allows null linguistic strategy
    await runCase('Modify allows null linguistic strategy', async () => {
      const { database } = createDb();
      await database.upsertChild(VERBAL_CHILD);
      const trace = makePendingTrace({
        trace_id: 'TRC-MODIFY-NULL',
        recommended_linguistic_strategy: 'linguistic_modeling',
      });
      await database.insertAdaptiveTrace(trace);

      const res = await submitTeacherDecision(
        {
          trace_id: trace.trace_id,
          decision: 'modified',
          appliedUiSupports: ['visual_target_highlight'],
          appliedLinguisticStrategy: null,
          teacherNote: 'اكتفيت بالإبراز البصري فقط بدون تغيير الصياغة اللغوية.',
        },
        database
      );

      assertCondition(res.ok === true, 'Modify with null strategy should succeed');
      assertCondition(
        res.updatedTrace!.applied_linguistic_strategy === null,
        'applied_linguistic_strategy must be null'
      );
      assertCondition(
        res.updatedTrace!.recommended_linguistic_strategy === 'linguistic_modeling',
        'original recommended_linguistic_strategy must remain linguistic_modeling'
      );
    });

    // Case 8: Skip sets skipped, applied_ui_supports=[], applied_linguistic_strategy=null without deleting record
    await runCase(
      'Skip saves skipped with empty supports and null strategy without deleting record',
      async () => {
        const { database } = createDb();
        await database.upsertChild(VERBAL_CHILD);
        const trace = makePendingTrace({
          trace_id: 'TRC-SKIP-001',
          triggered_rule_id: 'R1_BREAK_OR_REFUSAL',
          recommended_ui_supports: ['calm_break_pause'],
          recommended_linguistic_strategy: null,
        });
        await database.insertAdaptiveTrace(trace);

        const res = await submitTeacherDecision(
          {
            trace_id: trace.trace_id,
            decision: 'skipped',
            teacherNote: 'انتهى وقت الحصة والطفل غادر النشاط بهدوء.',
          },
          database
        );

        assertCondition(res.ok === true, 'Skip should succeed');
        assertCondition(
          res.updatedTrace!.teacher_decision === 'skipped',
          'teacher_decision must be skipped'
        );
        assertCondition(
          res.updatedTrace!.applied_ui_supports.length === 0,
          'applied_ui_supports must be empty'
        );
        assertCondition(
          res.updatedTrace!.applied_linguistic_strategy === null,
          'applied_linguistic_strategy must be null'
        );
        assertCondition(
          JSON.stringify(res.updatedTrace!.recommended_ui_supports) ===
            JSON.stringify(['calm_break_pause']),
          'original recommendation must remain intact'
        );

        const stored = await database.getAdaptiveTraces({ trace_id: 'TRC-SKIP-001' });
        assertCondition(stored.length === 1, 'Skipped trace must never be deleted');
      }
    );

    // Case 9: Reject second decision on non-pending trace
    await runCase(
      'Rejects a second decision on a trace that is no longer pending',
      async () => {
        const { database } = createDb();
        await database.upsertChild(VERBAL_CHILD);
        const trace = makePendingTrace({ trace_id: 'TRC-ONCE-001' });
        await database.insertAdaptiveTrace(trace);

        const first = await submitTeacherDecision(
          { trace_id: trace.trace_id, decision: 'accepted' },
          database
        );
        assertCondition(first.ok === true, 'First decision must succeed');

        const eventsAfterFirst = (await database.getSystemEvents()).filter(
          (e) => e.event_type === 'TEACHER_DECISION'
        );

        const second = await submitTeacherDecision(
          { trace_id: trace.trace_id, decision: 'skipped' },
          database
        );
        assertCondition(second.ok === false, 'Second decision must be rejected');
        assertCondition(
          second.errorCode === 'ALREADY_DECIDED',
          'errorCode must be ALREADY_DECIDED'
        );

        const stored = await database.getAdaptiveTraces({ trace_id: trace.trace_id });
        assertCondition(
          stored[0].teacher_decision === 'accepted',
          'Decision must stay accepted after rejected second attempt'
        );
        const eventsAfterSecond = (await database.getSystemEvents()).filter(
          (e) => e.event_type === 'TEACHER_DECISION'
        );
        assertCondition(
          eventsAfterSecond.length === eventsAfterFirst.length,
          'No second TEACHER_DECISION event may be logged'
        );
      }
    );

    // Case 10: Preserve trace_id, child_id, turn_id, policy_version, policy_snapshot
    await runCase(
      'Preserves trace_id, child_id, turn_id, policy_version, and policy_snapshot verbatim',
      async () => {
        const { database } = createDb();
        await database.upsertChild(VERBAL_CHILD);
        const trace = makePendingTrace({
          trace_id: 'TRC-IMMUTABLE-001',
          turn_id: 'TRN-IMMUTABLE-77',
          child_id: VERBAL_CHILD.child_id,
          policy_version: POLICY_ALLOW_CLOZE.policy_version,
          policy_snapshot: { ...POLICY_ALLOW_CLOZE },
          rule_based_reason: 'سبب حتمي أصلي لا يجوز تعديله.',
          triggered_rule_id: 'R7_NO_RESPONSE_SCAFFOLD',
        });
        await database.insertAdaptiveTrace(trace);

        const res = await submitTeacherDecision(
          {
            trace_id: trace.trace_id,
            decision: 'modified',
            appliedUiSupports: ['visual_target_highlight'],
            appliedLinguisticStrategy: 'core_reduction',
          },
          database
        );

        assertCondition(res.ok === true, 'Decision should succeed');
        const updated = res.updatedTrace!;
        assertCondition(updated.trace_id === 'TRC-IMMUTABLE-001', 'trace_id unchanged');
        assertCondition(updated.child_id === VERBAL_CHILD.child_id, 'child_id unchanged');
        assertCondition(updated.turn_id === 'TRN-IMMUTABLE-77', 'turn_id unchanged');
        assertCondition(
          updated.policy_version === POLICY_ALLOW_CLOZE.policy_version,
          'policy_version unchanged'
        );
        assertCondition(
          JSON.stringify(updated.policy_snapshot) ===
            JSON.stringify(POLICY_ALLOW_CLOZE),
          'policy_snapshot unchanged'
        );
        assertCondition(
          updated.rule_based_reason === 'سبب حتمي أصلي لا يجوز تعديله.',
          'rule_based_reason unchanged'
        );
        assertCondition(
          updated.triggered_rule_id === 'R7_NO_RESPONSE_SCAFFOLD',
          'triggered_rule_id unchanged'
        );
      }
    );

    // Case 11: Logs TEACHER_DECISION event after successful update with structured details
    await runCase(
      'Logs TEACHER_DECISION event with structured reviewable details after update succeeds',
      async () => {
        const { database } = createDb();
        await database.upsertChild(VERBAL_CHILD);
        const trace = makePendingTrace({
          trace_id: 'TRC-EVT-001',
          recommended_ui_supports: ['two_card_reduction'],
          recommended_linguistic_strategy: 'binary_choice_phrasing',
        });
        await database.insertAdaptiveTrace(trace);

        const callOrder: string[] = [];
        const origUpdate = database.updateAdaptiveTrace.bind(database);
        const origLog = database.logSystemEvent.bind(database);
        database.updateAdaptiveTrace = async (...args) => {
          callOrder.push('updateAdaptiveTrace');
          return origUpdate(...args);
        };
        database.logSystemEvent = async (evt) => {
          if (evt.event_type === 'TEACHER_DECISION') {
            callOrder.push('logSystemEvent:TEACHER_DECISION');
          }
          return origLog(evt);
        };

        const res = await submitTeacherDecision(
          {
            trace_id: trace.trace_id,
            decision: 'modified',
            appliedUiSupports: ['visual_target_highlight'],
            appliedLinguisticStrategy: null,
            teacherNote: 'ملاحظة موثقة',
          },
          database
        );

        assertCondition(res.ok === true, 'Decision should succeed');
        assertCondition(
          JSON.stringify(callOrder) ===
            JSON.stringify(['updateAdaptiveTrace', 'logSystemEvent:TEACHER_DECISION']),
          'TEACHER_DECISION must be logged strictly AFTER updateAdaptiveTrace'
        );

        const events = await database.getSystemEvents();
        const decisionEvent = events.find((e) => e.event_type === 'TEACHER_DECISION');
        assertCondition(Boolean(decisionEvent), 'TEACHER_DECISION event must exist');
        const parsed = JSON.parse(decisionEvent!.details);
        assertCondition(parsed.trace_id === 'TRC-EVT-001', 'details.trace_id matches');
        assertCondition(
          parsed.child_id === VERBAL_CHILD.child_id,
          'details.child_id matches'
        );
        assertCondition(parsed.teacher_decision === 'modified', 'details.teacher_decision matches');
        assertCondition(
          JSON.stringify(parsed.recommended_ui_supports) ===
            JSON.stringify(['two_card_reduction']),
          'details includes original recommended_ui_supports'
        );
        assertCondition(
          parsed.recommended_linguistic_strategy === 'binary_choice_phrasing',
          'details includes original recommended_linguistic_strategy'
        );
        assertCondition(
          JSON.stringify(parsed.applied_ui_supports) ===
            JSON.stringify(['visual_target_highlight']),
          'details includes applied_ui_supports'
        );
        assertCondition(
          parsed.applied_linguistic_strategy === null,
          'details includes applied_linguistic_strategy=null'
        );
        assertCondition(
          parsed.teacher_note === 'ملاحظة موثقة',
          'details includes teacher_note'
        );
      }
    );

    // Case 12: Does NOT log TEACHER_DECISION when updateAdaptiveTrace returns null or throws
    await runCase(
      'Does NOT log TEACHER_DECISION when updateAdaptiveTrace returns null or throws',
      async () => {
        const { database } = createDb();
        await database.upsertChild(VERBAL_CHILD);
        const trace = makePendingTrace({ trace_id: 'TRC-FAIL-001' });
        await database.insertAdaptiveTrace(trace);

        let loggedDecision = false;
        const origLog = database.logSystemEvent.bind(database);
        database.logSystemEvent = async (evt) => {
          if (evt.event_type === 'TEACHER_DECISION') loggedDecision = true;
          return origLog(evt);
        };

        database.updateAdaptiveTrace = async () => null;
        const resNull = await submitTeacherDecision(
          { trace_id: trace.trace_id, decision: 'accepted' },
          database
        );
        assertCondition(resNull.ok === false, 'Should fail when update returns null');
        assertCondition(resNull.errorCode === 'UPDATE_FAILED', 'errorCode=UPDATE_FAILED');
        assertCondition(!loggedDecision, 'No TEACHER_DECISION logged on null update');

        database.updateAdaptiveTrace = async () => {
          throw new Error('Simulated storage failure');
        };
        const resThrow = await submitTeacherDecision(
          { trace_id: trace.trace_id, decision: 'skipped' },
          database
        );
        assertCondition(resThrow.ok === false, 'Should fail when update throws');
        assertCondition(!loggedDecision, 'No TEACHER_DECISION logged on thrown error');

        const stored = await database.getAdaptiveTraces({ trace_id: trace.trace_id });
        assertCondition(
          stored[0].teacher_decision === 'pending',
          'Trace must remain pending after failed update'
        );
      }
    );

    // Case 13: Recover pending traces after simulated app reload
    await runCase(
      'Recovers pending traces via db.getAdaptiveTraces() across simulated reload',
      async () => {
        const { database: dbSession1, storage } = createDb();
        await dbSession1.upsertChild(VERBAL_CHILD);
        await dbSession1.insertAdaptiveTrace(
          makePendingTrace({ trace_id: 'TRC-PEND-A', created_at: '2026-12-22T09:00:00.000Z' })
        );
        await dbSession1.insertAdaptiveTrace(
          makePendingTrace({
            trace_id: 'TRC-DONE-B',
            teacher_decision: 'accepted',
            created_at: '2026-12-22T09:30:00.000Z',
          })
        );
        await dbSession1.insertAdaptiveTrace(
          makePendingTrace({ trace_id: 'TRC-PEND-C', created_at: '2026-12-22T10:00:00.000Z' })
        );

        // Fresh DualSyncDatabase instance reading the same storage simulates page reload
        const { database: dbReloaded } = createDb(storage);
        const recovered = await loadPendingAdaptiveTraces(dbReloaded);

        assertCondition(recovered.length === 2, 'Should recover exactly 2 pending traces');
        assertCondition(
          recovered[0].trace_id === 'TRC-PEND-C' && recovered[1].trace_id === 'TRC-PEND-A',
          'Recovered pending traces should be ordered newest-first'
        );
      }
    );

    // Case 14: Pending list persists independent of step/activity/screen changes + curriculum lookup
    await runCase(
      'Pending list retains traces across steps/activities/screens and resolves curriculum titles safely',
      async () => {
        const traceGreeting = makePendingTrace({
          trace_id: 'TRC-STEP-1',
          activity_id: GREETING_ACT.id,
          variation: GREETING_VAR.variationId,
          step_id: GREETING_STEP.step_id,
          objective_id: GREETING_STEP.objective.objective_id,
        });
        const traceTurns = makePendingTrace({
          trace_id: 'TRC-STEP-2',
          activity_id: TURNS_ACT.id,
          variation: TURNS_VAR.variationId,
          step_id: TURNS_STEP.step_id,
          objective_id: TURNS_STEP.objective.objective_id,
        });
        const traceUnknown = makePendingTrace({
          trace_id: 'TRC-STEP-UNK',
          variation: 'NON_EXISTENT_VAR',
          step_id: 99,
          objective_id: 'OBJ-CUSTOM-99',
        });

        const pending = extractPendingTraces([traceGreeting, traceTurns, traceUnknown]);
        assertCondition(
          pending.length === 3,
          'Pending list must hold traces from multiple steps/activities simultaneously'
        );

        const resolvedGreeting = resolveTraceCurriculumLabels(traceGreeting);
        assertCondition(
          resolvedGreeting.objectiveLabel === GREETING_STEP.objective.objective_title,
          'Greeting objective title resolved from ACTIVITIES_CURRICULUM'
        );

        const resolvedUnknown = resolveTraceCurriculumLabels(traceUnknown);
        assertCondition(
          resolvedUnknown.objectiveLabel === 'OBJ-CUSTOM-99',
          'Unknown step must fall back strictly to raw objective_id without inventing names'
        );

        // Verify App.tsx wires persistent pendingTraces reload and never clears it on step/child change
        const appSource = fs.readFileSync(
          path.resolve(process.cwd(), 'src/App.tsx'),
          'utf8'
        );
        assertCondition(
          appSource.includes('loadPendingAdaptiveTraces(db)'),
          'App.tsx must load pending traces via loadPendingAdaptiveTraces(db)'
        );
        assertCondition(
          !appSource.includes('setPendingTraces([])'),
          'App.tsx must not clear pendingTraces on step/activity/child switches'
        );
        assertCondition(
          !appSource.includes('setPendingRecommendation(null)'),
          'Legacy single-slot setPendingRecommendation(null) must be removed'
        );
      }
    );

    // Case 15: Prevent double-click / concurrent submission for same trace_id
    await runCase(
      'Prevents concurrent double-click submission for the same trace_id',
      async () => {
        const { database } = createDb();
        await database.upsertChild(VERBAL_CHILD);
        const trace = makePendingTrace({ trace_id: 'TRC-LOCK-001' });
        await database.insertAdaptiveTrace(trace);

        let updateCount = 0;
        const origUpdate = database.updateAdaptiveTrace.bind(database);
        database.updateAdaptiveTrace = async (...args) => {
          updateCount += 1;
          await new Promise((r) => setTimeout(r, 40));
          return origUpdate(...args);
        };

        const [first, second] = await Promise.all([
          submitTeacherDecision(
            { trace_id: trace.trace_id, decision: 'accepted' },
            database
          ),
          submitTeacherDecision(
            { trace_id: trace.trace_id, decision: 'skipped' },
            database
          ),
        ]);

        const okResults = [first, second].filter((r) => r.ok);
        const lockedResults = [first, second].filter(
          (r) => !r.ok && r.errorCode === 'DUPLICATE_IN_FLIGHT'
        );

        assertCondition(okResults.length === 1, 'Exactly one concurrent call succeeds');
        assertCondition(
          lockedResults.length === 1,
          'Second concurrent call must be blocked with DUPLICATE_IN_FLIGHT'
        );
        assertCondition(updateCount === 1, 'updateAdaptiveTrace called only once');
      }
    );

    // Case 16: Enforce policy_snapshot.allowRhythmicClozeForNonVerbal
    await runCase(
      'Rejects rhythmic_cloze when policy_snapshot disallows it for visual/cards child and allows when true',
      async () => {
        const { database } = createDb();
        await database.upsertChild(NON_VERBAL_CHILD);

        const traceBlocked = makePendingTrace({
          trace_id: 'TRC-CLOZE-BLOCK',
          child_id: NON_VERBAL_CHILD.child_id,
          child_alias: NON_VERBAL_CHILD.alias,
          policy_snapshot: { ...DEFAULT_POLICY, allowRhythmicClozeForNonVerbal: false },
          recommended_linguistic_strategy: 'linguistic_modeling',
        });
        await database.insertAdaptiveTrace(traceBlocked);

        const checkBlocked = isRhythmicClozeAllowedForTrace(
          traceBlocked,
          NON_VERBAL_CHILD.communication_mode
        );
        assertCondition(checkBlocked.allowed === false, 'UI helper must block rhythmic_cloze');

        const blockedRes = await submitTeacherDecision(
          {
            trace_id: traceBlocked.trace_id,
            decision: 'modified',
            appliedUiSupports: ['visual_target_highlight'],
            appliedLinguisticStrategy: 'rhythmic_cloze',
            childCommunicationMode: NON_VERBAL_CHILD.communication_mode,
          },
          database
        );
        assertCondition(blockedRes.ok === false, 'Service must reject disallowed rhythmic_cloze');
        assertCondition(
          blockedRes.errorCode === 'POLICY_DISALLOWED_STRATEGY',
          'errorCode must be POLICY_DISALLOWED_STRATEGY'
        );

        // Now verify policy=true permits it (as optional policy choice)
        const traceAllowed = makePendingTrace({
          trace_id: 'TRC-CLOZE-ALLOW',
          child_id: NON_VERBAL_CHILD.child_id,
          child_alias: NON_VERBAL_CHILD.alias,
          policy_version: POLICY_ALLOW_CLOZE.policy_version,
          policy_snapshot: { ...POLICY_ALLOW_CLOZE },
          recommended_linguistic_strategy: 'linguistic_modeling',
        });
        await database.insertAdaptiveTrace(traceAllowed);

        const checkAllowed = isRhythmicClozeAllowedForTrace(
          traceAllowed,
          NON_VERBAL_CHILD.communication_mode
        );
        assertCondition(checkAllowed.allowed === true, 'UI helper allows when policy=true');
        assertCondition(
          Boolean(checkAllowed.noteAr && checkAllowed.noteAr.includes('ليست إلزامية')),
          'Note clarifies policy permission is not mandatory'
        );

        const allowedRes = await submitTeacherDecision(
          {
            trace_id: traceAllowed.trace_id,
            decision: 'modified',
            appliedUiSupports: ['visual_target_highlight'],
            appliedLinguisticStrategy: 'rhythmic_cloze',
            childCommunicationMode: NON_VERBAL_CHILD.communication_mode,
          },
          database
        );
        assertCondition(allowedRes.ok === true, 'Service allows rhythmic_cloze when policy=true');
      }
    );

    // Case 17: Missing trace handled cleanly with no fake success or event
    await runCase(
      'Handles missing trace_id without false success or logging TEACHER_DECISION',
      async () => {
        const { database } = createDb();
        const res = await submitTeacherDecision(
          { trace_id: 'TRC-DOES-NOT-EXIST', decision: 'accepted' },
          database
        );
        assertCondition(res.ok === false, 'Missing trace must return ok=false');
        assertCondition(
          res.errorCode === 'TRACE_NOT_FOUND',
          'errorCode must be TRACE_NOT_FOUND'
        );
        assertCondition(!res.updatedTrace, 'No dummy trace returned');

        const events = (await database.getSystemEvents()).filter(
          (e) => e.event_type === 'TEACHER_DECISION'
        );
        assertCondition(events.length === 0, 'No TEACHER_DECISION event logged');
      }
    );

    // Case 18: Confirm zero fetch / Gemini calls across Phase 3-B flow
    await runCase('Zero fetch or Gemini calls across all Phase 3-B flows', () => {
      assertCondition(
        fetchCallCount === 0,
        `Expected 0 fetch calls, got ${fetchCallCount}`
      );
    });

    // ==================== PHASE 3-B FINAL PEDAGOGICAL SAFETY PATCH TESTS ====================

    // Case 19 (New 1): Reject R1 modification when choosing core_reduction
    await runCase(
      'R1 safety: rejects modify when core_reduction is selected',
      async () => {
        const { database } = createDb();
        await database.upsertChild(VERBAL_CHILD);
        const trace = makePendingTrace({
          trace_id: 'TRC-R1-CORE',
          triggered_rule_id: 'R1_BREAK_OR_REFUSAL',
          recommended_ui_supports: ['calm_break_pause', 'audio_sensory_adjustment'],
          recommended_linguistic_strategy: null,
        });
        await database.insertAdaptiveTrace(trace);

        const res = await submitTeacherDecision(
          {
            trace_id: trace.trace_id,
            decision: 'modified',
            appliedUiSupports: ['calm_break_pause'],
            appliedLinguisticStrategy: 'core_reduction',
          },
          database
        );
        assertCondition(res.ok === false, 'R1 modify with core_reduction must be rejected');
        assertCondition(res.errorCode === 'R1_SAFETY_VIOLATION', 'errorCode=R1_SAFETY_VIOLATION');
      }
    );

    // Case 20 (New 2): Reject R1 modification when choosing binary_choice_phrasing
    await runCase(
      'R1 safety: rejects modify when binary_choice_phrasing is selected',
      async () => {
        const { database } = createDb();
        await database.upsertChild(VERBAL_CHILD);
        const trace = makePendingTrace({
          trace_id: 'TRC-R1-BINARY',
          triggered_rule_id: 'R1_BREAK_OR_REFUSAL',
          recommended_ui_supports: ['calm_break_pause'],
          recommended_linguistic_strategy: null,
        });
        await database.insertAdaptiveTrace(trace);

        const res = await submitTeacherDecision(
          {
            trace_id: trace.trace_id,
            decision: 'modified',
            appliedUiSupports: ['calm_break_pause'],
            appliedLinguisticStrategy: 'binary_choice_phrasing',
          },
          database
        );
        assertCondition(
          res.ok === false,
          'R1 modify with binary_choice_phrasing must be rejected'
        );
        assertCondition(res.errorCode === 'R1_SAFETY_VIOLATION', 'errorCode=R1_SAFETY_VIOLATION');
      }
    );

    // Case 21 (New 3): Reject R1 modification when removing calm_break_pause
    await runCase(
      'R1 safety: rejects modify when calm_break_pause is removed',
      async () => {
        const { database } = createDb();
        await database.upsertChild(VERBAL_CHILD);
        const trace = makePendingTrace({
          trace_id: 'TRC-R1-NO-PAUSE',
          triggered_rule_id: 'R1_BREAK_OR_REFUSAL',
          recommended_ui_supports: ['calm_break_pause', 'audio_sensory_adjustment'],
          recommended_linguistic_strategy: null,
        });
        await database.insertAdaptiveTrace(trace);

        const res = await submitTeacherDecision(
          {
            trace_id: trace.trace_id,
            decision: 'modified',
            appliedUiSupports: ['audio_sensory_adjustment'],
            appliedLinguisticStrategy: null,
          },
          database
        );
        assertCondition(
          res.ok === false,
          'R1 modify without calm_break_pause must be rejected'
        );
        assertCondition(res.errorCode === 'R1_SAFETY_VIOLATION', 'errorCode=R1_SAFETY_VIOLATION');
      }
    );

    // Case 22 (New 4): Allow valid R1 modification (keep pause, drop secondary, reject extra support)
    await runCase(
      'R1 safety: allows modify keeping calm_break_pause & dropping secondary support, rejects extra support outside original list',
      async () => {
        const { database } = createDb();
        await database.upsertChild(VERBAL_CHILD);
        const trace = makePendingTrace({
          trace_id: 'TRC-R1-VALID-MOD',
          triggered_rule_id: 'R1_BREAK_OR_REFUSAL',
          recommended_ui_supports: ['calm_break_pause', 'audio_sensory_adjustment'],
          recommended_linguistic_strategy: null,
        });
        await database.insertAdaptiveTrace(trace);

        // Adding a support not in recommended_ui_supports must fail
        const extraRes = await submitTeacherDecision(
          {
            trace_id: trace.trace_id,
            decision: 'modified',
            appliedUiSupports: ['calm_break_pause', 'visual_target_highlight'],
            appliedLinguisticStrategy: null,
          },
          database
        );
        assertCondition(extraRes.ok === false, 'Extra support outside R1 original list must be rejected');
        assertCondition(
          extraRes.errorCode === 'R1_SAFETY_VIOLATION',
          'errorCode=R1_SAFETY_VIOLATION'
        );

        // Keeping calm_break_pause and dropping secondary audio_sensory_adjustment must succeed
        const okRes = await submitTeacherDecision(
          {
            trace_id: trace.trace_id,
            decision: 'modified',
            appliedUiSupports: ['calm_break_pause'],
            appliedLinguisticStrategy: null,
            teacherNote: 'تم الاكتفاء بوقفة الاستراحة الأساسية فقط بدون تعديل الصوت.',
          },
          database
        );
        assertCondition(okRes.ok === true, 'Valid R1 modify should succeed');
        assertCondition(
          okRes.updatedTrace!.teacher_decision === 'modified',
          'teacher_decision=modified'
        );
        assertCondition(
          JSON.stringify(okRes.updatedTrace!.applied_ui_supports) ===
            JSON.stringify(['calm_break_pause']),
          'applied_ui_supports contains calm_break_pause only'
        );
        assertCondition(
          okRes.updatedTrace!.applied_linguistic_strategy === null,
          'applied_linguistic_strategy must remain null'
        );
        assertCondition(
          JSON.stringify(okRes.updatedTrace!.recommended_ui_supports) ===
            JSON.stringify(['calm_break_pause', 'audio_sensory_adjustment']),
          'original recommended_ui_supports remains unchanged'
        );
      }
    );

    // Case 23 (New 5): Accept R1 keeps strategy null (and rejects corrupted R1 accept)
    await runCase(
      'R1 safety: accept keeps strategy null and rejects inconsistent R1 trace missing pause or having non-null strategy',
      async () => {
        const { database } = createDb();
        await database.upsertChild(VERBAL_CHILD);

        const validR1 = makePendingTrace({
          trace_id: 'TRC-R1-ACCEPT-OK',
          triggered_rule_id: 'R1_BREAK_OR_REFUSAL',
          recommended_ui_supports: ['calm_break_pause', 'audio_sensory_adjustment'],
          recommended_linguistic_strategy: null,
        });
        await database.insertAdaptiveTrace(validR1);

        const okAccept = await submitTeacherDecision(
          { trace_id: validR1.trace_id, decision: 'accepted' },
          database
        );
        assertCondition(okAccept.ok === true, 'Valid R1 accept succeeds');
        assertCondition(
          okAccept.updatedTrace!.applied_linguistic_strategy === null,
          'R1 accept keeps strategy null'
        );
        assertCondition(
          okAccept.updatedTrace!.applied_ui_supports.includes('calm_break_pause'),
          'R1 accept includes calm_break_pause'
        );

        // Corrupted R1 trace with non-null strategy must be rejected on accept
        const corruptR1 = makePendingTrace({
          trace_id: 'TRC-R1-ACCEPT-BAD',
          triggered_rule_id: 'R1_BREAK_OR_REFUSAL',
          recommended_ui_supports: ['calm_break_pause'],
          recommended_linguistic_strategy: 'core_reduction',
        });
        await database.insertAdaptiveTrace(corruptR1);

        const badAccept = await submitTeacherDecision(
          { trace_id: corruptR1.trace_id, decision: 'accepted' },
          database
        );
        assertCondition(badAccept.ok === false, 'Corrupted R1 accept must be rejected');
        assertCondition(
          badAccept.errorCode === 'R1_SAFETY_VIOLATION',
          'errorCode=R1_SAFETY_VIOLATION'
        );
      }
    );

    // Case 24 (New 6): Unknown/null communication_mode cannot bypass rhythmic_cloze check
    await runCase(
      'Unknown communication mode (null) blocks rhythmic_cloze in helper check',
      () => {
        const trace = makePendingTrace({
          trace_id: 'TRC-MODE-NULL-HELPER',
          policy_snapshot: { ...POLICY_ALLOW_CLOZE },
        });
        const checkNull = isRhythmicClozeAllowedForTrace(trace, null);
        assertCondition(checkNull.allowed === false, 'null mode must block rhythmic_cloze');
        assertCondition(
          checkNull.reason === 'unknown_mode',
          'reason must be unknown_mode'
        );
        const checkUndefined = isRhythmicClozeAllowedForTrace(trace, undefined);
        assertCondition(
          checkUndefined.allowed === false,
          'undefined mode must block rhythmic_cloze'
        );
        assertCondition(
          checkUndefined.reason === 'unknown_mode',
          'reason must be unknown_mode'
        );
      }
    );

    // Case 25 (New 7): Reject rhythmic_cloze when child profile cannot be found
    await runCase(
      'Rejects rhythmic_cloze when child profile and communication mode cannot be found',
      async () => {
        const { database } = createDb();
        // Deliberately do NOT insert child CH-MISSING-999
        const trace = makePendingTrace({
          trace_id: 'TRC-CHILD-MISSING',
          child_id: 'CH-MISSING-999',
          child_alias: 'غير معروف',
          policy_snapshot: { ...POLICY_ALLOW_CLOZE },
          recommended_linguistic_strategy: 'linguistic_modeling',
        });
        await database.insertAdaptiveTrace(trace);

        const res = await submitTeacherDecision(
          {
            trace_id: trace.trace_id,
            decision: 'modified',
            appliedUiSupports: ['visual_target_highlight'],
            appliedLinguisticStrategy: 'rhythmic_cloze',
            childCommunicationMode: null,
          },
          database
        );
        assertCondition(
          res.ok === false,
          'rhythmic_cloze must be rejected when child profile is missing'
        );
        assertCondition(
          res.errorCode === 'UNKNOWN_COMMUNICATION_MODE',
          'errorCode=UNKNOWN_COMMUNICATION_MODE'
        );
      }
    );

    // Case 26 (New 8): Still allow rhythmic_cloze for visual/cards child when policy explicitly allows it
    await runCase(
      'Still allows rhythmic_cloze for visual/cards child when allowRhythmicClozeForNonVerbal=true',
      async () => {
        const { database } = createDb();
        await database.upsertChild(NON_VERBAL_CHILD);
        const trace = makePendingTrace({
          trace_id: 'TRC-VISUAL-ALLOW-PATCH',
          child_id: NON_VERBAL_CHILD.child_id,
          child_alias: NON_VERBAL_CHILD.alias,
          policy_version: POLICY_ALLOW_CLOZE.policy_version,
          policy_snapshot: { ...POLICY_ALLOW_CLOZE },
          recommended_linguistic_strategy: 'linguistic_modeling',
        });
        await database.insertAdaptiveTrace(trace);

        // Omit childCommunicationMode so submitTeacherDecision resolves it from children list
        const res = await submitTeacherDecision(
          {
            trace_id: trace.trace_id,
            decision: 'modified',
            appliedUiSupports: ['visual_target_highlight'],
            appliedLinguisticStrategy: 'rhythmic_cloze',
          },
          database
        );
        assertCondition(
          res.ok === true,
          'rhythmic_cloze must remain allowed when visual child policy explicitly allows it'
        );
        assertCondition(
          res.updatedTrace!.applied_linguistic_strategy === 'rhythmic_cloze',
          'applied_linguistic_strategy saved as rhythmic_cloze'
        );
      }
    );

    // Case 27 (New 9): Rejected decisions leave trace pending/unchanged and create zero TEACHER_DECISION events (+ 0 fetch calls)
    await runCase(
      'Rejected R1 and unknown-mode decisions do not mutate the trace or log TEACHER_DECISION (and 0 fetch calls)',
      async () => {
        const { database } = createDb();
        const traceR1 = makePendingTrace({
          trace_id: 'TRC-REJECT-AUDIT-R1',
          child_id: 'CH-MISSING-AUDIT',
          triggered_rule_id: 'R1_BREAK_OR_REFUSAL',
          recommended_ui_supports: ['calm_break_pause'],
          recommended_linguistic_strategy: null,
        });
        await database.insertAdaptiveTrace(traceR1);

        const traceCloze = makePendingTrace({
          trace_id: 'TRC-REJECT-AUDIT-MODE',
          child_id: 'CH-MISSING-AUDIT',
          policy_snapshot: { ...POLICY_ALLOW_CLOZE },
          recommended_ui_supports: ['visual_target_highlight'],
          recommended_linguistic_strategy: 'linguistic_modeling',
        });
        await database.insertAdaptiveTrace(traceCloze);

        const r1Reject = await submitTeacherDecision(
          {
            trace_id: traceR1.trace_id,
            decision: 'modified',
            appliedUiSupports: [],
            appliedLinguisticStrategy: 'core_reduction',
          },
          database
        );
        assertCondition(r1Reject.ok === false, 'R1 invalid modify rejected');

        const modeReject = await submitTeacherDecision(
          {
            trace_id: traceCloze.trace_id,
            decision: 'modified',
            appliedUiSupports: ['visual_target_highlight'],
            appliedLinguisticStrategy: 'rhythmic_cloze',
          },
          database
        );
        assertCondition(modeReject.ok === false, 'Unknown-mode rhythmic_cloze rejected');

        const storedR1 = (await database.getAdaptiveTraces({ trace_id: traceR1.trace_id }))[0];
        const storedCloze = (
          await database.getAdaptiveTraces({ trace_id: traceCloze.trace_id })
        )[0];

        assertCondition(storedR1.teacher_decision === 'pending', 'R1 trace remains pending');
        assertCondition(storedR1.applied_ui_supports.length === 0, 'R1 applied supports empty');
        assertCondition(storedR1.applied_linguistic_strategy === null, 'R1 applied strategy null');
        assertCondition(storedCloze.teacher_decision === 'pending', 'Mode trace remains pending');
        assertCondition(
          storedCloze.applied_linguistic_strategy === null,
          'Mode applied strategy null'
        );

        const decisionEvents = (await database.getSystemEvents()).filter(
          (e) => e.event_type === 'TEACHER_DECISION'
        );
        assertCondition(
          decisionEvents.length === 0,
          `Expected 0 TEACHER_DECISION events, got ${decisionEvents.length}`
        );
        assertCondition(
          fetchCallCount === 0,
          `Expected 0 fetch calls across all 27 tests, got ${fetchCallCount}`
        );
      }
    );

    // Case 28 (Final mode validation 1): Non-official communication mode values fail closed with unknown_mode
    await runCase(
      'Non-official communication modes ("unknown", "invalid_mode", "") block rhythmic_cloze with unknown_mode',
      () => {
        const trace = makePendingTrace({
          trace_id: 'TRC-MODE-INVALID-HELPER',
          policy_snapshot: { ...POLICY_ALLOW_CLOZE },
        });

        for (const badMode of ['unknown', 'invalid_mode', '   ']) {
          const check = isRhythmicClozeAllowedForTrace(
            trace,
            badMode as ChildProfile['communication_mode']
          );
          assertCondition(
            check.allowed === false,
            `Expected allowed=false for non-official mode "${badMode}"`
          );
          assertCondition(
            check.reason === 'unknown_mode',
            `Expected reason=unknown_mode for non-official mode "${badMode}"`
          );
        }
      }
    );

    // Case 29 (Final mode validation 2): Non-official mode saves nothing and logs zero TEACHER_DECISION events
    await runCase(
      'Non-official communication mode does not save any decision or log TEACHER_DECISION',
      async () => {
        const { database } = createDb();
        const trace = makePendingTrace({
          trace_id: 'TRC-MODE-INVALID-SUBMIT',
          child_id: 'CH-LEGACY-BAD-MODE',
          child_alias: 'سجل قديم',
          policy_snapshot: { ...POLICY_ALLOW_CLOZE },
          recommended_ui_supports: ['visual_target_highlight'],
          recommended_linguistic_strategy: 'linguistic_modeling',
        });
        await database.upsertChild({
          ...VERBAL_CHILD,
          child_id: 'CH-LEGACY-BAD-MODE',
          communication_mode: 'invalid_mode' as ChildProfile['communication_mode'],
        });
        await database.insertAdaptiveTrace(trace);

        const res = await submitTeacherDecision(
          {
            trace_id: trace.trace_id,
            decision: 'modified',
            appliedUiSupports: ['visual_target_highlight'],
            appliedLinguisticStrategy: 'rhythmic_cloze',
          },
          database
        );
        assertCondition(
          res.ok === false,
          'submitTeacherDecision must reject non-official communication mode'
        );
        assertCondition(
          res.errorCode === 'UNKNOWN_COMMUNICATION_MODE',
          'errorCode must be UNKNOWN_COMMUNICATION_MODE'
        );

        const stored = (
          await database.getAdaptiveTraces({ trace_id: trace.trace_id })
        )[0];
        assertCondition(
          stored.teacher_decision === 'pending',
          'Trace must remain pending'
        );
        assertCondition(
          stored.applied_ui_supports.length === 0 &&
            stored.applied_linguistic_strategy === null,
          'Applied fields must remain unchanged'
        );

        const decisionEvents = (await database.getSystemEvents()).filter(
          (e) => e.event_type === 'TEACHER_DECISION'
        );
        assertCondition(
          decisionEvents.length === 0,
          `Expected 0 TEACHER_DECISION events, got ${decisionEvents.length}`
        );
        assertCondition(
          fetchCallCount === 0,
          `Expected 0 fetch calls across all 29 tests, got ${fetchCallCount}`
        );
      }
    );

    console.log(`\nPhase 3-B tests passed: ${passed}/29`);

    if (samples.before && samples.after && samples.decisionEvent) {
      const before = samples.before;
      const after = samples.after;
      console.log('\n--- SAMPLE BEFORE ---');
      console.log(
        JSON.stringify(
          {
            trace_id: before.trace_id,
            child_id: before.child_id,
            triggered_rule_id: before.triggered_rule_id,
            recommended_ui_supports: before.recommended_ui_supports,
            recommended_linguistic_strategy:
              before.recommended_linguistic_strategy,
            teacher_decision: before.teacher_decision,
            applied_ui_supports: before.applied_ui_supports,
            applied_linguistic_strategy: before.applied_linguistic_strategy,
            policy_version: before.policy_version,
            updated_at: before.updated_at,
          },
          null,
          2
        )
      );
      console.log('\n--- SAMPLE AFTER ---');
      console.log(
        JSON.stringify(
          {
            trace_id: after.trace_id,
            child_id: after.child_id,
            triggered_rule_id: after.triggered_rule_id,
            recommended_ui_supports: after.recommended_ui_supports,
            recommended_linguistic_strategy:
              after.recommended_linguistic_strategy,
            teacher_decision: after.teacher_decision,
            applied_ui_supports: after.applied_ui_supports,
            applied_linguistic_strategy: after.applied_linguistic_strategy,
            policy_version: after.policy_version,
            updated_at: after.updated_at,
          },
          null,
          2
        )
      );
      console.log('\n--- SAMPLE TEACHER_DECISION EVENT ---');
      console.log(JSON.stringify(samples.decisionEvent, null, 2));
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
