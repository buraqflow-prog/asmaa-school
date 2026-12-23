import * as fs from 'node:fs';
import * as path from 'node:path';
import { SupabaseClient } from '@supabase/supabase-js';
import { ACTIVITIES_CURRICULUM } from '../data/curriculum';
import {
  AdaptivePolicyConfig,
  ChildProfile,
  SessionRecord,
} from '../types';
import {
  computePolicyVersion,
  DEFAULT_ADAPTIVE_POLICY,
} from './adaptiveEngine';
import {
  DualSyncDatabase,
  STORAGE_KEYS,
  StorageLike,
} from './database';
import {
  processTeacherAttemptSubmission,
  TeacherLogSubmissionPayload,
} from './adaptiveSessionController';
import {
  ALLOWED_REPEAT_SPEECH_STRATEGIES,
  buildSessionPolicyFields,
  getDefaultPolicyDraft,
  REPEAT_SPEECH_STRATEGY_OPTIONS,
  toPolicyDraft,
  validateAdaptivePolicyInput,
} from './policySettingsService';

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

const SAMPLE_CHILD: ChildProfile = {
  child_id: 'CH-301',
  alias: 'نور',
  avatar_symbol: '🌙',
  age_band: '6-8',
  communication_mode: 'لفظي',
  language_level: 2,
  wait_time: 10,
  preferences: {
    sensory_notes: 'تفضل الإضاءة الهادئة',
    calm_reinforcer: 'بطاقة نجمة',
    avoid_triggers: 'الأصوات العالية',
  },
  created_at: '2026-12-01T08:00:00.000Z',
};

const GREETING_STEP = ACTIVITIES_CURRICULUM[0].variations[0].steps[0];

function buildRepeatSpeechPayload(noteText: string): TeacherLogSubmissionPayload {
  return {
    response_type: 'كلام',
    initiation_type: 'استجابة بعد التعليمة',
    support_level: 'مستقل',
    interaction_partner: 'أسماء',
    peer_cooperation: null,
    note_text: noteText,
    attemptInput: {
      observed_behavior: 'تكرار اللفظ (مصاداة)',
      communication_channels: ['كلام'],
      primary_communication_channel: 'كلام',
      response_independence: 'مستقل',
      support_types: ['بدون دعم إضافي'],
      primary_support_type: 'بدون دعم إضافي',
      child_requests: [],
      sensory_context: ['بيئة هادئة ومناسبة'],
      evidence_record: {
        greeting_response_provided: false,
        appropriate_channel_used: true,
      },
      objective_achieved: false,
      teacher_overrode_achievement: false,
      note_text: noteText,
      wait_elapsed_sec: 8,
    },
  };
}

