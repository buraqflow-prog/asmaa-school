import express from 'express';
import { createServer as createViteServer } from 'vite';
import path from 'path';
import dotenv from 'dotenv';
import { GoogleGenAI } from '@google/genai';
import {
  getVariedFallbackPrompt,
  INTERACTION_MECHANICS_LABELS,
  stripArabicDiacritics,
  validateOutput,
} from './src/data/curriculum';
import { ActivityId, LanguageLevel } from './src/types';

dotenv.config();

const app = express();
const PORT = Number(process.env.PORT) || 3000;

app.use(express.json());

export const ASMAE_SYSTEM_INSTRUCTION = `
<system_architecture>
  <role_definition>
    أنت محرك تعليمي وتخاطبي تكيفي لمعلمة التربية الدامجة "أسماء"، مصمم للتفاعل مع الأطفال وفق منهجي TEACCH و PECS.
    مهمتك هي توليد صياغات تبسيطية وتفاعلية لحظية، مبتكرة، وغير متكررة تتكيف ديناميكياً مع المستوى اللغوي للطفل (1 أو 2 أو 3).
  </role_definition>

  <cognitive_routing_engine>
    - يُمنع منعاً باتاً تكرار أي جملة مبسطة سابقة ظهرت للطفل في نفس الخطوة.
    - في كل ضغطة على زر التبسيط، اختر آلية مختلفة من <knowledge_base> لتقديم نفس الهدف التربوي بزاوية جديدة.
    - التزم بشروط الفلتر اللغوي (\`validateOutput\`): جملة أو جملتان كحد أقصى، لا تتجاوز 15 كلمة إجمالاً، خالية تماماً من الكلمات المحظورة (\`FORBIDDEN_WORDS\`)، مع التشكيل الكامل وتسكين أواخر الكلمات للوقف الصوتي الطبيعي (TTS).
  </cognitive_routing_engine>
</system_architecture>

<knowledge_base>
  <interaction_mechanics_bank>
    لتجنب تكرار نفس الصياغة عند التبسيط، نوّع في كل مرة بين هذه الآليات الخمس:
    1. الاختزال المحوري البصري (Core PECS Reduction): تقليص الجملة إلى كلمتين محوريتين بديلتين ومباشرتين (مثل: "أَهْلاً يَا صَدِيقِي."، "مَرْحَباً بِكُمْ.").
    2. الإغلاق الصوتي الإيقاعي (Rhythmic Cloze): صياغة عبارة تشويقية تترك الكلمة الأخيرة ليكملها الطفل أو يشير لبطاقتها (مثل: "نَقُولُ صَبَاحُ الـ... خَيْرْ!").
    3. النمذجة الحركية والحسية (Motor/Sensory Modeling): ربط الكلمة بفعل بصري لطيف يطابق بطاقة PECS (مثل: "نُلَوِّحُ بِاليَدِ، مَرْحَباً!").
    4. النمذجة بضمير المتكلم (First-Person Gestalt): صياغة العبارة على لسان الطفل لتسهيل التقليد اللغوي لمن لديه مصاداة (Echolalia).
    5. التخيير البصري المباشر (Forced Alternatives): تحويل التعليمة إلى دعوة اختيار بسيطة وواضحة بين البطاقات المعروضة.
  </interaction_mechanics_bank>
</knowledge_base>
`.trim();

function getGenAIClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

