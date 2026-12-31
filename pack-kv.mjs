export class KvParseError extends Error {
  constructor(message) {
    super(message);
    this.name = 'KvParseError';
  }
}

function tokenize(text) {
  const tokens = [];
  let i = 0;
  const n = text.length;
  if (text.charCodeAt(0) === 0xfeff) i = 1;
  while (i < n) {
    const c = text[i];
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (c === '/' && text[i + 1] === '/') {
      while (i < n && text[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && text[i + 1] === '*') {
      i += 2;
      while (i < n && !(text[i] === '*' && text[i + 1] === '/')) i++;
      if (i >= n) throw new KvParseError('Unterminated block comment');
      i += 2;
      continue;
    }
    if (c === '{' || c === '}') {
      tokens.push({ t: c });
      i++;
      continue;
    }
    if (c === '[') {
      let j = i + 1;
      while (j < n && text[j] !== ']') j++;
      if (j >= n) throw new KvParseError('Unterminated condition');
      tokens.push({ t: 'cond', v: text.slice(i, j + 1) });
      i = j + 1;
      continue;
    }
    if (c === '"') {
      let j = i + 1;
      let out = '';
      let closed = false;
      while (j < n) {
        const ch = text[j];
        if (ch === '\\') {
          if (j + 1 >= n) break;
          const nx = text[j + 1];
          if (nx === '"' || nx === '\\') out += nx;
          else if (nx === 'n') out += '\n';
          else if (nx === 't') out += '\t';
          else out += nx;
          j += 2;
          continue;
        }
        if (ch === '"') {
          closed = true;
          j++;
          break;
        }
        out += ch;
        j++;
      }
      if (!closed) throw new KvParseError('Unterminated quoted string');
      tokens.push({ t: 'str', v: out });
      i = j;
      continue;
    }
    let j = i;
    while (j < n && !/[\s{}"\[\]]/.test(text[j])) j++;
    if (j === i) throw new KvParseError(`Unexpected character ${JSON.stringify(c)} at ${i}`);
    tokens.push({ t: 'word', v: text.slice(i, j) });
    i = j;
  }
  return tokens;
}

export function parseKv(text) {
  const tokens = tokenize(String(text ?? ''));
  let pos = 0;

  function parseEntries(expectClose) {
    const entries = [];
    while (pos < tokens.length) {
      const tok = tokens[pos];
      if (tok.t === '}') {
        if (!expectClose) throw new KvParseError('Unexpected }');
        pos++;
        return entries;
      }
      if (tok.t !== 'str' && tok.t !== 'word') {
        throw new KvParseError(`Expected key or block name, got ${tok.t}`);
      }
      if (tok.t === 'word' && tok.v.toLowerCase() === '#base') {
        pos++;
        const p = tokens[pos];
        if (!p || (p.t !== 'str' && p.t !== 'word')) throw new KvParseError('#base requires a path');
        entries.push({ type: 'base', path: p.v });
        pos++;
        continue;
      }
      const name = tok.v;
      pos++;
      let condition = null;
      if (tokens[pos]?.t === 'cond') {
        condition = tokens[pos].v;
        pos++;
      }
      if (tokens[pos]?.t === '{') {
        pos++;
        const children = parseEntries(true);
        entries.push({ type: 'block', name, condition, entries: children });
        continue;
      }
      if (tokens[pos]?.t === 'str' || tokens[pos]?.t === 'word') {
        const value = tokens[pos].v;
        pos++;
        let valueCondition = null;
        if (tokens[pos]?.t === 'cond') {
          valueCondition = tokens[pos].v;
          pos++;
        }
        entries.push({ type: 'pair', key: name, value, condition: valueCondition });
        continue;
      }
      throw new KvParseError(`Expected value or { after key ${JSON.stringify(name)}`);
    }
    if (expectClose) throw new KvParseError('Unexpected end of input; missing }');
    return entries;
  }

  return { type: 'root', entries: parseEntries(false) };
}

function esc(s) {
  return String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function serializeEntry(entry, depth, lines) {
  const ind = '\t'.repeat(depth);
  if (entry.type === 'base') {
    lines.push(`${ind}#base "${esc(entry.path)}"`);
    return;
  }
  if (entry.type === 'pair') {
    const cond = entry.condition ? `\t${entry.condition}` : '';
    lines.push(`${ind}"${esc(entry.key)}"\t\t"${esc(entry.value)}"${cond}`);
    return;
  }
  const cond = entry.condition ? ` ${entry.condition}` : '';
  lines.push(`${ind}"${esc(entry.name)}"${cond}`);
  lines.push(`${ind}{`);
  for (const child of entry.entries) serializeEntry(child, depth + 1, lines);
  lines.push(`${ind}}`);
}

export function serializeKv(root) {
  const lines = [];
  for (const entry of root.entries) serializeEntry(entry, 0, lines);
  return lines.join('\n') + (lines.length ? '\n' : '');
}

function entriesOf(node) {
  return node?.type === 'root' || node?.type === 'block' ? node.entries : [];
}

export function findBlock(node, name) {
  const direct = entriesOf(node).find((e) => e.type === 'block' && e.name === name);
  if (direct) return direct;
  for (const entry of entriesOf(node)) {
    if (entry.type !== 'block') continue;
    const found = findBlock(entry, name);
    if (found) return found;
  }
  return undefined;
}

export function findAllBlocks(node, name) {
  return entriesOf(node).filter((e) => e.type === 'block' && e.name === name);
}

export function childBlocks(node) {
  return entriesOf(node).filter((e) => e.type === 'block');
}

export function getPair(block, key, condition) {
  const pairs = entriesOf(block).filter((e) => e.type === 'pair' && e.key === key);
  if (condition === undefined) {
    const plain = pairs.find((p) => p.condition == null);
    return (plain ?? pairs[0])?.value;
  }
  const want = condition ?? null;
  return pairs.find((p) => (p.condition ?? null) === want)?.value;
}

export function setPair(block, key, value, condition = null) {
  const want = condition ?? null;
  const pair = entriesOf(block).find(
    (e) => e.type === 'pair' && e.key === key && (e.condition ?? null) === want,
  );
  if (pair) {
    pair.value = String(value);
    return pair;
  }
  const created = { type: 'pair', key, value: String(value), condition: want };
  block.entries.push(created);
  return created;
}

export function removePair(block, key, condition) {
  const entries = entriesOf(block);
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (e.type !== 'pair' || e.key !== key) continue;
    if (condition === undefined) {
      entries.splice(i, 1);
    } else if ((e.condition ?? null) === (condition ?? null)) {
      entries.splice(i, 1);
    }
  }
}
