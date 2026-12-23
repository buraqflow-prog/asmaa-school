import * as fs from 'node:fs';
import * as path from 'node:path';
import { ACTIVITIES_CURRICULUM } from '../data/curriculum';
import { ChildProfile, StepDefinition } from '../types';
import {
  buildConstrainedSimplifyPayload,
  resolveV2SimplifyResponse,
  selectDeterministicV2Strategy,
} from './simplifyRequestService';

function assertCondition(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`Assertion failed: ${message}`);
  }
}

const VISUAL_CHILD: ChildProfile = {
  child_id: 'CH-V2-01',
  alias: 'ريم',
  avatar_symbol: '🦋',
  age_band: '6-8',
  communication_mode: 'بصري / بطاقات',
  language_level: 2,
  wait_time: 10,
  preferences: {
    sensory_notes: 'هادئة',
    calm_reinforcer: 'بطاقة نجمة',
    avoid_triggers: 'الأصوات العالية',
  },
  created_at: '2026-12-23T09:00:00.000Z',
};

const VERBAL_CHILD: ChildProfile = {
  ...VISUAL_CHILD,
  child_id: 'CH-V2-02',
  alias: 'كريم',
  communication_mode: 'لفظي',
  language_level: 1,
};

const GREETING_VARIATION = ACTIVITIES_CURRICULUM[0].variations[0];
const GREETING_STEP_2 = GREETING_VARIATION.steps[1];

