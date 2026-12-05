/**
 * 采集站给的简介经常是半截 HTML：`&nbsp;`、`<br>`、`<p>`、`&amp;` 混着来，
 * 直接上屏就会出现字面量 `&nbsp;` 这种乱码。这里统一洗成纯文本。
 */

const NAMED: Record<string, string> = {
  nbsp: ' ',
  ensp: ' ',
  emsp: ' ',
  thinsp: ' ',
  ldquo: '“',
  rdquo: '”',
  lsquo: '‘',
  rsquo: '’',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  hellip: '…',
  mdash: '—',
  ndash: '–',
  middot: '·',
  bull: '•',
  times: '×',
  divide: '÷',
  deg: '°',
  copy: '©',
  reg: '®',
  trade: '™',
  laquo: '«',
  raquo: '»',
  iexcl: '¡',
  iquest: '¿',
  euro: '€',
  pound: '£',
  yen: '¥',
  sect: '§',
  para: '¶',
  dagger: '†',
  permil: '‰'
}

function decodeEntities(input: string): string {
  return input.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]{1,9});/g, (whole, body: string) => {
    if (body[0] === '#') {
      const code =
        body[1] === 'x' || body[1] === 'X'
          ? Number.parseInt(body.slice(2), 16)
          : Number.parseInt(body.slice(1), 10)
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return whole
      try {
        return String.fromCodePoint(code)
      } catch {
        return whole
      }
    }
    const hit = NAMED[body.toLowerCase()]
    return hit ?? whole
  })
}

/** 简介 / 描述类字段统一走这里：先把换行标签转成换行，再去标签、解实体、收空格 */
export function plainText(input: string | undefined | null): string {
  if (!input) return ''
  let out = String(input)
  out = out.replace(/<br\s*\/?>/gi, '\n')
  out = out.replace(/<\/(p|div|li|h\d)>/gi, '\n')
  out = out.replace(/<[^>]*>/g, '')
  out = decodeEntities(out)
  // 实体解码后可能又冒出标签（&lt;p&gt;），再清一遍
  out = out.replace(/<[^>]*>/g, '')
  out = out.replace(/\r\n?/g, '\n')
  out = out.replace(/[\u00a0\u3000]/g, ' ')
  out = out.replace(/[ \t]+/g, ' ')
  out = out.replace(/\n{3,}/g, '\n\n')
  return out
    .split('\n')
    .map((line) => line.trim())
    .join('\n')
    .trim()
}
/**
 * 片名的归一化键：全角转半角、统一小写、去掉空格与标点。
 * 用来判断「这几个站上的是不是同一部剧」，以及「这部我是不是看过」。
 */
export function normalizeName(name: string): string {
  const key = name
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]/gu, '')
  return key || name.trim().toLowerCase()
}
