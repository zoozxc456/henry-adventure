// Turns plain markdown into the "journal" structure: 5W1H headings become route stops,
// "**term**: text" list items become fact rows. Content files stay untouched.
const text = (n) => (n.type === 'text' ? n.value : (n.children ?? []).map(text).join(''));
const el = (tagName, className, children) => ({ type: 'element', tagName, properties: { className }, children });
const isEl = (n, ...tags) => n.type === 'element' && tags.includes(n.tagName);
const blank = (n) => n.type === 'text' && !n.value.trim();

function factRow(li) {
  const kids = li.children.filter((n) => !blank(n));
  const [strong, after] = kids;
  if (!strong || !isEl(strong, 'strong') || after?.type !== 'text' || !/^\s*[：:]/.test(after.value)) return;
  const rest = kids.slice(1);
  rest[0] = { ...after, value: after.value.replace(/^\s*[：:]\s*/, '') };
  const cut = rest.findIndex((n) => isEl(n, 'ul', 'ol', 'p'));
  const inline = cut < 0 ? rest : rest.slice(0, cut);
  li.properties.className = ['fact'];
  // "Term（gloss）" -> bold term + quieter gloss, so the eye lands on the term
  let term = strong.children;
  const m = term.length === 1 && term[0].type === 'text' && term[0].value.match(/^(.+?)\s*[（(]([^）)]+)[）)]\s*$/);
  if (m) term = [{ type: 'text', value: m[1] + ' ' }, el('span', ['fact-gloss'], [{ type: 'text', value: m[2] }])];
  li.children = [el('span', ['fact-term'], term), el('span', ['fact-def'], inline), ...(cut < 0 ? [] : rest.slice(cut))];
}

function walk(node) {
  const kids = node.children ?? [];
  for (const [i, c] of kids.entries()) {
    // Wide tables scroll inside their own focusable box instead of the page.
    if (isEl(c, 'table')) {
      for (const th of c.children.filter((n) => isEl(n, 'thead')).flatMap((h) => h.children.filter((r) => isEl(r, 'tr')).flatMap((r) => r.children.filter((n) => isEl(n, 'th'))))) th.properties.scope = 'col';
      kids[i] = { ...el('div', ['table-wrap'], [c]), properties: { className: ['table-wrap'], tabIndex: 0 } };
      continue;
    }
    if (isEl(c, 'li')) factRow(c);
    if (isEl(c, 'p')) {
      const kids = c.children.filter((n) => !blank(n));
      if (kids.length === 1 && isEl(kids[0], 'strong')) c.properties.className = ['label'];
    }
    walk(c);
  }
  // A bullet list made only of fact rows becomes a row of cards (3 across only when short).
  if (isEl(node, 'ul')) {
    const lis = kids.filter((n) => isEl(n, 'li'));
    if (lis.length && lis.every((li) => li.properties.className?.includes('fact'))) {
      const longest = Math.max(...lis.map((li) => text(li).length));
      node.properties.className = ['facts', ...(lis.length === 3 && longest < 90 ? ['facts-3'] : [])];
      // empty decoration hooks: icon badge slot
      for (const li of lis) {
        li.children.unshift({ ...el('span', ['fact-ico'], []), properties: { className: ['fact-ico'], ariaHidden: 'true' } });
      }
    }
  }
}

function splitHeading(h2) {
  const m = text(h2).match(/^(What|Why|When|Where|Who|How)\s*([：:])\s*/);
  if (!m || h2.children[0]?.type !== 'text') return;
  const first = h2.children[0];
  first.value = first.value.slice(m[0].length);
  h2.children.unshift(el('span', ['stop-key'], [{ type: 'text', value: m[1] }]), el('span', ['stop-sep'], [{ type: 'text', value: m[2] }]));
  h2.properties.className = ['stop-title'];
}

export default function rehypeJournal() {
  return (tree) => {
    walk(tree);
    const out = [];
    let stop = null;
    for (const n of tree.children) {
      if (isEl(n, 'h2')) {
        splitHeading(n);
        stop = el('section', ['stop'], [n]);
        out.push(stop);
      } else if (stop) stop.children.push(n);
      else out.push(n);
    }
    tree.children = out;
  };
}
