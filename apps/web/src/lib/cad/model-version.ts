/** Короткий ключ версии того, что стоит на экране: по нему снимок модели не отправляется дважды. */
export const modelVersion = (kind: 'ar' | 'kr' | 'site', data: unknown): string => {
  const text = JSON.stringify(data);
  // FNV-1a: совпадение разных моделей здесь грозит лишь несвежей картинкой.
  let hash = 0x811c9dc5;
  for (let at = 0; at < text.length; at += 1) {
    hash = Math.imul(hash ^ text.charCodeAt(at), 0x01000193) >>> 0;
  }
  return `${kind}:${text.length}:${hash.toString(16)}`;
};
