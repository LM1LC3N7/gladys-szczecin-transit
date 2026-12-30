// -----------------------------------------------------------------------------
// The texts of the operator (alerts, stop messages) as one bounded line of
// plain text: they are written in HTML ("&#34;", "&nbsp;"), of any length.
// -----------------------------------------------------------------------------

/** The longest text read before tidying: the message is cut at 500 anyway. */
const MAX_TEXT = 20_000;

/** The longest message published. */
export const MAX_MESSAGE = 500;

const ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  bdquo: '„',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  hellip: '…',
};

/**
 * The character of an HTML entity, named or numeric (`&#8217;`, `&#x2019;`);
 * an unknown one is kept as written.
 * @param {string} entity
 * @param {string} name
 */
function readEntity(entity, name) {
  const numeric = /^#(x[0-9a-f]+|\d+)$/i.exec(name);
  if (numeric) {
    const code =
      numeric[1][0].toLowerCase() === 'x' ? parseInt(numeric[1].slice(1), 16) : Number(numeric[1]);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity;
  }
  return ENTITIES[name.toLowerCase()] ?? entity;
}

/**
 * A text read as one line of plain text: tags dropped, entities read, blank
 * runs and control characters folded.
 * @param {unknown} text
 */
export function flattenText(text) {
  return String(text ?? '')
    .slice(0, MAX_TEXT)
    .replace(/<\/?(p|li|ul|ol|div|br|h\d)\b[^<>]*>/gi, ' ')
    .replace(/<[^<>]*>/g, '')
    .replace(/&(#?\w+);/g, readEntity)
    .replace(/[\s\p{Cc}]+/gu, ' ')
    .trim();
}

/**
 * A message cut cleanly at a word within the limit, with an ellipsis.
 * @param {string} text
 */
export function boundMessage(text) {
  if (text.length <= MAX_MESSAGE) return text;
  const cut = text.slice(0, MAX_MESSAGE - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > MAX_MESSAGE / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}
