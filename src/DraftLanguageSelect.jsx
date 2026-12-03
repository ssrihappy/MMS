import React from 'react';
import { translationLanguages } from '../shared/draft-languages.js';

export default function DraftLanguageSelect({value,onChange,disabled,placeholder}) {
  return <select className="button" aria-label="번역 언어" value={value} disabled={disabled}
    onChange={event=>onChange(event.target.value)}>
    <option value="">{placeholder}</option>
    {Object.entries(translationLanguages).map(([code,label])=><option key={code} value={code}>{label}</option>)}
  </select>;
}
