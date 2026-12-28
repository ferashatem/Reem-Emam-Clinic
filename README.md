# ريم غلو هاوس — موقع ونظام إدارة العيادة

موقع عام للحجز + لوحة تحكم للعيادة. React + TypeScript + Vite + Firebase.

- شرح النظام وطريقة شغله: [ARCHITECTURE/CLINIC_OPERATIONS.md](ARCHITECTURE/CLINIC_OPERATIONS.md)
- دليل الاستخدام للعيادة: [public/guide.pdf](public/guide.pdf) — الكلام والصور في `docs/guide/`، وبيتبني بـ `node docs/guide/build.mjs`. بيفتح من غير تسجيل دخول، فما يتحطش فيه بيانات حقيقية.
- باقي ملفات `ARCHITECTURE/` بتوصف نسخة قديمة (Next.js) ومش مرجع للكود الحالي.

## التشغيل على جهازك

> ⚠️ `npm run dev` بيشتغل على **قاعدة بيانات العيادة الحقيقية**. للتجربة استخدمي الطريقة المحلية دي.

محتاج Node 22+ و Java 21+ و Firebase CLI.

```bash
npm install
npm run emulators     # نافذة أولى: قاعدة بيانات وتخزين وهميين على الجهاز
npm run seed:local    # مرة واحدة: داتا تجربة
npm run dev:local     # نافذة تانية: الموقع
```

حسابات التجربة (محلية بس، الباسورد `local-1234`): `owner@local.test`، `doctor@local.test`، `desk@local.test`.

## الفحوصات

| الأمر | بيفحص إيه |
|---|---|
| `npm run typecheck` / `npm run lint` | الكود نفسه |
| `npm test` | الحسابات والـ validation |
| `npm run test:emulator` | الفلوس والحجز والصلاحيات على قاعدة وهمية (بيشغّلها لوحده) |
| `npm run test:live` | نفس اللي فوق لو `npm run emulators` شغال |

## النشر

الكود والقواعد **لازم ينزلوا مع بعض**: النسخة الجديدة بتكتب حقول القواعد القديمة ما تعرفهاش، والعكس.

```bash
npm run build
firebase deploy --only firestore:rules,storage,hosting --project reem-emam
```

قبلها: نسخة احتياطية من Firestore، والنشر في وقت العيادة فيه قافلة.
قواعد التخزين بتقرا صلاحية المستخدم من Firestore، فأول نشر ممكن يطلب الموافقة على إذن الربط بينهم.

بعدها من «الإعدادات»: تليفون العيادة وعنوانها، لينك تقييم جوجل، أسماء الشركاء لكل فرع، وأيام الإجازة.