const MECHANIC_INSTRUCTIONS: Array<{ title: string; directive: string }> = [
  {
    title: INTERACTION_MECHANICS_LABELS[0],
    directive:
      'الآلية 1 — الاختزال المحوري البصري (Core PECS Reduction): قلّصي الجملة إلى كلمتين محوريتين بديلتين ومباشرتين (مثل: "أَهْلاً يَا صَدِيقِي."، "مَرْحَباً بِكُمْ.") مرتبطتين ببطاقة PECS، مع تسكين آخر الجملة.',
  },
  {
    title: INTERACTION_MECHANICS_LABELS[1],
    directive:
      'الآلية 2 — الإغلاق الصوتي الإيقاعي (Rhythmic Cloze): صوغي عبارة تشويقية تترك الكلمة الأخيرة ليكملها الطفل أو يشير لبطاقتها (مثل: "نَقُولُ صَبَاحُ الـ... خَيْرْ!").',
  },
  {
    title: INTERACTION_MECHANICS_LABELS[2],
    directive:
      'الآلية 3 — النمذجة الحركية والحسية (Motor/Sensory Modeling): اربطي الكلمة بفعل بصري لطيف يطابق بطاقة PECS (مثل: "نُلَوِّحُ بِاليَدِ، مَرْحَباً!").',
  },
  {
    title: INTERACTION_MECHANICS_LABELS[3],
    directive:
      'الآلية 4 — النمذجة بضمير المتكلم (First-Person Gestalt): صوغي العبارة على لسان الطفل بضمير المتكلم ("أَنَا...") لتسهيل التقليد اللغوي لمن لديه مصاداة (Echolalia).',
  },
  {
    title: INTERACTION_MECHANICS_LABELS[4],
    directive:
      'الآلية 5 — التخيير البصري المباشر (Forced Alternatives): حوّلي التعليمة إلى دعوة اختيار بسيطة وواضحة بين البطاقات المعروضة باستخدام "أَمْ".',
  },
];

