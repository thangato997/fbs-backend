import fs from 'node:fs';
import path from 'node:path';
import i18next from 'i18next';
import * as i18nextMiddleware from 'i18next-http-middleware';

function loadLocale(lang: 'vi' | 'en'): Record<string, unknown> {
  const candidates = [
    path.resolve(process.cwd(), 'src', 'locales', `${lang}.json`),
    path.resolve(import.meta.dirname, '..', 'locales', `${lang}.json`),
  ];

  for (const filePath of candidates) {
    if (fs.existsSync(filePath)) {
      return JSON.parse(fs.readFileSync(filePath, 'utf8')) as Record<string, unknown>;
    }
  }

  return {};
}

export async function initI18n(): Promise<typeof i18next> {
  if (!i18next.isInitialized) {
    await i18next.use(i18nextMiddleware.LanguageDetector).init({
      resources: {
        vi: { translation: loadLocale('vi') },
        en: { translation: loadLocale('en') },
      },
      fallbackLng: 'vi',
      supportedLngs: ['vi', 'en'],
      load: 'languageOnly',
      detection: {
        order: ['header'],
        lookupHeader: 'accept-language',
      },
      interpolation: {
        escapeValue: false,
      },
    });
  }

  return i18next;
}

await initI18n();

export const i18nMiddleware = i18nextMiddleware.handle(i18next);
export { i18next };