async function runTests() {
  const results: Array<{ name: string; passed: boolean; error?: string }> = [];
  let fetchCallCount = 0;
  const originalFetch = globalThis.fetch;

  globalThis.fetch = (async () => {
    fetchCallCount += 1;
    throw new Error('Phase 3-C must NEVER invoke fetch / Gemini!');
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
    // 1. Loading default policy values matches DEFAULT_ADAPTIVE_POLICY
    await testCase(
      '1. Default policy loaded from fresh database matches DEFAULT_ADAPTIVE_POLICY exactly',
      async () => {
        const { database } = createDb();
        const loaded = database.getPolicyConfig();
        const defaultDraft = getDefaultPolicyDraft();

        assertCondition(
          loaded.policy_version === DEFAULT_ADAPTIVE_POLICY.policy_version,
          `Expected default version ${DEFAULT_ADAPTIVE_POLICY.policy_version}, got ${loaded.policy_version}`
        );
        assertCondition(
          loaded.autoMatchInitialPromptToLanguageLevel === true,
          'autoMatchInitialPromptToLanguageLevel should default to true'
        );
        assertCondition(
          loaded.maxNoResponseAttemptsBeforeDelegate === 2,
          'maxNoResponseAttemptsBeforeDelegate should default to 2'
        );
        assertCondition(
          loaded.enablePromptFadingAfterHumanHelp === true,
          'enablePromptFadingAfterHumanHelp should default to true'
        );
        assertCondition(
          loaded.defaultLinguisticStrategyForRepeatSpeech === 'linguistic_modeling',
          'defaultLinguisticStrategyForRepeatSpeech should default to linguistic_modeling'
        );
        assertCondition(
          loaded.allowRhythmicClozeForNonVerbal === false,
          'allowRhythmicClozeForNonVerbal should default to false'
        );
        assertCondition(
          loaded.recommendTwoCardReductionOnVisualDistraction === true,
          'recommendTwoCardReductionOnVisualDistraction should default to true'
        );
        assertCondition(
          loaded.recommendAudioSlowdownOnSoundSensitivity === true,
          'recommendAudioSlowdownOnSoundSensitivity should default to true'
        );
        assertCondition(
          Number(loaded.recommendedSlowPlaybackRate.toFixed(2)) === 0.75,
          'recommendedSlowPlaybackRate should default to 0.75'
        );
        assertCondition(
          JSON.stringify(toPolicyDraft(loaded)) === JSON.stringify(defaultDraft),
          'toPolicyDraft(loaded) must equal getDefaultPolicyDraft()'
        );
      }
    );

    // 2. Saving custom settings persists via db.savePolicyConfig() and survives reload
    await testCase(
      '2. Custom policy saves via db.savePolicyConfig(), returns via db.getPolicyConfig(), and persists across fresh instance',
      async () => {
        const storage = new MockStorage();
        const { database: db1 } = createDb(storage);

        const validation = validateAdaptivePolicyInput({
          autoMatchInitialPromptToLanguageLevel: false,
          maxNoResponseAttemptsBeforeDelegate: 3,
          enablePromptFadingAfterHumanHelp: false,
          defaultLinguisticStrategyForRepeatSpeech: 'core_reduction',
          allowRhythmicClozeForNonVerbal: true,
          recommendTwoCardReductionOnVisualDistraction: false,
          recommendAudioSlowdownOnSoundSensitivity: false,
          recommendedSlowPlaybackRate: 0.85,
        });
        assertCondition(validation.valid && Boolean(validation.sanitized), 'Custom policy must pass validation');

        const saved = db1.savePolicyConfig({
          ...validation.sanitized!,
          updated_at: '2026-12-20T10:00:00.000Z',
        });

        // Instantiate a fresh database on the exact same storage to simulate reload
        const { database: db2 } = createDb(storage);
        const reloaded = db2.getPolicyConfig();

        assertCondition(
          reloaded.policy_version === saved.policy_version,
          `Reloaded version ${reloaded.policy_version} must match saved ${saved.policy_version}`
        );
        assertCondition(
          reloaded.maxNoResponseAttemptsBeforeDelegate === 3,
          'maxNoResponseAttemptsBeforeDelegate must persist as 3'
        );
        assertCondition(
          reloaded.defaultLinguisticStrategyForRepeatSpeech === 'core_reduction',
          'defaultLinguisticStrategyForRepeatSpeech must persist as core_reduction'
        );
        assertCondition(
          reloaded.allowRhythmicClozeForNonVerbal === true,
          'allowRhythmicClozeForNonVerbal must persist as true'
        );
        assertCondition(
          reloaded.autoMatchInitialPromptToLanguageLevel === false,
          'autoMatchInitialPromptToLanguageLevel must persist as false'
        );
        assertCondition(
          reloaded.enablePromptFadingAfterHumanHelp === false,
          'enablePromptFadingAfterHumanHelp must persist as false'
        );
        assertCondition(
          reloaded.recommendTwoCardReductionOnVisualDistraction === false,
          'recommendTwoCardReductionOnVisualDistraction must persist as false'
        );
        assertCondition(
          reloaded.recommendAudioSlowdownOnSoundSensitivity === false,
          'recommendAudioSlowdownOnSoundSensitivity must persist as false'
        );
        assertCondition(
          Number(reloaded.recommendedSlowPlaybackRate.toFixed(2)) === 0.85,
          'recommendedSlowPlaybackRate must persist as 0.85'
        );
      }
    );

    // 3. Changing an impactful rule produces a different deterministic policy_version
    await testCase(
      '3. Changing any impactful policy rule produces a different deterministic policy_version',
      async () => {
        const baseVersion = computePolicyVersion(DEFAULT_ADAPTIVE_POLICY);

        const changedAttempts: AdaptivePolicyConfig = {
          ...DEFAULT_ADAPTIVE_POLICY,
          maxNoResponseAttemptsBeforeDelegate: 4,
        };
        const changedStrategy: AdaptivePolicyConfig = {
          ...DEFAULT_ADAPTIVE_POLICY,
          defaultLinguisticStrategyForRepeatSpeech: 'binary_choice_phrasing',
        };
        const changedCloze: AdaptivePolicyConfig = {
          ...DEFAULT_ADAPTIVE_POLICY,
          allowRhythmicClozeForNonVerbal: true,
        };
        const changedRate: AdaptivePolicyConfig = {
          ...DEFAULT_ADAPTIVE_POLICY,
          recommendedSlowPlaybackRate: 0.9,
        };

        const versions = [
          computePolicyVersion(changedAttempts),
          computePolicyVersion(changedStrategy),
          computePolicyVersion(changedCloze),
          computePolicyVersion(changedRate),
        ];

        for (const v of versions) {
          assertCondition(
            v !== baseVersion,
            `Changed policy version ${v} must differ from default ${baseVersion}`
          );
        }

        assertCondition(
          new Set(versions).size === versions.length,
          'Each distinct impactful rule change should produce a distinct deterministic version'
        );

        // Determinism check: identical inputs always produce identical output
        assertCondition(
          computePolicyVersion({ ...changedRate }) === computePolicyVersion(changedRate),
          'computePolicyVersion must be deterministic'
        );
      }
    );

    // 4. Changing updated_at alone does NOT change policy_version
    await testCase(
      '4. Changing updated_at alone never alters policy_version',
      async () => {
        const { database } = createDb();
        const v1 = computePolicyVersion({
          ...DEFAULT_ADAPTIVE_POLICY,
          updated_at: '2026-01-01T00:00:00.000Z',
        });
        const v2 = computePolicyVersion({
          ...DEFAULT_ADAPTIVE_POLICY,
          updated_at: '2026-12-31T23:59:59.999Z',
        });

        assertCondition(v1 === v2, `Expected identical policy_version when only updated_at changes (${v1} vs ${v2})`);

        const customA = database.savePolicyConfig({
          ...toPolicyDraft(DEFAULT_ADAPTIVE_POLICY),
          maxNoResponseAttemptsBeforeDelegate: 3,
          updated_at: '2026-06-01T08:00:00.000Z',
        });
        const customB = database.savePolicyConfig({
          ...toPolicyDraft(DEFAULT_ADAPTIVE_POLICY),
          maxNoResponseAttemptsBeforeDelegate: 3,
          updated_at: '2026-12-23T15:30:00.000Z',
        });

        assertCondition(
          customA.policy_version === customB.policy_version,
          'Saved custom policy_version must remain identical when only updated_at changes'
        );
      }
    );

    // 5. Reject maxNoResponseAttemptsBeforeDelegate outside integer range 1..4
    await testCase(
      '5. Rejects maxNoResponseAttemptsBeforeDelegate outside integer range 1..4 (0, 5, 2.5, NaN)',
      async () => {
        const baseDraft = getDefaultPolicyDraft();
        const invalidValues = [0, 5, -1, 2.5, Number.NaN, Number.POSITIVE_INFINITY];

        for (const badVal of invalidValues) {
          const result = validateAdaptivePolicyInput({
            ...baseDraft,
            maxNoResponseAttemptsBeforeDelegate: badVal,
          });
          assertCondition(
            result.valid === false && result.errors.length > 0,
            `Expected maxNoResponseAttemptsBeforeDelegate=${String(badVal)} to be rejected`
          );
        }

        for (const validVal of [1, 2, 3, 4]) {
          const result = validateAdaptivePolicyInput({
            ...baseDraft,
            maxNoResponseAttemptsBeforeDelegate: validVal,
          });
          assertCondition(
            result.valid === true &&
              result.sanitized?.maxNoResponseAttemptsBeforeDelegate === validVal,
            `Expected maxNoResponseAttemptsBeforeDelegate=${validVal} to be accepted`
          );
        }
      }
    );

    // 6. Reject unapproved strategies (including rhythmic_cloze)
    await testCase(
      '6. Rejects unapproved repeat-speech strategies including rhythmic_cloze, unknown, and empty string',
      async () => {
        const baseDraft = getDefaultPolicyDraft();
        const forbiddenStrategies = ['rhythmic_cloze', 'unknown', '', '   ', 'invalid_strategy'];

        for (const badStrategy of forbiddenStrategies) {
          const result = validateAdaptivePolicyInput({
            ...baseDraft,
            defaultLinguisticStrategyForRepeatSpeech: badStrategy as never,
          });
          assertCondition(
            result.valid === false && result.errors.length > 0,
            `Expected strategy "${badStrategy}" to be rejected`
          );
        }

        for (const allowed of ALLOWED_REPEAT_SPEECH_STRATEGIES) {
          const result = validateAdaptivePolicyInput({
            ...baseDraft,
            defaultLinguisticStrategyForRepeatSpeech: allowed,
          });
          assertCondition(
            result.valid === true &&
              result.sanitized?.defaultLinguisticStrategyForRepeatSpeech === allowed,
            `Expected approved strategy "${allowed}" to be accepted`
          );
        }

        assertCondition(
          !REPEAT_SPEECH_STRATEGY_OPTIONS.some(
            (opt) => (opt.value as string) === 'rhythmic_cloze'
          ),
          'REPEAT_SPEECH_STRATEGY_OPTIONS must not expose rhythmic_cloze'
        );
      }
    );

    // 7. SessionRecord.policy_snapshot & policy_version remain frozen after saving new global policy
    await testCase(
      '7. SessionRecord.policy_snapshot and policy_version stay unchanged after global policy changes',
      async () => {
        const { database, storage } = createDb();
        const initialPolicy = database.getPolicyConfig();
        const frozenFields = buildSessionPolicyFields(initialPolicy);

        const sessionA: SessionRecord = {
          session_id: 'SES-P3C-A',
          activity_id: 'greeting',
          variation: 'تحية الصباح',
          participating_children: [SAMPLE_CHILD.child_id],
          status: 'active',
          started_at: '2026-12-23T09:00:00.000Z',
          ended_at: null,
          ...frozenFields,
        };
        await database.saveSession(sessionA);

        // Now save a completely different global policy
        const updatedGlobal = database.savePolicyConfig({
          ...toPolicyDraft(initialPolicy),
          maxNoResponseAttemptsBeforeDelegate: 4,
          defaultLinguisticStrategyForRepeatSpeech: 'binary_choice_phrasing',
          allowRhythmicClozeForNonVerbal: true,
          recommendedSlowPlaybackRate: 0.9,
          updated_at: '2026-12-23T09:05:00.000Z',
        });

        assertCondition(
          updatedGlobal.policy_version !== initialPolicy.policy_version,
          'Updated global policy_version must differ from initial version'
        );

        const rawSessions = storage.getItem(STORAGE_KEYS.sessions);
        assertCondition(Boolean(rawSessions), 'Sessions should be stored locally');
        const sessions = JSON.parse(rawSessions!) as SessionRecord[];
        const storedA = sessions.find((s) => s.session_id === 'SES-P3C-A');
        assertCondition(Boolean(storedA), 'Session A must exist in storage');
        assertCondition(
          storedA!.policy_version === initialPolicy.policy_version,
          `Session A policy_version must stay frozen at ${initialPolicy.policy_version}, got ${storedA!.policy_version}`
        );
        assertCondition(
          storedA!.policy_snapshot?.defaultLinguisticStrategyForRepeatSpeech ===
            'linguistic_modeling',
          'Session A policy_snapshot strategy must stay frozen at linguistic_modeling'
        );
        assertCondition(
          storedA!.policy_snapshot?.maxNoResponseAttemptsBeforeDelegate === 2,
          'Session A policy_snapshot maxNoResponseAttemptsBeforeDelegate must stay frozen at 2'
        );
        assertCondition(
          storedA!.policy_snapshot?.recommendedSlowPlaybackRate === 0.75,
          'Session A policy_snapshot recommendedSlowPlaybackRate must stay frozen at 0.75'
        );
      }
    );

    // 8. processTeacherAttemptSubmission() honors context.policyConfig over changed global policy, and falls back when omitted
    await testCase(
      '8. processTeacherAttemptSubmission() uses frozen context.policyConfig and falls back to db.getPolicyConfig() when omitted',
      async () => {
        const { database } = createDb();

        // Freeze Session A snapshot with default policy (linguistic_modeling)
        const sessionASnapshot = database.getPolicyConfig();
        const frozenVersion = sessionASnapshot.policy_version;

        // Mutate global policy to core_reduction
        const newGlobal = database.savePolicyConfig({
          ...toPolicyDraft(sessionASnapshot),
          defaultLinguisticStrategyForRepeatSpeech: 'core_reduction',
          maxNoResponseAttemptsBeforeDelegate: 4,
          updated_at: '2026-12-23T09:10:00.000Z',
        });

        assertCondition(
          newGlobal.policy_version !== frozenVersion,
          'New global policy version must differ from frozen session snapshot'
        );

        // Call WITH frozen context.policyConfig -> must use linguistic_modeling & frozenVersion
        const resFrozen = await processTeacherAttemptSubmission(
          buildRepeatSpeechPayload('أعاد الطفل جملة التحية كما سمعها'),
          {
            sessionId: 'SES-P3C-FROZEN',
            turnId: 'TRN-P3C-1',
            child: SAMPLE_CHILD,
            activityId: 'greeting',
            variation: 'تحية الصباح',
            step: GREETING_STEP,
            displayedPromptText: GREETING_STEP.defaultPrompt,
            promptSource: 'static',
            linguisticChangeNote: null,
            waitElapsedSec: 8,
            policyConfig: sessionASnapshot,
          },
          database
        );

        assertCondition(resFrozen.saved && Boolean(resFrozen.trace), 'Frozen submission must save');
        assertCondition(
          resFrozen.recommendation?.recommendedLinguisticStrategy === 'linguistic_modeling',
          `Expected frozen strategy linguistic_modeling, got ${resFrozen.recommendation?.recommendedLinguisticStrategy}`
        );
        assertCondition(
          resFrozen.trace!.policy_version === frozenVersion,
          `Expected trace policy_version=${frozenVersion}, got ${resFrozen.trace!.policy_version}`
        );

        // Call WITHOUT context.policyConfig -> must fall back to db.getPolicyConfig() (core_reduction)
        const resFallback = await processTeacherAttemptSubmission(
          buildRepeatSpeechPayload('محاولة أخرى بدون تمرير لقطة جلسة'),
          {
            sessionId: 'SES-P3C-FALLBACK',
            turnId: 'TRN-P3C-2',
            child: SAMPLE_CHILD,
            activityId: 'greeting',
            variation: 'تحية الصباح',
            step: GREETING_STEP,
            displayedPromptText: GREETING_STEP.defaultPrompt,
            promptSource: 'static',
            linguisticChangeNote: null,
            waitElapsedSec: 8,
          },
          database
        );

        assertCondition(resFallback.saved && Boolean(resFallback.trace), 'Fallback submission must save');
        assertCondition(
          resFallback.recommendation?.recommendedLinguisticStrategy === 'core_reduction',
          `Expected fallback global strategy core_reduction, got ${resFallback.recommendation?.recommendedLinguisticStrategy}`
        );
        assertCondition(
          resFallback.trace!.policy_version === newGlobal.policy_version,
          `Expected fallback trace policy_version=${newGlobal.policy_version}, got ${resFallback.trace!.policy_version}`
        );
      }
    );

    // 9. Every generated AdaptiveTraceRecord stores exact policy_version and policy_snapshot used in evaluation
    await testCase(
      '9. AdaptiveTraceRecord stores the exact policy_version and policy_snapshot used during evaluation',
      async () => {
        const { database } = createDb();
        const customSnapshot = database.savePolicyConfig({
          ...getDefaultPolicyDraft(),
          maxNoResponseAttemptsBeforeDelegate: 3,
          defaultLinguisticStrategyForRepeatSpeech: 'binary_choice_phrasing',
          allowRhythmicClozeForNonVerbal: true,
          recommendTwoCardReductionOnVisualDistraction: false,
          recommendAudioSlowdownOnSoundSensitivity: true,
          recommendedSlowPlaybackRate: 0.82,
          updated_at: '2026-12-23T09:15:00.000Z',
        });

        const submission = await processTeacherAttemptSubmission(
          buildRepeatSpeechPayload('تسجيل مع سياسة مخصصة للتحقق من اللقطة'),
          {
            sessionId: 'SES-P3C-SNAP',
            turnId: 'TRN-P3C-3',
            child: SAMPLE_CHILD,
            activityId: 'greeting',
            variation: 'تحية الصباح',
            step: GREETING_STEP,
            displayedPromptText: GREETING_STEP.defaultPrompt,
            promptSource: 'static',
            linguisticChangeNote: null,
            waitElapsedSec: 8,
            policyConfig: customSnapshot,
          },
          database
        );

        assertCondition(submission.saved && Boolean(submission.trace), 'Submission must save');

        // Overwrite global policy afterwards to make sure saved trace snapshot is completely isolated
        database.savePolicyConfig({
          ...getDefaultPolicyDraft(),
          maxNoResponseAttemptsBeforeDelegate: 1,
          defaultLinguisticStrategyForRepeatSpeech: 'core_reduction',
          recommendedSlowPlaybackRate: 0.95,
          updated_at: '2026-12-23T09:20:00.000Z',
        });

        const traces = await database.getAdaptiveTraces();
        const savedTrace = traces.find((t) => t.turn_id === 'TRN-P3C-3');
        assertCondition(Boolean(savedTrace), 'Saved AdaptiveTraceRecord must exist');
        assertCondition(
          savedTrace!.policy_version === customSnapshot.policy_version,
          `Trace policy_version mismatch: ${savedTrace!.policy_version} vs ${customSnapshot.policy_version}`
        );
        assertCondition(
          savedTrace!.policy_snapshot.policy_version === customSnapshot.policy_version,
          'Trace policy_snapshot.policy_version must match evaluated policy_version'
        );
        assertCondition(
          savedTrace!.policy_snapshot.defaultLinguisticStrategyForRepeatSpeech ===
            'binary_choice_phrasing',
          'Trace policy_snapshot strategy must stay binary_choice_phrasing'
        );
        assertCondition(
          savedTrace!.policy_snapshot.maxNoResponseAttemptsBeforeDelegate === 3,
          'Trace policy_snapshot maxNoResponseAttemptsBeforeDelegate must stay 3'
        );
        assertCondition(
          savedTrace!.policy_snapshot.allowRhythmicClozeForNonVerbal === true,
          'Trace policy_snapshot allowRhythmicClozeForNonVerbal must stay true'
        );
        assertCondition(
          savedTrace!.policy_snapshot.recommendTwoCardReductionOnVisualDistraction === false,
          'Trace policy_snapshot recommendTwoCardReductionOnVisualDistraction must stay false'
        );
        assertCondition(
          Number(savedTrace!.policy_snapshot.recommendedSlowPlaybackRate.toFixed(2)) === 0.82,
          'Trace policy_snapshot recommendedSlowPlaybackRate must stay 0.82'
        );
        assertCondition(
          submission.turn?.policy_version === customSnapshot.policy_version,
          'Linked TurnRecord.policy_version must match evaluated policy_version'
        );
      }
    );

    // 10. Bonus: recommendedSlowPlaybackRate bounds & ProfilesAndSettingsView architecture isolation
    await testCase(
      '10. Rejects recommendedSlowPlaybackRate outside 0.70..1.00 and confirms ProfilesAndSettingsView has zero direct database imports',
      async () => {
        const baseDraft = getDefaultPolicyDraft();
        for (const badRate of [0.69, 0.5, 1.01, 1.25, Number.NaN]) {
          const res = validateAdaptivePolicyInput({
            ...baseDraft,
            recommendedSlowPlaybackRate: badRate,
          });
          assertCondition(
            res.valid === false,
            `Expected recommendedSlowPlaybackRate=${String(badRate)} to be rejected`
          );
        }

        for (const validRate of [0.7, 0.75, 0.88, 1.0]) {
          const res = validateAdaptivePolicyInput({
            ...baseDraft,
            recommendedSlowPlaybackRate: validRate,
          });
          assertCondition(
            res.valid === true &&
              Number(res.sanitized!.recommendedSlowPlaybackRate.toFixed(2)) ===
                Number(validRate.toFixed(2)),
            `Expected recommendedSlowPlaybackRate=${validRate} to be accepted`
          );
        }

        const viewPath = path.resolve(
          process.cwd(),
          'src/components/ProfilesAndSettingsView.tsx'
        );
        const viewSource = fs.readFileSync(viewPath, 'utf8');
        assertCondition(
          !/from\s+['"]\.\.?\/.*database['"]/.test(viewSource),
          'ProfilesAndSettingsView.tsx must NOT import database directly'
        );
      }
    );

    // 11. database.savePolicyConfig() rejects maxNoResponseAttemptsBeforeDelegate outside 1..4
    await testCase(
      '11. db.savePolicyConfig() rejects maxNoResponseAttemptsBeforeDelegate outside 1..4',
      async () => {
        const { database } = createDb();
        for (const badVal of [0, 5, -2, 2.5, Number.NaN]) {
          let threw = false;
          try {
            database.savePolicyConfig({
              ...getDefaultPolicyDraft(),
              maxNoResponseAttemptsBeforeDelegate: badVal,
              updated_at: '2026-12-23T10:00:00.000Z',
            });
          } catch {
            threw = true;
          }
          assertCondition(
            threw,
            `Expected db.savePolicyConfig() to throw for maxNoResponseAttemptsBeforeDelegate=${String(badVal)}`
          );
        }
      }
    );

    // 12. database.savePolicyConfig() rejects rhythmic_cloze for defaultLinguisticStrategyForRepeatSpeech
    await testCase(
      '12. db.savePolicyConfig() rejects rhythmic_cloze in defaultLinguisticStrategyForRepeatSpeech',
      async () => {
        const { database } = createDb();
        let threw = false;
        try {
          database.savePolicyConfig({
            ...getDefaultPolicyDraft(),
            defaultLinguisticStrategyForRepeatSpeech: 'rhythmic_cloze' as never,
            updated_at: '2026-12-23T10:00:00.000Z',
          });
        } catch {
          threw = true;
        }
        assertCondition(
          threw,
          'Expected db.savePolicyConfig() to throw when defaultLinguisticStrategyForRepeatSpeech is rhythmic_cloze'
        );
      }
    );

    // 13. database.savePolicyConfig() rejects recommendedSlowPlaybackRate outside 0.70..1.00
    await testCase(
      '13. db.savePolicyConfig() rejects recommendedSlowPlaybackRate outside 0.70..1.00',
      async () => {
        const { database } = createDb();
        for (const badRate of [0.69, 0.5, 1.01, 1.5, Number.NaN]) {
          let threw = false;
          try {
            database.savePolicyConfig({
              ...getDefaultPolicyDraft(),
              recommendedSlowPlaybackRate: badRate,
              updated_at: '2026-12-23T10:00:00.000Z',
            });
          } catch {
            threw = true;
          }
          assertCondition(
            threw,
            `Expected db.savePolicyConfig() to throw for recommendedSlowPlaybackRate=${String(badRate)}`
          );
        }
      }
    );

    // 14. Failed savePolicyConfig() never mutates previously saved policy and recomputes forged policy_version
    await testCase(
      '14. Failed db.savePolicyConfig() keeps previous saved policy intact and recomputes forged policy_version',
      async () => {
        const { database, storage } = createDb();
        const savedValid = database.savePolicyConfig({
          ...getDefaultPolicyDraft(),
          policy_version: 'FAKE-MANUAL-VERSION',
          maxNoResponseAttemptsBeforeDelegate: 3,
          defaultLinguisticStrategyForRepeatSpeech: 'core_reduction',
          recommendedSlowPlaybackRate: 0.85,
          updated_at: '2026-12-23T10:05:00.000Z',
        } as AdaptivePolicyConfig);

        assertCondition(
          savedValid.policy_version !== 'FAKE-MANUAL-VERSION',
          'savePolicyConfig() must ignore manual/forged policy_version and recompute via computePolicyVersion()'
        );
        assertCondition(
          savedValid.policy_version === computePolicyVersion(savedValid),
          'Recomputed policy_version must match computePolicyVersion()'
        );

        const rawBefore = storage.getItem(STORAGE_KEYS.policy_config);
        let threw = false;
        try {
          database.savePolicyConfig({
            ...getDefaultPolicyDraft(),
            maxNoResponseAttemptsBeforeDelegate: 99,
            defaultLinguisticStrategyForRepeatSpeech: 'rhythmic_cloze' as never,
            recommendedSlowPlaybackRate: 2.0,
            updated_at: '2026-12-23T10:06:00.000Z',
          });
        } catch {
          threw = true;
        }
        assertCondition(threw, 'Invalid savePolicyConfig() must throw');
        assertCondition(
          storage.getItem(STORAGE_KEYS.policy_config) === rawBefore,
          'Raw stored policy_config must remain unchanged after failed save'
        );
        const after = database.getPolicyConfig();
        assertCondition(
          after.policy_version === savedValid.policy_version &&
            after.maxNoResponseAttemptsBeforeDelegate === 3 &&
            after.defaultLinguisticStrategyForRepeatSpeech === 'core_reduction',
          'Saved valid policy values must remain intact after failed save'
        );
      }
    );

    // 15. getPolicyConfig() falls back to DEFAULT_ADAPTIVE_POLICY and repairs invalid/corrupt local storage (while supporting partial legacy objects)
    await testCase(
      '15. db.getPolicyConfig() falls back to DEFAULT_ADAPTIVE_POLICY and repairs corrupt/invalid local storage, while merging legacy partial policies',
      async () => {
        const { database, storage } = createDb();

        const corruptPayloads = [
          '{broken-json',
          JSON.stringify([]),
          JSON.stringify('string-value'),
          JSON.stringify({
            ...getDefaultPolicyDraft(),
            maxNoResponseAttemptsBeforeDelegate: 0,
          }),
          JSON.stringify({
            ...getDefaultPolicyDraft(),
            defaultLinguisticStrategyForRepeatSpeech: 'rhythmic_cloze',
          }),
          JSON.stringify({
            ...getDefaultPolicyDraft(),
            recommendedSlowPlaybackRate: 0.5,
          }),
        ];

        for (const payload of corruptPayloads) {
          storage.setItem(STORAGE_KEYS.policy_config, payload);
          const loaded = database.getPolicyConfig();
          assertCondition(
            loaded.policy_version === DEFAULT_ADAPTIVE_POLICY.policy_version &&
              loaded.maxNoResponseAttemptsBeforeDelegate ===
                DEFAULT_ADAPTIVE_POLICY.maxNoResponseAttemptsBeforeDelegate &&
              loaded.defaultLinguisticStrategyForRepeatSpeech ===
                DEFAULT_ADAPTIVE_POLICY.defaultLinguisticStrategyForRepeatSpeech &&
              Number(loaded.recommendedSlowPlaybackRate.toFixed(2)) ===
                Number(DEFAULT_ADAPTIVE_POLICY.recommendedSlowPlaybackRate.toFixed(2)),
            `Expected corrupt payload ${payload} to fall back to DEFAULT_ADAPTIVE_POLICY`
          );

          const repairedRaw = storage.getItem(STORAGE_KEYS.policy_config);
          assertCondition(Boolean(repairedRaw), 'Local storage must be repaired to default');
          const repairedParsed = JSON.parse(repairedRaw!) as AdaptivePolicyConfig;
          assertCondition(
            repairedParsed.policy_version === DEFAULT_ADAPTIVE_POLICY.policy_version,
            'Repaired local policy_config must match DEFAULT_ADAPTIVE_POLICY'
          );
        }

        // Legacy partial config (missing newer fields) must still load cleanly with defaults merged
        storage.setItem(
          STORAGE_KEYS.policy_config,
          JSON.stringify({
            maxNoResponseAttemptsBeforeDelegate: 4,
            updated_at: '2026-10-01T08:00:00.000Z',
          })
        );
        const legacyLoaded = database.getPolicyConfig();
        assertCondition(
          legacyLoaded.maxNoResponseAttemptsBeforeDelegate === 4 &&
            legacyLoaded.defaultLinguisticStrategyForRepeatSpeech ===
              DEFAULT_ADAPTIVE_POLICY.defaultLinguisticStrategyForRepeatSpeech &&
            legacyLoaded.allowRhythmicClozeForNonVerbal ===
              DEFAULT_ADAPTIVE_POLICY.allowRhythmicClozeForNonVerbal &&
            legacyLoaded.policy_version === computePolicyVersion(legacyLoaded),
          'Legacy partial policy must fill missing fields from DEFAULT_ADAPTIVE_POLICY and pass validation'
        );
      }
    );

    // 16. importFullBackupJSON() rejects backup with invalid policy_config (and non-object policy_config)
    await testCase(
      '16. db.importFullBackupJSON() rejects backups with invalid policy_config and returns false',
      async () => {
        const { database } = createDb();
        const invalidPolicyBackups = [
          {
            policy_config: {
              ...getDefaultPolicyDraft(),
              maxNoResponseAttemptsBeforeDelegate: 10,
            },
          },
          {
            policy_config: {
              ...getDefaultPolicyDraft(),
              defaultLinguisticStrategyForRepeatSpeech: 'rhythmic_cloze',
            },
          },
          {
            policy_config: {
              ...getDefaultPolicyDraft(),
              recommendedSlowPlaybackRate: 1.5,
            },
          },
          { policy_config: null },
          { policy_config: 'invalid' },
          { policy_config: [] },
        ];

        for (const payload of invalidPolicyBackups) {
          const ok = database.importFullBackupJSON(JSON.stringify(payload));
          assertCondition(
            ok === false,
            `Expected importFullBackupJSON to return false for ${JSON.stringify(payload)}`
          );
        }
      }
    );

    // 17. Failed backup import must NEVER partially import any stored collection
    await testCase(
      '17. Failed backup import leaves children, sessions, turns, observations, adaptive_traces, system_events, and policy_config completely unchanged',
      async () => {
        const { database, storage } = createDb();

        // Seed known existing state
        const existingPolicy = database.savePolicyConfig({
          ...getDefaultPolicyDraft(),
          maxNoResponseAttemptsBeforeDelegate: 3,
          defaultLinguisticStrategyForRepeatSpeech: 'binary_choice_phrasing',
          updated_at: '2026-12-23T11:00:00.000Z',
        });
        const existingChildren = [{ ...SAMPLE_CHILD, child_id: 'CH-KEEP-1' }];
        const existingSessions = [{ session_id: 'SES-KEEP-1' }];
        const existingTurns = [{ turn_id: 'TRN-KEEP-1' }];
        const existingObservations = [{ observation_id: 'OBS-KEEP-1' }];
        const existingAdaptiveTraces = [{ trace_id: 'TRC-KEEP-1' }];
        const existingSystemEvents = [{ event_id: 'EVT-KEEP-1' }];

        storage.setItem(STORAGE_KEYS.children, JSON.stringify(existingChildren));
        storage.setItem(STORAGE_KEYS.sessions, JSON.stringify(existingSessions));
        storage.setItem(STORAGE_KEYS.turns, JSON.stringify(existingTurns));
        storage.setItem(STORAGE_KEYS.observations, JSON.stringify(existingObservations));
        storage.setItem(
          STORAGE_KEYS.adaptive_traces,
          JSON.stringify(existingAdaptiveTraces)
        );
        storage.setItem(
          STORAGE_KEYS.system_events,
          JSON.stringify(existingSystemEvents)
        );

        const badBackup = {
          app: 'ASMAE EDU-INCLUSION | أسماء',
          policy_config: {
            ...getDefaultPolicyDraft(),
            defaultLinguisticStrategyForRepeatSpeech: 'rhythmic_cloze',
          },
          children: [{ ...SAMPLE_CHILD, child_id: 'CH-BAD-OVERWRITE' }],
          sessions: [{ session_id: 'SES-BAD-OVERWRITE' }],
          turns: [{ turn_id: 'TRN-BAD-OVERWRITE' }],
          observations: [{ observation_id: 'OBS-BAD-OVERWRITE' }],
          adaptive_traces: [{ trace_id: 'TRC-BAD-OVERWRITE' }],
          system_events: [{ event_id: 'EVT-BAD-OVERWRITE' }],
        };

        const imported = database.importFullBackupJSON(JSON.stringify(badBackup));
        assertCondition(imported === false, 'Bad backup must return false');

        assertCondition(
          database.getPolicyConfig().policy_version === existingPolicy.policy_version,
          'Existing policy_config must remain unchanged on failed backup import'
        );
        assertCondition(
          JSON.parse(storage.getItem(STORAGE_KEYS.children)!)[0].child_id === 'CH-KEEP-1',
          'children must NOT be partially overwritten on failed backup import'
        );
        assertCondition(
          JSON.parse(storage.getItem(STORAGE_KEYS.sessions)!)[0].session_id === 'SES-KEEP-1',
          'sessions must NOT be partially overwritten on failed backup import'
        );
        assertCondition(
          JSON.parse(storage.getItem(STORAGE_KEYS.turns)!)[0].turn_id === 'TRN-KEEP-1',
          'turns must NOT be partially overwritten on failed backup import'
        );
        assertCondition(
          JSON.parse(storage.getItem(STORAGE_KEYS.observations)!)[0].observation_id === 'OBS-KEEP-1',
          'observations must NOT be partially overwritten on failed backup import'
        );
        assertCondition(
          JSON.parse(storage.getItem(STORAGE_KEYS.adaptive_traces)!)[0].trace_id ===
            'TRC-KEEP-1',
          'adaptive_traces must NOT be partially overwritten on failed backup import'
        );
        assertCondition(
          JSON.parse(storage.getItem(STORAGE_KEYS.system_events)!)[0].event_id ===
            'EVT-KEEP-1',
          'system_events must NOT be partially overwritten on failed backup import'
        );
      }
    );

    // 18. Valid backup import with custom policy succeeds (and backup without policy_config remains compatible)
    await testCase(
      '18. Valid backup import with custom policy succeeds and recomputes policy_version, and backup without policy_config stays compatible',
      async () => {
        const { database, storage } = createDb();

        const validBackup = {
          app: 'ASMAE EDU-INCLUSION | أسماء',
          policy_config: {
            ...getDefaultPolicyDraft(),
            policy_version: 'IGNORED-BACKUP-VERSION',
            maxNoResponseAttemptsBeforeDelegate: 4,
            defaultLinguisticStrategyForRepeatSpeech: 'core_reduction',
            allowRhythmicClozeForNonVerbal: true,
            recommendedSlowPlaybackRate: 0.88,
            updated_at: '2026-12-23T11:30:00.000Z',
          },
          children: [{ ...SAMPLE_CHILD, child_id: 'CH-IMPORTED-1' }],
          sessions: [{ session_id: 'SES-IMPORTED-1' }],
        };

        const imported = database.importFullBackupJSON(JSON.stringify(validBackup));
        assertCondition(imported === true, 'Valid backup with custom policy must import successfully');

        const loadedPolicy = database.getPolicyConfig();
        assertCondition(
          loadedPolicy.maxNoResponseAttemptsBeforeDelegate === 4 &&
            loadedPolicy.defaultLinguisticStrategyForRepeatSpeech === 'core_reduction' &&
            loadedPolicy.allowRhythmicClozeForNonVerbal === true &&
            Number(loadedPolicy.recommendedSlowPlaybackRate.toFixed(2)) === 0.88 &&
            loadedPolicy.policy_version !== 'IGNORED-BACKUP-VERSION' &&
            loadedPolicy.policy_version === computePolicyVersion(loadedPolicy),
          'Imported custom policy must persist with recomputed policy_version'
        );
        assertCondition(
          JSON.parse(storage.getItem(STORAGE_KEYS.children)!)[0].child_id === 'CH-IMPORTED-1',
          'Imported children must be written on valid backup'
        );

        // Legacy backup without policy_config must remain backward compatible and preserve current policy
        const legacyBackupNoPolicy = {
          app: 'ASMAE EDU-INCLUSION | أسماء',
          children: [{ ...SAMPLE_CHILD, child_id: 'CH-LEGACY-NO-POLICY' }],
        };
        const legacyOk = database.importFullBackupJSON(
          JSON.stringify(legacyBackupNoPolicy)
        );
        assertCondition(legacyOk === true, 'Backup without policy_config must still succeed');
        assertCondition(
          database.getPolicyConfig().policy_version === loadedPolicy.policy_version,
          'Backup without policy_config must keep existing policy_config intact'
        );
        assertCondition(
          JSON.parse(storage.getItem(STORAGE_KEYS.children)!)[0].child_id ===
            'CH-LEGACY-NO-POLICY',
          'Backup without policy_config must import children'
        );
      }
    );

    assertCondition(
      fetchCallCount === 0,
      `Phase 3-C must make 0 fetch/Gemini calls, got ${fetchCallCount}`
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

  console.log(`\nPhase 3-C Summary: ${passedCount}/${results.length} passed`);
  console.log(`Fetch/Gemini call count: ${fetchCallCount}`);

  if (passedCount !== results.length) {
    process.exit(1);
  }
}

runTests().catch((err) => {
  console.error('Unhandled test runner error:', err);
  process.exit(1);
});