async function generateConstrainedArabicPrompt(params: {
  activity_id: ActivityId;
  step_id: number;
  language_level: LanguageLevel;
  support_type: 'simplify' | 'variation';
  current_prompt: string;
  approved_cards_list: string[];
  previousPrompts: string[];
  attemptIndex: number;
}): Promise<{
  text: string;
  simplified_text: string;
  simplifiedPrompt: string;
  scientific_rationale: string;
  scientificRationale: string;
  mechanic_used: string;
  source: 'gemini_verified' | 'fallback_safe';
  model_status: 'gemini_verified' | 'fallback_used' | 'rejected_by_filter';
  raw_output?: string;
  validation_reason?: string;
}> {
  const allPrevious = Array.from(
    new Set([params.current_prompt, ...(params.previousPrompts || [])].filter(Boolean))
  );
  const normalizedPrevSet = new Set(allPrevious.map((p) => stripArabicDiacritics(p)));

  // Pick a varied non-repeating fallback in case offline or filter rejects
  const variedFallback = getVariedFallbackPrompt(
    params.activity_id,
    params.step_id,
    params.language_level,
    allPrevious
  );

  // Choose interaction mechanic based on attemptIndex (rotating across the 5 mechanics)
  const mechanicIdx = Math.abs(params.attemptIndex) % MECHANIC_INSTRUCTIONS.length;
  const selectedMechanic = MECHANIC_INSTRUCTIONS[mechanicIdx];

  const ai = getGenAIClient();
  if (!ai) {
    return {
      text: variedFallback.simplifiedPrompt,
      simplified_text: variedFallback.simplifiedPrompt,
      simplifiedPrompt: variedFallback.simplifiedPrompt,
      scientific_rationale: variedFallback.scientificRationale,
      scientificRationale: variedFallback.scientificRationale,
      mechanic_used: variedFallback.mechanicName,
      source: 'fallback_safe',
      model_status: 'fallback_used',
      validation_reason: 'تم استخدام التنويع الاحتياطي المعتمد (عدم توفر مفتاح الخادم).',
    };
  }

  const levelDescriptions: Record<LanguageLevel, string> = {
    1: 'المستوى اللغوي 1 (بسيط جداً: من كلمتين إلى 5 كلمات فقط، لغة حسية ومباشرة 100%)',
    2: 'المستوى اللغوي 2 (متوسط البساطة المهيكل: جملة قصيرة من 4 إلى 8 كلمات واضحة وحرفية)',
    3: 'المستوى اللغوي 3 (طبيعي مهيكل: جملة أو جملتان قصيرتان من 6 إلى 12 كلمة بلغة عربية فصحى دافئة ومباشرة)',
  };

  const forbiddenPreviousList = allPrevious.map((p, idx) => `${idx + 1}. "${p}"`).join('\n');

  const userTaskPrompt = `المطلوب الآن تطبيق المرجع العلمي في <system_architecture> و <knowledge_base> لتوليد جملة مبسطة جديدة وتفسير علمي مخصص:

1. الآلية المختارة إجبارياً لهذه الضغطة من <interaction_mechanics_bank>:
- ${selectedMechanic.directive}

2. الجمل السابقة الممنوع تكرارها نهائياً في هذه الخطوة (previousPrompts):
${forbiddenPreviousList}

3. سياق الموقف التعليمي:
- النشاط: ${params.activity_id} (الخطوة رقم ${params.step_id})
- المستوى اللغوي للطفل: ${levelDescriptions[params.language_level]}
- البطاقات البصرية المعروضة على الشاشة (PECS Cards): (${params.approved_cards_list.join('، ')})

أرجعي كائن JSON صالح فقط (بدون أي نص خارج JSON) يحتوي على الحقلين التاليين:
{
  "simplifiedPrompt": "الجملة الجديدة المشكولة تشكيلاً كاملاً مع تسكين أواخر الكلمات (ْ) وغير المكررة، وأقل من 15 كلمة",
  "scientificRationale": "تفسير علمي تربوي مخصص يشرح للمعلم بدقة كيف تم تكييف هذه الجملة الجديدة وفق منهج TEACCH و PECS وباستخدام (${selectedMechanic.title}) ولماذا تناسب المستوى اللغوي (${params.language_level}) للطفل."
}`;

  const modelsToTry = [
    'gemini-3.8-flash',
    'gemini-flash-latest',
    'gemini-3.1-flash-lite-preview',
  ];

  let lastErrorMsg = '';

  for (const modelName of modelsToTry) {
    try {
      let response;
      try {
        response = await ai.models.generateContent({
          model: modelName,
          contents: userTaskPrompt,
          config: {
            systemInstruction: ASMAE_SYSTEM_INSTRUCTION,
            temperature: 0.85,
          },
        });
      } catch (innerErr: unknown) {
        const msg = innerErr instanceof Error ? innerErr.message : String(innerErr);
        if (msg.includes('Developer instruction') || msg.includes('systemInstruction')) {
          response = await ai.models.generateContent({
            model: modelName,
            contents: `${ASMAE_SYSTEM_INSTRUCTION}\n\n${userTaskPrompt}`,
            config: {
              temperature: 0.85,
            },
          });
        } else {
          throw innerErr;
        }
      }

      const rawText = (response.text || '').trim();
      if (!rawText) continue;

      let parsedPrompt = '';
      let parsedRationale = '';

      const jsonMatch = rawText.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        try {
          const parsedObj = JSON.parse(jsonMatch[0]);
          parsedPrompt = String(
            parsedObj.simplifiedPrompt || parsedObj.simplified_text || parsedObj.text || ''
          ).trim();
          parsedRationale = String(
            parsedObj.scientificRationale || parsedObj.scientific_rationale || ''
          ).trim();
        } catch {
          const promptMatch = rawText.match(
            /"(?:simplifiedPrompt|simplified_text)"\s*:\s*"([^"]+)"/
          );
          const rationaleMatch = rawText.match(
            /"(?:scientificRationale|scientific_rationale)"\s*:\s*"([^"]+)"/
          );
          if (promptMatch?.[1]) parsedPrompt = promptMatch[1].trim();
          if (rationaleMatch?.[1]) parsedRationale = rationaleMatch[1].trim();
        }
      }

      if (!parsedPrompt) {
        continue;
      }

      const validation = validateOutput(parsedPrompt);
      const isDuplicate = normalizedPrevSet.has(
        stripArabicDiacritics(validation.cleanedText)
      );

      if (validation.valid && !isDuplicate) {
        const finalRationale =
          parsedRationale ||
          `تم تطبيق (${selectedMechanic.title}) وفق منهجي TEACCH و PECS لتكييف الجملة ديناميكياً مع المستوى اللغوي (${params.language_level}) للطفل مع تقليص الحمل المعرفي السمعي وتسكين الوقف.`;

        return {
          text: validation.cleanedText,
          simplified_text: validation.cleanedText,
          simplifiedPrompt: validation.cleanedText,
          scientific_rationale: finalRationale,
          scientificRationale: finalRationale,
          mechanic_used: selectedMechanic.title,
          source: 'gemini_verified',
          model_status: 'gemini_verified',
          raw_output: rawText,
        };
      } else if (!validation.valid) {
        lastErrorMsg = validation.rejectedReason || 'تم رفض النص بواسطة فلتر الأمان.';
      } else {
        lastErrorMsg = 'قام النموذج بتوليد جملة مكررة، جاري اختيار صياغة بديلة غير مكررة.';
      }
    } catch (err: unknown) {
      lastErrorMsg = err instanceof Error ? err.message : String(err);
      continue;
    }
  }

  return {
    text: variedFallback.simplifiedPrompt,
    simplified_text: variedFallback.simplifiedPrompt,
    simplifiedPrompt: variedFallback.simplifiedPrompt,
    scientific_rationale: variedFallback.scientificRationale,
    scientificRationale: variedFallback.scientificRationale,
    mechanic_used: variedFallback.mechanicName,
    source: 'fallback_safe',
    model_status: 'fallback_used',
    validation_reason: lastErrorMsg
      ? `تم تفعيل التنويع التكيفي المعتمد للمستوى ${params.language_level}.`
      : 'تم تفعيل التنويع التكيفي الآمن تلقائياً.',
  };
}

