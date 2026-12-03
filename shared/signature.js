export const defaultSignature='감사합니다.\n\n{계정이름} 드림';

export function renderSignature(template,name) {
  return (template ?? defaultSignature).replaceAll('{계정이름}',()=>name).replace(/\r\n?/g,'\n').trim();
}