async function runTests() {
  const results: Array<{ name: string; passed: boolean; error?: string }> = [];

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

  // 1. Valid V2.2 payload includes all 12 exact required fields & real curriculum metadata
  await testCase(
    '1. buildConstrainedSimplifyPayload builds exact V2.2 contract payload with real activity, variation, step, objective, and policy fields',
    async () => {
      const built = buildConstrainedSimplifyPayload({
        activityId: 'greeting',
        variation: GREETING_VARIATION.variationId,
        step: GREETING_STEP_2,
        originalPrompt: GREETING_STEP_2.defaultPrompt,
        child: VERBAL_CHILD,
        attemptIndex: 0,
        previousPrompts: [GREETING_STEP_2.defaultPrompt],
        activeSessionPolicy: { allowRhythmicClozeForNonVerbal: false },
      });

      assertCondition(built.ready === true, 'Payload should be ready for valid child');
      if (!built.ready) return;

      const p = built.payload;
      assertCondition(p.activityId === 'greeting', 'activityId mismatch');
      assertCondition(p.variation === GREETING_VARIATION.variationId, 'variation mismatch');
      assertCondition(p.stepId === GREETING_STEP_2.step_id, 'stepId mismatch');
      assertCondition(
        p.objectiveId === GREETING_STEP_2.objective.objective_id,
        'objectiveId mismatch'
      );
      assertCondition(
        p.objectiveTitle === GREETING_STEP_2.objective.objective_title,
        'objectiveTitle mismatch'
      );
      assertCondition(
        p.originalPrompt === GREETING_STEP_2.defaultPrompt,
        'originalPrompt mismatch'
      );
      assertCondition(p.languageLevel === 1, 'languageLevel must come from child');
      assertCondition(p.communicationMode === 'لفظي', 'communicationMode must come from child');
      assertCondition(
        p.linguisticStrategy === 'core_reduction',
        `Expected attemptIndex=0 -> core_reduction, got ${p.linguisticStrategy}`
      );
      assertCondition(
        Array.isArray(p.approvedCardsList) &&
          p.approvedCardsList.length === GREETING_STEP_2.cards.length,
        'approvedCardsList must match official step cards'
      );
      assertCondition(
        p.policyConfig.allowRhythmicClozeForNonVerbal === false,
        'policyConfig.allowRhythmicClozeForNonVerbal must match activeSessionPolicy'
      );
      // Verify zero legacy snake_case keys
      const keys = Object.keys(p);
      for (const forbiddenLegacy of [
        'activity_id',
        'step_id',
        'language_level',
        'approved_cards_list',
        'support_type',
        'attemptIndex',
      ]) {
        assertCondition(
          !keys.includes(forbiddenLegacy),
          `V2.2 payload must NOT include legacy field "${forbiddenLegacy}"`
        );
      }
    }
  );

  // 2. Deterministic strategy mapping matches diversification order across attemptIndex 0..4
  await testCase(
    '2. Deterministic strategy selection preserves diversification cycle outside Gemini',
    async () => {
      const cards = ['السلام عليكم', 'صباح الخير'];
      assertCondition(
        selectDeterministicV2Strategy({
          attemptIndex: 0,
          communicationMode: 'لفظي',
          approvedCardsList: cards,
          allowRhythmicClozeForNonVerbal: false,
        }) === 'core_reduction',
        'index 0 -> core_reduction'
      );
      assertCondition(
        selectDeterministicV2Strategy({
          attemptIndex: 1,
          communicationMode: 'لفظي',
          approvedCardsList: cards,
          allowRhythmicClozeForNonVerbal: false,
        }) === 'rhythmic_cloze',
        'index 1 -> rhythmic_cloze for verbal mode'
      );
      assertCondition(
        selectDeterministicV2Strategy({
          attemptIndex: 2,
          communicationMode: 'لفظي',
          approvedCardsList: cards,
          allowRhythmicClozeForNonVerbal: false,
        }) === 'linguistic_modeling',
        'index 2 -> linguistic_modeling'
      );
      assertCondition(
        selectDeterministicV2Strategy({
          attemptIndex: 3,
          communicationMode: 'لفظي',
          approvedCardsList: cards,
          allowRhythmicClozeForNonVerbal: false,
        }) === 'linguistic_modeling',
        'index 3 -> linguistic_modeling'
      );
      assertCondition(
        selectDeterministicV2Strategy({
          attemptIndex: 4,
          communicationMode: 'لفظي',
          approvedCardsList: cards,
          allowRhythmicClozeForNonVerbal: false,
        }) === 'binary_choice_phrasing',
        'index 4 -> binary_choice_phrasing'
      );
    }
  );

  // 3. Visual/cards mode respects allowRhythmicClozeForNonVerbal policy flag
  await testCase(
    '3. Visual/cards mode blocks rhythmic_cloze when policy is false and allows it when policy is true',
    async () => {
      const blocked = buildConstrainedSimplifyPayload({
        activityId: 'greeting',
        variation: GREETING_VARIATION.variationId,
        step: GREETING_STEP_2,
        originalPrompt: GREETING_STEP_2.defaultPrompt,
        child: VISUAL_CHILD,
        attemptIndex: 1,
        previousPrompts: [],
        activeSessionPolicy: { allowRhythmicClozeForNonVerbal: false },
      });
      assertCondition(
        blocked.ready && blocked.selectedStrategy === 'linguistic_modeling',
        'rhythmic_cloze must switch to linguistic_modeling for visual/cards mode when policy=false'
      );

      const allowed = buildConstrainedSimplifyPayload({
        activityId: 'greeting',
        variation: GREETING_VARIATION.variationId,
        step: GREETING_STEP_2,
        originalPrompt: GREETING_STEP_2.defaultPrompt,
        child: VISUAL_CHILD,
        attemptIndex: 1,
        previousPrompts: [],
        activeSessionPolicy: { allowRhythmicClozeForNonVerbal: true },
      });
      assertCondition(
        allowed.ready &&
          allowed.selectedStrategy === 'rhythmic_cloze' &&
          allowed.payload.policyConfig.allowRhythmicClozeForNonVerbal === true,
        'rhythmic_cloze must be allowed and policyConfig sent as true when activeSessionPolicy enables it'
      );
    }
  );

  // 4. binary_choice_phrasing falls back to core_reduction when fewer than 2 distinct cards exist
  await testCase(
    '4. binary_choice_phrasing switches deterministically to core_reduction when fewer than 2 distinct approved cards exist',
    async () => {
      const singleCardStep: StepDefinition = {
        ...GREETING_STEP_2,
        cards: [GREETING_STEP_2.cards[0]],
      };
      const builtSingle = buildConstrainedSimplifyPayload({
        activityId: 'greeting',
        variation: GREETING_VARIATION.variationId,
        step: singleCardStep,
        originalPrompt: GREETING_STEP_2.defaultPrompt,
        child: VERBAL_CHILD,
        attemptIndex: 4,
        previousPrompts: [],
        activeSessionPolicy: { allowRhythmicClozeForNonVerbal: false },
      });
      assertCondition(
        builtSingle.ready && builtSingle.selectedStrategy === 'core_reduction',
        'Single card step must fall back from binary_choice_phrasing to core_reduction'
      );

      const duplicateCardStrategy = selectDeterministicV2Strategy({
        attemptIndex: 4,
        communicationMode: 'لفظي',
        approvedCardsList: ['السَّلَامُ عَلَيْكُمْ', 'السلام عليكم'],
        allowRhythmicClozeForNonVerbal: false,
      });
      assertCondition(
        duplicateCardStrategy === 'core_reduction',
        'Duplicate cards (differing only by diacritics) must fall back to core_reduction'
      );
    }
  );

  // 5. Missing child or invalid communication_mode skips Gemini completely (no synthetic defaults)
  await testCase(
    '5. Missing child, empty child_id, or non-official communication_mode blocks Gemini payload creation without fabricating defaults',
    async () => {
      const noChild = buildConstrainedSimplifyPayload({
        activityId: 'greeting',
        variation: GREETING_VARIATION.variationId,
        step: GREETING_STEP_2,
        originalPrompt: GREETING_STEP_2.defaultPrompt,
        child: null,
        attemptIndex: 0,
        previousPrompts: [],
        activeSessionPolicy: { allowRhythmicClozeForNonVerbal: false },
      });
      assertCondition(
        noChild.ready === false && noChild.reason === 'missing_child',
        'child=null must return ready=false (missing_child)'
      );

      const emptyIdChild = buildConstrainedSimplifyPayload({
        activityId: 'greeting',
        variation: GREETING_VARIATION.variationId,
        step: GREETING_STEP_2,
        originalPrompt: GREETING_STEP_2.defaultPrompt,
        child: { ...VERBAL_CHILD, child_id: '   ' },
        attemptIndex: 0,
        previousPrompts: [],
        activeSessionPolicy: { allowRhythmicClozeForNonVerbal: false },
      });
      assertCondition(
        emptyIdChild.ready === false && emptyIdChild.reason === 'missing_child',
        'Blank child_id must return ready=false'
      );

      const badModeChild = buildConstrainedSimplifyPayload({
        activityId: 'greeting',
        variation: GREETING_VARIATION.variationId,
        step: GREETING_STEP_2,
        originalPrompt: GREETING_STEP_2.defaultPrompt,
        child: {
          ...VERBAL_CHILD,
          communication_mode: 'invalid_mode' as ChildProfile['communication_mode'],
        },
        attemptIndex: 0,
        previousPrompts: [],
        activeSessionPolicy: { allowRhythmicClozeForNonVerbal: false },
      });
      assertCondition(
        badModeChild.ready === false &&
          badModeChild.reason === 'invalid_communication_mode',
        'Invalid communication_mode must return ready=false (invalid_communication_mode)'
      );
    }
  );

  // 6. Response resolution handles gemini_generated_rule_checked, duplicates, and unsafe Arabic text
  await testCase(
    '6. resolveV2SimplifyResponse accepts valid gemini_generated_rule_checked and falls back on duplicates or forbidden words',
    async () => {
      const okRes = resolveV2SimplifyResponse({
        data: {
          simplifiedPrompt: 'اِخْتَرْ بِطَاقَةَ السَّلَامْ.',
          linguisticChangeNote: 'اختصار التعليمة إلى فعل مباشر واسم البطاقة.',
          source: 'gemini_generated_rule_checked',
        },
        historyToBlock: ['صَبَاحُ الخَيْرِ يَا أَصْدِقَاءْ.'],
        fallbackPrompt: 'أَهْلاً بِكُمْ.',
        fallbackNote: 'صياغة احتياطية.',
        fallbackLabel: 'بديل آمن',
        selectedStrategyLabel: 'اختصار التعليمة المحورية (core_reduction)',
      });
      assertCondition(
        okRes.finalSource === 'gemini_generated_rule_checked' &&
          okRes.finalStatus === 'gemini_generated_rule_checked' &&
          !okRes.usedLocalFallback &&
          okRes.finalNote === 'اختصار التعليمة إلى فعل مباشر واسم البطاقة.',
        'Valid gemini_generated_rule_checked response must preserve source, status, and linguisticChangeNote'
      );

      // Duplicate (ignoring Tashkeel) must fall back locally
      const dupRes = resolveV2SimplifyResponse({
        data: {
          simplifiedPrompt: 'صباح الخير يا أصدقاء.',
          linguisticChangeNote: 'مكررة.',
          source: 'gemini_generated_rule_checked',
        },
        historyToBlock: ['صَبَاحُ الخَيْرِ يَا أَصْدِقَاءْ.'],
        fallbackPrompt: 'أَهْلاً بِكُمْ.',
        fallbackNote: 'صياغة احتياطية.',
        fallbackLabel: 'بديل آمن',
        selectedStrategyLabel: 'اختصار التعليمة المحورية (core_reduction)',
      });
      assertCondition(
        dupRes.usedLocalFallback &&
          dupRes.finalSource === 'fallback_safe' &&
          dupRes.finalStatus === 'fallback_used' &&
          dupRes.finalPrompt === 'أَهْلاً بِكُمْ.',
        'Duplicate response must fall back locally with fallback_safe'
      );

      // Forbidden word must fall back locally with rejected_by_filter
      const unsafeRes = resolveV2SimplifyResponse({
        data: {
          simplifiedPrompt: 'تَدْرِيبٌ لِعِلَاجِ التَّوَحُّدِ.',
          linguisticChangeNote: 'نص غير آمن.',
          source: 'gemini_generated_rule_checked',
        },
        historyToBlock: [],
        fallbackPrompt: 'أَهْلاً بِكُمْ.',
        fallbackNote: 'صياغة احتياطية.',
        fallbackLabel: 'بديل آمن',
        selectedStrategyLabel: 'اختصار التعليمة المحورية (core_reduction)',
      });
      assertCondition(
        unsafeRes.usedLocalFallback &&
          unsafeRes.finalSource === 'fallback_safe' &&
          unsafeRes.finalStatus === 'rejected_by_filter',
        'Unsafe Arabic output must be rejected and marked rejected_by_filter'
      );
    }
  );

  // 7. Verify App.tsx uses V2.2 contract & new UI note label, not legacy snake_case payload
  await testCase(
    '7. App.tsx uses V2.2 simplify helpers, handles gemini_generated_rule_checked, and displays «ملاحظة التغيير اللغوي»',
    async () => {
      const appSrc = fs.readFileSync(
        path.resolve(process.cwd(), 'src/App.tsx'),
        'utf8'
      );
      assertCondition(
        appSrc.includes('buildConstrainedSimplifyPayload') &&
          appSrc.includes('resolveV2SimplifyResponse'),
        'App.tsx must use buildConstrainedSimplifyPayload and resolveV2SimplifyResponse'
      );
      assertCondition(
        !appSrc.includes('support_type:') &&
          !appSrc.includes('approved_cards_list:'),
        'App.tsx must no longer send legacy snake_case simplify payload'
      );
      assertCondition(
        appSrc.includes("gemini_generated_rule_checked"),
        'App.tsx must handle gemini_generated_rule_checked'
      );
      assertCondition(
        appSrc.includes('ملاحظة التغيير اللغوي') &&
          !appSrc.includes('الأساس العلمي للتبسيط التوليدي'),
        'App.tsx must replace «الأساس العلمي للتبسيط التوليدي» with «ملاحظة التغيير اللغوي»'
      );
    }
  );

  let passedCount = 0;
  for (const r of results) {
    if (r.passed) {
      passedCount += 1;
      console.log(`PASS: ${r.name}`);
    } else {
      console.error(`FAIL: ${r.name}\n  -> ${r.error}`);
    }
  }

  console.log(`\nV2.2 Simplify Client Summary: ${passedCount}/${results.length} passed`);
  if (passedCount !== results.length) {
    process.exit(1);
  }
}

runTests().catch((err) => {
  console.error('Unhandled test error:', err);
  process.exit(1);
});