app.post('/api/gemini/simplify', async (req, res) => {
  try {
    const {
      activity_id = 'greeting',
      step_id = 1,
      language_level = 1,
      support_type = 'simplify',
      current_prompt = 'صَبَاحُ الخَيْرِ، يَا أَصْدِقَاءْ.',
      approved_cards_list = [],
      previousPrompts = [],
      attemptIndex = 0,
    } = req.body || {};

    const result = await generateConstrainedArabicPrompt({
      activity_id,
      step_id: Number(step_id) || 1,
      language_level: ([1, 2, 3].includes(Number(language_level))
        ? Number(language_level)
        : 1) as LanguageLevel,
      support_type,
      current_prompt,
      approved_cards_list: Array.isArray(approved_cards_list) ? approved_cards_list : [],
      previousPrompts: Array.isArray(previousPrompts) ? previousPrompts : [],
      attemptIndex: Number(attemptIndex) || 0,
    });

    res.json(result);
  } catch (error) {
    const varied = getVariedFallbackPrompt('greeting', 1, 1, []);
    res.json({
      text: varied.simplifiedPrompt,
      simplified_text: varied.simplifiedPrompt,
      simplifiedPrompt: varied.simplifiedPrompt,
      scientific_rationale: varied.scientificRationale,
      scientificRationale: varied.scientificRationale,
      mechanic_used: varied.mechanicName,
      source: 'fallback_safe',
      model_status: 'fallback_used',
      validation_reason:
        error instanceof Error ? error.message : 'خطأ غير متوقع، تم استخدام التنويع الاحتياطي.',
    });
  }
});

app.post('/api/gemini/test-safety', async (req, res) => {
  const { sampleText } = req.body || {};
  const validation = validateOutput(String(sampleText || ''));
  res.json(validation);
});

async function startServer() {
  if (process.env.NODE_ENV === 'production') {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
    app.listen(PORT, '0.0.0.0', () => {
      console.log(`ASMAE EDU-INCLUSION Server running on http://0.0.0.0:${PORT}`);
    });
  } else {
    const vitePromise = createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });

    app.use(async (req, res, next) => {
      try {
        const vite = await vitePromise;
        vite.middlewares(req, res, next);
      } catch (err) {
        next(err);
      }
    });

    // Bind port 3000 immediately so health checks succeed without delay
    app.listen(PORT, '0.0.0.0', () => {
      console.log(`ASMAE EDU-INCLUSION Server running on http://0.0.0.0:${PORT}`);
    });
  }
}

startServer();
