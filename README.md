# Minecraft Paper 26.2 — بوابة التشغيل

واجهة ويب عربية لتشغيل وإيقاف سيرفر ماينكرافت (`kiliopbdalrhman-coder/minecraft-paper-26.2`) على GitHub Codespaces، مع مؤقت إقلاع، نسخ الـ IP بضغطة زر، وعرض عدد اللاعبين أونلاين.

- **لا يتم تخزين أي Token أو مفتاح سري داخل هذا المستودع.**
- للتحكم الفوري وحدك: افتح الموقع ← **الإعدادات** ← **وضع المالك (Token)** ← ضع Fine-grained Token بصلاحية `Codespaces: Read and write` (يُحفظ في `localStorage` داخل متصفحك فقط).
- لمشاركة الموقع مع اللاعبين بأمان: انشر `worker.js` على Cloudflare Workers (مجاني)، أضف `GITHUB_TOKEN` كـ Secret، ثم اربط رابط الـ Worker من **وضع الزوار (Worker)**.
