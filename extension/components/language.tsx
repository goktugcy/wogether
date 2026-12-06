import { useEffect, useSyncExternalStore } from 'react';
import {
  chooseLanguage, currentLanguage, detectedLanguage, languageChoice, languageNames, loadLanguage, subscribeLanguage,
  translate as t, type LanguageChoice,
} from '../i18n';

export function useLanguage() {
  useEffect(() => { void loadLanguage(); }, []);
  return useSyncExternalStore(subscribeLanguage, currentLanguage);
}

export function usePageLanguage() {
  const language = useLanguage();
  useEffect(() => { document.documentElement.lang = language; }, [language]);
}

export function LanguagePicker() {
  const choice = useSyncExternalStore(subscribeLanguage, languageChoice);
  return <label>{t('language')}
    <select value={choice} onChange={event => void chooseLanguage(event.currentTarget.value as LanguageChoice)}>
      <option value="auto">{t('languageAuto', { language: languageNames[detectedLanguage()] })}</option>
      {Object.entries(languageNames).map(([code, name]) => <option key={code} value={code} lang={code}>{name}</option>)}
    </select>
  </label>;
}
