// A widget created in this session, never a URL, HTML fragment or a moving "latest".
const reference = /^([\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12})@([1-9]\d{0,8})$/;

export function parseReference(code: string) {
  const match = reference.exec(code.trim());
  return match ? { widget: match[1]!, version: Number(match[2]) } : undefined;
}
