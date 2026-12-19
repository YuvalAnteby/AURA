import { createInstance } from 'i18next';
import { initReactI18next } from 'react-i18next';
import en from './en.json';
import he from './he.json';

const language = localStorage.getItem('aura.language') === 'he' ? 'he' : 'en';
const i18n = createInstance();

i18n.on('languageChanged', (lng) => {
  document.documentElement.lang = lng;
  document.documentElement.dir = i18n.dir(lng);
  localStorage.setItem('aura.language', lng);
});

void i18n.use(initReactI18next).init({
  lng: language,
  fallbackLng: 'en',
  supportedLngs: ['en', 'he'],
  resources: { en: { translation: en }, he: { translation: he satisfies typeof en } },
  interpolation: { escapeValue: false },
  initAsync: false,
});

export default i18n;
