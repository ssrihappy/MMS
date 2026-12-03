export function appPassword(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 1024 || /[\r\n\0]/.test(value))
    throw Error('메일 계정의 앱 비밀번호를 입력해 주세요.');
  return value.trim();
}
