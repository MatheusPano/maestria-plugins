'use strict';
// A small reader of ui/panel.rfwtxt for the layout test: parses the library, expands a widget with its data into plain
// core widgets, and estimates the narrowest width each one can take. The estimate follows the Maestria rfw layout:
// a text outside Expanded/Flexible in a Row keeps its one-line width; a text in a Column or a Wrap, or flexed, wraps (a
// word wider than the line breaks between letters) or ellipsizes; a Wrap is as narrow as its widest child. Letters are
// 0.55 em wide, a little over the 0.49 em the Maestria gpui layout measured for this panel.

const EM = 0.55;

function tokenize(src) {
  const out = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) i++;
    else if (src.startsWith('//', i)) i = src.indexOf('\n', i) === -1 ? src.length : src.indexOf('\n', i);
    else if (src.startsWith('...', i)) {
      out.push({ t: 'spread' });
      i += 3;
    } else if (c === '"') {
      let j = i + 1;
      let s = '';
      while (src[j] !== '"') {
        if (src[j] === '\\') j++;
        s += src[j++];
      }
      out.push({ t: 'str', v: s });
      i = j + 1;
    } else if (/[-0-9]/.test(c)) {
      const m = src.slice(i).match(/^-?(0x[0-9a-fA-F]+|\d+(\.\d+)?)/);
      out.push({ t: 'num', v: Number(m[0]) });
      i += m[0].length;
    } else if (/[A-Za-z_]/.test(c)) {
      const m = src.slice(i).match(/^[A-Za-z_][\w]*(\.[A-Za-z_][\w]*)*/);
      out.push({ t: 'id', v: m[0] });
      i += m[0].length;
    } else {
      out.push({ t: 'p', v: c });
      i++;
    }
  }
  return out;
}

/** The widgets of [src] by name: each an AST of calls, switches, lists, maps, refs and literals. */
function parse(src) {
  const toks = tokenize(src);
  let k = 0;
  const peek = () => toks[k];
  const eat = (v) => {
    const t = toks[k++];
    if (v !== undefined && t.v !== v) throw new Error(`expected ${v}, got ${t && t.v} at token ${k}`);
    return t;
  };
  function value() {
    const t = peek();
    if (t.t === 'str' || t.t === 'num') return { lit: eat().v };
    if (t.t === 'p' && t.v === '[') {
      eat('[');
      const items = [];
      while (peek().v !== ']') {
        if (peek().t === 'spread') {
          eat();
          eat('for');
          const name = eat().v;
          eat('in');
          const list = value();
          eat(':');
          items.push({ each: name, list, body: value() });
        } else items.push(value());
        if (peek().v === ',') eat(',');
      }
      eat(']');
      return { list: items };
    }
    if (t.t === 'p' && t.v === '{') return { map: entries('{', '}') };
    if (t.v === 'true' || t.v === 'false') return { lit: eat().v === 'true' };
    if (t.v === 'switch') {
      eat();
      const on = value();
      eat('{');
      const cases = [];
      while (peek().v !== '}') {
        const key = peek().v === 'default' ? (eat(), { def: true }) : value();
        eat(':');
        cases.push({ key, body: value() });
        if (peek().v === ',') eat(',');
      }
      eat('}');
      return { switch: on, cases };
    }
    if (t.v === 'event') {
      eat();
      const name = eat().v;
      return { event: name, map: entries('{', '}') };
    }
    const id = eat().v;
    if (peek() && peek().v === '(') return { call: id, args: entries('(', ')') };
    return { ref: id.split('.') };
  }
  function entries(open, close) {
    eat(open);
    const out = {};
    while (peek().v !== close) {
      const key = eat().v;
      eat(':');
      out[key] = value();
      if (peek().v === ',') eat(',');
    }
    eat(close);
    return out;
  }
  const widgets = {};
  while (k < toks.length) {
    const t = eat();
    if (t.v === 'import') {
      while (eat().v !== ';');
    } else if (t.v === 'widget') {
      const name = eat().v;
      eat('=');
      widgets[name] = value();
      eat(';');
    }
  }
  return widgets;
}

const get = (root, path) => path.reduce((o, p) => (o == null ? undefined : o[p]), root);

