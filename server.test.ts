process.env.ASMAE_SKIP_SERVER_LISTEN = '1';

import { AddressInfo } from 'net';
import {
  app,
  ConstrainedSimplifyRequest,
  GenAIClientLike,
  setGenAIClientFactoryForTesting,
} from './server';

function assertCondition(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`Assertion failed: ${message}`);
  }
}

interface MockGeminiStats {
  callCount: number;
  lastModel?: string;
  lastContents?: string;
  lastSystemInstruction?: string;
}

function createMockGeminiClient(
  handler: (params: {
    model: string;
    contents: string;
    config?: { systemInstruction?: string; temperature?: number };
    callIndex: number;
  }) => Promise<{ text?: string }> | { text?: string }
): { client: GenAIClientLike; stats: MockGeminiStats } {
  const stats: MockGeminiStats = {
    callCount: 0,
  };

  const client: GenAIClientLike = {
    models: {
      async generateContent(params) {
        stats.callCount += 1;
        stats.lastModel = params.model;
        stats.lastContents = params.contents;
        stats.lastSystemInstruction = params.config?.systemInstruction;
        return await handler({
          ...params,
          callIndex: stats.callCount,
        });
      },
    },
  };

  return { client, stats };
}

function createValidV2Request(
  overrides: Partial<Record<string, unknown>> = {}
): Record<string, unknown> {
  const base: ConstrainedSimplifyRequest = {
    activityId: 'greeting',
    variation: 'تحية الصباح',
    stepId: 2,
    objectiveId: 'OBJ_GREET_MORN_S2',
    objectiveTitle: 'الاستجابة لتحية المعلمة أسماء',
    originalPrompt: 'مَنْ يَرُدُّ التَّحِيَّةَ عَلَى أَسْمَاءْ؟',
    languageLevel: 1,
    communicationMode: 'بصري / بطاقات',
    linguisticStrategy: 'core_reduction',
    approvedCardsList: ['السلام عليكم', 'صباح الخير'],
    targetCardLabel: 'السلام عليكم',
    previousPrompts: [],
  };

  return {
    ...base,
    ...overrides,
  };
}

