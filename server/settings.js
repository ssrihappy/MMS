import { isIP } from 'node:net';
import { weatherCities } from '../shared/briefing.js';
import {aiProviders,aiTasks,effortLabels,taskAssignments} from '../shared/ai-tasks.js';
import {mailPollMs} from '../shared/mail-poll.js';
export const defaults = {
  mailMode: 'pop3', webmailUrl: 'https://gw.mailplug.com/mail/inbox',
  mailSelectors: { frame: '', row: '[data-mail-id], [data-message-id], .mail-list-item', link: 'a[href]', subject: '.subject, .mail-subject, [data-subject]', sender: '.sender, .from, [data-sender]', date: 'time, .date', body: '.mail-body, .mail-content, [data-mail-body]', empty: '.mail-empty, [data-mail-empty]' },
  provider: 'strata', model: '', openaiModel: '', strataModel: '', claudeModel: '', geminiModel: '', strataBaseUrl: 'http://localhost:8080/v1',
  pollMinutes: mailPollMs / 60_000, syncDays: 14, maxSyncMessages: 30,
};
export function migrateSettings(store) {
  const old = store.get('settings', 'main');
  if (!store.get('meta', 'browser-oauth-v1')) {
    store.put('settings', { ...old, ...defaults });
    store.put('meta', { id: 'browser-oauth-v1', value: true });
  } else if (old.mailMode !== 'pop3') {
    store.put('settings', { ...old, mailMode: 'pop3', webmailUrl: defaults.webmailUrl });
  }
  const saved=store.get('settings','main');
  if(!saved.aiAssignments || saved.pollMinutes!==defaults.pollMinutes || saved.claudeModel===undefined || saved.geminiModel===undefined)
    store.put('settings',{...defaults,...saved,pollMinutes:defaults.pollMinutes,aiAssignments:taskAssignments(saved)});
}
export function localBaseUrl(value) {
  let url;
  try { url = new URL(value); } catch { throw Error('로컬 서버 주소를 확인해 주세요.'); }
  const host = url.hostname;
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash ||
      !((isIP(host) === 4 && /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)) || host === 'localhost' || host === '[::1]')) {
    throw Error('로컬 AI 주소에는 내부 네트워크 또는 이 PC의 HTTP(S) 주소만 사용할 수 있습니다.');
  }
  return url.href.replace(/\/+$/, '').replace(/\/v1$/, '') + '/v1';
}
export function mailUrl(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || !(/(^|\.)mailplug\.(com|co\.kr)$/.test(url.hostname))) {
    throw Error('HTTPS Mailplug 웹메일 주소를 입력해 주세요.');
  }
  return url.href;
}
export function parseLocalToken(value) {
  if (value == null) return '';
  if (typeof value !== 'string' || value.length > 2000) throw Error('로컬 서버 인증값을 확인해 주세요.');
  return value.trim();
}
export function parseSettings(current, input) {
  const next = { ...current };
  if (input.weatherCity!==undefined) {
    if (input.weatherCity!=='' && (typeof input.weatherCity!=='string' || !Object.hasOwn(weatherCities,input.weatherCity))) throw Error('날씨 지역을 확인해 주세요.');
    next.weatherCity=input.weatherCity;
  }
  if (input.signature!==undefined) {
    if (typeof input.signature!=='string' || input.signature.length>5000) throw Error('고정 문구는 5,000자 이내로 입력해 주세요.');
    next.signature=input.signature.replace(/\r\n?/g,'\n');
  }
  for (const key of ['name', 'openaiModel', 'strataModel','claudeModel','geminiModel']) {
    if (input[key] !== undefined) {
      if (typeof input[key] !== 'string' || input[key].length > 200 || (key === 'name' && !input[key].trim())) throw Error('이름과 모델 설정을 확인해 주세요.');
      next[key] = input[key].trim();
    }
  }
  if (input.provider !== undefined) {
    if (!['openai', 'claude', 'gemini','strata'].includes(input.provider)) throw Error('지원하는 AI 제공자를 선택해 주세요.');
    next.provider = input.provider;
    next.aiAssignments=taskAssignments({provider:input.provider});
  }
  if (input.aiAssignments!==undefined) {
    const entries=input.aiAssignments;
    if (!entries || typeof entries!=='object' || Array.isArray(entries)) throw Error('업무별 모델 선택을 확인해 주세요.');
    next.aiAssignments=taskAssignments(next);
    for (const [task,provider] of Object.entries(entries)) {
      if (!Object.hasOwn(aiTasks,task) || typeof provider!=='string' || !Object.hasOwn(aiProviders,provider) || !next[provider+'Model'])
        throw Error('업무에 사용할 모델을 먼저 선택해 주세요.');
      next.aiAssignments[task]=provider;
    }
  }
  if (input.aiEfforts!==undefined) {
    if (!input.aiEfforts || typeof input.aiEfforts!=='object' || Array.isArray(input.aiEfforts)) throw Error('추론 강도를 확인해 주세요.');
    next.aiEfforts={...next.aiEfforts};
    for (const [provider,effort] of Object.entries(input.aiEfforts)) {
      if (!Object.hasOwn(aiProviders,provider) || typeof effort!=='string' || !Object.hasOwn(effortLabels,effort)) throw Error('추론 강도를 확인해 주세요.');
      next.aiEfforts[provider]=effort;
    }
  }
  if (input.strataBaseUrl !== undefined) next.strataBaseUrl = localBaseUrl(input.strataBaseUrl);
  if (input.webmailUrl !== undefined) next.webmailUrl = mailUrl(input.webmailUrl);
  for (const [key, min, max] of [['syncDays', 1, 180], ['maxSyncMessages', 1, 200], ['replyHours', 1, 720], ['quietStart', 0, 23], ['quietEnd', 0, 23]]) {
    if (input[key] !== undefined) {
      const n = Number(input[key]);
      if (!Number.isInteger(n) || n < min || n > max) throw Error(`${key} 설정 범위를 확인해 주세요.`);
      next[key] = n;
    }
  }
  if (input.mailSelectors !== undefined) {
    next.mailSelectors = { ...current.mailSelectors };
    for (const key of Object.keys(defaults.mailSelectors)) {
      if (typeof input.mailSelectors[key] !== 'string' || input.mailSelectors[key].length > 500) throw Error('메일 화면 선택자를 확인해 주세요.');
      next.mailSelectors[key] = input.mailSelectors[key].trim();
    }
    for (const key of ['row', 'link', 'subject', 'sender', 'body']) if (!next.mailSelectors[key]) throw Error('목록, 링크, 제목, 발신자, 본문 선택자가 필요합니다.');
  }
  next.mailMode = 'pop3';
  next.model = next[next.provider + 'Model'] || '';
  return next;
}