/** Expands the widget [name] with [args] and [data] into core widgets: { w, a, kids } with literal arguments. */
function expand(lib, name, args, data) {
  function ev(node, env) {
    if ('lit' in node) return node.lit;
    if (node.ref) {
      const [head, ...rest] = node.ref;
      if (head === 'args') return get(env.args, rest);
      if (head === 'data') return get(data, rest);
      if (head in env.locals) return get(env.locals[head], rest);
      return undefined;
    }
    if (node.list) {
      const out = [];
      for (const item of node.list) {
        if (item.each) for (const x of ev(item.list, env) || []) out.push(ev(item.body, { ...env, locals: { ...env.locals, [item.each]: x } }));
        else out.push(ev(item, env));
      }
      return out;
    }
    if (node.event) return { event: node.event };
    if (node.map) return Object.fromEntries(Object.entries(node.map).map(([k, v]) => [k, ev(v, env)]));
    if (node.switch) {
      const on = ev(node.switch, env);
      const hit = node.cases.find((c) => !c.key.def && ev(c.key, env) === on) || node.cases.find((c) => c.key.def);
      return hit ? ev(hit.body, env) : undefined;
    }
    if (node.call) {
      const a = Object.fromEntries(Object.entries(node.args).map(([k, v]) => [k, ev(v, env)]));
      if (lib[node.call]) return ev(lib[node.call], { args: a, locals: {}, from: node.call });
      return { w: node.call, a, from: env.from };
    }
    throw new Error(`unknown node ${JSON.stringify(node).slice(0, 80)}`);
  }
  return ev(lib[name], { args, locals: {}, from: name });
}

const pad4 = (p) => (Array.isArray(p) ? (p.length === 1 ? [p[0], p[0], p[0], p[0]] : p.length === 2 ? [p[0], p[1], p[0], p[1]] : p) : [0, 0, 0, 0]);
const horizontal = (p) => {
  const [l, , r] = pad4(p);
  return l + r;
};
const textOf = (t) => (Array.isArray(t) ? t.filter((x) => typeof x === 'string').join('') : String(t == null ? '' : t));
const lineWidth = (text, style = {}) => Array.from(textOf(text)).length * (style.fontSize || 14) * EM;
const kids = (n) => (n.a.children || []).filter((c) => c && c.w);
const child = (n) => (n.a.child && n.a.child.w ? n.a.child : null);

/**
 * The narrowest width [n] can be laid out in. [rigid] is a text that keeps its one-line width (a non-flex child of a Row);
 * any other text wraps down to one letter.
 */
function minWidth(n, rigid = false) {
  if (!n || !n.w) return 0;
  const a = n.a;
  switch (n.w) {
    case 'Text':
      return rigid ? lineWidth(a.text, a.style) : lineWidth('m', a.style);
    case 'Row': {
      let sum = 0;
      for (const c of kids(n)) sum += c.w === 'Expanded' || c.w === 'Flexible' ? minWidth(child(c), false) : minWidth(c, true);
      return sum;
    }
    case 'Column':
      return Math.max(0, ...kids(n).map((c) => minWidth(c, false)));
    case 'Wrap':
      return Math.max(0, ...kids(n).map((c) => minWidth(c, false)));
    case 'Padding':
      return horizontal(a.padding) + minWidth(child(n), rigid);
    case 'Container':
      return Math.max(typeof a.width === 'number' ? a.width : 0, horizontal(a.padding) + minWidth(child(n), rigid));
    case 'SizedBox':
      return typeof a.width === 'number' ? a.width : minWidth(child(n), rigid);
    case 'Pressable':
      return horizontal(a.padding) + minWidth(child(n), rigid);
    case 'Expanded':
    case 'Flexible':
      return minWidth(child(n), false);
    case 'SingleChildScrollView':
      return horizontal(a.padding) + minWidth(child(n), rigid);
    case 'Glyph':
      return a.size || 14;
    case 'IconButton':
      return a.extent || a.size || 24;
    case 'MenuButton':
      return 24;
    case 'TextInput':
      return 40;
    default:
      return Math.max(typeof a.width === 'number' ? a.width : 0, ...kids(n).map((c) => minWidth(c, rigid)), minWidth(child(n), rigid));
  }
}

/** Every node of [n], depth first, with its path of widget names. */
function walk(n, visit, path = []) {
  if (!n || !n.w) return;
  const here = [...path, n.w];
  visit(n, here);
  for (const c of kids(n)) walk(c, visit, here);
  walk(child(n), visit, here);
}

module.exports = { parse, expand, minWidth, walk, lineWidth, EM };