export async function runPhase2BTests(): Promise<{
  passed: number;
  results: string[];
}> {
  const results: string[] = [];
  let passed = 0;

  // Spin up ephemeral local HTTP server on an OS-assigned free port
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });

  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;

  async function postJson(
    endpoint: string,
    payload: Record<string, unknown>
  ): Promise<{ status: number; data: Record<string, unknown> }> {
    const res = await fetch(`${baseUrl}${endpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = (await res.json()) as Record<string, unknown>;
    return { status: res.status, data };
  }

  async function test(name: string, fn: () => Promise<void>) {
    await fn();
    passed += 1;
    results.push(`PASS [${passed}]: ${name}`);
  }

  try {
    // 1. طلب صالح باستراتيجية core_reduction
    await test('1. طلب صالح باستراتيجية core_reduction يعيد source=gemini_generated_rule_checked بدون scientificRationale', async () => {
      const mock = createMockGeminiClient(() => ({
        text: JSON.stringify({
          simplifiedPrompt: 'اِخْتَرْ بِطَاقَةَ السَّلَامْ.',
          linguisticChangeNote: 'اختصار التعليمة إلى فعل مباشر واسم البطاقة.',
        }),
      }));
      setGenAIClientFactoryForTesting(() => mock.client);

      const { status, data } = await postJson(
        '/api/gemini/simplify',
        createValidV2Request({
          linguisticStrategy: 'core_reduction',
        })
      );

      assertCondition(status === 200, `Expected HTTP 200, got ${status}`);
      assertCondition(
        data.simplifiedPrompt === 'اِخْتَرْ بِطَاقَةَ السَّلَامْ.',
        `Unexpected simplifiedPrompt: ${String(data.simplifiedPrompt)}`
      );
      assertCondition(
        data.linguisticChangeNote ===
          'اختصار التعليمة إلى فعل مباشر واسم البطاقة.',
        `Unexpected linguisticChangeNote: ${String(data.linguisticChangeNote)}`
      );
      assertCondition(
        data.source === 'gemini_generated_rule_checked',
        `Expected source='gemini_generated_rule_checked', got ${String(data.source)}`
      );
      assertCondition(
        !('scientificRationale' in data),
        'New contract response must NOT include scientificRationale'
      );
      assertCondition(
        mock.stats.callCount === 1 &&
          Boolean(mock.stats.lastContents?.includes('core_reduction')),
        'Gemini must be called exactly once with core_reduction directive'
      );
    });

    // 2. طلب صالح باستراتيجية binary_choice_phrasing
    await test('2. طلب صالح باستراتيجية binary_choice_phrasing يصيغ تخييراً مباشراً بين البطاقتين المعتمدتين', async () => {
      const mock = createMockGeminiClient(() => ({
        text: JSON.stringify({
          simplifiedPrompt:
            'هَلْ تَخْتَارُ بِطَاقَةَ السَّلَامُ عَلَيْكُمْ أَمْ صَبَاحُ الخَيْرْ؟',
          linguisticChangeNote:
            'صياغة تخيير ثنائي مباشر بين بطاقتي السلام عليكم وصباح الخير.',
        }),
      }));
      setGenAIClientFactoryForTesting(() => mock.client);

      const { status, data } = await postJson(
        '/api/gemini/simplify',
        createValidV2Request({
          linguisticStrategy: 'binary_choice_phrasing',
          languageLevel: 2,
        })
      );

      assertCondition(status === 200, `Expected HTTP 200, got ${status}`);
      assertCondition(
        data.source === 'gemini_generated_rule_checked' &&
          String(data.simplifiedPrompt).includes('أَمْ'),
        `Expected valid binary choice prompt, got ${String(data.simplifiedPrompt)}`
      );
      assertCondition(
        mock.stats.callCount === 1 &&
          Boolean(
            mock.stats.lastContents?.includes('binary_choice_phrasing')
          ),
        'Gemini must receive the binary_choice_phrasing directive'
      );
    });

    // 3. رفض استراتيجية غير معروفة
    await test('3. رفض استراتيجية غير معروفة (HTTP 422) دون استدعاء Gemini', async () => {
      const mock = createMockGeminiClient(() => ({
        text: '{"simplifiedPrompt": "لن يتم استدعاؤه"}',
      }));
      setGenAIClientFactoryForTesting(() => mock.client);

      const { status, data } = await postJson(
        '/api/gemini/simplify',
        createValidV2Request({
          linguisticStrategy: 'random_rotation_strategy',
        })
      );

      assertCondition(
        status === 422,
        `Expected HTTP 422 for unknown strategy, got ${status}`
      );
      assertCondition(
        data.error === 'INVALID_LINGUISTIC_STRATEGY',
        `Expected error='INVALID_LINGUISTIC_STRATEGY', got ${String(data.error)}`
      );
      assertCondition(
        mock.stats.callCount === 0,
        'Gemini must NEVER be invoked when linguisticStrategy is invalid'
      );
    });

    // 4. رفض languageLevel غير صالح
    await test('4. رفض languageLevel غير صالح (خارج 1 و2 و3) دون استدعاء Gemini', async () => {
      const mock = createMockGeminiClient(() => ({
        text: '{"simplifiedPrompt": "لن يتم استدعاؤه"}',
      }));
      setGenAIClientFactoryForTesting(() => mock.client);

      const { status, data } = await postJson(
        '/api/gemini/simplify',
        createValidV2Request({
          languageLevel: 5,
        })
      );

      assertCondition(
        status === 422,
        `Expected HTTP 422 for invalid languageLevel, got ${status}`
      );
      assertCondition(
        data.error === 'INVALID_LANGUAGE_LEVEL',
        `Expected error='INVALID_LANGUAGE_LEVEL', got ${String(data.error)}`
      );
      assertCondition(
        mock.stats.callCount === 0,
        'Gemini must NOT be invoked when languageLevel is invalid'
      );
    });

    // 5. رفض بطاقة غير موجودة في approvedCardsList
    await test('5. رفض targetCardLabel غير موجودة في approvedCardsList (HTTP 422) دون استدعاء Gemini', async () => {
      const mock = createMockGeminiClient(() => ({
        text: '{"simplifiedPrompt": "لن يتم استدعاؤه"}',
      }));
      setGenAIClientFactoryForTesting(() => mock.client);

      const { status, data } = await postJson(
        '/api/gemini/simplify',
        createValidV2Request({
          approvedCardsList: ['السلام عليكم', 'صباح الخير'],
          targetCardLabel: 'بطاقة القطار السريع',
        })
      );

      assertCondition(
        status === 422,
        `Expected HTTP 422 when targetCardLabel is not in approvedCardsList, got ${status}`
      );
      assertCondition(
        data.error === 'TARGET_CARD_NOT_IN_APPROVED_LIST',
        `Expected error='TARGET_CARD_NOT_IN_APPROVED_LIST', got ${String(data.error)}`
      );
      assertCondition(
        mock.stats.callCount === 0,
        'Gemini must NOT be invoked when targetCardLabel is not in approvedCardsList'
      );
    });

    // 6. رفض rhythmic_cloze عندما تمنعه سياسة الطفل (نمط التواصل بصري / بطاقات بدون سماح صريح)
    await test('6. رفض rhythmic_cloze لنمط التواصل (بصري / بطاقات) عندما تمنعه سياسة الطفل، وقبوله عند السماح الصريح', async () => {
      const mock = createMockGeminiClient(() => ({
        text: JSON.stringify({
          simplifiedPrompt: 'نُلَوِّحُ بِاليَدِ وَنَقُولُ السَّلَامُ عَـ... لَيْكُمْ!',
          linguisticChangeNote: 'إكمال لفظي إيقاعي مسموح بموجب السياسة.',
        }),
      }));
      setGenAIClientFactoryForTesting(() => mock.client);

      // 6a: Rejected when allowRhythmicClozeForNonVerbal is not enabled
      const rejected = await postJson(
        '/api/gemini/simplify',
        createValidV2Request({
          communicationMode: 'بصري / بطاقات',
          linguisticStrategy: 'rhythmic_cloze',
        })
      );

      assertCondition(
        rejected.status === 422 &&
          rejected.data.error === 'RHYTHMIC_CLOZE_FORBIDDEN_FOR_VISUAL_MODE',
        `Expected HTTP 422 RHYTHMIC_CLOZE_FORBIDDEN_FOR_VISUAL_MODE, got ${rejected.status}`
      );
      assertCondition(
        mock.stats.callCount === 0,
        'Gemini must NOT be called when rhythmic_cloze is blocked by policy'
      );

      // 6b: Allowed when policyConfig.allowRhythmicClozeForNonVerbal === true
      const allowed = await postJson(
        '/api/gemini/simplify',
        createValidV2Request({
          communicationMode: 'بصري / بطاقات',
          linguisticStrategy: 'rhythmic_cloze',
          policyConfig: { allowRhythmicClozeForNonVerbal: true },
        })
      );

      assertCondition(
        allowed.status === 200 &&
          allowed.data.source === 'gemini_generated_rule_checked',
        `Expected HTTP 200 when allowRhythmicClozeForNonVerbal=true, got ${allowed.status}`
      );
      assertCondition(
        mock.stats.callCount === 1,
        'Gemini must be called once when policy explicitly permits rhythmic_cloze'
      );
    });

    // 7. رفض طلب لا يحتوي على الهدف التعليمي
    await test('7. رفض طلب لا يحتوي على الهدف التعليمي (objectiveId أو objectiveTitle مفقود)', async () => {
      const mock = createMockGeminiClient(() => ({
        text: '{"simplifiedPrompt": "لن يتم استدعاؤه"}',
      }));
      setGenAIClientFactoryForTesting(() => mock.client);

      const { status, data } = await postJson(
        '/api/gemini/simplify',
        createValidV2Request({
          objectiveId: '',
          objectiveTitle: '',
        })
      );

      assertCondition(
        status === 422 && data.error === 'MISSING_OBJECTIVE',
        `Expected HTTP 422 MISSING_OBJECTIVE, got ${status} (${String(data.error)})`
      );
      assertCondition(
        mock.stats.callCount === 0,
        'Gemini must NOT be invoked when objectiveId or objectiveTitle is missing'
      );
    });

    // 8. منع النص المكرر مقارنة بـ previousPrompts بعد إزالة التشكيل
    await test('8. منع النص المكرر مقارنة بـ previousPrompts بعد إزالة التشكيل والتحول لمسار fallback_safe', async () => {
      // Mock Gemini always returning a text that matches previousPrompts (even with different Tashkeel)
      const mock = createMockGeminiClient(() => ({
        text: JSON.stringify({
          simplifiedPrompt: 'اِخْتَرْ بِطَاقَةَ السَّلَامِ عَلَيْكُمْ.',
          linguisticChangeNote: 'محاولة مكررة.',
        }),
      }));
      setGenAIClientFactoryForTesting(() => mock.client);

      const { status, data } = await postJson(
        '/api/gemini/simplify',
        createValidV2Request({
          previousPrompts: ['اختر بطاقة السلام عليكم'], // unvocalized match
        })
      );

      assertCondition(status === 200, `Expected HTTP 200, got ${status}`);
      assertCondition(
        data.source === 'fallback_safe',
        `Expected duplicate Gemini output to be rejected and fall back to 'fallback_safe', got ${String(data.source)}`
      );
      assertCondition(
        data.simplifiedPrompt !== 'اِخْتَرْ بِطَاقَةَ السَّلَامِ عَلَيْكُمْ.',
        'Repeated prompt must never be returned as a valid response'
      );
    });

    // 9. رفض مخرجات تتجاوز validateOutput (كلمات محظورة أو أكثر من 15 كلمة)
    await test('9. رفض مخرجات Gemini التي تخالف validateOutput (كلمات محظورة أو تجاوز 15 كلمة) وعدم عرضها كصياغة ناجحة', async () => {
      const mock = createMockGeminiClient(({ callIndex }) => {
        if (callIndex === 1) {
          // Contains forbidden diagnostic word 'توحد' / 'علاج'
          return {
            text: JSON.stringify({
              simplifiedPrompt: 'هَذَا تَدْرِيبٌ لِعِلَاجِ التَّوَحُّدِ فِي القِسْمْ.',
              linguisticChangeNote: 'نص مخالف.',
            }),
          };
        }
        // Exceeds 15 words
        return {
          text: JSON.stringify({
            simplifiedPrompt:
              'يَا صَدِيقِي العَزِيزُ انْظُرْ إِلَى الشَّاشَةِ الكَبِيرَةِ أَمَامَكَ وَاخْتَرْ بِطَاقَةَ السَّلَامُ عَلَيْكُمْ أَوْ بِطَاقَةَ صَبَاحُ الخَيْرِ بِهُدُوءٍ شَدِيدٍ مَعَ أَصْدِقَائِكَ فِي القِسْمِ.',
            linguisticChangeNote: 'نص طويل جداً.',
          }),
        };
      });
      setGenAIClientFactoryForTesting(() => mock.client);

      const { status, data } = await postJson(
        '/api/gemini/simplify',
        createValidV2Request()
      );

      assertCondition(status === 200, `Expected HTTP 200, got ${status}`);
      assertCondition(
        data.source === 'fallback_safe',
        `Expected source='fallback_safe' when validateOutput rejects output, got ${String(data.source)}`
      );
      assertCondition(
        !String(data.simplifiedPrompt).includes('توحد') &&
          !String(data.simplifiedPrompt).includes('علاج'),
        'Rejected forbidden words must never reach the client'
      );
    });

    // 10. استخدام fallback_safe عند فشل Gemini أو غياب GEMINI_API_KEY
    await test('10. استخدام fallback_safe عند فشل Gemini أو عدم توفر مفتاح GEMINI_API_KEY', async () => {
      // 10a: No API key / null client
      setGenAIClientFactoryForTesting(() => null);
      const resNoKey = await postJson(
        '/api/gemini/simplify',
        createValidV2Request({
          linguisticStrategy: 'core_reduction',
        })
      );

      assertCondition(
        resNoKey.status === 200 && resNoKey.data.source === 'fallback_safe',
        `Expected fallback_safe when client is null, got ${String(resNoKey.data.source)}`
      );
      assertCondition(
        typeof resNoKey.data.simplifiedPrompt === 'string' &&
          resNoKey.data.simplifiedPrompt.length > 0,
        'fallback_safe must return a non-empty approved simplifiedPrompt'
      );

      // 10b: Network / model exception
      const failingMock = createMockGeminiClient(() => {
        throw new Error('Simulated Gemini API 503 Unavailable');
      });
      setGenAIClientFactoryForTesting(() => failingMock.client);

      const resException = await postJson(
        '/api/gemini/simplify',
        createValidV2Request({
          linguisticStrategy: 'linguistic_modeling',
        })
      );

      assertCondition(
        resException.status === 200 &&
          resException.data.source === 'fallback_safe',
        `Expected fallback_safe when Gemini throws an error, got ${String(resException.data.source)}`
      );
    });

    // 11. عدم استدعاء Gemini عند عدم وجود استراتيجية صالحة (فارغة أو null)
    await test('11. عدم استدعاء Gemini إطلاقاً عند غياب استراتيجية صالحة (linguisticStrategy: null أو فارغة)', async () => {
      const mock = createMockGeminiClient(() => ({
        text: '{"simplifiedPrompt": "لا يجب استدعاؤه"}',
      }));
      setGenAIClientFactoryForTesting(() => mock.client);

      const { status, data } = await postJson(
        '/api/gemini/simplify',
        createValidV2Request({
          linguisticStrategy: '',
        })
      );

      assertCondition(
        status === 422 && data.error === 'INVALID_LINGUISTIC_STRATEGY',
        `Expected HTTP 422 INVALID_LINGUISTIC_STRATEGY, got ${status}`
      );
      assertCondition(
        mock.stats.callCount === 0,
        'Gemini callCount must be 0 when linguisticStrategy is empty'
      );
    });

    // 12. استمرار عمل العقد القديم (Legacy Adapter for un-updated App.tsx)
    await test('12. استمرار عمل العقد القديم (snake_case) مع إرجاع simplifiedPrompt وscientificRationale وmechanic_used وsource=gemini_verified', async () => {
      const mock = createMockGeminiClient(() => ({
        text: JSON.stringify({
          simplifiedPrompt: 'أَهْلاً يَا صَدِيقِي الهَادِئْ.',
          scientificRationale:
            'تم تطبيق الاختزال المحوري البصري لتقليل الحمل المعرفي السمعي.',
        }),
      }));
      setGenAIClientFactoryForTesting(() => mock.client);

      const legacyPayload = {
        activity_id: 'greeting',
        step_id: 1,
        language_level: 1,
        support_type: 'simplify',
        current_prompt: 'صَبَاحُ الخَيْرِ، يَا أَصْدِقَاءْ.',
        approved_cards_list: ['صباح الخير', 'نلوح باليد'],
        previousPrompts: ['صَبَاحُ الخَيْرِ، يَا أَصْدِقَاءْ.'],
        attemptIndex: 0,
      };

      const { status, data } = await postJson(
        '/api/gemini/simplify',
        legacyPayload
      );

      assertCondition(status === 200, `Expected HTTP 200 for legacy request, got ${status}`);
      assertCondition(
        data.simplifiedPrompt === 'أَهْلاً يَا صَدِيقِي الهَادِئْ.' &&
          typeof data.scientificRationale === 'string' &&
          data.scientificRationale.length > 0 &&
          typeof data.mechanic_used === 'string' &&
          data.source === 'gemini_verified',
        `Legacy response missing expected fields: ${JSON.stringify(data)}`
      );
    });

    // 13. استمرار عمل POST /api/gemini/test-safety
    await test('13. استمرار عمل نقطة النهاية POST /api/gemini/test-safety', async () => {
      const safeCheck = await postJson('/api/gemini/test-safety', {
        sampleText: 'اخْتَرْ بِطَاقَةَ السَّلَامْ.',
      });
      assertCondition(
        safeCheck.status === 200 && safeCheck.data.valid === true,
        'Expected valid=true for safe short Arabic prompt'
      );

      const unsafeCheck = await postJson('/api/gemini/test-safety', {
        sampleText: 'هذا تشخيص مرض توحد.',
      });
      assertCondition(
        unsafeCheck.status === 200 &&
          unsafeCheck.data.valid === false &&
          Array.isArray(unsafeCheck.data.matchedForbiddenWords) &&
          unsafeCheck.data.matchedForbiddenWords.length >= 2,
        'Expected valid=false with matchedForbiddenWords for unsafe prompt'
      );
    });
  } finally {
    setGenAIClientFactoryForTesting(null);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  return { passed, results };
}

const runAll = async () => {
  const summary = await runPhase2BTests();
  for (const line of summary.results) {
    console.log(line);
  }
  console.log(
    `\nALL ${summary.passed} PHASE 2-B CONSTRAINED GEMINI SERVER TESTS PASSED SUCCESSFULLY.`
  );
};

runAll();
